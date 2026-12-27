import { equatorial } from './astronomy.js';
import { apparentAltitude, focalPixels, RAD } from './optics.js';
import { drawMoon } from './night-moon.js';

let catalogue, galaxy, lunarMap, pending;

async function loadStars() {
  const response = await fetch('/stars/hyg.bin');
  if (!response.ok) throw new Error('星表读取失败');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const data = new DataView(await new Response(stream).arrayBuffer());
  if (!data.byteLength || data.byteLength % 10) throw new Error('星表数据不完整');
  const stars = new Float32Array(data.byteLength / 2);
  for (let i = 0, j = 0; i < data.byteLength; i += 10, j += 5) {
    const ra = data.getFloat32(i, true);
    const dec = data.getFloat32(i + 4, true);
    stars[j] = Math.cos(dec) * Math.cos(ra);
    stars[j + 1] = Math.cos(dec) * Math.sin(ra);
    stars[j + 2] = Math.sin(dec);
    stars[j + 3] = data.getInt8(i + 8) / 10;
    stars[j + 4] = data.getInt8(i + 9) / 40;
  }
  return stars;
}

async function loadTexture(name) {
  const image = new Image();
  image.src = '/stars/' + name + '.webp';
  await image.decode();
  const surface = document.createElement('canvas');
  surface.width = image.width;
  surface.height = image.height;
  const ctx = surface.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, image.width, image.height);
}

export function loadSky() {
  pending ??= Promise.all([loadStars(), loadTexture('galaxy'), loadTexture('moon')])
    .then((assets) => {
      [catalogue, galaxy, lunarMap] = assets;
    })
    .catch((error) => {
      pending = undefined;
      throw error;
    });
  return pending;
}

// J2000 equatorial → galactic rotation, Hipparcos frame. Each row is the
// equatorial direction of one Galactic axis: centre, longitude 90°, north.
const galacticAxes = [
  [-0.05487556, -0.87343709, -0.48383502],
  [0.49410943, -0.44482963, 0.74698224],
  [-0.86766615, -0.19807637, 0.45598378],
];

function skyBasis(at, { camera, pitch, yaw }) {
  const cos = Math.cos(pitch * RAD);
  const sin = Math.sin(pitch * RAD);
  // Rotate three orthogonal unit vectors once instead of solving precession,
  // nutation and sidereal time again for every entry in the catalogue.
  return [
    [0, 0],
    [6, 0],
    [0, 90],
  ].map(([ra, dec]) => {
    const { azimuth, altitude } = equatorial(ra, dec, at, camera);
    const h = altitude * RAD;
    const angle = (azimuth - yaw) * RAD;
    const right = Math.sin(angle) * Math.cos(h);
    const forward = Math.cos(angle) * Math.cos(h);
    const up = Math.sin(h);
    return [right, up * cos - forward * sin, forward * cos + up * sin];
  });
}

// Undo the same elevation correction used to place the stars, so each
// sample of the Milky Way texture follows the corresponding catalogue ray.
// Tabulate the vertical displacement by apparent sine altitude once.
const liftScale = 4096;
const liftTable = new Float32Array(liftScale + 1);
for (let i = 0; i < liftScale; i++) {
  const apparent = Math.asin(i / liftScale);
  let geometric = apparent / RAD;
  for (let j = 0; j < 6; j++) geometric += apparent / RAD - apparentAltitude(geometric);
  liftTable[i] = Math.tan(geometric * RAD) * Math.cos(apparent) - Math.sin(apparent);
}

