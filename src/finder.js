import { loadScene } from './scene.js';
import { rasterize } from './raster.js';
import { composite, footprints, loadSky } from './sky.js';
import { fieldOfView, focalPixels, RAD, apparentAltitude } from './optics.js';
import { wrap, atMinute, skyAt, bodyName } from './planning.js';
import { dailyTrack, isDeep } from './timeline.js';
import { icon } from './icons.js';
import { solarPosition } from './solar.js';
import { measure } from './geo.js';

const $ = (key) => document.getElementById('vf-' + key);
const dialog = document.getElementById('finder');
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const sources = {
  model: '地标模型估高',
  height: 'OSM 标注',
  reference: '建筑资料',
  levels: '楼层估高',
  cnbh: '遥感估高',
  cmab: 'CMAB 楼高估计',
  inferred: 'CNBH 栅格推断',
  estimate: '用途估高',
  layer: '道路层级估高',
};
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const timeString = (timestamp) => new Date(+timestamp + 8 * 3600000).toISOString().slice(11, 19);
const settings = { focal: 105, crop: 1, eye: 60, minutes: 21, pitch: 0, yaw: 0 };
let version = 0,
  scene,
  plan,
  pending,
  refine,
  frame,
  frameKey,
  drag;
let manualEye;
const lastLens = { focal: 105, crop: 1 };
const minFocal = 12;
const maxFocal = 1200;
const zoomRatio = maxFocal / minFocal;
const timeline = dialog.querySelector('.vf-timeline');
const grid = dialog.querySelector('.vf-grid');
const tabs = dialog.querySelectorAll('.vf-tabs button');

function selectPanel(tab) {
  for (const button of tabs) {
    const active = button === tab;
    button.setAttribute('aria-pressed', active);
    document.getElementById(button.getAttribute('aria-controls')).classList.toggle('vf-active', active);
  }
  dialog.querySelector('.vf-controls').scrollTop = 0;
}
for (const tab of tabs) tab.onclick = () => selectPanel(tab);

function drawTimeTrack() {
  const track = $('track');
  const { width, height } = track.getBoundingClientRect();
  if (!width || !height || !dialog.open) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  track.width = Math.round(width * ratio);
  track.height = Math.round(height * ratio);
  const pen = track.getContext('2d');
  pen.scale(ratio, ratio);
  const samples = dailyTrack(settings.body, plan.date, settings.camera);
  const daylight = pen.createLinearGradient(0, 0, width, 0);
  const path = new Path2D();
  const horizon = height / 2;
  for (const { minute, altitude, daylight: sun } of samples) {
    const x = minute / 1440;
    const color = sun < -18 ? '#182338' : sun < -6 ? '#303652' : sun < 0 ? '#754f44' : '#504137';
    daylight.addColorStop(x, color);
    path.lineTo(x * width, horizon - (altitude * height) / 200);
  }
  pen.fillStyle = daylight;
  pen.fillRect(0, 0, width, height);
  pen.fillStyle = '#ffffff38';
  pen.fillRect(0, horizon, width, 1);
  for (let hour = 1; hour < 24; hour++) {
    const major = hour % 4 === 0;
    pen.fillStyle = major ? '#ffffff25' : '#ffffff42';
    pen.fillRect(Math.round((width * hour) / 24), major ? 0 : height - 4, 1, major ? height : 4);
  }
  const color = settings.body === 'sun' ? '#ffb675' : settings.body === 'moon' ? '#bfceff' : '#ccb9ff';
  timeline.style.setProperty('--track-color', color);
  pen.save();
  pen.beginPath();
  pen.rect(0, 0, width, horizon);
  pen.clip();
  const fill = new Path2D(path);
  fill.lineTo(width, horizon);
  fill.lineTo(0, horizon);
  pen.fillStyle = color + '26';
  pen.fill(fill);
  pen.lineWidth = 1.8;
  pen.strokeStyle = color;
  pen.stroke(path);
  pen.restore();
  pen.beginPath();
  pen.rect(0, horizon, width, horizon);
  pen.clip();
  pen.strokeStyle = color + 'a8';
  pen.lineWidth = 1.5;
  pen.setLineDash([4, 4]);
  pen.stroke(path);
}
new ResizeObserver(drawTimeTrack).observe($('track'));

