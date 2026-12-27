import { destination, measure } from './geo.js';
import { shapePolygon, usablePolygon } from './candidate-geometry.js';
import './scope-editor.css';

const namespace = 'http://www.w3.org/2000/svg';
const valid = (point) => Number.isFinite(point?.lat) && Number.isFinite(point?.lng);
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const pointCopy = ({ lat, lng }) => ({ lat, lng });

function copyShape(shape) {
  if (!shape || shape.type === 'sector') return shape && { ...shape };
  const points = shape.points.map(pointCopy);
  const last = points.at(-1);
  if (
    shape.type === 'polygon' &&
    points.length > 3 &&
    last.lat === points[0].lat &&
    last.lng === points[0].lng
  )
    points.pop();
  return { type: shape.type, points };
}

function sectorGeometry(shape, target) {
  const { near, far, bearing, span } = shape;
  const at = (angle, distance) => destination(target, angle, distance);
  const steps = Math.max(1, Math.ceil(far / 2));
  const axis = Array.from({ length: steps + 1 }, (_, i) => at(bearing, (i * far) / steps));
  const side = near + (far - near) * 0.7;
  const grips = [
    ['left', '调整左侧夹角', at(bearing - span / 2, side)],
    ['right', '调整右侧夹角', at(bearing + span / 2, side)],
    ['near', '调整最近距离', at(bearing, near)],
    ['far', '调整方向和最远距离', at(bearing, far)],
  ];
  const ring = shapePolygon(shape, target);
  // Separate the two closed arcs so a full annulus has no radial seam.
  const paths =
    span === 360 && near > 0 ? [ring.slice(0, ring.length / 2), ring.slice(ring.length / 2)] : [ring];
  return { paths, axis, grips };
}

function moveHandle(original, key, point, target) {
  if (original.type === 'sector') {
    const { bearing, distance } = measure(target, point);
    const shape = { ...original };
    if (key === 'far') {
      if (distance > 0.001) shape.bearing = bearing;
      shape.far = Math.max(original.near + 0.001, distance);
    } else if (key === 'near') {
      shape.near = Math.max(0, Math.min(original.far - 0.001, distance));
    } else {
      const delta = ((((bearing - original.bearing + 540) % 360) + 360) % 360) - 180;
      shape.span = Math.max(0.1, Math.min(360, 2 * Math.abs(delta)));
    }
    return shape;
  }
  const index = Number(key);
  const shape = copyShape(original);
  if (shape.type === 'box') {
    // Preserve the active corner's index across drags and keyboard nudges.
    // shapePolygon emits (Ay,Ax), (Ay,Bx), (By,Bx), (By,Ax).
    shape.points[index < 2 ? 0 : 1].lat = point.lat;
    shape.points[index === 0 || index === 3 ? 0 : 1].lng = point.lng;
  } else {
    shape.points[index] = point;
  }
  return shape;
}