let diffuse;
function drawGalaxy(ctx, basis, settings, strength) {
  // The diffuse layer has 5.7 samples per degree. A telephoto lens needs
  // only a small interpolated patch, even on a large canvas.
  const usefulWidth = Math.max(72, Math.ceil(15000 / (settings.focal * settings.crop)));
  const w = Math.min(ctx.canvas.width, settings.quick ? 260 : 560, usefulWidth);
  const h = Math.round((w * ctx.canvas.height) / ctx.canvas.width);
  const f = focalPixels(w, settings.focal, settings.crop);
  const [centre, east, pole] = galacticAxes.map(([x, y, z]) =>
    basis[0].map((v, i) => v * x + basis[1][i] * y + basis[2][i] * z),
  );
  if (!diffuse || diffuse.width !== w || diffuse.height !== h) {
    diffuse = document.createElement('canvas');
    diffuse.width = w;
    diffuse.height = h;
  }
  const layer = diffuse.getContext('2d');
  const pixels = layer.createImageData(w, h);
  const { data, width, height } = galaxy;
  const tint = [0.45, 0.49, 0.58];
  const sin = Math.sin(settings.pitch * RAD);
  const cos = Math.cos(settings.pitch * RAD);
  // Inverse projection. In particular, zenith and the 0° azimuth seam do
  // not require a special case or a horizontal panorama approximation.
  for (let j = 0, out = 0; j < h; j++) {
    const y = (0.5 - (j + 0.5) / h) * (ctx.canvas.height / ctx.canvas.width) * w / f;
    const up = y * cos + sin;
    if (up < -0.03) {
      out += 4 * w;
      continue;
    }
    for (let i = 0; i < w; i++, out += 4) {
      const x = (i + 0.5 - w / 2) / f;
      const norm = 1 / Math.sqrt(1 + x * x + y * y);
      const index = Math.min(liftScale, Math.max(0, Math.round(up * norm * liftScale)));
      const shift = liftTable[index] / norm;
      const trueY = y + shift * cos;
      const trueZ = 1 + shift * sin;
      const gx = centre[0] * x + centre[1] * trueY + centre[2] * trueZ;
      const gy = east[0] * x + east[1] * trueY + east[2] * trueZ;
      const gz = (pole[0] * x + pole[1] * trueY + pole[2] * trueZ) /
        Math.sqrt(x * x + trueY * trueY + trueZ * trueZ);
      const lon = Math.atan2(gy, gx);
      const lat = Math.asin(Math.max(-1, Math.min(1, gz)));
      const u = width * (0.5 - lon / (2 * Math.PI)) - 0.5;
      const v = Math.max(0, Math.min(height - 1, height * (0.5 - lat / Math.PI) - 0.5));
      const col = (Math.floor(u) + width) % width;
      const row = Math.floor(v);
      const a = (row * width + col) * 4;
      const b = (row * width + ((col + 1) % width)) * 4;
      const next = row < height - 1 ? width * 4 : 0;
      const dx = u - Math.floor(u),
        dy = v - row;
      const gain = strength * Math.min(1, 0.1 + 3.3 * up * norm);
      for (let c = 0; c < 3; c++) {
        const top = data[a + c] * (1 - dx) + data[b + c] * dx;
        const bottom = data[a + next + c] * (1 - dx) + data[b + next + c] * dx;
        pixels.data[out + c] = (top + (bottom - top) * dy) * tint[c] * gain;
      }
      pixels.data[out + 3] = 255;
    }
  }
  layer.putImageData(pixels, 0, 0);
  ctx.drawImage(diffuse, 0, 0, ctx.canvas.width, ctx.canvas.height);
}