function presets(id, choices, onChange) {
  for (const choice of choices) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = id === 'lenses' ? choice : choice + ' m';
    button.dataset.value = choice;
    button.onclick = () => onChange(choice);
    $(id).append(button);
  }
}
function indicate(id, value) {
  for (const button of $(id).children)
    button.setAttribute('aria-pressed', Number(button.dataset.value) === value);
}
function solar() {
  const { camera, instant } = plan.shot;
  const at = settings.minutes === plan.minute ? instant : atMinute(plan.date, settings.minutes);
  return { ...solarPosition(at, camera.lat, camera.lng), at };
}

function updateReadouts() {
  const { focal, crop, eye, minutes, pitch, yaw } = settings;
  const fov = fieldOfView(focal, crop);
  $('mm').value = focal;
  $('eye').value = eye;
  $('zoom').value = (1000 * Math.log(focal / minFocal)) / Math.log(zoomRatio);
  $('offset').value = Math.floor(minutes);
  $('yaw').value = wrap(yaw).toFixed(1);
  $('pitch').value = pitch.toFixed(1);
  if (yaw !== 0 || $('pan').valueAsNumber !== 360) $('pan').value = wrap(yaw);
  $('tilt').value = pitch;
  for (const node of [$('zoom'), $('pan'), $('tilt')]) {
    node.style.setProperty(
      '--fill',
      ((node.valueAsNumber - +node.min) / (+node.max - +node.min)) * 100 + '%',
    );
  }
  $('zoom').setAttribute('aria-valuetext', focal + ' mm');
  $('pan').setAttribute('aria-valuetext', wrap(yaw).toFixed(1) + '°');
  $('tilt').setAttribute('aria-valuetext', pitch.toFixed(1) + '°');
  for (const button of dialog.querySelectorAll('[data-crop]'))
    button.setAttribute('aria-pressed', +button.dataset.crop === crop);
  indicate('lenses', focal);
  indicate('heights', eye);
  $('equivalent').textContent =
    '全幅等效焦距 ' +
    Number((focal * crop).toFixed(2)) +
    ' mm\n' +
    '水平视角 ' +
    fov.x.toFixed(1) +
    '°　垂直视角 ' +
    fov.y.toFixed(1) +
    '°';
  $('earlier').disabled = minutes < 1;
  $('later').disabled = minutes >= 1439;
  const instant = minutes === plan.minute ? plan.shot.instant : atMinute(plan.date, minutes);
  const time = timeString(instant);
  $('time').value = time;
  $('offset').setAttribute('aria-valuetext', time + ' 北京时间');
  $('rise').disabled = minutes === plan.minute;
  $('rise').title = '回到计划时刻 ' + timeString(plan.shot.instant);
  timeline.style.setProperty('--vf-at', (minutes / 1440) * 100 + '%');
  if (scene && plan.target) {
    const span = (scene.range * 36) / (focal * crop);
    const fullHeight = scene.subject?.height;
    const size = span < 100 ? (n) => n.toFixed(1) : (n) => Math.round(n);
    const ratio = fullHeight ? '目标完整高度约占画高 ' + ((150 * fullHeight) / span).toFixed(1) + '%。' : '';
    $('size-check').textContent =
      '镜头水平、目标居中时，目标距离处的取景范围约为 ' +
      size(span) +
      ' × ' +
      size((span * 2) / 3) +
      ' 米。' +
      ratio +
      '实际画面还受俯仰和前景遮挡影响。';
  }
  if (scene) {
    const mount = plan.mount?.eye === eye ? plan.mount.label : '';
    $('ground').textContent =
      (mount ? mount + ' · ' : '') + '机位地面海拔约 ' + Math.round(scene.ground) + ' m';
  }
}

