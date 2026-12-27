import { destination, measure } from './geo.js';
import { trackRadius } from './path-overlay.js';
import { wrap } from './planning.js';
import './free-direction.css';

const cameraGap = 27;
const translate = (x, y) => `translate(${x}px, ${y}px)`;

// A short screen can have controls on all four sides. Keep the heading,
// shortening the ray only when the grip would land under a control.
function positionGrip(box, controls, origin, dx, dy, reach) {
  const obstacles = controls.map((node) => node.getBoundingClientRect()).filter((rect) => rect.width);
  function fits(x, y, w, h) {
    x += box.left;
    y += box.top;
    if (x - w < box.left || x + w > box.right || y - h < box.top || y + h > box.bottom) return false;
    return !obstacles.some((r) => x + w > r.left && x - w < r.right && y + h > r.top && y - h < r.bottom);
  }
  let length = reach;
  while (length > 52 && !fits(origin.x + dx * length, origin.y + dy * length, 20, 20)) length -= 4;
  const x = origin.x + dx * length;
  const y = origin.y + dy * length;
  const sides = [
    [52, 0],
    [-52, 0],
  ];
  const ends = [
    [0, -34],
    [0, 34],
  ];
  const positions = Math.abs(dx) > 0.65 ? ends.concat(sides) : sides.concat(ends);
  // On compact maps the timeline may leave no room beside the arrow.
  // Try the two sides of the camera before omitting the floating readout.
  for (const side of [56, -56]) {
    positions.push([origin.x + side - x, origin.y - 34 - y], [origin.x + side - x, origin.y + 34 - y]);
  }
  const label = positions.find(([a, b]) =>
    (Math.abs(a) > 46 || Math.abs(b) > 30) &&
    Math.hypot(x + a - origin.x, y + b - origin.y) > 48 &&
    fits(x + a, y + b, 31, 14),
  );
  return { length, x, y, label };
}

export function createFreeDirection({ container, project, unproject, onBearing }) {
  const overlay = document.createElement('div');
  overlay.className = 'free-direction-overlay';
  overlay.innerHTML = `
    <div class="free-direction-ray"></div>
    <div class="free-direction-handle" role="slider" tabindex="0" aria-label="拍摄朝向"
         aria-valuemin="0" aria-valuemax="360" title="拖动调整拍摄朝向，方向键微调"></div>
    <span class="free-direction-bearing" aria-hidden="true"></span>`;
  const [ray, handle, label] = overlay.children;
  const controls = Array.from(
    container.closest('main')?.querySelectorAll(
      '#planner, #timeline, #map-dock, .map-tools, .coordinates, .modes, #terrain-controls, #find-align',
    ) ?? [],
  );
  let camera, bearing, origin, ground, pointer;

  function draw(point, degrees) {
    camera = point;
    bearing = wrap(degrees);
    ground = project(camera);
    origin = project(camera, camera.height ?? 0);
    const box = container.getBoundingClientRect();
    const radius = trackRadius(box.width, box.height);
    const reach = radius + (box.width < 760 ? 52 : 78);
    // Sample the geodesic at approximately the grip distance. A short fixed
    // distance would round to a single Leaflet pixel at city-wide zoom.
    const sample = unproject(ground.x + reach, ground.y);
    const distance = measure(camera, sample).distance;
    const end = project(destination(camera, bearing, distance));
    const angle = Math.atan2(end.y - ground.y, end.x - ground.x);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const grip = positionGrip(box, controls, origin, dx, dy, reach);
    const rounded = wrap(Math.round(bearing * 10) / 10).toFixed(1);

    if (!overlay.parentNode) container.append(overlay);
    ray.style.width = grip.length - cameraGap + 'px';
    ray.style.transform =
      translate(origin.x + dx * cameraGap, origin.y + dy * cameraGap) + ` rotate(${angle}rad)`;
    ray.style.setProperty('--track-end', Math.max(0, radius - cameraGap) + 'px');
    handle.style.transform = translate(grip.x, grip.y);
    handle.style.setProperty('--direction', angle + 'rad');
    handle.setAttribute('aria-valuenow', rounded);
    handle.setAttribute('aria-valuetext', rounded + '°');
    label.hidden = !grip.label;
    if (grip.label) {
      const [a, b] = grip.label;
      label.style.transform = translate(grip.x + a, grip.y + b) + ' translate(-50%, -50%)';
    }
    label.textContent = rounded + '°';
  }

  overlay.onpointerdown = (event) => {
    if (pointer != null || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    pointer = event.pointerId;
    overlay.setPointerCapture(pointer);
    handle.focus({ preventScroll: true });
  };
  overlay.onpointermove = (event) => {
    if (pointer !== event.pointerId) return;
    const box = container.getBoundingClientRect();
    const dx = event.clientX - box.left - origin.x;
    const dy = event.clientY - box.top - origin.y;
    if (Math.hypot(dx, dy) < cameraGap) return;
    // unproject intersects the ground, so move the pointer by the same
    // screen displacement as the camera's height before finding true north.
    const aim = unproject(ground.x + dx, ground.y + dy);
    onBearing(measure(camera, aim).bearing);
  };
  function stop() {
    if (pointer != null && overlay.hasPointerCapture(pointer)) overlay.releasePointerCapture(pointer);
    pointer = null;
  }
  overlay.onpointerup = overlay.onpointercancel = overlay.onlostpointercapture = (event) => {
    if (pointer === event.pointerId) stop();
  };
  handle.onkeydown = (event) => {
    const step = event.shiftKey ? 10 : 1;
    const changes = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step };
    if (!Object.hasOwn(changes, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    onBearing(wrap(bearing + changes[event.key]));
  };
  return {
    draw,
    clear() {
      stop();
      overlay.remove();
    },
  };
}
