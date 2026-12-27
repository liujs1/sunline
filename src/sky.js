import { position } from './astronomy.js';
import { skyObjects } from './night.js';
import { focalPixels, projectDirection, projectSun, RAD } from './optics.js';

export { footprints, loadSky } from './night.js';

const clamp = (value) => Math.min(1, Math.max(0, value));
const twilight = (value) => value * value * (3 - 2 * value);

// Each row is elevation, dawn, full daylight and night. Keep the gradient
// in front of the lens as the camera tilts through the zenith or nadir.
const colors = [
  [30, [59, 91, 140], [49, 129, 188], [7, 16, 36]],
  [19, [117, 132, 166], [117, 175, 213], [12, 27, 54]],
  [12, [181, 158, 169], [170, 201, 221], [21, 38, 67]],
  [7, [235, 169, 145], [215, 211, 205], [32, 49, 79]],
  [3, [252, 175, 114], [247, 215, 178], [56, 63, 84]],
  [0, [255, 201, 128], [255, 214, 169], [90, 78, 87]],
  [-5, [238, 169, 117], [230, 198, 177], [69, 60, 74]],
];

function skyGradient(ctx, settings, altitude, darkness) {
  const { width, height } = ctx.canvas;
  const f = focalPixels(width, settings.focal, settings.crop);
  const point = (degrees) =>
    height / 2 + f * Math.tan(Math.max(-89, Math.min(89, settings.pitch - degrees)) * RAD);
  const high = point(30),
    low = point(-5);
  const sky = ctx.createLinearGradient(0, high, 0, low);
  const morning = clamp(altitude / 12);
  for (const [a, dawn, day, night] of colors) {
    const rgb = dawn.map((v, i) =>
      Math.round((v + (day[i] - v) * morning) * (1 - darkness) + night[i] * darkness),
    );
    sky.addColorStop(clamp((point(a) - high) / (low - high)), 'rgb(' + rgb.join(',') + ')');
  }
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
}

// Use pixel centres in the same rotated ellipse as the renderer. Only
// samples inside the photograph contribute to the reported open fraction.
export function visibility(landscape, point) {
  const { x, y, depth, altitude, radius, majorRadius, rotation } = point;
  const { width, height } = landscape.surface;
  const outside = { altitude, visible: false, open: 0 };
  if (depth <= 0.01) return outside;
  // The catalogue centre is the visibility reference for diffuse objects.
  if (!radius) {
    if (x < 0 || x >= width || y < 0 || y >= height) return outside;
    const blocked = landscape.depth[Math.floor(y) * width + Math.floor(x)];
    return { altitude, visible: true, open: blocked ? 0 : 1 };
  }
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const halfHeight = Math.hypot(majorRadius * s, radius * c);
  const halfWidth = majorRadius * radius / halfHeight;
  const skew = (majorRadius ** 2 - radius ** 2) * s * c / (halfHeight ** 2);
  let open = 0, total = 0;
  const first = Math.max(0, Math.ceil(y - halfHeight - 0.5));
  const last = Math.min(height - 1, Math.floor(y + halfHeight - 0.5));
  for (let row = first; row <= last; row++) {
    const dy = row + 0.5 - y;
    const center = x + dy * skew;
    const span = halfWidth * Math.sqrt(Math.max(0, 1 - (dy / halfHeight) ** 2));
    const left = Math.max(0, Math.ceil(center - span - 0.5));
    const right = Math.min(width - 1, Math.floor(center + span - 0.5));
    for (let col = left; col <= right; col++) {
      total++;
      if (!landscape.depth[row * width + col]) open++;
    }
  }
  return total ? { altitude, visible: true, open: open / total } : outside;
}