function paint(quick) {
  if (!scene || !dialog.open) return;
  const width = Math.round(clamp(canvas.clientWidth * (quick ? 0.82 : 1.9), 540, quick ? 810 : 1800) / 3) * 3;
  const height = (width * 2) / 3;
  const key = [
    width,
    settings.focal,
    settings.crop,
    settings.eye,
    settings.pitch,
    settings.yaw,
    settings.trees,
  ].join(':');
  if (!frame || frameKey !== key) {
    frame = rasterize(scene, settings, width, height);
    frameKey = key;
    canvas.width = width;
    canvas.height = height;
  }
  const sun = solar();
  const { visible, open, altitude, footprint } = composite(ctx, frame, sun, { ...settings, quick });
  if (footprints[settings.body]) {
    $('extent').textContent = footprint
      ? '长轴约为画宽的 ' + (footprint.widthRatio * 100).toFixed(1) + '%' +
        (footprint.clipped ? ' · 轮廓超出画面' : '')
      : '星系在画外';
  }
  const body = skyAt(settings.body, sun.at, settings.camera);
  $('position').textContent =
    bodyName(settings.body) + ' · 方位 ' + body.azimuth.toFixed(1) + '° · 高度 ' + altitude.toFixed(1) + '°';
  timeline.style.setProperty('--vf-alt', 50 - body.altitude / 2 + '%');
  const warning = scene.insideHeight > settings.eye;
  const noun = settings.body === 'sun' ? '日面' : settings.body === 'moon' ? '月面' : '目标';
  $('visibility').textContent =
    altitude < -0.3
      ? '地平线下'
      : !visible
        ? noun + '在画外'
        : open < 0.01
          ? noun + '被挡'
          : open < 0.99
            ? '部分可见'
            : settings.body !== 'sun' && settings.body !== 'moon' && sun.altitude > -12
              ? '天光较亮'
              : noun + '可见';
  $('visibility').classList.toggle('vf-warn', open < 0.99);
  $('notice').hidden = !warning;
  if (warning)
    $('notice').textContent = '机位位于楼体内，建议离地高于 ' + Math.ceil(scene.insideHeight) + ' m';
  else if (settings.body !== 'sun' && altitude < -0.3) {
    $('notice').hidden = false;
    $('notice').textContent = bodyName(settings.body) + '在地平线下，可调整拍摄时间';
  }
}

function redraw(quick = false) {
  if (!dialog.open) return;
  settings.yaw = wrap(settings.yaw);
  settings.pitch = clamp(settings.pitch, -85, 89);
  updateReadouts();
  cancelAnimationFrame(pending);
  clearTimeout(refine);
  pending = requestAnimationFrame(() => paint(quick));
  if (quick) refine = setTimeout(() => paint(false), 125);
}
function setFocal(n, quick = false) {
  if (Number.isFinite(n)) {
    settings.focal = clamp(Math.round(n * 10) / 10, minFocal, maxFocal);
    lastLens.focal = settings.focal;
    lastLens.crop = settings.crop;
  }
  redraw(quick);
}
function setEye(n) {
  if (Number.isFinite(n)) {
    settings.eye = clamp(Math.round(n * 10) / 10, 0.1, +$('eye').max);
    manualEye = settings.eye;
  }
  redraw();
}
function setMinutes(value, quick = false) {
  if (Number.isFinite(value)) settings.minutes = clamp(value, 0, 1440 - 1 / 60000);
  redraw(quick);
}
function centerSubject() {
  if (!scene) return;
  settings.yaw = plan.shot.bearing;
  if (!plan.target) {
    settings.pitch = 0;
    redraw();
    return;
  }
  const { base, range, subject } = scene;
  const bottom = Math.atan2(base - settings.eye, range);
  const top = Math.atan2(base - settings.eye + (subject?.height ?? 0), range);
  settings.pitch = (subject?.bridge ? top : (bottom + top) / 2) / RAD;
  redraw();
}
function aimSun() {
  const body = skyAt(settings.body, solar().at, settings.camera);
  settings.yaw = body.azimuth;
  settings.pitch = apparentAltitude(body.altitude);
  redraw();
}

