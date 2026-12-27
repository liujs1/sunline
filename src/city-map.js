import { createCityRenderer } from './city-renderer.js';
import { loadBuildings, footprint } from './buildings.js';
import { loadStreets } from './streets.js';
import { locationLookup, parsePoint } from './search.js';
import { station, facades } from './station.js';
import { icon } from './icons.js';
import { clamp } from './planning.js';
import { destination, measure } from './geo.js';
import './city-map.css';

const template = `
  <div class="cm-head"><h2 id="cm-title">3D 地图</h2><span id="cm-area"></span><button id="cm-close" aria-label="关闭 3D 地图"></button></div>
  <div class="cm-work">
    <div class="cm-stage">
      <canvas id="cm-canvas" aria-label="城市三维地图，拖动平移，滚轮缩放，按住 Shift 拖动旋转和倾斜"></canvas>
      <div class="cm-shortcuts"><button id="cm-subject">目标建筑</button><button id="cm-site">当前机位</button><button id="cm-reset">正北俯视</button></div>
      <div class="cm-zoom"><button id="cm-in" aria-label="放大"></button><button id="cm-out" aria-label="缩小"></button></div>
      <div class="cm-nav">
        <label>旋转<input type="range" min="0" max="360" id="cm-bearing" aria-label="地图旋转"><output id="cm-angle"></output></label>
        <label>倾斜<input type="range" min="0" max="75" id="cm-pitch" aria-label="地图倾斜"><output id="cm-tilt"></output></label>
      </div>
      <span class="cm-attribution">© OpenStreetMap 贡献者 · CNBH</span>
    </div>
    <div class="cm-side">
      <div class="cm-search">
        <input type="search" id="cm-query" placeholder="搜索建筑、立交桥、天桥" aria-label="3D 地图搜索" autocomplete="off">
        <div class="cm-options"><button data-kind="building">楼宇</button><button data-kind="interchange">立交桥</button><button data-kind="footbridge">人行天桥</button></div>
        <div id="cm-results" hidden></div>
      </div>
      <div class="cm-selection">
        <h3 id="cm-name"></h3><p id="cm-desc"></p>
        <div id="cm-types"></div>
        <div id="cm-window" hidden>
          <label>窗格朝向<select id="cm-face"></select></label>
          <div class="cm-pair">
            <label>所在楼层<input type="number" min="1" step="1" id="cm-level"></label>
            <label>层高 (m)<input type="number" min="1.8" step="0.1" max="10" id="cm-storey"></label>
          </div>
          <div class="cm-row"><span>楼梯窗格</span><span id="cm-bay-info"></span></div>
          <div id="cm-bays"></div>
        </div>
        <div class="cm-pair">
          <label id="cm-deck"><span id="cm-deckname">承载面高 (m)</span><input id="cm-surface" type="number" step="0.1" min="0" max="990"></label>
          <label>相机架高 (m)<input type="number" id="cm-clearance" step="0.1" min="0.1" max="10" value="1.6"></label>
        </div>
        <div class="cm-totals"><span>离地 <b id="cm-total"></b></span><span id="cm-distance"></span></div>
        <p id="cm-source"></p>
      </div>
      <div class="cm-buttons"><button id="cm-target">设为目标</button><button class="primary" id="cm-apply">在此架设</button></div>
      <button id="cm-preview">架设并进入取景器</button>
      <div role="status" id="cm-status"></div>
    </div>
  </div>`;

const asPoint = (p) => ({ lat: p.lat, lng: p.lng });
const sourceTitle = {
  model: '地标模型估高',
  height: '地图标注',
  reference: '建筑资料',
  levels: '按层数估计',
  layer: '按桥梁层级估计',
  cnbh: '遥感估计',
  cmab: 'CMAB 楼高估计',
  inferred: 'CNBH 栅格推断',
  estimate: '模型估计',
};
async function selectionAt(point, region) {
  if (point.bridge || point.streetId) {
    const street = (await loadStreets(point, region, 80)).find((item) => item.id === point.streetId);
    return {
      point: asPoint(point),
      street: street ? { ...street, name: point.name || street.name } : point,
    };
  }
  // Roof coordinates can be a sample inside a concave outline or a tap
  // anywhere on it. Only use the original centre to identify the building.
  const center = point.center ?? point;
  const rows = (await loadBuildings(center, center, region, 80)).filter(
    (building) => building.kind !== 'wall' && building.kind !== 'roof',
  );
  const exact = rows.find((b) => b.lat === center.lat && b.lng === center.lng);
  const match = exact ?? rows.find(
    (b) => Math.abs(center.lat - b.lat) < 0.000012 && Math.abs(center.lng - b.lng) < 0.000015,
  );
  return match
    ? {
        point: asPoint(point),
        building: { ...match, name: point.name || match.name, ring: footprint(match) },
      }
    : { point: asPoint(point), label: point.name };
}

