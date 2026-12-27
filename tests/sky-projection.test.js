import assert from 'node:assert/strict';
import test from 'node:test';
import { moonPhase, position } from '../src/astronomy.js';
import { projectFootprint } from '../src/night.js';
import { drawMoon } from '../src/night-moon.js';
import { apparentAltitude, projectSun, RAD } from '../src/optics.js';
import { visibility } from '../src/sky.js';
import { solarPosition } from '../src/solar.js';

const camera = { lat: 39.91, lng: 116.4 };
const wide = { camera, focal: 12, crop: 1, yaw: 0, pitch: 0 };
const width = 1800, height = 1200;

test('the boundaries of an off-axis disk follow the two independent limb rays', () => {
  const angle = 50;
  const size = 16 / 60;
  // Place the zenith 50° above the camera's optical axis.
  const config = { ...wide, yaw: 120, pitch: 40 };
  const sun = { azimuth: 120, altitude: 90, angularRadius: size };
  const p = projectSun(sun, config, width, height);
  const f = 600;
  const top = height / 2 - f * Math.tan((angle + size) * RAD);
  const bottom = height / 2 - f * Math.tan((angle - size) * RAD);
  assert.ok(Math.abs(p.y - p.majorRadius - top) < 1e-7);
  assert.ok(Math.abs(p.y + p.majorRadius - bottom) < 1e-7);
  assert.ok(Math.abs(2 * p.radius - 8.689) < 0.001);
  assert.ok(Math.abs(Math.cos(p.rotation)) < 1e-10);
});

test('off-axis occlusion counts the same pixel centres as the physical limb cone', () => {
  const disk = projectSun({ azimuth: 50, altitude: 10, angularRadius: 0.27 }, wide, width, height);
  const [cx, cy, cz] = disk.direction;
  const depth = new Float32Array(width * height);
  let total = 0, clear = 0;
  const threshold = Math.cos(0.27 * RAD);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const blocked = col + 0.5 < disk.x + disk.radius;
      if (blocked) depth[row * width + col] = 1;
      const x = (col + 0.5 - width / 2) / 600;
      const y = (row + 0.5 - height / 2) / 600;
      if (cx * x + cy * y + cz < threshold * Math.sqrt(x * x + y * y + 1)) continue;
      total++;
      if (!blocked) clear++;
    }
  }
  assert.ok(clear > 0 && clear < total);
  assert.equal(visibility({ surface: { width, height }, depth }, disk).open, clear / total);
});

test('galaxy diameters use the catalogue angular axes on a 105 mm full-frame sensor', () => {
  const point = { direction: [0, 0, 1], pixels: 5250 };
  for (const [id, major, minor] of [['m31', 190, 60], ['m33', 71, 42], ['m81', 27, 14], ['m51', 11, 7]]) {
    const shape = projectFootprint(point, [0, -1, 0], id);
    assert.ok(Math.abs(shape.majorRadius - 5250 * Math.tan(major / 120 * RAD)) < 1e-8, id);
    assert.ok(Math.abs(shape.radius - 5250 * Math.tan(minor / 120 * RAD)) < 1e-8, id);
  }
});

test('a rotated M31 outline follows both projected axes at a 50° field angle', () => {
  const c = Math.cos(50 * RAD), s = Math.sin(50 * RAD);
  const shape = projectFootprint({ direction: [s, 0, c], pixels: 600 }, [0, -1, 0], 'm31');
  const pa = 38 * RAD;
  for (let angle = 0; angle < 360; angle += 15) {
    const u = Math.tan(190 / 120 * RAD) * Math.cos(angle * RAD);
    const v = Math.tan(60 / 120 * RAD) * Math.sin(angle * RAD);
    const east = u * Math.sin(pa) + v * Math.cos(pa);
    const north = u * Math.cos(pa) - v * Math.sin(pa);
    const x = 600 * ((s - c * east) / (c + s * east) - s / c) - shape.dx;
    const y = -600 * north / (c + s * east) - shape.dy;
    const major = (x * Math.cos(shape.rotation) + y * Math.sin(shape.rotation)) / shape.majorRadius;
    const minor = (y * Math.cos(shape.rotation) - x * Math.sin(shape.rotation)) / shape.radius;
    assert.ok(Math.abs(major ** 2 + minor ** 2 - 1) < 1e-8);
  }
});

