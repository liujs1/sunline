import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldOfView, projectSun, localFrame, apparentAltitude } from '../src/optics.js';
import { destination } from '../src/geo.js';

test('a 50 mm lens on 36×24 mm has a 39.6° by 27° field; crop and focal length are equivalent', () => {
  const fov = fieldOfView(50, 1);
  assert.ok(Math.abs(fov.x - 39.598) < 0.01 && Math.abs(fov.y - 26.991) < 0.01);
  assert.deepEqual(fieldOfView(50, 1.5), fieldOfView(75, 1));
});
test('a centered solar disk takes twice the sensor width when focal length doubles', () => {
  const sun = { azimuth: 120, altitude: 7 };
  const config = { focal: 200, crop: 1, yaw: 120, pitch: apparentAltitude(7) };
  const a = projectSun(sun, config, 1200, 800);
  const b = projectSun(sun, { ...config, focal: 400 }, 1200, 800);
  assert.ok(Math.abs(a.x - 600) < 0.01 && Math.abs(a.y - 400) < 0.01);
  assert.ok(Math.abs(a.radius * 2 - 62) < 0.3);
  assert.ok(Math.abs(b.radius / a.radius - 2) < 0.001);
});
test('WGS84 local axis stays centered at 30 km and includes earth curvature', () => {
  const p = { lat: 39.91, lng: 116.41 },
    target = destination(p, 120, 30);
  const toView = localFrame(p, 50, 120);
  const [x, y, z] = toView(target.lat, target.lng, 50);
  assert.ok(Math.abs(x) < 0.03 && Math.abs(z - 30000) < 0.4 && y < -69 && y > -72);
});