function daylight(ctx, { x, y, radius, majorRadius, rotation, depth }, haze) {
  if (depth <= 0.01 || !radius) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.scale(majorRadius, radius);
  const extent = haze ? 14 : 28;
  const glow = ctx.createRadialGradient(0, 0, haze ? 0 : 0.85, 0, 0, extent);
  if (haze) {
    glow.addColorStop(0, '#ffc66e48');
    glow.addColorStop(0.25, '#ffb57c2b');
    glow.addColorStop(1, '#ffa97200');
  } else {
    glow.addColorStop(0, '#fffbd5');
    glow.addColorStop(0.035, '#ffefacde');
    glow.addColorStop(0.14, '#ffdb8eb8');
    glow.addColorStop(0.42, '#ffcca76e');
    glow.addColorStop(1, '#ffb57e00');
  }
  ctx.fillStyle = glow;
  ctx.fillRect(-extent, -extent, 2 * extent, 2 * extent);
  if (!haze) {
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, 2 * Math.PI);
    ctx.fillStyle = '#ffffee';
    ctx.fill();
  }
  ctx.restore();
}

const nightScenes = new WeakMap();
function nightScene(landscape) {
  const cached = nightScenes.get(landscape);
  if (cached) return cached;
  const { surface, windows, rgba } = landscape;
  const layer = document.createElement('canvas');
  layer.width = surface.width;
  layer.height = surface.height;
  const ctx = layer.getContext('2d');
  const image = ctx.createImageData(layer.width, layer.height);
  const data = image.data;
  const original = rgba || surface.getContext('2d').getImageData(0, 0, layer.width, layer.height).data;
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    if (!original[i + 3]) continue;
    const light = windows?.[j] || 0;
    data[i] = original[i] * 0.2 + light;
    data[i + 1] = original[i + 1] * 0.26 + light * 0.78;
    data[i + 2] = original[i + 2] * 0.38 + light * 0.49;
    data[i + 3] = original[i + 3];
  }
  ctx.putImageData(image, 0, 0);
  nightScenes.set(landscape, layer);
  return layer;
}

export function composite(ctx, landscape, sun, settings) {
  const { width: w, height: h } = ctx.canvas;
  const solar = projectSun(sun, settings, w, h);
  const darkness = twilight(clamp((-sun.altitude - 0.85) / 11));
  const stars = twilight(clamp((-sun.altitude - 3) / 11));
  const { camera, body = 'sun' } = settings;
  const solarStatus = visibility(landscape, solar);
  skyGradient(ctx, settings, solar.altitude, darkness);
  if (darkness < 1) {
    ctx.globalAlpha = 1 - darkness;
    daylight(ctx, solar, false);
    ctx.globalAlpha = 1;
  }

  let result = solarStatus;
  if (camera && sun.at) {
    const lunar = position('moon', sun.at, camera);
    const moon = projectSun(lunar, settings, w, h);
    moon.position = lunar;
    let target;
    if (body === 'moon') {
      result = visibility(landscape, moon);
    } else if (body !== 'sun') {
      target = projectDirection(position(body, sun.at, camera), settings, w, h);
      result = visibility(landscape, target);
    }
    const footprint = skyObjects(ctx, sun, settings, moon, target, stars, darkness);
    if (footprint) result.footprint = footprint;
  }

  // The same depth-tested silhouette occludes the daytime and nighttime sky.
  if (darkness < 1) ctx.drawImage(landscape.surface, 0, 0);
  if (darkness > 0) {
    ctx.globalAlpha = darkness;
    ctx.drawImage(nightScene(landscape), 0, 0);
    ctx.globalAlpha = 1;
  }
  if (solarStatus.open > 0 && darkness < 1) {
    ctx.globalAlpha = solarStatus.open * (1 - darkness);
    daylight(ctx, solar, true);
    ctx.globalAlpha = 1;
  }
  const vignette = ctx.createRadialGradient(w / 2, h / 2, w * 0.27, w / 2, h / 2, w * 0.63);
  vignette.addColorStop(0, '#30203200');
  vignette.addColorStop(1, darkness > 0.5 ? '#000c243d' : '#311b2931');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
  return result;
}