presets('lenses', [12, 16, 24, 35, 50, 85, 105, 135, 200, 300, 400, 600], setFocal);
presets('heights', [1.6, 30, 60, 120], setEye);
$('mm').onchange = (e) => setFocal(e.target.valueAsNumber);
$('eye').onchange = (e) => setEye(e.target.valueAsNumber);
for (const key of ['yaw', 'pitch']) {
  $(key).onchange = (e) => {
    const n = e.target.valueAsNumber;
    if (Number.isFinite(n)) settings[key] = n;
    redraw();
  };
}
$('pan').oninput = (e) => {
  settings.yaw = e.target.valueAsNumber;
  redraw(true);
};
$('tilt').oninput = (e) => {
  settings.pitch = e.target.valueAsNumber;
  redraw(true);
};
$('level').onclick = () => {
  settings.pitch = 0;
  redraw();
};
$('time').onchange = (e) => {
  setMinutes(e.target.valueAsNumber / 60000);
};
for (const node of [$('mm'), $('eye'), $('yaw'), $('pitch')]) {
  node.onkeydown = (e) => {
    if (e.key === 'Enter') node.blur();
  };
  node.onfocus = () => node.select();
}
$('zoom').oninput = (e) => {
  const zoom = e.target.valueAsNumber / 1000;
  setFocal(Math.round(minFocal * zoomRatio ** zoom), true);
};
$('offset').oninput = (e) => setMinutes(e.target.valueAsNumber, true);
$('rise').onclick = () => setMinutes(plan.minute);
$('earlier').onclick = () => setMinutes(settings.minutes - 1);
$('later').onclick = () => setMinutes(settings.minutes + 1);
$('center').onclick = centerSubject;
$('sun').onclick = aimSun;
$('trees').onclick = () => {
  settings.trees = !settings.trees;
  $('trees').setAttribute('aria-pressed', settings.trees);
  redraw();
};
$('thirds').onclick = () => {
  grid.hidden = !grid.hidden;
  $('thirds').setAttribute('aria-pressed', !grid.hidden);
};
$('outline').onchange = () => {
  settings.outline = $('outline').checked;
  redraw();
};
for (const button of dialog.querySelectorAll('[data-crop]')) {
  button.onclick = () => {
    settings.crop = +button.dataset.crop;
    lastLens.crop = settings.crop;
    lastLens.focal = settings.focal;
    redraw();
  };
}
canvas.onwheel = (e) => {
  e.preventDefault();
  setFocal(settings.focal * Math.exp(-clamp(e.deltaY, -160, 160) * 0.0019), true);
};
canvas.onpointerdown = (e) => {
  if (!scene || !e.isPrimary) return;
  canvas.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, yaw: settings.yaw, pitch: settings.pitch };
};
canvas.onpointermove = (e) => {
  if (!drag || !e.isPrimary) return;
  const f = focalPixels(canvas.getBoundingClientRect().width, settings.focal, settings.crop);
  settings.yaw = drag.yaw - Math.atan((e.clientX - drag.x) / f) / RAD / Math.cos(drag.pitch * RAD);
  settings.pitch = drag.pitch + Math.atan((e.clientY - drag.y) / f) / RAD;
  redraw(true);
};
canvas.onlostpointercapture = () => {
  drag = null;
  redraw();
};
canvas.onkeydown = (e) => {
  const step = fieldOfView(settings.focal, settings.crop).y / 50;
  if (e.key === 'ArrowUp') settings.pitch += step;
  else if (e.key === 'ArrowDown') settings.pitch -= step;
  else if (e.key === 'ArrowLeft') settings.yaw -= step;
  else if (e.key === 'ArrowRight') settings.yaw += step;
  else return;
  e.preventDefault();
  redraw(true);
};

