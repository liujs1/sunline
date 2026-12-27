import { landmarks } from './landmarks.js';
import { bridgeTargets } from './extra-targets.js';
import { measure } from './geo.js';
import { calcShot, moveCamera, setDistance, bodyName, wrap } from './planning.js';
import { celestialControls } from './celestial.js';
import { mountTimeline } from './timeline.js';
import { regions } from './regions.js';
import { mountMap, formatDistance } from './map.js';
import { icon, initIcons } from './icons.js';
import { inRegion, placeSearch, parsePoint } from './search.js';
import './style.css';
import './map.css';
import './finder.css';
import './planner.css';
import './explore.css';
import { createScout } from './scout.js';

const $ = (id) => document.getElementById(id);
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const validDate = (s) =>
  typeof s === 'string' &&
  s >= '1900-01-01' &&
  s <= '2100-12-31' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().startsWith(s);
const dateText = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'short',
  timeZone: 'Asia/Shanghai',
});
const key = 'sunline.beijing.v1';
const state = {
  region: regions[0],
  body: 'sun',
  event: 'rise',
  minutes: 450,
  camera: null,
  freeBearing: null,
  snap: true,
  sunTrack: true,
  moonTrack: false,
  reference: null,
  mount: null,
  target: landmarks[0],
  date: today(),
  distance: 3.5,
  forward: true,
  backward: true,
  picking: false,
};
let toastTimer;
function notify(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => ($('toast').hidden = true), 2400);
}

initIcons();
let view, scout;
const freeMode = () => Number.isFinite(state.freeBearing);
function showBearing() {
  const degrees = Number(state.shot.bearing.toFixed(1)) % 360;
  $('free-bearing').value = degrees;
  $('free-pan').value = degrees;
}
function turnCamera(value) {
  if (!freeMode() || !Number.isFinite(value)) return;
  state.freeBearing = wrap(value);
  state.frame = null;
  state.shot = calcShot(state);
  showBearing();
  scout.redraw();
}
const skyControls = celestialControls(state, () => {
  timeline.stop();
  if (!state.trackCustomized) {
    state.sunTrack = state.body === 'sun';
    state.moonTrack = state.body === 'moon';
  }
  render(true);
});
const timeline = mountTimeline(state, (event, minutes) => {
  state.event = event;
  state.minutes = minutes;
  render();
});
function render(fit = false) {
  const { target, date, distance, forward, backward } = state;
  const shot = (state.shot = calcShot(state));
  const free = freeMode();
  document.querySelector('main').classList.toggle('free-mode', free);
  $('fixed-mode').setAttribute('aria-pressed', !free);
  $('free-mode').setAttribute('aria-pressed', free);
  $('free-position').hidden = $('free-aim').hidden = !free;
  $('target-distance').hidden = free;
  if (free) {
    showBearing();
    $('free-coords').textContent = shot.camera.lat.toFixed(6) + ', ' + shot.camera.lng.toFixed(6);
    $('face-sky').textContent = '对准' + bodyName(state.body);
  }
  $('city-name').textContent = state.region.name + '市';
  $('map').setAttribute('aria-label', state.region.name + '机位地图');
  if (state.mount && (state.mount.lat !== shot.camera.lat || state.mount.lng !== shot.camera.lng))
    state.mount = null;
  if (state.reference && (state.reference.lat !== target.lat || state.reference.lng !== target.lng))
    state.reference = null;
  $('terrain-credit').href = state.region.base + '/terrain/credits.txt';
  $('snap').setAttribute('aria-pressed', state.snap);
  $('snap').title = state.snap ? '靠近蓝线自动吸附，按住 Alt 可临时关闭' : '已关闭吸附';
  $('align').textContent = state.camera ? '回到线上' : '固定机位';
  $('placement').textContent = state.camera ? '自由机位' : '设机位';
  $('pick-camera').title = '点击地图放置机位，或点击坐标输入经纬度';
  if (state.frame && state.frame.signature !== signature()) state.frame = null;
  $('deviation').textContent =
    '朝向 ' +
    shot.bearing.toFixed(1) +
    '°' +
    (state.camera ? ' · 偏差 ' + (shot.delta > 0 ? '+' : '') + shot.delta.toFixed(1) + '°' : '');
  $('distance').max = state.scale || 10;
  if (distance > Number($('distance').max)) $('distance').max = state.scale = Math.ceil(distance / 10) * 10;
  $('scale').textContent = $('distance').max + ' km ＋';
  $('time').textContent =
    state.event === 'manual' && !Number.isInteger(state.minutes)
      ? new Date(+shot.instant + 28800000).toISOString().slice(11, 19)
      : shot.time;
  $('time').classList.toggle('seconds', $('time').textContent.length > 5);
  timeline.update();
  skyControls();
  if (document.activeElement !== $('place')) $('place').value = target.name;
  $('date').value = date;
  $('day').textContent = dateText.format(new Date(date + 'T00:00:00Z')).replace('周', '　周');
  $('azimuth').textContent = shot.azimuth.toFixed(1) + '°';
  $('back').textContent = shot.reverse.toFixed(1) + '°';
  $('distance').value = distance;
  $('distance').style.setProperty(
    '--progress',
    (100 * (distance - 0.01)) / (+$('distance').max - 0.01) + '%',
  );
  if (document.activeElement !== $('km')) $('km').value = formatDistance(distance);
  $('coords').textContent = shot.camera.lat.toFixed(5) + '° N　' + shot.camera.lng.toFixed(5) + '° E';
  document.querySelector('.coordinates').classList.toggle('outside', !inRegion(shot.camera, state.region));
  $('sun-track').checked = state.sunTrack;
  $('moon-track').checked = state.moonTrack;
  const origin = state.reference ? '作品线 · ' + state.reference.title : state.mount?.label;
  $('plan-origin').hidden = !origin;
  $('plan-origin').querySelector('span').textContent = origin || '';
  $('plan-origin').querySelector('span').title = origin || '';
  $('clear-origin').textContent = state.reference ? '移除作品机位' : '移除架设';
  $('restore-origin').hidden =
    !state.reference || measure(state.reference.camera, shot.camera).distance < 0.002;
  $('showSun').checked = forward;
  $('showBack').checked = backward;
  $('prev').disabled = date === $('date').min;
  $('next').disabled = date === $('date').max;
  if (view) {
    view.update();
    scout?.update();
    if (fit) scout.focus();
  }
}