test('the NOAA solar direction stays centred while distance changes the apparent diameter', () => {
  const diameters = [];
  for (const at of [new Date('2026-01-03T04:00:00Z'), new Date('2026-07-04T04:00:00Z')]) {
    const sun = { ...solarPosition(at, camera.lat, camera.lng), at };
    const config = { ...wide, focal: 600, yaw: sun.azimuth, pitch: apparentAltitude(sun.altitude) };
    const p = projectSun(sun, config, width, height);
    const expected = 30000 * Math.tan(position('sun', at, camera).angularRadius * RAD);
    assert.ok(Math.abs(p.radius - expected) < 1e-7);
    assert.ok(Math.abs(p.x - 900) < 1e-7 && Math.abs(p.y - 600) < 1e-7);
    diameters.push(2 * p.radius);
  }
  assert.ok(diameters[0] > diameters[1] * 1.03);
});

test('every boundary ray of a rotated lunar ellipse is one angular radius from its centre', () => {
  const lunar = position('moon', new Date('2026-12-27T16:00:00Z'), camera);
  const p = projectSun(lunar, { ...wide, yaw: lunar.azimuth - 40, pitch: 12 }, width, height);
  const c = Math.cos(p.rotation), s = Math.sin(p.rotation);
  for (let angle = 0; angle < 360; angle += 15) {
    const u = p.majorRadius * Math.cos(angle * RAD);
    const v = p.radius * Math.sin(angle * RAD);
    const x = (p.x + u * c - v * s - width / 2) / 600;
    const y = (p.y + u * s + v * c - height / 2) / 600;
    const [dx, dy, dz] = p.direction;
    const separation = Math.acos((x * dx + y * dy + dz) / Math.hypot(x, y, 1));
    assert.ok(Math.abs(separation / RAD - lunar.angularRadius) < 1e-8);
  }
});

test('a translucent off-axis lunar texture preserves the lit fraction and uses the projected axes', t => {
  let texture, scale, rotation;
  const layer = {
    createImageData: (w, h) => ({ width: w, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: image => { texture = image; },
  };
  globalThis.document = { createElement: () => ({ getContext: () => layer }) };
  t.after(() => { delete globalThis.document; });
  const ctx = {
    canvas: { width, height },
    save() {}, restore() {}, translate() {}, drawImage() {}, fillRect() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    rotate: value => { rotation = value; },
    scale: (a, b) => { scale = [a, b]; },
  };
  const map = { width: 4, height: 2, data: new Uint8ClampedArray(32).fill(190) };
  for (const time of ['2026-03-20T18:30', '2026-06-21T20:00', '2026-12-24T20:00']) {
    const at = new Date(time + ':00+08:00');
    const sun = { ...solarPosition(at, camera.lat, camera.lng), at };
    const lunar = position('moon', at, camera);
    const settings = { ...wide, yaw: lunar.azimuth - 45, pitch: lunar.altitude - 10 };
    const p = projectSun(lunar, settings, width, height);
    drawMoon(ctx, map, { ...p, position: lunar }, sun, settings, 0.4);
    assert.deepEqual(scale, [p.majorRadius, p.radius]);
    assert.equal(rotation, p.rotation);
    let lit = 0, total = 0;
    for (let i = 3; i < texture.data.length; i += 4) {
      const alpha = texture.data[i];
      if (alpha === 201) lit++;
      if (alpha) total++;
      assert.ok(alpha === 0 || alpha === 102 || alpha === 201);
    }
    assert.ok(total > 0);
    assert.ok(Math.abs(lit / total - moonPhase(at).fraction) < 0.015, time);
  }
});
