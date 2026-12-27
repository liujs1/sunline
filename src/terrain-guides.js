import L from 'leaflet';
import { measure, sightLine } from './geo.js';
import { icon } from './icons.js';
import { drawTrack, trackRadius } from './path-overlay.js';
import { bodyName } from './planning.js';
import { eventLabels } from './timeline.js';

const orange = '#ef771b';
const blue = '#2774dc';
const move = ({ x, y }) => `translate(${x} ${y})`;
const position = ({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`;

function line(name, color, width, dash = 'none') {
  return `<g class="tg-${name}" fill="none" stroke-linecap="round" stroke-linejoin="round"
      stroke-dasharray="${dash}">
    <path stroke="white" stroke-opacity=".9" stroke-width="${width + 2.5}"/>
    <path stroke="${color}" stroke-width="${width}"/>
  </g>`;
}

function setLine(group, path) {
  group.setAttribute('display', path ? 'inline' : 'none');
  for (const stroke of group.children) stroke.setAttribute('d', path);
}

// Omit distant segments at street zoom. Only the visible part needs SVG
// coordinates, even when the target and the camera are both off-screen.
function projectRay(renderer, points, width, height, radius) {
  const viewport = L.bounds([0, 0], [width, height]);
  const inset = L.bounds([18, 18], [width - 18, height - 18]);
  let previous = renderer.screenPoint(points[0], points[0].eye),
    badge,
    path = '',
    drawing = false;
  for (let i = 1; i < points.length; i++) {
    const next = renderer.screenPoint(points[i], points[i].eye);
    const segment = L.LineUtil.clipSegment(previous, next, viewport);
    if (segment) {
      if (!drawing) path += 'M' + position(segment[0]);
      path += 'L' + position(segment[1]);
    }
    const visible = segment && radius > 0 && L.LineUtil.clipSegment(previous, next, inset);
    if (visible) {
      const [a, b] = visible;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      const t = length > radius ? radius / length : 1;
      badge = { x: a.x + dx * t, y: a.y + dy * t };
      radius -= length;
    }
    drawing = segment && segment[1] === next;
    previous = next;
  }
  return { path, badge };
}

export function createTerrainGuides(container, dragCamera) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'display:block;width:100%;height:100%;overflow:hidden;pointer-events:none';
  svg.innerHTML = `
    ${line('photo', '#007b65', 3.5, '10 6')}
    ${line('aim', '#1955af', 1.8)}
    ${line('backward', blue, 3.5, '10 9')}
    ${line('forward', orange, 3.5)}
    <g class="tg-tracks" font-size="11" font-weight="600" stroke="white" stroke-width="3" paint-order="stroke"></g>
    <g class="tg-camera" color="white">
      <title>拖动调整相机位置</title>
      <circle class="tg-camera-grip" r="22" fill="transparent"/>
      <circle r="13" fill="${blue}" stroke="white" stroke-width="2.5"/>
      <g transform="translate(-8 -8) scale(.667)">${icon('Camera').outerHTML}</g>
    </g>
    <g class="tg-body" color="white">
      <circle r="14" fill="${orange}" stroke="white" stroke-width="2.5"/>
      <g transform="translate(-9 -9) scale(.75)"></g>
      <text text-anchor="middle" fill="#9d4709" font-size="12" font-weight="650"
        stroke="white" stroke-width="4" stroke-linejoin="round" paint-order="stroke"></text>
    </g>`;
  const find = (name) => svg.querySelector('.tg-' + name);
  const tracks = find('tracks'),
    camera = find('camera'),
    body = find('body');
  const forward = find('forward'),
    backward = find('backward'),
    photo = find('photo'),
    aim = find('aim');
  const label = body.querySelector('text');
  let trackKey, rayKey, symbol, front, back, extension;
  let handle, drag;

  function release() {
    const id = drag?.id;
    drag = null;
    if (id != null && camera.hasPointerCapture(id)) camera.releasePointerCapture(id);
    camera.classList.remove('dragging', 'magnetic');
  }
  camera.onpointerdown = (event) => {
    if (!handle || drag || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    camera.setPointerCapture(event.pointerId);
    drag = { ...handle, id: event.pointerId, startX: event.clientX, startY: event.clientY };
    camera.classList.add('dragging');
  };
  function moveGrip(event) {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.dx === dx && drag.dy === dy) return;
    if (drag.dx === undefined && Math.hypot(dx, dy) < 3) return;
    drag.dx = dx;
    drag.dy = dy;
    // Anchor to the initial marker centre, even when grabbed off-centre
    // or when snapping has moved the displayed icon away from the pointer.
    const result = dragCamera(drag.x + dx, drag.y + dy, drag.held, event.altKey);
    drag.held = result.snapped;
    camera.classList.toggle('magnetic', result.magnetic);
  }
  camera.onpointermove = moveGrip;
  camera.onpointerup = camera.onpointercancel = camera.onlostpointercapture = (event) => {
    if (event.pointerId !== drag?.id) return;
    if (event.type === 'pointerup') moveGrip(event);
    release();
  };

  function draw(renderer, state) {
    const { shot, mount, preview } = state;
    const free = Number.isFinite(state.freeBearing);
    const site = free ? null : state.reference?.camera;
    const cameraPoint = { ...shot.camera, eye: mount?.eye ?? 0 };
    const target = free ? cameraPoint : state.target;
    const width = container.clientWidth,
      height = container.clientHeight;
    if (!width || !height) return;
    if (!svg.parentNode) container.append(svg);
    const view = renderer.getView();
    const radius = trackRadius(width, height);
    const observer = renderer.screenPoint(cameraPoint, cameraPoint.eye);
    handle = dragCamera && !state.scouting ? { ...observer, held: !state.camera } : null;
    if (!handle && drag) release();
    const origin = free ? observer : renderer.screenPoint(target);
    tracks.setAttribute('transform', move(observer));
    camera.setAttribute('transform', move({ x: observer.x, y: observer.y - (preview ? 29 : 0) }));
    const fixed = !free && (preview || state.camera);
    setLine(aim, fixed ? 'M' + position(observer) + 'L' + position(origin) : '');

    // A pan moves the whole sky disk. Rebuild it only when the observer,
    // selected time, or the orientation of the disk changes.
    const key = [
      state.date,
      +shot.instant,
      shot.camera.lat,
      shot.camera.lng,
      state.sunTrack,
      state.moonTrack,
      radius,
      view.bearing,
      view.pitch,
    ].join('/');
    if (key !== trackKey) {
      tracks.innerHTML = ['sun', 'moon']
        .filter((id) => state[id + 'Track'])
        .map((id) => drawTrack(id, state, radius, view))
        .join('');
      trackKey = key;
    }

    const rays = [
      target.lat,
      target.lng,
      free,
      cameraPoint.eye,
      site?.lat,
      site?.lng,
      state.reference?.eye,
      shot.targetAzimuth,
      shot.reverse,
      state.distance,
      shot.camera.lat,
      shot.camera.lng,
      !!state.camera,
      state.forward,
      state.backward,
    ].join('/');
    if (rays !== rayKey) {
      const anchor = free || state.camera ? null : { km: state.distance, point: cameraPoint };
      front = state.forward ? sightLine(target, shot.targetAzimuth) : null;
      back = state.backward ? sightLine(target, shot.reverse, anchor) : null;
      extension = null;
      if (site) {
        const { bearing, distance } = measure(target, site);
        const ref = { ...site, eye: state.reference.eye ?? 0 };
        extension = sightLine(target, bearing, { km: distance, point: ref }).reverse();
        extension.push(...sightLine(target, (bearing + 180) % 360).slice(1));
      }
      rayKey = rays;
    }
    setLine(photo, extension ? projectRay(renderer, extension, width, height).path : '');
    setLine(backward, back ? projectRay(renderer, back, width, height).path : '');
    const ray = front && projectRay(renderer, front, width, height, Math.min(100, radius));
    setLine(forward, ray?.path ?? '');
    body.setAttribute('display', ray?.badge ? 'inline' : 'none');
    if (!ray?.badge) return;
    body.setAttribute('transform', move(ray.badge));
    if (symbol !== state.body) {
      symbol = state.body;
      body
        .querySelector('g')
        .replaceChildren(icon(symbol === 'sun' ? 'Sun' : symbol === 'moon' ? 'Moon' : 'Sparkles'));
    }
    const event = ['rise', 'transit', 'set'].indexOf(state.event);
    const name = event < 0 || shot.fallback ? bodyName(state.body) : eventLabels(state.body)[event];
    label.setAttribute('x', Math.max(55, Math.min(width - 55, ray.badge.x)) - ray.badge.x);
    label.setAttribute('y', ray.badge.y > height - 42 ? -22 : 31);
    label.textContent = name + ' ' + shot.time;
  }

  return {
    draw,
    clear() {
      if (drag) release();
      svg.remove();
    },
  };
}