export function openCityMap(state, point, actions) {
  if (document.getElementById('city-map')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'city-map';
  dialog.setAttribute('aria-labelledby', 'cm-title');
  dialog.innerHTML = template;
  document.body.append(dialog);
  const $ = (id) => dialog.querySelector('#cm-' + id);
  const region = state.region;
  const target = Number.isFinite(state.freeBearing) ? null : state.target;
  // Preserve explicit locations from search and candidate cards. The map
  // toolbar supplies only the view centre, which can be far from the camera.
  const fromMap = !point.kind && !point.name && !point.center && !point.mountSettings;
  const nearTarget = fromMap && target && measure(point, target).distance < 0.025;
  const initial = fromMap && !target ? currentSite() : nearTarget ? target : point;
  const choices = [...dialog.querySelectorAll('[data-kind]')];
  $('area').textContent = region.name + ' · 选择架设位置';
  $('close').append(icon('X'));
  $('in').append(icon('Plus'));
  $('out').append(icon('Minus'));
  $('subject').prepend(icon('Building2'));
  $('subject').hidden = !target;
  $('site').prepend(icon('Camera'));
  $('preview').append(icon('ArrowRight'));
  $('close').onclick = () => dialog.close();
  dialog.showModal();
  let generation = 0,
    searchKind = 'all',
    chosen,
    current,
    faces = [],
    mode,
    bay = 1,
    bays = 1;
  const status = (text) => {
    $('status').textContent = text;
  };
  const renderer = createCityRenderer($('canvas'), {
    region,
    center: initial,
    onPick(selection) {
      generation++;
      hideResults();
      pick(selection);
    },
    onChange({ bearing, pitch }) {
      $('bearing').value = bearing;
      $('angle').textContent = Math.round(bearing) + '°';
      $('pitch').value = pitch;
      $('tilt').textContent = Math.round(pitch) + '°';
    },
    onError: () => status('该位置的地图分片加载失败，请移动视图重试。'),
  });
  function markers() {
    renderer.setMarkers({
      target,
      camera: current ? { ...current.point, height: current.mount.eye } : state.shot.camera,
      selected: chosen,
    });
  }
  function hideResults() {
    lookup.cancel();
    searchKind = 'all';
    $('results').hidden = true;
    choices.forEach((btn) => btn.setAttribute('aria-pressed', 'false'));
  }
  function populateBays() {
    const face = faces[+$('face').value];
    bays = clamp(Math.round(face.length / 3), 1, 24);
    bay = Math.ceil(bays / 2);
    $('bays').replaceChildren();
    for (let n = 1; n <= bays; n++) {
      const btn = document.createElement('button');
      btn.textContent = n;
      btn.setAttribute('aria-label', '第 ' + n + ' 个窗格');
      btn.onclick = () => {
        bay = n;
        refresh();
      };
      $('bays').append(btn);
    }
  }
  function refresh() {
    if (!chosen) return;
    const storey = +$('storey').value;
    const level = +$('level').value;
    const clearance = +$('clearance').value;
    const surface = +$('surface').value;
    const face = faces[+$('face').value];
    const maxFloor = Math.max(1, Math.floor((chosen.building?.height - clearance) / storey) + 1);
    $('level').max = Number.isFinite(maxFloor) ? maxFloor : 1;
    const windowMode = mode === 'window';
    const valid =
      $('clearance').value !== '' &&
      clearance >= 0.1 &&
      clearance <= 10 &&
      (!windowMode ||
        (face &&
          Number.isInteger(level) &&
          level >= 1 &&
          level <= maxFloor &&
          storey >= 1.8 &&
          storey <= 10 &&
          clearance < storey)) &&
      (windowMode || mode === 'ground' || ($('surface').value !== '' && surface >= 0 && surface <= 990));
    if (windowMode) {
      $('bay-info').textContent = '第 ' + bay + ' / ' + bays + ' 格';
      [...$('bays').children].forEach((b, i) => b.setAttribute('aria-pressed', i + 1 === bay));
    }
    current = valid
      ? station(chosen, { kind: mode, clearance, level, storey, face, bay, bays, surface })
      : null;
    const distance = current && target ? measure(current.point, target).distance : null;
    const tooClose = distance !== null && distance < 0.01;
    $('total').textContent = valid ? current.mount.eye + ' m' : '—';
    $('distance').textContent = distance ? '距目标 ' + distance.toFixed(3) + ' km' : '';
    const disabled = !valid || tooClose;
    $('apply').disabled = $('preview').disabled = disabled;
    status(
      !valid
        ? windowMode
          ? '请核对层高和架高，最高可选第 ' + $('level').max + ' 层。'
          : '请填写有效高度。'
        : tooClose
          ? '这里是当前目标，请在地图上选择其他楼体或桥面。'
          : '',
    );
    markers();
  }
  function useMode(kind) {
    mode = kind;
    for (const b of $('types').children) b.setAttribute('aria-pressed', b.dataset.mount === kind);
    $('window').hidden = mode !== 'window';
    $('deck').hidden = mode === 'window' || mode === 'ground';
    $('source').textContent =
      mode === 'window'
        ? '按轮廓、层高和约 3 米间距模拟窗格。视点放在外墙外约 0.9 米，实际楼梯间位置需现场确认。'
        : mode === 'ground'
          ? '选点可沿道路或空地移动。'
          : '请按现场实际高度修正' + (mode === 'roof' ? '楼顶' : '桥面') + '标高，架高从该平面算起。';
    refresh();
  }
  function pick(selection, mountSettings) {
    chosen = selection;
    $('target').disabled = false;
    const { building, street, point } = chosen;
    const deck = street?.bridge;
    const kind = building
      ? '建筑'
      : street?.footbridge
        ? '人行天桥'
        : deck
          ? '高架 / 桥面'
          : street
            ? '道路'
            : '地面';
    const height = Number((building?.height || street?.height || 0).toFixed(1));
    const source = building?.source || street?.heightSource;
    $('name').textContent = building?.name || street?.name || chosen.label || kind;
    $('desc').textContent = height
      ? [kind, height + ' m', sourceTitle[source] || '估算'].join(' · ')
      : point.lat.toFixed(5) + '° N, ' + point.lng.toFixed(5) + '° E';
    $('deckname').textContent = (building ? '楼顶' : '桥面') + '高 (m)';
    $('surface').value = mountSettings?.surface ?? height;
    if (mountSettings?.clearance != null) $('clearance').value = mountSettings.clearance;
    $('storey').value = height >= 60 ? 3.8 : 3.1;
    $('level').value = Math.max(1, Math.ceil((height / +$('storey').value) * 0.6));
    faces = building ? facades(building, target ?? destination(building, state.freeBearing, 1)) : [];
    $('face').replaceChildren();
    faces.forEach((f, i) => $('face').add(new Option(f.caption, i)));
    if (faces.length) populateBays();
    const types = building
      ? [['roof', '楼顶'], ...(faces.length ? [['window', '楼梯窗格']] : [])]
      : deck
        ? [
            [street.footbridge ? 'footbridge' : 'bridge', street.footbridge ? '天桥桥面' : '桥面'],
            ['ground', '桥下地面'],
          ]
        : [['ground', '地面']];
    $('types').replaceChildren();
    for (const [kind, title] of types) {
      const btn = document.createElement('button');
      btn.dataset.mount = kind;
      btn.textContent = title;
      btn.onclick = () => useMode(kind);
      $('types').append(btn);
    }
    useMode(types[0][0]);
  }
  async function jump(p, focus = true) {
    const id = ++generation;
    hideResults();
    $('query').value = p.name ?? '';
    if (focus) renderer.setView({ center: p, zoom: p.bridge ? 17.8 : 16.9, pitch: p.bridge ? 30 : 45 });
    status('正在定位…');
    $('apply').disabled = $('preview').disabled = $('target').disabled = true;
    try {
      const selection = await selectionAt(p, region);
      if (!dialog.open || id !== generation) return;
      pick(selection, p.mountSettings);
      // Centring the footprint of a tall tower can leave the camera above
      // the canvas. Reframe the elevated marker, keeping the chosen site.
      if (!target && current && selection.building) {
        const roof = renderer.screenPoint(current.point, current.mount.eye);
        if (roof.y < 60) renderer.setView({ center: renderer.geoPoint(roof.x, roof.y) });
      }
    } catch {
      if (!dialog.open || id !== generation) return;
      pick({ point: asPoint(p), label: p.name });
      status('未匹配到楼体或桥面，可在地图上重新选择。');
    } finally {
      if (id === generation) $('target').disabled = false;
    }
  }
  const input = $('query');
  const list = $('results');
  let firstHit;
  const lookup = locationLookup(input, {
    parameters() {
      const term = input.value.trim();
      // Restrict the query before limiting results, so another city's first
      // 60 matches cannot push this city's results off the list.
      const text = parsePoint(term) || term.startsWith(region.name) ? term : region.name + '市' + term;
      return { text, region, kind: searchKind, limit: 60 };
    },
    pending() {
      firstHit = null;
      list.hidden = false;
      list.textContent = '搜索中…';
    },
    display(rows) {
      if (!dialog.open) return;
      const local = rows.filter(hit => hit.region.id === region.id);
      firstHit = local[0]?.point;
      list.replaceChildren();
      for (const { point } of local) {
        const button = document.createElement('button');
        button.textContent = point.name;
        const span = document.createElement('small');
        span.textContent = point.kind || region.name;
        button.append(span);
        button.onclick = () => jump(point);
        list.append(button);
      }
      if (!local.length) list.textContent = '当前城市无匹配结果';
    },
    submit() {
      if (dialog.open && firstHit) jump(firstHit);
    },
    fail(message) {
      list.textContent = message;
    },
  });
  input.onfocus = () => input.select();
  input.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
    event.preventDefault();
    lookup.enter();
  };
  for (const button of choices) {
    button.onclick = () => {
      if (searchKind === button.dataset.kind) return hideResults();
      if (list.hidden) input.value = '';
      searchKind = button.dataset.kind;
      choices.forEach(b => b.setAttribute('aria-pressed', b === button));
      lookup.refresh();
    };
  }
  dialog.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.cm-search')) hideResults();
  });
  function currentSite() {
    const { mount, shot } = state;
    if (!['roof', 'bridge', 'footbridge'].includes(mount?.kind)) return shot.camera;
    const { name, kind, center, streetId, surface, clearance } = mount;
    return {
      ...shot.camera, name, kind, center, streetId,
      bridge: kind !== 'roof', footbridge: kind === 'footbridge',
      height: surface, mountSettings: { surface, clearance },
    };
  }
  if (target) $('subject').onclick = () => jump(target);
  $('site').onclick = () => jump(currentSite());
  $('reset').onclick = () => renderer.setView({ pitch: 0, bearing: 0 });
  $('in').onclick = () => renderer.setView({ zoom: renderer.getView().zoom + 0.6 });
  $('out').onclick = () => renderer.setView({ zoom: renderer.getView().zoom - 0.6 });
  for (const k of ['bearing', 'pitch'])
    $(k).oninput = (e) => renderer.setView({ [k]: e.target.valueAsNumber });
  for (const k of ['storey', 'level', 'surface', 'clearance']) $(k).oninput = refresh;
  $('face').onchange = () => {
    populateBays();
    refresh();
  };
  $('target').onclick = () => {
    const { point, street, building } = chosen;
    const target = {
      ...point,
      name: $('name').textContent,
      height: building?.height || street?.height,
      streetId: street?.id,
      bridge: street?.bridge,
      footbridge: street?.footbridge,
    };
    dialog.close();
    actions.select(target);
  };
  function commit(preview) {
    if (!current || !actions.mount(current.point, current.mount)) return;
    dialog.close();
    if (preview) actions.finder();
  }
  $('apply').onclick = () => commit(false);
  $('preview').onclick = () => commit(true);
  dialog.onclose = () => {
    generation++;
    lookup.cancel();
    renderer.destroy();
    dialog.remove();
  };
  dialog.oncancel = (e) => {
    if (!$('results').hidden) {
      e.preventDefault();
      hideResults();
    }
  };
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close();
  };
  markers();
  jump(initial, !!initial.name && !nearTarget);
}