function picking(on) {
  if (on) scout?.hideSite();
  state.picking = on;
  document.querySelector('main').classList.toggle('picking', on);
  $('pick-tip').hidden = !on;
  $('pick').querySelector('span').textContent = on === 'target' ? '取消选点' : '地图选点';
  $('pick-free').querySelector('span').textContent = on === 'camera' ? '取消放置' : '放置相机';
  $('pick-tip').firstChild.textContent = on === 'camera' ? '点击地图放置相机' : '点击地图设置目标建筑';
  $('pick-camera').classList.toggle('active', on === 'camera');
  if (on && matchMedia('(max-width:760px)').matches) collapse(true);
}

function changeCity(region) {
  if (region.id === state.region.id) return;
  Object.assign(state, { region, camera: null, distance: 3.5, scale: 10, snap: true });
  view.setRegion(region);
}
function select(point, recenter = true, region = state.region) {
  if (!inRegion(point, region)) {
    notify('请在' + region.name + '底图范围内选点');
    view.update();
    return;
  }
  changeCity(region);
  scout?.hideSite();
  view.removePin();
  state.freeBearing = null;
  state.target = targetFrom(point);
  if (state.camera) {
    const updated = measure(point, state.camera).distance;
    if (updated < 0.01) state.camera = null;
    else state.distance = Math.round(updated * 1000) / 1000;
  }
  picking(false);
  render(recenter);
}
function distance(km, recenter) {
  if (!Number.isFinite(km) || km < 0.01 || km > 20004) {
    $('km').value = formatDistance(state.distance);
    notify('请输入有效的地表距离，最短 10 米');
    return;
  }
  setDistance(state, km);
  render(recenter);
}
function setDate(iso) {
  if (validDate(iso)) state.date = iso;
  render();
}
function moveDate(direction) {
  setDate(new Date(Date.parse(state.date) + direction * 86400000).toISOString().slice(0, 10));
}
function mode(terrain) {
  state.terrain = terrain;
  $('street').setAttribute('aria-pressed', !terrain);
  $('terrain').setAttribute('aria-pressed', terrain);
  $('terrain-credit').hidden = !terrain;
  view.setTerrain(terrain);
  scout?.update();
}
function collapse(on) {
  $('planner').classList.toggle('collapsed', on);
  $('collapse').setAttribute('aria-label', on ? '展开面板' : '收起面板');
  scout.focus();
  view.update();
}
render();
view = mountMap(state, {
  target: select,
  resize: () => scout?.resize(),
  pick: (point, pixel) => scout?.pick(point, pixel.x, pixel.y),
  notify,
  placeCamera(point, gap, held, bypass, finish) {
    const snapped = moveCamera(state, point, gap, held, bypass);
    if (finish) picking(false);
    render();
    return snapped;
  },
});
scout = createScout(state, view, {
  notify,
  turnCamera,
  cancelPicking() {
    timeline.stop();
    picking(false);
  },
  place(point) {
    if (state.picking === 'target') select(point, false);
    else setStation(point, state.region, null, false);
  },
  mount: (point, mount) => setStation(point, state.region, mount, false),
  target: (point) => select(point, true, state.region),
  city: (point) => openCity(point, state.region),
  finder: () => $('preview3d').click(),
});
$('free-mode').onclick = () => {
  if (freeMode()) return;
  timeline.stop();
  picking(false);
  scout.hideSite();
  view.removePin();
  state.camera = { ...state.shot.camera };
  state.freeBearing = state.frame?.yaw ?? state.reference?.yaw ?? state.shot.bearing;
  if (state.reference) state.mount = null;
  state.frame = state.reference = null;
  render(true);
};
$('fixed-mode').onclick = () => {
  if (freeMode()) select(state.target);
};
$('pick-free').onclick = () => $('pick-camera').click();
$('free-coords').onclick = () => $('coords').click();
$('face-sky').onclick = () => turnCamera(state.shot.azimuth);
$('free-pan').oninput = (event) => turnCamera(event.target.valueAsNumber);
$('free-bearing').onchange = (event) => {
  turnCamera(event.target.valueAsNumber);
  showBearing();
};
$('free-bearing').onkeydown = (event) => {
  if (event.key === 'Enter') event.target.blur();
};
$('snap').onclick = () => {
  state.snap = !state.snap;
  if (!state.snap) state.camera = { ...state.shot.camera };
  render();
};
$('pick-camera').onclick = () => picking(state.picking === 'camera' ? false : 'camera');
$('align').onclick = () => {
  if (state.camera) {
    state.camera = null;
    state.snap = true;
    state.backward = true;
  } else state.camera = { ...state.shot.camera };
  render(true);
};
$('scale').onclick = () => {
  state.scale = Math.min(20004, 2 * Number($('distance').max));
  render();
};
$('preview3d').onclick = async () => {
  timeline.stop();
  picking(false);
  try {
    const { openFinder } = await import('./finder.js');
    await openFinder(state, (settings) => savePlan(settings), turnCamera);
  } catch (error) {
    console.error(error);
    notify('取景器加载失败，请刷新页面重试');
  }
};
placeSearch(state, select);
function targetFrom(p) {
  const { lat, lng, height, streetId, bridge, footbridge, kind } = p;
  return { name: p.name || '自定义目标', lat, lng, height, streetId, bridge, footbridge, kind };
}
function setStation(point, region, mount = null, fit = true) {
  const target = region !== state.region ? region.landmarks[0] : state.target;
  if (!freeMode() && measure(target, point).distance < 0.01) {
    notify('机位与目标至少相距 10 米');
    return false;
  }
  if (region !== state.region) {
    changeCity(region);
    state.target = targetFrom(region.landmarks[0]);
  }
  moveCamera(state, point, Infinity, false, true);
  state.frame = null;
  state.mount = mount ? { ...mount, ...state.camera } : null;
  picking(false);
  view.removePin();
  if (fit) {
    scout.hideSite();
    scout.toggle(false);
  }
  render(fit);
  return true;
}
function searchCamera(point, region) {
  const mount = point.bridge
    ? {
        kind: point.footbridge ? 'footbridge' : 'bridge',
        label: point.name + ' · 桥面 ' + point.height + ' m',
        eye: point.height + 1.6,
      }
    : null;
  return setStation(point, region, mount);
}
function locate(point, region) {
  scout?.close();
  if (region !== state.region) select(region.landmarks[0], false, region);
  if (matchMedia('(max-width:760px)').matches) collapse(true);
  view.locate(point, {
    设为目标: () => select(point, true, region),
    设为机位: () => searchCamera(point, region),
    '3D 架设': () => openCity(point, region),
  });
}
$('search-location').onclick = async () => {
  timeline.stop();
  picking(false);
  const { openLocationSearch } = await import('./location-search.js');
  openLocationSearch(state, {
    locate,
    setTarget: (point, region) => select(point, true, region),
    setCamera: searchCamera,
    openCity,
  });
};
async function openCity(point, region = state.region) {
  timeline.stop();
  picking(false);
  if (region !== state.region) select(region.landmarks[0], false, region);
  const { openCityMap } = await import('./city-map.js');
  openCityMap(state, point, {
    select: (p) => select(p, true, state.region),
    mount: (p, m) => setStation(p, state.region, m),
    finder: () => $('preview3d').click(),
  });
}
$('city3d').onclick = () => openCity(scout.getCenter());
$('date').onchange = (e) => setDate(e.target.value);
$('prev').onclick = () => moveDate(-1);
$('next').onclick = () => moveDate(1);
$('today').onclick = () => setDate(today());
$('distance').oninput = (e) => distance(e.target.valueAsNumber, false);
$('distance').onchange = () => scout.focus();
$('km').onchange = (e) => distance(e.target.valueAsNumber, true);
$('km').onkeydown = (e) => {
  if (e.key === 'Enter') e.target.blur();
};
$('km').onfocus = (e) => e.target.select();
$('sun-track').onchange = (e) => {
  state.trackCustomized = true;
  state.sunTrack = e.target.checked;
  render();
};
$('moon-track').onchange = (e) => {
  state.trackCustomized = true;
  state.moonTrack = e.target.checked;
  render();
};
$('restore-origin').onclick = () => {
  const ref = state.reference;
  if (ref)
    setStation(ref.camera, state.region, ref.eye ? { kind: 'ground', label: ref.title, eye: ref.eye } : null);
};
$('clear-origin').onclick = () => {
  const ref = state.reference;
  if (!ref) {
    state.mount = state.frame = null;
    render();
    return;
  }
  const previous = ref.previous;
  if (previous) {
    const { regionId, ...plan } = previous;
    changeCity(regions.find((r) => r.id === regionId) ?? state.region);
    Object.assign(state, plan);
  } else {
    state.camera = state.mount = state.frame = null;
  }
  state.reference = null;
  picking(false);
  render(true);
  notify('已移除作品机位和延长线');
};
$('photos').onclick = async () => {
  timeline.stop();
  picking(false);
  try {
    const { openPhotoLibrary } = await import('./photo-library.js');
    openPhotoLibrary(state, applyReference);
  } catch (error) {
    console.error(error);
    notify('作品库暂时无法载入，请重试');
  }
};
function applyReference(photo) {
  const region = regions.find((r) => r.id === photo.regionId);
  if (!region) return;
  // A photo can point at the current target. End any area search explicitly
  // before framing the new camera, even when the target won't change.
  scout.toggle(false, { keepView: true });
  scout.hideSite();
  $('planner').classList.remove('collapsed');
  $('collapse').setAttribute('aria-label', '收起面板');
  $('planner').scrollTop = 0;
  const previous = state.reference?.previous ?? {
    regionId: state.region.id,
    target: targetFrom(state.target),
    camera: state.camera,
    freeBearing: state.freeBearing,
    distance: state.distance,
    scale: state.scale,
    frame: state.frame,
    mount: state.mount,
    snap: state.snap,
    forward: state.forward,
    backward: state.backward,
  };
  changeCity(region);
  view.removePin();
  const { name, lat, lng } = photo.target;
  const camera = { lat: photo.camera.lat, lng: photo.camera.lng };
  const baseline = measure(camera, photo.target);
  Object.assign(state, {
    target: { name, lat, lng },
    freeBearing: null,
    camera,
    distance: Math.round(baseline.distance * 1000) / 1000,
    frame: null,
    mount: photo.eye ? { kind: 'ground', eye: photo.eye, label: photo.title, ...camera } : null,
    reference: {
      title: photo.title,
      id: photo.id,
      method: photo.method,
      lat,
      lng,
      camera,
      focal: photo.focal ?? photo.estimatedFocal,
      eye: photo.eye,
      yaw: photo.yaw,
      pitch: photo.pitch,
      calibrated: photo.calibrated,
      previous,
    },
    forward: true,
    backward: true,
  });
  render(true);
  notify('已载入作品机位 · 绿色虚线为拍摄方向延长线');
}
$('showSun').onchange = (e) => {
  state.forward = e.target.checked;
  render();
};
$('showBack').onchange = (e) => {
  state.backward = e.target.checked;
  render();
};
$('pick').onclick = () => picking(state.picking === 'target' ? false : 'target');
$('cancel-pick').onclick = () => picking(false);
$('street').onclick = () => mode(false);
$('terrain').onclick = () => mode(true);
$('zoomIn').onclick = () => scout.zoom(1);
$('zoomOut').onclick = () => scout.zoom(-1);
function cityMenu(show) {
  $('city-list').hidden = !show;
  $('region').setAttribute('aria-expanded', show);
  if (show) {
    $('city-list').replaceChildren();
    for (const region of regions) {
      const item = document.createElement('button');
      item.textContent = region.name + '市';
      item.dataset.city = region.id;
      if (state.region.id === region.id) item.className = 'selected';
      item.onclick = () => {
        cityMenu(false);
        if (region === state.region) return;
        if (freeMode())
          searchCamera(
            bridgeTargets[region.id].find((p) => p.footbridge),
            region,
          );
        else select(region.landmarks[0], true, region);
      };
      $('city-list').append(item);
    }
    const overview = document.createElement('button');
    overview.textContent = '浏览全城';
    overview.onclick = () => {
      cityMenu(false);
      scout.overview();
    };
    $('city-list').append(overview);
  }
}
$('region').onclick = () => cityMenu($('city-list').hidden);
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.city-select')) cityMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cityMenu(false);
});
function signature() {
  const { target, body, shot } = state;
  return [target.lat, target.lng, body, shot.camera.lat, shot.camera.lng, +shot.instant].join('/');
}
$('find-align').onclick = async () => {
  timeline.stop();
  picking(false);
  const { openAlignment } = await import('./align-dialog.js');
  openAlignment(state, (hit) => {
    const instant = hit.instant;
    state.camera = { ...state.shot.camera };
    state.event = 'manual';
    state.date = new Date(+instant + 8 * 3600000).toISOString().slice(0, 10);
    state.minutes = (instant - Date.parse(state.date + 'T00:00:00+08:00')) / 60000;
    render(true);
    if (hit.eye)
      state.frame = { signature: signature(), eye: hit.eye, yaw: hit.azimuth, pitch: hit.altitude };
    notify('已固定机位并应用候选时刻');
  });
};
$('focus').onclick = () => scout.focus();
$('collapse').onclick = () => collapse(!$('planner').classList.contains('collapsed'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.picking) picking(false);
});

