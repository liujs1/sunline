import { parse } from 'exifr';
import { icon } from './icons.js';
import { regions } from './regions.js';
import { extraTargets } from './extra-targets.js';
import { referencePhotos } from './reference-photos.js';
import { estimateCamera } from './photo-geometry.js';
import { measure } from './geo.js';
import { inRegion } from './search.js';
import './photo-library.css';

// Heights in metres from the same landmark footprints as the viewfinder.
// Leave unverified or level-derived heights for the photographer to supply.
const heights = {
  中国尊: 528,
  中央电视塔: 405,
  天坛祈年殿: 38.2,
  鼓楼: 46.7,
  国家体育场: 68.5,
  央视总部大楼: 234,
  北海白塔: 35.9,
  景山万春亭: 15.38,
  颐和园佛香阁: 36.44,
  北京奥林匹克塔: 264.8,
  国家大剧院: 46.285,
  国家游泳中心: 31,
  天安门城楼: 34.7,
  正阳门城楼: 43.65,
  天宁寺塔: 57.8,
  上海中心大厦: 632,
  东方明珠广播电视塔: 468,
  上海环球金融中心: 492,
  金茂大厦: 420.5,
  上海世茂广场: 333,
  外滩中心: 198.9,
  震旦国际大楼: 185,
  天津环球金融中心: 337,
  天津广播电视塔: 415,
  津湾广场9号: 300,
  渤海银行总部大厦: 270,
  天津世纪都会: 258,
};
const city = (id) => regions.find((item) => item.id === id);
const coord = ({ lat, lng }) => lat.toFixed(6) + ', ' + lng.toFixed(6);
const source = { gps: '照片 GPS', documented: '拍摄点记录', estimate: '几何估算' };

function targets(region, current) {
  const points = [
    ...region.landmarks,
    ...extraTargets[region.id],
    ...referencePhotos.filter((p) => p.regionId === region.id).map((p) => p.target),
  ];
  if (current && inRegion(current, region)) points.unshift(current);
  return [...new Map(points.map((p) => [coord(p), p])).values()];
}

