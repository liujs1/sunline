import assert from 'node:assert/strict';
import test from 'node:test';
import { localFrame } from '../src/optics.js';
import { tianjinEye, tianjinEyeModels, tianjinEyePalette } from '../src/tianjin-eye.js';

test('Tianjin Eye faces the river camera with an open 110 m wheel and 48 upright cabins', () => {
  const camera = { lat: 39.148358, lng: 117.185078 };
  const local = localFrame(camera, 4, 324.077);
  assert.deepEqual(tianjinEyeModels(local, () => null), []);
  const [wheel] = tianjinEyeModels(local, () => 4);
  assert.equal(wheel.name, '天津之眼');
  assert.ok(Math.abs(wheel.distance - 688.03) < 0.1);
  assert.ok(Math.abs(wheel.x) < 0.05);
  assert.equal(wheel.height, 120);
  const roofs = wheel.faces.filter(face => face.material === 'eyeCanopy' && face.points[0][1] > wheel.y + 10);
  assert.equal(roofs.length, 48);
  for (const { points } of roofs) {
    const heights = points.map(p => p[1]);
    assert.ok(Math.max(...heights) - Math.min(...heights) < 0.01);
  }
  const rim = wheel.faces.filter(face => face.material === 'eyeRim').flatMap(face => face.points);
  assert.ok(Math.max(...rim.map(p => p[0])) > 50);
  assert.ok(Math.max(...rim.map(p => p[2])) - Math.min(...rim.map(p => p[2])) < 8);
  for (const { points, material } of wheel.faces) {
    assert.ok(tianjinEyePalette[material]);
    for (const [x, y, z] of points) {
      assert.ok(Math.hypot(x - wheel.x, z - wheel.z) <= wheel.radius);
      // The bridge footings sit on the local WGS84 tangent at their own coordinates.
      assert.ok(y >= wheel.y - 0.01 && y <= wheel.y + wheel.height + 0.01);
    }
  }
});

test('the wheel is seen edge-on from the centreline of Yongle Bridge', () => {
  const local = localFrame(tianjinEye, 4, 53.2);
  const [wheel] = tianjinEyeModels(local, () => 4);
  const rim = wheel.faces.filter(face => face.material === 'eyeRim').flatMap(face => face.points);
  assert.ok(Math.max(...rim.map(p => Math.abs(p[0]))) < 3);
  assert.ok(Math.max(...rim.map(p => Math.abs(p[2]))) > 50);
});