function drawStars(ctx, basis, settings, strength) {
  const { width, height } = ctx.canvas;
  const f = focalPixels(width, settings.focal, settings.crop);
  const [a, b, c] = basis;
  const cos = Math.cos(settings.pitch * RAD);
  const sin = Math.sin(settings.pitch * RAD);
  const minDepth = Math.cos(Math.atan(Math.hypot(width, height) / (2 * f)) + 1.2 * RAD);
  const scale = Math.max(0.8, width / 1050);
  const limit = Math.min(8, 1.5 + strength * 6.8 + Math.log2(settings.focal * settings.crop / 24) * 0.7);
  for (let i = 0; i < catalogue.length; i += 5) {
    const magnitude = catalogue[i + 3];
    if (magnitude > limit) break;
    const x = catalogue[i],
      y = catalogue[i + 1],
      z = catalogue[i + 2];
    const depth = a[2] * x + b[2] * y + c[2] * z;
    if (depth < minDepth) continue;
    const right = a[0] * x + b[0] * y + c[0] * z;
    const vertical = a[1] * x + b[1] * y + c[1] * z;
    const altitude = Math.asin(Math.max(-1, Math.min(1, vertical * cos + depth * sin)));
    if (altitude < -1.5 * RAD) continue;
    // Scale a horizontal unit ray by the change in tan(altitude). This
    // preserves azimuth and applies the same refraction as the Moon and Sun.
    const apparent = apparentAltitude(altitude / RAD) * RAD;
    const lift = Math.tan(apparent) * Math.cos(altitude) - Math.sin(altitude);
    const pixels = f / (depth + lift * sin);
    const sx = width / 2 + pixels * right;
    const sy = height / 2 - pixels * (vertical + lift * cos);
    if (sx < -5 || sy < -5 || sx > width + 5 || sy > height + 5) continue;
    const colour = catalogue[i + 4];
    const energy = Math.max(0, (8.5 - magnitude) / 8);
    const radius = (0.43 + 1.35 * energy ** 2) * scale;
    const extinction = Math.min(1, 0.34 + Math.sin(apparent) * 2.7);
    ctx.globalAlpha = Math.min(1, strength * extinction * (0.24 + 1.45 * energy));
    ctx.fillStyle =
      colour < 0.12 ? '#b9dbff' : colour < 0.75 ? '#f1f7ff' : colour < 1.35 ? '#ffe6bf' : '#ffbc91';
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, 2 * Math.PI);
    ctx.fill();
    if (magnitude < 2.8) {
      ctx.globalAlpha *= 0.16;
      ctx.beginPath();
      ctx.arc(sx, sy, radius * 2.2, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

// Approximate optical footprints: major and minor diameter in arcminutes,
// position angle east of celestial north. The fuzzy profiles are illustrative.
const footprints = {
  m31: [190, 60, 38],
  m33: [71, 42, 23],
  m81: [27, 14, 157],
  m51: [11, 7, 163],
};

// An angular ellipse becomes a conic under rectilinear projection. Its
// projected major and minor axes generally have different magnifications
// and a different position angle than the original tangent-plane axes.
export function projectFootprint(point, pole, id) {
  const [major, minor, pa] = footprints[id];
  const [x, y, z] = point.direction;
  const [px, py, pz] = pole;
  const cross = [py * z - pz * y, pz * x - px * z, px * y - py * x];
  const norm = Math.hypot(...cross);
  const east = cross.map(v => v / norm);
  const north = [y * east[2] - z * east[1], z * east[0] - x * east[2], x * east[1] - y * east[0]];
  const c = Math.cos(pa * RAD), s = Math.sin(pa * RAD);
  const a = Math.tan(major / 120 * RAD), b = Math.tan(minor / 120 * RAD);
  const u = north.map((n, i) => a * (c * n + s * east[i]));
  const v = north.map((n, i) => b * (c * east[i] - s * n));
  // Dual conic of the perspective projection of direction + u cos(t) + v sin(t).
  const d = z * z - u[2] ** 2 - v[2] ** 2;
  if (d <= 0 || z <= 0) return null;
  const cx = (x * z - u[0] * u[2] - v[0] * v[2]) / d;
  const cy = (y * z - u[1] * u[2] - v[1] * v[2]) / d;
  const xx = cx ** 2 - (x * x - u[0] ** 2 - v[0] ** 2) / d;
  const yy = cy ** 2 - (y * y - u[1] ** 2 - v[1] ** 2) / d;
  const xy = cx * cy - (x * y - u[0] * u[1] - v[0] * v[1]) / d;
  const diff = Math.hypot(xx - yy, 2 * xy);
  return {
    dx: (cx - x / z) * point.pixels,
    dy: (cy - y / z) * point.pixels,
    majorRadius: Math.sqrt((xx + yy + diff) / 2) * point.pixels,
    radius: Math.sqrt(Math.max(0, (xx + yy - diff) / 2)) * point.pixels,
    rotation: Math.atan2(2 * xy, xx - yy) / 2,
  };
}

function drawObject(ctx, point, settings, basis, strength) {
  const id = settings.body;
  const { x, y } = point;
  const { width } = ctx.canvas;
  const size = Math.max(0.75, width / 1100);
  const mark = 11 * size;
  ctx.save();
  ctx.translate(x, y);
  const pole = basis?.[2];
  const shape = footprints[id] && pole && projectFootprint(point, [pole[0], -pole[1], pole[2]], id);
  if (shape && shape.radius > 0) {
    const { dx, dy, rotation, majorRadius, radius } = shape;
    const c = Math.cos(rotation), s = Math.sin(rotation);
    ctx.save();
    ctx.translate(dx, dy);
    ctx.rotate(rotation);
    ctx.scale(majorRadius, radius);
    const light = ctx.createRadialGradient(-(dx * c + dy * s) / majorRadius, (dx * s - dy * c) / radius, 0, 0, 0, 1);
    light.addColorStop(0, '#fff1cbee');
    light.addColorStop(0.1, '#ffebcd80');
    light.addColorStop(0.45, '#cce0ff33');
    light.addColorStop(1, '#a4ccff00');
    ctx.fillStyle = light;
    ctx.globalAlpha = strength;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  ctx.strokeStyle = strength > 0.25 ? '#ade3ff' : '#23587e';
  ctx.lineWidth = 1.4 * size;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.arc(0, 0, mark, (i * Math.PI) / 2 + 0.28, ((i + 1) * Math.PI) / 2 - 0.28);
    ctx.stroke();
  }
  ctx.font = '500 ' + 13 * size + 'px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = ctx.strokeStyle;
  const left = x > width - 65 * size;
  ctx.textAlign = left ? 'right' : 'left';
  ctx.fillText(id === 'milkyway' ? '银心' : id.toUpperCase(), (left ? -1 : 1) * mark * 1.55, 0);
  ctx.restore();
}

export function skyObjects(ctx, sun, settings, moon, target, strength, darkness) {
  let basis;
  if (strength > 0 && catalogue) {
    basis = skyBasis(sun.at, settings);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    drawGalaxy(ctx, basis, settings, strength ** 2);
    drawStars(ctx, basis, settings, strength);
    ctx.restore();
  }
  if (target && target.depth > 0.01) drawObject(ctx, target, settings, basis, strength);
  if (moon && moon.depth > 0.01 && lunarMap) drawMoon(ctx, lunarMap, moon, sun, settings, darkness);
}