export function createScopeEditor({
  container,
  project,
  unproject,
  getTarget,
  onShape,
  onDrawing,
  onError,
  onTap,
}) {
  const svg = document.createElementNS(namespace, 'svg');
  svg.classList.add('scope-editor');
  svg.setAttribute('aria-label', '机位搜索范围');
  svg.innerHTML = `
    <rect class="se-surface" width="100%" height="100%" fill="transparent"/>
    <path class="se-region" fill-rule="evenodd"/>
    <path class="se-axis"/>
    <path class="se-preview"/>
    <g class="se-grips"></g>`;
  container.append(svg);
  const outline = svg.querySelector('.se-region');
  const axis = svg.querySelector('.se-axis');
  const preview = svg.querySelector('.se-preview');
  const grips = svg.querySelector('.se-grips');
  const events = new AbortController();
  let shape = null,
    draft = null,
    gesture = null,
    cursor = null;
  let cached, lastTap, animation;

  function report(type) {
    onDrawing?.({ active: Boolean(draft), type: draft?.type ?? type, count: draft?.points.length ?? 0 });
  }

  function path(points, closed) {
    if (!points?.length) return '';
    const coords = points.map((point) => project(point));
    if (!coords.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))) return '';
    return 'M' + coords.map((p) => p.x.toFixed(2) + ' ' + p.y.toFixed(2)).join('L') + (closed ? 'Z' : '');
  }

  function handles(items) {
    while (grips.childElementCount > items.length) grips.lastElementChild.remove();
    for (const [i, [key, name, point]] of items.entries()) {
      let grip = grips.children[i];
      if (!grip) {
        grip = document.createElementNS(namespace, 'g');
        grip.setAttribute('class', 'se-handle');
        grip.innerHTML = '<title></title><circle class="se-hit" r="11"/><circle class="se-dot" r="5"/>';
        grips.append(grip);
      }
      const p = project(point);
      grip.dataset.handle = key;
      grip.setAttribute('aria-label', name);
      grip.setAttribute('role', 'button');
      grip.setAttribute('tabindex', draft && i !== 0 ? '-1' : '0');
      grip.firstElementChild.textContent = name;
      grip.setAttribute('transform', 'translate(' + p.x + ',' + p.y + ')');
    }
  }

  function draw() {
    cancelAnimationFrame(animation);
    animation = 0;
    const target = getTarget();
    const current = draft ?? gesture?.preview ?? shape;
    svg.classList.toggle('se-drawing', Boolean(draft));
    outline.setAttribute('d', '');
    axis.setAttribute('d', '');
    preview.setAttribute('d', '');
    if (!current) return handles([]);
    if (current.type === 'sector') {
      if (!valid(target) || !(current.far > current.near)) return handles([]);
      if (cached?.shape !== current || cached.lat !== target.lat || cached.lng !== target.lng) {
        cached = { shape: current, ...pointCopy(target), ...sectorGeometry(current, target) };
      }
      outline.setAttribute('d', cached.paths.map((ring) => path(ring, true)).join(''));
      axis.setAttribute('d', path(cached.axis, false));
      const items = cached.grips.slice();
      if (gap(project(items[0][2]), project(items[1][2])) < 24) {
        // Stagger coincident sides of very narrow or nearly circular sectors.
        items[0] = [
          'left',
          items[0][1],
          destination(
            target,
            current.bearing - current.span / 2,
            current.near + (current.far - current.near) * 0.4,
          ),
        ];
      }
      return handles(items);
    }

    const points = current.points;
    if (current.type === 'box') {
      if (draft) {
        const start = points[0] ?? gesture?.start;
        if (start && cursor) {
          const corners = shapePolygon({ type: 'box', points: [start, cursor] }, target);
          preview.setAttribute('d', path(corners, true));
        }
        return handles(start ? [['0', '矩形起点', start]] : []);
      }
      const corners = shapePolygon(current, target);
      outline.setAttribute('d', path(corners, true));
      return handles(corners.map((p, i) => [i, '拖动矩形顶点', p]));
    }
    outline.setAttribute('d', path(points, points.length >= 3));
    if (draft && points.length && cursor) {
      const next = [points.at(-1), cursor];
      if (points.length > 1) next.push(points[0]);
      preview.setAttribute('d', path(next, false));
    }
    handles(points.map((p, i) => [i, draft && i === 0 ? '点此闭合多边形' : '拖动多边形顶点', p]));
  }

  function clearGesture() {
    const id = gesture?.id;
    gesture = null;
    cursor = null;
    if (id != null && svg.hasPointerCapture(id)) svg.releasePointerCapture(id);
  }

  function setShape(value) {
    clearGesture();
    draft = null;
    lastTap = null;
    cached = null;
    shape = copyShape(value);
    draw();
  }

  function begin(type) {
    if (type !== 'box' && type !== 'polygon') return;
    clearGesture();
    lastTap = null;
    draft = { type, points: [] };
    draw();
    report(type);
  }

  function undo() {
    if (!draft) return;
    clearGesture();
    lastTap = null;
    draft.points.pop();
    draw();
    report(draft.type);
  }

  function cancel() {
    const type = draft?.type;
    clearGesture();
    draft = null;
    lastTap = null;
    draw();
    if (type) report(type);
  }

  function commit(next) {
    if (next.type === 'polygon' && !usablePolygon(next.points)) {
      onError?.(next.points.length < 3 ? '请至少标记三个顶点' : '多边形不能自交或重叠，请调整顶点');
      draw();
      return false;
    }
    if (next.type === 'box' && !shapePolygon(next, getTarget()).length) {
      onError?.('请选择矩形的两个对角，确保范围有宽度和高度');
      draw();
      return false;
    }
    const wasDrawing = Boolean(draft);
    setShape(next);
    if (wasDrawing) report(next.type);
    onShape?.(copyShape(next));
    return true;
  }

  function finish() {
    return draft ? commit(draft) : false;
  }

  function local(event) {
    const rect = svg.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function down(event) {
    if (event.button !== 0 || !event.isPrimary || gesture) return;
    const key = event.target.closest('[data-handle]')?.dataset.handle;
    if (!draft && key == null) return;
    event.preventDefault();
    event.stopPropagation();
    const pixel = local(event);
    const start = unproject(pixel.x, pixel.y);
    if (!valid(start)) return;
    gesture = { id: event.pointerId, pixel, start: pointCopy(start), key };
    // Capture on the persistent SVG, not a handle redrawn during this drag.
    svg.setPointerCapture(event.pointerId);
  }

  function move(event) {
    if ((!draft && !gesture) || (gesture && gesture.id !== event.pointerId)) return;
    const pixel = local(event);
    const p = unproject(pixel.x, pixel.y);
    if (!valid(p)) return;
    cursor = pointCopy(p);
    if (gesture) {
      if (gap(gesture.pixel, pixel) > 3) gesture.moved = true;
      if (!draft && gesture.moved) gesture.preview = moveHandle(shape, gesture.key, cursor, getTarget());
    }
    if (!animation) animation = requestAnimationFrame(draw);
  }

  function addVertex(pixel, point, touch) {
    const points = draft.points;
    const radius = touch ? 17 : 10;
    if (points.length && gap(project(points[0]), pixel) <= radius) return finish();
    const now = performance.now();
    if (lastTap && gap(lastTap.pixel, pixel) <= radius && now - lastTap.time < 450) return finish();
    if (points.length && gap(project(points.at(-1)), pixel) < 2) return;
    points.push(point);
    lastTap = { time: now, pixel };
    draw();
    report(draft.type);
  }

  function up(event) {
    if (gesture?.id !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const drag = gesture;
    const pixel = local(event);
    const p = unproject(pixel.x, pixel.y);
    clearGesture();
    if (!valid(p)) return draw();
    const point = pointCopy(p);
    const moved = drag.moved || gap(drag.pixel, pixel) > 3;
    if (!draft) {
      if (moved) commit(moveHandle(shape, drag.key, point, getTarget()));
      else {
        draw();
        onTap?.(pixel);
      }
      return;
    }
    if (draft.type === 'polygon') return addVertex(pixel, point, event.pointerType === 'touch');
    const start = draft.points[0] ?? drag.start;
    if (draft.points.length || moved) {
      commit({ type: 'box', points: [start, point] });
    } else {
      draft.points.push(point);
      draw();
      report('box');
    }
  }

  function lost(event) {
    if (gesture?.id !== event.pointerId) return;
    clearGesture();
    draw();
  }

  function keydown(event) {
    if (draft) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        finish();
      }
      return;
    }
    if (!shape) return;
    const key = event.target.closest('[data-handle]')?.dataset.handle;
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (key == null || !arrows[event.key]) return;
    event.stopPropagation();
    event.preventDefault();
    const [dx, dy] = arrows[event.key];
    const factor = event.shiftKey ? 10 : 1;
    const { e: x, f: y } = event.target.transform.baseVal.getItem(0).matrix;
    const p = unproject(x + dx * factor, y + dy * factor);
    if (valid(p)) commit(moveHandle(shape, key, pointCopy(p), getTarget()));
  }

  function listen(name, callback) {
    svg.addEventListener(name, callback, { signal: events.signal });
  }
  listen('pointerdown', down);
  listen('pointermove', move);
  listen('pointerup', up);
  listen('pointercancel', lost);
  listen('lostpointercapture', lost);
  listen('keydown', keydown);
  for (const name of ['click', 'dblclick', 'contextmenu']) {
    listen(name, (event) => {
      event.stopPropagation();
      event.preventDefault();
      if (draft?.type === 'polygon' && name === 'dblclick' && draft.points.length >= 3) finish();
    });
  }

  return {
    setShape,
    begin,
    undo,
    finish,
    cancel,
    draw,
    get drawing() {
      return Boolean(draft);
    },
    destroy() {
      clearGesture();
      events.abort();
      cancelAnimationFrame(animation);
      svg.remove();
    },
  };
}