$('close').onclick = () => dialog.close();
dialog.onclick = (e) => {
  if (e.target === dialog) dialog.close();
};
function resetView() {
  version++;
  cancelAnimationFrame(pending);
  clearTimeout(refine);
  scene = null;
  frame = null;
  drag = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}
dialog.onclose = () => {
  // A queued close event may arrive after a different plan has opened.
  if (dialog.open) return;
  const changed = scene && settings.yaw !== plan.initialYaw;
  const onDirection = plan?.onDirection;
  resetView();
  if (changed) onDirection?.(settings.yaw);
};
new ResizeObserver(() => {
  if (scene && dialog.open) redraw();
}).observe(canvas);

let feedbackTimer;
function feedback(message) {
  $('feedback').textContent = message;
  $('feedback').hidden = false;
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => ($('feedback').hidden = true), 2200);
}
export async function openFinder(state, save, onDirection) {
  if (dialog.open) return;
  if (scene) resetView();
  const token = ++version;
  $('feedback').hidden = true;
  $('bookmark').disabled = $('download').disabled = true;
  $('bookmark').onclick = () => {
    if (!scene) return;
    const { focal, crop, yaw, pitch, eye, trees, outline } = settings;
    const minutes = (+solar().at - Date.parse(plan.date + 'T00:00:00+08:00')) / 60000;
    feedback(
      save({
        minutes,
        frame: { focal, crop, yaw, pitch, eye, trees, grid: !grid.hidden, outline },
      }),
    );
  };
  $('download').onclick = () => exportPicture(token);
  const saved = state.frame || {};
  const free = Number.isFinite(state.freeBearing);
  // Use the same two-metre tolerance as the map's "回原位" action.
  const reference =
    !free && state.reference?.camera && measure(state.shot.camera, state.reference.camera).distance < 0.002
      ? state.reference
      : null;
  const deep = isDeep(state.body);
  const defaultLens = state.body === 'milkyway' ? 24 : deep ? 85 : lastLens.focal;
  const focal = clamp(saved.focal ?? reference?.focal ?? defaultLens, minFocal, maxFocal);
  const eye = saved.eye ?? reference?.eye ?? state.mount?.eye ?? (reference ? 1.6 : manualEye);
  plan = {
    target: free ? null : state.target,
    title: free ? '自由取景' : state.target.name,
    freeBearing: state.freeBearing,
    onDirection: free ? onDirection : null,
    shot: state.shot,
    date: state.date,
    distance: state.distance,
    region: state.region,
    mount: state.mount,
    minute: (state.shot.instant - atMinute(state.date, 0)) / 60000,
  };
  $('mm').min = minFocal;
  $('mm').max = maxFocal;
  Object.assign(settings, {
    camera: state.shot.camera,
    body: state.body,
    minutes: plan.minute,
    focal,
    crop: saved.crop ?? (state.frame || reference?.focal || deep ? 1 : lastLens.crop),
    eye: eye ?? 1.6,
    yaw: state.shot.bearing,
    pitch: 0,
  });
  grid.hidden = !saved.grid;
  const axes = footprints[state.body];
  $('galaxy').hidden = !axes;
  settings.outline = axes ? saved.outline ?? true : undefined;
  if (axes) {
    $('angular-size').textContent = state.body.toUpperCase() + ' · ' + axes[0] + '′ × ' + axes[1] + '′';
    $('outline').checked = settings.outline;
    $('extent').textContent = '';
  }
  settings.trees = saved.trees ?? true;
  $('trees').setAttribute('aria-pressed', settings.trees);
  $('tree-info').textContent = '';
  $('thirds').setAttribute('aria-pressed', !grid.hidden);
  selectPanel(tabs[0]);
  const name = bodyName(state.body);
  const aimLabel = '对准' + (state.body === 'sun' || state.body === 'moon' ? name : '天体');
  $('sun').querySelector('span').textContent = aimLabel;
  $('sun')
    .querySelector('svg')
    .replaceWith(icon(deep ? 'Telescope' : state.body === 'moon' ? 'MoonStar' : 'Sun'));
  $('sun').title = aimLabel;
  $('sun').setAttribute('aria-label', aimLabel);
  $('info').querySelector('a[href$="/terrain/credits.txt"]').href =
    state.region.base + '/terrain/credits.txt';
  $('info').querySelector('a[href$="/buildings/credits.txt"]').href =
    state.region.base + '/buildings/credits.txt';
  $('info').querySelector('a[href$="/streets/credits.txt"]').href =
    state.region.base + '/streets/credits.txt';
  const { target, shot, date, distance } = plan;
  const centerLabel = free ? '回到朝向' : target.bridge ? '对准桥面' : '对准建筑';
  $('center').querySelector('span').textContent = centerLabel;
  $('center').title = centerLabel;
  $('center').setAttribute('aria-label', centerLabel);
  const place = document.createElement('span');
  const observation = document.createElement('span');
  place.textContent = free ? plan.title : plan.title + ' · ' + distance + ' km';
  observation.textContent = date + ' · ' + name;
  $('name').replaceChildren(place, observation);
  $('name').title = place.textContent + ' · ' + observation.textContent;
  $('model').textContent = '';
  $('size-check').textContent = '';
  $('size-check').hidden = free;
  $('position').textContent = '';
  $('ground').textContent = '';
  $('coverage').textContent = '';
  for (const [key, folder] of Object.entries({
    cmab: 'cmab',
    structure: 'structures',
    inferred: 'inferred-buildings',
    vegetation: 'vegetation',
  }))
    $(key + '-credit').href = state.region.base + '/' + folder + '/credits.txt';
  $('visibility').textContent = '';
  $('state').textContent = '正在载入楼宇和地形…';
  $('state').hidden = false;
  $('notice').hidden = true;
  $('info').open = false;
  dialog.showModal();
  drawTimeTrack();
  dialog.scrollTop = 0;
  dialog.querySelector('.vf-controls').scrollTop = 0;
  updateReadouts();
  try {
    const [loaded] = await Promise.all([loadScene(plan), loadSky()]);
    if (token !== version || !dialog.open) return;
    scene = loaded;
    const { subject, buildings, estimated } = scene;
    const measured = scene.trees.filter((t) => t.heightSource === 'osm').length;
    const canopy = scene.trees.filter((t) => t.heightSource === 'canopy').length;
    $('tree-info').textContent =
      '已载入 ' +
      scene.trees.length.toLocaleString('zh-CN') +
      ' 个树木与树冠采样点，其中 ' +
      measured +
      ' 个采用 OSM 标高，' +
      canopy.toLocaleString('zh-CN') +
      ' 个采用 ETH 遥感树高，其余按树型估高。林地及 ESA 树冠覆盖按区域采样，实际树位、冠幅与枝叶疏密可能有差异。';
    settings.eye = clamp(eye ?? ((subject?.height ?? 0) > 150 ? 60 : 1.6), 0.1, +$('eye').max);
    $('bookmark').disabled = $('download').disabled = false;
    const heightSource =
      subject?.bridge && subject.source === 'estimate' ? '桥面估高' : sources[subject?.source];
    const model = free
      ? '机位 WGS84 · ' + shot.camera.lat.toFixed(6) + '° N, ' + shot.camera.lng.toFixed(6) + '° E'
      : subject
        ? (subject.bridge ? '桥面离地 ' : '目标高度 ') +
          Number(subject.height.toFixed(1)) +
          ' m · ' +
          heightSource
        : '目标点缺少高度数据，已对准地面位置';
    $('model').textContent = (reference?.calibrated ? '原图构图估算 · ' : '') + model;
    $('coverage').textContent =
      '机位周围载入 ' +
      buildings.length.toLocaleString('zh-CN') +
      ' 个楼体，其中 ' +
      estimated.toLocaleString('zh-CN') +
      ' 个使用估算高度。桥面高度优先采用标注，其余根据道路层级估计。桥墩、栏杆和车道线为示意。';
    if (free) {
      settings.yaw = shot.bearing;
      settings.pitch = 0;
    } else if (deep && !reference && shot.altitude >= 0) {
      settings.yaw = shot.azimuth;
      settings.pitch = apparentAltitude(shot.altitude);
    } else if (deep && !reference) {
      settings.pitch = 12;
    } else {
      centerSubject();
    }
    settings.yaw = wrap(saved.yaw ?? reference?.yaw ?? settings.yaw);
    settings.pitch = clamp(saved.pitch ?? reference?.pitch ?? settings.pitch, -85, 89);
    plan.initialYaw = settings.yaw;
    cancelAnimationFrame(pending);
    updateReadouts();
    paint(false);
    $('state').hidden = true;
  } catch (error) {
    if (token !== version) return;
    scene = null;
    console.error(error);
    $('state').textContent = '无法生成取景画面。' + error.message + ' 请关闭后重试。';
  }
}