function showDialog(title, body) {
  $('title').textContent = title;
  $('content').replaceChildren(body);
  if (!$('dialog').open) $('dialog').showModal();
}

$('close').onclick = () => $('dialog').close();
$('dialog').onclick = (e) => {
  if (e.target === $('dialog')) $('dialog').close();
};
$('coords').onclick = () => {
  timeline.stop();
  const form = document.createElement('form');
  form.className = 'coord-form';
  form.innerHTML =
    '<label for="camera-coords">WGS84 纬度、经度</label><input id="camera-coords" autocomplete="off" required><p role="status"></p><button class="primary" type="submit">固定到此机位</button>';
  const input = form.querySelector('input');
  const c = state.shot.camera;
  input.value = c.lat.toFixed(6) + ', ' + c.lng.toFixed(6);
  form.onsubmit = (e) => {
    e.preventDefault();
    const point = parsePoint(input.value);
    if (!point || !inRegion(point, state.region)) {
      form.querySelector('p').textContent = '请输入' + state.region.name + '底图内的 WGS84 坐标';
      return;
    }
    if (!freeMode() && measure(point, state.target).distance < 0.01) {
      form.querySelector('p').textContent = '机位与目标至少相距 10 米';
      return;
    }
    moveCamera(state, point, Infinity, false, true);
    picking(false);
    $('dialog').close();
    render(true);
  };
  showDialog('设置相机位置', form);
  input.focus();
  input.select();
};
$('copy').onclick = async () => {
  const c = state.shot.camera;
  const text = c.lat.toFixed(6) + ', ' + c.lng.toFixed(6);
  try {
    await navigator.clipboard.writeText(text);
    notify('已复制机位坐标 · WGS84');
  } catch {
    const input = document.createElement('input');
    input.readOnly = true;
    input.value = text;
    input.className = 'copy-fallback';
    showDialog('复制机位坐标 · WGS84', input);
    input.select();
  }
};

