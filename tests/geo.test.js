import assert from 'node:assert/strict';
import test from 'node:test';
import { destination, measure, planShot, sightLine } from '../src/geo.js';
import { sunrise } from '../src/solar.js';

const center = { lat: 39.91, lng: 116.4 };
const angleError = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// Independent reference: Python GeographicLib 2.1, Geodesic.WGS84.Direct(
// 39.91, 116.4, bearing, km * 1000). Last column is (azi2 + 180) % 360.
const samples = [
  [0, 30, 40.180183861042, 116.4, 180],
  [45, 12, 39.986378287915, 116.499346667732, 225.0637899861],
  [90, 30, 39.90946924629, 116.750851334965, 270.2250996026],
  [135, 2.3, 39.895351001872, 116.419016231951, 315.0121986364],
  [180, 15.4, 39.771300711838, 116.4, 0],
  [225, 30, 39.718679236572, 116.152596385251, 44.8415866133],
  [270, 0.1, 39.909999994103, 116.398830489533, 89.9992496614],
  [315, 19, 40.030892439988, 116.242598924486, 134.898886653],
];

test('WGS84 direct, inverse and back bearings agree with GeographicLib', () => {
  for (const [bearing, km, lat, lng, back] of samples) {
    const point = destination(center, bearing, km);
    assert.ok(Math.abs(point.lat - lat) < 1e-8, String(bearing));
    assert.ok(Math.abs(point.lng - lng) < 1e-8, String(bearing));
    const forward = measure(center, { lat, lng });
    assert.ok(Math.abs(forward.distance - km) < 1e-6);
    assert.ok(angleError(forward.bearing, bearing) < 1e-6);
    assert.ok(angleError(measure({ lat, lng }, center).bearing, back) < 1e-6);
  }
});

test('dragging the camera onto the target gives zero distance', () => {
  assert.equal(measure(center, center).distance, 0);
});

test('the projected reverse guide passes through the camera at street zoom', () => {
  for (const km of [0.1, 7.283, 30]) {
    const shot = planShot(center, '2026-03-20', km);
    const path = sightLine(center, shot.reverse, { km, point: shot.camera });
    // Project the nearest segment at z18; allow less than one CSS pixel.
    const px = (p) => [
      (p.lng * 2 ** 26) / 360,
      (Math.asinh(Math.tan((p.lat * Math.PI) / 180)) * 2 ** 26) / (2 * Math.PI),
    ];
    const [cx, cy] = px(shot.camera);
    const vertices = path.map(px);
    const gaps = vertices.slice(1).map(([x, y], i) => {
      const [u, v] = vertices[i];
      const t = Math.max(
        0,
        Math.min(1, ((cx - u) * (x - u) + (cy - v) * (y - v)) / ((x - u) ** 2 + (y - v) ** 2)),
      );
      return Math.hypot(cx - u - t * (x - u), cy - v - t * (y - v));
    });
    assert.ok(Math.min(...gaps) < 0.5);
  }
});

test('camera points at its local sunrise; target continues the same geodesic', () => {
  for (const date of ['2026-03-20', '2026-06-21', '2026-09-23', '2026-12-22']) {
    for (const km of [0.1, 0.5, 1, 3.8, 10, 20, 30]) {
      const shot = planShot(center, date, km);
      const { camera, azimuth, reverse, targetAzimuth } = shot;
      const rise = sunrise(date, camera.lat, camera.lng);
      assert.equal(shot.time, rise.time);
      assert.equal(shot.instant.getTime(), rise.instant.getTime());
      assert.ok(angleError(azimuth, rise.azimuth) < 1e-6);
      assert.ok(angleError(measure(camera, center).bearing, azimuth) < 1e-6);
      assert.ok(angleError(measure(center, camera).bearing, reverse) < 1e-6);
      assert.ok(Math.abs(measure(camera, center).distance - km) < 1e-6);
      const beyondTarget = destination(camera, azimuth, km + 5);
      const continuation = destination(center, targetAzimuth, 5);
      assert.ok(measure(beyondTarget, continuation).distance < 1e-6);
    }
  }
});