// Resolve only on transaction completion: an individual request may succeed
// and still be rolled back later if the browser runs out of storage.
function photosDB(operation, value) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('sunline-photos', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('photos', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('photos', operation === 'getAll' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('photos');
        const request = operation === 'getAll' ? store.getAll() : store[operation](value);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

async function readPhoto(file, state) {
  const image = new Image();
  const url = URL.createObjectURL(file);
  image.src = url;
  let tags;
  try {
    [tags] = await Promise.all([parse(file, { translateValues: false }).catch(() => null), image.decode()]);
  } finally {
    URL.revokeObjectURL(url);
  }
  const camera =
    Number.isFinite(tags?.latitude) && Number.isFinite(tags?.longitude)
      ? { lat: tags.latitude, lng: tags.longitude }
      : null;
  const region = (camera && regions.find((r) => inRegion(camera, r))) || state.region;
  const heading = Number.isFinite(tags?.GPSImgDirection) ? tags.GPSImgDirection : null;
  const magnetic = heading !== null && tags.GPSImgDirectionRef !== 'T';
  return {
    id: 'local-' + crypto.getRandomValues(new Uint32Array(4)).join('-'),
    imported: Date.now(),
    title: file.name,
    file,
    aspect: image.naturalWidth / image.naturalHeight,
    exif: {
      camera,
      heading,
      magnetic,
      focal: tags?.FocalLengthIn35mmFormat || null,
      lens: tags?.FocalLength || null,
    },
    params: {
      regionId: region.id,
      target: region === state.region ? state.target : region.landmarks[0],
      mode: camera ? 'position' : 'estimate',
      lat: camera?.lat,
      lng: camera?.lng,
      heading: magnetic ? null : heading,
      focal: tags?.FocalLengthIn35mmFormat || null,
    },
  };
}

function fillSummary(panel, photo) {
  const { distance, bearing } = measure(photo.camera, photo.target);
  panel.querySelector('.pl-distance').textContent = distance.toFixed(3) + ' km';
  panel.querySelector('.pl-bearing').textContent = bearing.toFixed(1) + '°';
  panel.querySelector('.pl-focal').textContent = photo.focal ? photo.focal + ' mm' : '未知';
  panel.querySelector('.pl-coord').textContent = coord(photo.camera);
}

function editPhoto(panel, photo, state, onSave) {
  const $ = (name) => panel.querySelector('#pl-' + name);
  const params = photo.params;
  const { exif, aspect } = photo;
  const controls = $('editor');
  controls.innerHTML = `
    <div class="pl-fields pl-location">
      <label>城市<select id="pl-city"></select></label>
      <label>画面目标<select id="pl-target"></select></label>
    </div>
    <div class="pl-modes">
      <button id="pl-position">机位坐标</button><button id="pl-estimate">按画面推算</button>
    </div>
    <div class="pl-fields" id="pl-gps">
      <label>纬度 ° N<input id="pl-lat" inputmode="decimal" placeholder="WGS84" type="number" step="any" min="-90" max="90"></label>
      <label>经度 ° E<input id="pl-lng" inputmode="decimal" placeholder="WGS84" type="number" step="any" min="-180" max="180"></label>
    </div>
    <div class="pl-fields">
      <label>等效焦距 mm<input id="pl-focal" type="number" inputmode="decimal" placeholder="35 mm 制式" min="0.01" step="any"></label>
      <label>相机离地 m<input id="pl-eye" type="number" inputmode="decimal" placeholder="选填" min="0.1" max="1000" step="any"></label>
    </div>
    <div class="pl-fields">
      <label>镜头朝向 °<input id="pl-heading" type="number" inputmode="decimal" min="0" max="360" step="any" placeholder="真北为 0°"></label>
      <button id="pl-current">用地图朝向</button>
    </div>
    <div id="pl-geometry">
      <div class="pl-fields">
        <label>目标高度 m<input id="pl-height" type="number" inputmode="decimal" min="0.01" step="any"></label>
        <label>占画面高度 %<input id="pl-portion" type="number" inputmode="decimal" min="0.01" max="100" step="any" placeholder="也可在图上点选"></label>
      </div>
      <p>按水平镜头估算，手填占比时默认目标居中。裁切、仰拍或楼高误差会影响距离。</p>
    </div>`;
  const summary = $('result');
  const stage = $('stage');
  const marks = $('marks');
  let points = params.marks || [];
  let mode = params.mode;
  let choices;
  let candidate;
  const number = (name) => $(name).valueAsNumber;
  const info = [];
  if (exif.camera) info.push('GPS ' + coord(exif.camera));
  if (exif.focal) info.push('等效 ' + exif.focal + ' mm');
  else if (exif.lens) info.push('实际焦距 ' + exif.lens + ' mm，请补充等效值');
  if (exif.heading !== null)
    info.push(exif.heading.toFixed(1) + (exif.magnetic ? '°（请换算为真北方向）' : '° 真北方位'));
  $('metadata').textContent = info.length ? info.join(' · ') : '未读到拍摄参数，可填写坐标或按画面推算。';
  for (const region of regions) $('city').add(new Option(region.name, region.id));
  $('city').value = params.regionId;
  for (const id of ['lat', 'lng', 'heading', 'focal', 'portion', 'eye']) $(id).value = params[id] ?? '';
  function setHeight() {
    const point = choices[$('target').selectedIndex];
    $('height').value = point.height ?? heights[point.name] ?? '';
  }
  function listTargets(initial) {
    const current = initial ? params.target : state.target;
    choices = targets(city($('city').value), current);
    $('target').replaceChildren(...choices.map((target, i) => new Option(target.name, i)));
    setHeight();
    if (initial && params.height != null) $('height').value = params.height;
  }
  listTargets(true);

  function imageBox() {
    const box = stage.getBoundingClientRect();
    const width = Math.min(box.width, box.height * aspect);
    const height = width / aspect;
    return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height };
  }
  function showMarks() {
    const box = imageBox();
    marks.replaceChildren();
    for (const point of points) {
      const mark = document.createElement('i');
      mark.style.left = box.x + box.width * point.x + 'px';
      mark.style.top = box.y + box.height * point.y + 'px';
      marks.append(mark);
    }
    $('hint').textContent = [
      '在图中点选目标顶部，再点底部',
      '请点选同一目标的底部',
      '已量取目标高度 · 点图重新标记',
    ][points.length];
  }
  function update() {
    const region = city($('city').value);
    const target = choices[$('target').selectedIndex];
    const estimate = mode === 'estimate';
    const focal = number('focal');
    const eye = number('eye');
    const heading = number('heading');
    const height = number('height');
    const portion = number('portion');
    const center = points.length === 2 ? (points[0].x + points[1].x) / 2 : 0.5;
    const lat = number('lat'),
      lng = number('lng');
    const camera = estimate
      ? estimateCamera({ target, focal, heading, height, portion, aspect, center })
      : { lat, lng };
    let issue = '';
    if (!$('heading').validity.valid) issue = '请填写 0° 到 360° 之间的镜头朝向。';
    else if (estimate && !camera) issue = '请填写镜头朝向、等效焦距、目标高度和画面占比。';
    else if (!estimate && (!Number.isFinite(lat) || !Number.isFinite(lng)))
      issue = '请填写机位的纬度和经度。';
    else if (!inRegion(camera, region)) issue = '机位超出' + region.name + '底图范围，请检查城市与参数。';
    else if (measure(camera, target).distance < 0.01) issue = '机位与目标相距不足 10 米，请调整位置。';
    else if (!$('eye').validity.valid || !$('focal').validity.valid)
      issue = '等效焦距应为正数，相机离地范围为 0.1–1000 米。';
    const fromGPS = lat === exif.camera?.lat && lng === exif.camera?.lng;
    candidate = issue
      ? null
      : {
          id: photo.id,
          title: photo.title,
          regionId: region.id,
          camera,
          target,
          focal: focal || null,
          yaw: Number.isFinite(heading) ? heading : undefined,
          eye: eye || undefined,
          method: estimate ? 'estimate' : fromGPS ? 'gps' : 'documented',
          evidence: estimate
            ? '按等效焦距、镜头朝向、目标高度和画面占比估算。'
            : fromGPS
              ? '来自原照片 EXIF GPS。'
              : '手动填写的 WGS84 坐标。',
        };
    $('issue').textContent = issue;
    $('issue').hidden = !issue;
    summary.hidden = !candidate;
    if (candidate) fillSummary(summary, candidate);
    $('apply').disabled = !candidate;
  }
  function selectMode(next) {
    mode = next;
    const estimate = mode === 'estimate';
    for (const name of ['position', 'estimate']) $(name).setAttribute('aria-pressed', name === mode);
    $('geometry').hidden = $('hint').hidden = marks.hidden = !estimate;
    $('gps').hidden = estimate;
    $('heading').placeholder = estimate ? '真北为 0°' : '选填，真北为 0°';
    stage.classList.toggle('measuring', estimate);
    showMarks();
    update();
  }
  stage.onclick = (event) => {
    if (mode !== 'estimate') return;
    const box = imageBox();
    const rect = stage.getBoundingClientRect();
    const x = (event.clientX - rect.left - box.x) / box.width;
    const y = (event.clientY - rect.top - box.y) / box.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    if (points.length === 2) points = [];
    points.push({ x, y });
    $('portion').value = points.length === 2 ? (Math.abs(points[1].y - points[0].y) * 100).toFixed(2) : '';
    showMarks();
    update();
  };
  const observer = new ResizeObserver(showMarks);
  observer.observe(stage);
  $('position').onclick = () => selectMode('position');
  $('estimate').onclick = () => selectMode('estimate');
  $('current').onclick = () => {
    $('heading').value = state.shot.bearing.toFixed(2);
    update();
  };
  controls.oninput = (event) => {
    if (event.target === $('city')) listTargets(false);
    if (event.target === $('target')) setHeight();
    if (event.target === $('portion')) {
      points = [];
      showMarks();
    }
    update();
  };
  selectMode(mode);
  function save(apply) {
    const settings = {
      mode,
      regionId: $('city').value,
      target: choices[$('target').selectedIndex],
      marks: points,
    };
    for (const id of ['lat', 'lng', 'heading', 'height', 'portion', 'eye', 'focal']) {
      settings[id] = Number.isFinite(number(id)) ? number(id) : null;
    }
    onSave(settings, apply ? candidate : null);
  }
  $('save').onclick = () => save(false);
  $('apply').onclick = () => save(true);
  return () => observer.disconnect();
}

export function openPhotoLibrary(state, apply) {
  if (document.getElementById('photo-library')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'photo-library';
  dialog.setAttribute('aria-labelledby', 'pl-title');
  dialog.innerHTML = `
    <header>
      <button id="pl-back" aria-label="返回作品库" hidden></button>
      <h2 id="pl-title">摄影作品库</h2>
      <button id="pl-import">导入照片</button>
      <input id="pl-file" type="file" accept="image/*" multiple hidden>
      <button id="pl-close" aria-label="关闭作品库" autofocus></button>
    </header>
    <p id="pl-message" role="status" hidden></p>
    <div id="pl-browser">
      <div class="pl-gallery-tools"><div id="pl-filters" aria-label="筛选作品"></div>
      <input id="pl-search" type="search" placeholder="搜索作品、地标或作者" aria-label="搜索摄影作品"></div>
      <div id="pl-grid"></div>
      <p id="pl-empty" hidden>还没有本机作品。导入照片后，可直接读取定位或按画面推算机位。</p>
      <p class="pl-note">导入的照片只保存在此浏览器。<a href="/photos/credits.txt" target="_blank" rel="noopener">参考作品来源与授权</a></p>
    </div>
    <div id="pl-detail" hidden></div>`;
  document.body.append(dialog);
  const $ = (name) => dialog.querySelector('#pl-' + name);
  $('close').append(icon('X'));
  $('back').append(icon('ChevronLeft'));
  $('import').prepend(icon('Plus'));
  let mine = [],
    filter = 'all',
    cleanup,
    busy = false;
  const urls = new Map();
  const filters = [['all', '全部'], ...regions.map((r) => [r.id, r.name]), ['mine', '我的照片']];
  function message(value = '') {
    $('message').hidden = !value;
    $('message').textContent = value;
  }
  function url(photo) {
    if (!photo.file) return photo.src;
    if (!urls.has(photo.id)) urls.set(photo.id, URL.createObjectURL(photo.file));
    return urls.get(photo.id);
  }
  function grid() {
    cleanup?.();
    cleanup = null;
    $('detail').replaceChildren();
    $('detail').hidden = $('back').hidden = true;
    $('browser').hidden = false;
    $('title').textContent = '摄影作品库';
    for (const tab of $('filters').children) tab.setAttribute('aria-pressed', tab.dataset.key === filter);
    const term = $('search').value.trim().toLowerCase();
    const pool =
      filter === 'mine'
        ? mine
        : filter === 'all'
          ? [...referencePhotos, ...mine]
          : referencePhotos.filter((p) => p.regionId === filter);
    const list = pool.filter((photo) => {
      const info = photo.params || photo;
      return [photo.title, photo.author, info.target?.name, city(info.regionId).name, info.evidence]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
    $('empty').textContent = term
      ? '没有匹配的作品，请更换关键词。'
      : '还没有本机作品。导入照片后，可直接读取定位或按画面推算机位。';
    $('empty').hidden = list.length > 0;
    $('grid').replaceChildren();
    for (const photo of list) {
      const card = document.createElement('button');
      card.className = 'pl-card';
      card.innerHTML = '<strong></strong><small></small>';
      const thumbnail = new Image();
      thumbnail.alt = '';
      thumbnail.loading = 'lazy';
      thumbnail.src = url(photo);
      card.prepend(thumbnail);
      card.querySelector('strong').textContent = photo.title;
      const place = photo.file ? photo.params : photo;
      const label = photo.file ? '本机' : photo.calibration ? '原图校准 / GPS' : source[photo.method];
      card.querySelector('small').textContent =
        city(place.regionId).name + ' · ' + label + (place.focal ? ' · ' + place.focal + ' mm' : '');
      card.onclick = () => detail(photo);
      $('grid').append(card);
    }
    dialog.scrollTop = 0;
  }
  $('search').oninput = grid;
  function use(photo) {
    apply(photo);
    dialog.close();
  }
  function detail(photo) {
    cleanup?.();
    message();
    const local = Boolean(photo.file);
    $('title').textContent = local ? '照片机位' : '作品详情';
    $('browser').hidden = true;
    $('back').hidden = $('detail').hidden = false;
    const panel = $('detail');
    panel.innerHTML = `
      <div class="pl-preview">
        <div id="pl-stage"><div id="pl-marks"></div></div>
        <p id="pl-hint" hidden></p>
        <p id="pl-metadata"></p>
      </div>
      <div class="pl-inspector">
        <h3 id="pl-name"></h3>
        <p id="pl-place"></p>
        <div id="pl-editor"></div>
        <p id="pl-issue" role="status" hidden></p>
        <div id="pl-result">
          <dl>
            <div><dt>机位距离</dt><dd class="pl-distance"></dd></div>
            <div><dt>目标方位</dt><dd class="pl-bearing"></dd></div>
            <div><dt>等效焦距</dt><dd class="pl-focal"></dd></div>
          </dl>
          <p>WGS84　<span class="pl-coord"></span></p>
        </div>
        <p id="pl-proof"></p>
        <div class="pl-actions">
          <button id="pl-delete" aria-label="删除本机照片" title="删除本机照片" hidden></button>
          <button id="pl-save" hidden>保存参数</button>
          <button id="pl-apply">载入机位</button>
        </div>
      </div>`;
    const picture = new Image();
    picture.id = 'pl-picture';
    picture.src = url(photo);
    picture.alt = photo.title;
    $('stage').prepend(picture);
    $('name').textContent = photo.title;
    $('apply').prepend(icon('LocateFixed'));
    if (local) {
      $('delete').hidden = $('save').hidden = false;
      $('delete').append(icon('Trash2'));
      $('delete').onclick = async () => {
        if (!$('delete').dataset.confirm) {
          $('delete').dataset.confirm = '1';
          $('delete').textContent = '确认删除';
          $('delete').setAttribute('aria-label', '确认删除');
          return;
        }
        if (busy) return;
        busy = true;
        try {
          await photosDB('delete', photo.id);
          mine = mine.filter((item) => item.id !== photo.id);
          URL.revokeObjectURL(urls.get(photo.id));
          urls.delete(photo.id);
          filter = 'mine';
          if (dialog.open) grid();
        } catch {
          message('照片删除失败，请重新打开作品库后重试。');
        } finally {
          busy = false;
        }
      };
      cleanup = editPhoto(panel, photo, state, async (params, candidate) => {
        if (busy) return;
        busy = true;
        const updated = { ...photo, params };
        try {
          await photosDB('put', updated);
          Object.assign(photo, updated);
          message('已在本机保存照片参数。');
        } catch {
          message('浏览器未能保存参数，请检查本机存储空间。');
        } finally {
          busy = false;
        }
        if (candidate && dialog.open && $('picture')?.src === urls.get(photo.id)) use(candidate);
      });
    } else {
      cleanup = null;
      $('place').textContent = city(photo.regionId).name + ' · ' + photo.target.name;
      $('metadata').textContent = photo.author + ' · ' + photo.license + '　';
      const link = document.createElement('a');
      link.textContent = '查看原作';
      link.href = photo.url;
      link.target = '_blank';
      link.rel = 'noopener';
      $('metadata').append(link);
      const proof = source[photo.method] + ' · ' + photo.evidence;
      function showReference(selected, evidence) {
        fillSummary(panel, selected);
        $('proof').textContent = evidence;
        $('apply').onclick = () => use(selected);
      }
      if (photo.calibration) {
        $('editor').innerHTML = `
          <div class="pl-modes" role="group" aria-label="机位坐标来源">
            <button id="pl-calibrated">按原图校准</button>
            <button id="pl-original">原始 GPS</button>
          </div>`;
        const framing = document.createElement('p');
        framing.className = 'pl-framing';
        $('result').append(framing);
        $('result').setAttribute('aria-live', 'polite');
        const offset = Math.round(measure(photo.camera, photo.calibration.camera).distance * 1000);
        const estimate = `根据神武门和中国尊在画面中的相对位置估算机位，距原始 GPS 约 ${offset} 米。`;
        function selectCalibration(calibrated) {
          const selected = calibrated ? { ...photo, ...photo.calibration, calibrated: true } : photo;
          $('calibrated').setAttribute('aria-pressed', calibrated);
          $('original').setAttribute('aria-pressed', !calibrated);
          framing.textContent = `估算朝向 ${selected.yaw}° · 仰角 ${selected.pitch}° · 离地 ${selected.eye} m`;
          showReference(selected, calibrated ? estimate : proof);
        }
        $('calibrated').onclick = () => selectCalibration(true);
        $('original').onclick = () => selectCalibration(false);
        selectCalibration(true);
      } else showReference(photo, proof);
    }
    dialog.scrollTop = 0;
    $('back').focus({ preventScroll: true });
  }
  for (const [key, label] of filters) {
    const tab = document.createElement('button');
    tab.textContent = label;
    tab.dataset.key = key;
    tab.onclick = () => {
      filter = key;
      grid();
    };
    $('filters').append(tab);
  }
  $('back').onclick = () => {
    if (busy) return;
    message();
    grid();
  };
  $('close').onclick = () => dialog.close();
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close();
  };
  dialog.onclose = () => {
    cleanup?.();
    for (const url of urls.values()) URL.revokeObjectURL(url);
    dialog.remove();
  };
  $('import').onclick = () => {
    if (!busy) $('file').click();
  };
  $('file').onchange = async (event) => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length || busy) return;
    busy = true;
    $('import').disabled = true;
    const added = [];
    let failed = 0;
    for (const file of files) {
      message('正在读取 ' + file.name);
      try {
        const item = await readPhoto(file, state);
        await photosDB('put', item);
        added.push(item);
      } catch {
        failed++;
      }
    }
    busy = false;
    if (!dialog.open) return;
    $('import').disabled = false;
    message();
    if (added.length) {
      mine = [...added, ...mine];
      filter = 'mine';
      if (added.length === 1) detail(added[0]);
      else grid();
    }
    if (failed) message(failed + ' 张照片未能导入。请检查浏览器存储空间，或改用 JPEG、PNG 照片。');
  };
  grid();
  dialog.showModal();
  $('import').disabled = true;
  photosDB('getAll')
    .then((items) => {
      if (!dialog.open) return;
      mine = items.sort((a, b) => b.imported - a.imported);
      if ((filter === 'mine' || filter === 'all') && !$('browser').hidden) grid();
      $('import').disabled = false;
    })
    .catch(() => {
      message('当前浏览器无法使用本机照片存储，仍可浏览参考作品。');
    });
}