const defaults = {
  freeBearing: null,
  sunTrack: true,
  moonTrack: false,
  mount: null,
  reference: null,
  trackCustomized: true,
  body: 'sun',
  event: 'rise',
  minutes: 450,
  camera: null,
  snap: true,
  regionId: 'beijing',
  frame: null,
  terrain: false,
  forward: true,
  backward: true,
};
function getSaved() {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || '[]');
    return rows
      .map((item) => ({ ...defaults, ...item }))
      .filter(
        (s) =>
          s?.target &&
          inRegion(
            s.target,
            regions.find((r) => r.id === s.regionId),
          ) &&
          validDate(s.date) &&
          Number.isFinite(s.distance) &&
          s.distance >= 0.01,
      );
  } catch {
    return [];
  }
}
function count(rows) {
  $('count').textContent = rows.length;
  $('count').hidden = !rows.length;
}
function store(rows) {
  try {
    localStorage.setItem(key, JSON.stringify(rows));
    count(rows);
    return true;
  } catch {
    notify('当前浏览器无法保存，请复制机位坐标');
    return false;
  }
}
function savePlan(viewState) {
  const {
    target: { lat, lng, name },
    date,
    distance,
    region,
    body,
    snap,
    forward,
    backward,
  } = state;
  const rows = getSaved();
  const row = {
    target: targetFrom(state.target),
    date,
    distance,
    regionId: region.id,
    sunTrack: state.sunTrack,
    moonTrack: state.moonTrack,
    reference: state.reference,
    mount: state.mount,
    body,
    snap,
    forward,
    backward,
    terrain: !!state.terrain,
    event: viewState ? 'manual' : state.event,
    minutes: viewState?.minutes ?? (state.event === 'manual' ? state.minutes : 450),
    camera: viewState ? state.shot.camera : state.camera,
    freeBearing: freeMode() ? (viewState?.frame?.yaw ?? state.freeBearing) : null,
    frame: viewState?.frame ?? state.frame ?? null,
  };
  if (
    rows.some(
      (r) =>
        r.target.lat === lat &&
        r.target.lng === lng &&
        r.date === date &&
        r.distance === distance &&
        r.camera?.lat === row.camera?.lat &&
        r.camera?.lng === row.camera?.lng &&
        r.freeBearing === row.freeBearing &&
        r.sunTrack === row.sunTrack &&
        r.moonTrack === row.moonTrack &&
        r.reference?.id === row.reference?.id &&
        r.mount?.eye === row.mount?.eye &&
        r.event === row.event &&
        r.body === row.body &&
        r.minutes === row.minutes &&
        JSON.stringify(r.frame) === JSON.stringify(row.frame),
    )
  )
    return '此方案已在「我的机位」中';
  return store([row, ...rows]) ? '已保存到「我的机位」' : '存储空间不足，请先导出取景图';
}
$('save').onclick = () => notify(savePlan());
function openSaved() {
  const rows = getSaved(),
    body = document.createElement('div');
  body.className = 'saved-list';
  if (!rows.length) {
    const p = document.createElement('p');
    p.textContent = '暂无机位。选好建筑、日期和距离后，点击「保存机位」即可在这里查看。';
    body.append(p);
  }
  for (const [i, row] of rows.entries()) {
    const item = document.createElement('div');
    const restore = document.createElement('button');
    const name = document.createElement('strong');
    name.textContent = row.target.name;
    const detail = document.createElement('small');
    const shot = calcShot(row);
    const precise = row.event === 'manual' && !Number.isInteger(row.minutes);
    const time = precise ? new Date(+shot.instant + 28800000).toISOString().slice(11, 19) : shot.time;
    const place = regions.find((r) => r.id === row.regionId)?.name;
    const free = Number.isFinite(row.freeBearing);
    name.textContent = [place, free ? '自由取景' : row.target.name, bodyName(row.body)]
      .filter(Boolean)
      .join(' · ');
    detail.textContent = [
      row.date,
      time,
      free ? '朝向 ' + row.freeBearing.toFixed(1) + '°' : formatDistance(row.distance) + ' km',
      row.frame?.focal ? row.frame.focal + ' mm' : shot.azimuth.toFixed(1) + '°',
    ].join('　');
    restore.append(name, detail);
    restore.onclick = () => {
      scout.toggle(false, { keepView: true });
      scout.hideSite();
      changeCity(regions.find((r) => r.id === row.regionId) || regions[0]);
      const { regionId, ...saved } = row;
      Object.assign(state, saved, { frame: null, scale: 10 });
      picking(false);
      mode(row.terrain);
      render(true);
      if (row.frame) state.frame = { ...row.frame, signature: signature() };
      $('dialog').close();
      if (row.frame?.focal) $('preview3d').click();
    };
    const del = document.createElement('button');
    del.setAttribute('aria-label', '删除 ' + row.target.name);
    del.append(icon('Trash2'));
    del.onclick = () => {
      if (del.dataset.confirm) {
        if (store(rows.filter((_, n) => n !== i))) openSaved();
      } else {
        del.dataset.confirm = '1';
        del.textContent = '确认删除';
        del.className = 'confirm';
      }
    };
    item.append(restore, del);
    body.append(item);
  }
  showDialog('我的机位', body);
}
$('saved').onclick = () => {
  timeline.stop();
  openSaved();
};
count(getSaved());
window.addEventListener('storage', () => count(getSaved()));