function exportPicture(token) {
  if (!scene) return;
  const { title, shot, date, region } = plan;
  const { eye, focal, crop, body, yaw, pitch } = settings;
  const image = document.createElement('canvas');
  const w = 1800,
    h = 1200;
  image.width = w;
  image.height = h + 170;
  const draw = image.getContext('2d');
  const exactTime = solar();
  const renderFrame = rasterize(scene, settings, w, h);
  const sceneImage = document.createElement('canvas');
  sceneImage.width = w;
  sceneImage.height = h;
  composite(sceneImage.getContext('2d'), renderFrame, exactTime, settings);
  draw.drawImage(sceneImage, 0, 0);
  draw.fillStyle = '#181b21';
  draw.fillRect(0, h, w, 170);
  draw.fillStyle = '#fff6ed';
  draw.font = '600 33px "PingFang SC", sans-serif';
  const time = new Date(+exactTime.at + 28800000).toISOString().slice(11, 19);
  draw.fillText(
    region.name + ' · ' + title + '    /    ' + bodyName(body) + '    ' + date + '  ' + time + '  UTC+8',
    38,
    h + 51,
    w - 350,
  );
  draw.textAlign = 'right';
  draw.fillStyle = '#ffab69';
  draw.fillText('悬日地图 · 模拟取景', w - 38, h + 51);
  draw.textAlign = 'left';
  draw.fillStyle = '#d6deea';
  draw.font = '25px "PingFang SC", sans-serif';
  draw.fillText(
    [
      '实际 ' + focal + ' mm',
      crop === 1 ? '全画幅' : 'APS-C ×1.5 · 等效 ' + Number((focal * crop).toFixed(2)) + ' mm',
      '朝向 ' + yaw.toFixed(2) + '°',
      '仰角 ' + pitch.toFixed(2) + '°',
      '相机离地 ' + eye + ' m',
      'WGS84  ' + shot.camera.lat.toFixed(6) + '° N, ' + shot.camera.lng.toFixed(6) + '° E',
    ].join('     ·     '),
    38,
    h + 100,
    w - 76,
  );
  draw.font = '18px Arial, sans-serif';
  draw.fillStyle = '#a2acbf';
  draw.fillText(
    '© OpenStreetMap contributors · CMAB / Zhang et al. · CNBH / W. Wu · ESA WorldCover · ETH / Lang et al. · Mapzen / USGS · HYG / David Nash (CC BY-SA 4.0) · NASA SVS / Ernie Wright · LRO / ASU',
    38,
    h + 143,
    w - 76,
  );
  image.toBlob((blob) => {
    if (!blob || token !== version) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download =
      title + '-' + bodyName(body) + '-' + date + '-' + time.replaceAll(':', '') + '-' + focal + 'mm.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    feedback('已导出带机位与镜头参数的取景图');
  }, 'image/png');
}