// Reproducible framing examples. Heights describe simulated camera positions.
const examples = {
  cctv: { date: '2026-12-27', eye: 60, focal: 105 },
  sun: {
    date: '2027-01-23',
    minutes: 8 * 60 + 11 + 46 / 60,
    eye: 108,
    yaw: 121.93,
    pitch: 5.95,
    focal: 400,
  },
  moon: {
    date: '2027-04-21',
    minutes: 20 * 60 + 22 + 26 / 60,
    eye: 115,
    yaw: 121.96,
    pitch: 5.99,
    focal: 600,
  },
  milkyway: { date: '2026-06-17', minutes: 23 * 60 + 15, eye: 60, yaw: 165.4, pitch: 13, focal: 24 },
  m31: { date: '2026-10-16', minutes: 23 * 60 + 20, eye: 60, yaw: 344.5, pitch: 88.4, focal: 200 },
};
function loadExample(body) {
  if (!Object.hasOwn(examples, body)) return;
  const { date, minutes, ...frame } = examples[body];
  const roof = body === 'sun' || body === 'moon';
  const cctv = body === 'cctv';
  timeline.stop();
  if ($('dialog').open) $('dialog').close();
  changeCity(regions[0]);
  Object.assign(state, {
    freeBearing: null,
    date,
    minutes: minutes ?? 450,
    event: cctv ? 'rise' : 'manual',
    body: cctv ? 'sun' : body,
    frame: null,
    reference: null,
    mount: null,
    sunTrack: cctv || body === 'sun',
    moonTrack: body === 'moon',
    trackCustomized: false,
    scale: 10,
    target: cctv ? landmarks.find((item) => item.name === '央视总部大楼') : landmarks[0],
    camera: roof ? { lat: 39.930221, lng: 116.421223 } : null,
    distance: cctv ? 11.147 : roof ? 3.93 : 3.5,
    snap: true,
    forward: true,
    backward: true,
  });
  picking(false);
  render(true);
  state.frame = { ...frame, crop: 1, grid: false, signature: signature() };
  $('preview3d').click();
}
$('help').onclick = () => {
  timeline.stop();
  showDialog('使用指南', $('guide').content.cloneNode(true));
  for (const button of $('content').querySelectorAll('[data-demo]'))
    button.onclick = () => loadExample(button.dataset.demo);
};
function exampleLink() {
  const parameters = new URLSearchParams(location.hash.slice(1));
  const panel = parameters.get('view');
  if (['photos', 'city3d', 'search-location', 'footbridge', 'scout', 'relief', 'free'].includes(panel)) {
    history.replaceState(null, '', location.pathname + location.search);
    const show = () => {
      if (panel === 'free') {
        scout.toggle(false, { keepView: true });
        $('free-mode').click();
      } else if (panel === 'scout') {
        if (freeMode()) $('fixed-mode').click();
        scout.toggle(true);
      } else if (panel === 'relief') {
        if (matchMedia('(max-width:760px)').matches) collapse(true);
        mode(true);
        scout.plane.start()?.setView({ zoom: 15.6, pitch: 53, bearing: 333, center: state.target });
      } else if (panel === 'footbridge') {
        const site = bridgeTargets.shanghai.find((p) => p.name === '陆家嘴环形天桥');
        openCity(
          site,
          regions.find((r) => r.id === 'shanghai'),
        );
      } else $(panel).click();
    };
    const modal = document.querySelector('dialog[open]');
    if (modal) {
      modal.addEventListener('close', show, { once: true });
      modal.close();
    } else show();
    return;
  }
  const demo = parameters.get('demo');
  if (demo === 'palace') {
    history.replaceState(null, '', location.pathname + location.search);
    timeline.stop();
    picking(false);
    document.querySelector('dialog[open]')?.close();
    import('./reference-photos.js').then(({ referencePhotos }) => {
      const work = referencePhotos.find((photo) => photo.id === 'palace-cbd');
      applyReference({ ...work, ...work.calibration, calibrated: true });
      $('preview3d').click();
    });
    return;
  }
  if (!Object.hasOwn(examples, demo)) return;
  history.replaceState(null, '', location.pathname + location.search);
  if ($('finder').open) {
    $('finder').addEventListener('close', () => loadExample(demo), { once: true });
    $('finder').close();
  } else loadExample(demo);
}
window.addEventListener('hashchange', exampleLink);
exampleLink();
