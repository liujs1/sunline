import test from 'node:test';
import assert from 'node:assert/strict';
import { calcShot, moveCamera, setDistance, pickTime, atMinute, wrapDelta } from '../src/planning.js';
import { destination, measure } from '../src/geo.js';
import { landmarks } from '../src/landmarks.js';
const plan = () => ({
  target: landmarks[0],
  date: '2026-12-27',
  event: 'rise',
  body: 'sun',
  minutes: 450,
  distance: 3.5,
  snap: true,
  backward: true,
});
test('a free camera can face north at the old target and move without snapping or changing heading', () => {
  const s = { ...plan(), camera: { ...landmarks[0] }, freeBearing: 0 };
  const start = calcShot(s);
  assert.equal(start.bearing, 0);
  assert.equal(start.targetAzimuth, start.azimuth);
  const p = destination(s.target, start.reverse, 0.3);
  assert.equal(moveCamera(s, p, 0, true), false);
  assert.deepEqual(s.camera, p);
  s.date = '2026-06-21';
  s.freeBearing = 361.5;
  const next = calcShot(s);
  assert.equal(next.bearing, 1.5);
  assert.equal(next.targetAzimuth, next.azimuth);
  assert.ok(Math.abs(wrapDelta(next.reverse - next.azimuth - 180)) < 1e-7);
  assert.ok(Math.abs(next.azimuth - start.azimuth) > 50);
});
test('a camera dragged across the ray can stay on either side and is pinned across dates', () => {
  const s = plan();
  const moved = destination(s.target, 200, 4.32);
  moveCamera(s, moved, 250, false);
  const shot = calcShot(s);
  s.date = '2026-06-21';
  const summer = calcShot(s);
  assert.deepEqual(summer.camera, moved);
  assert.ok(Math.abs(summer.azimuth - shot.azimuth) > 60);
  assert.ok(Math.abs(shot.bearing - measure(moved, s.target).bearing) < 1e-5);
  setDistance(s, 6);
  assert.ok(Math.abs(measure(s.target, s.camera).bearing - 200) < 1e-6);
});
test('snap has a release margin, is bypassable, and ignores the forward half', () => {
  const s = plan(),
    dir = calcShot(s).reverse;
  const moved = destination(s.target, dir + 0.5, 2);
  moveCamera(s, moved, 8, false);
  assert.equal(s.camera, null);
  moveCamera(s, moved, 17, true);
  assert.equal(s.camera, null);
  moveCamera(s, moved, 17, false);
  assert.deepEqual(s.camera, moved);
  moveCamera(s, moved, 8, false, true);
  assert.deepEqual(s.camera, moved);
  const opposite = destination(s.target, dir - 180, 2);
  moveCamera(s, opposite, 0, false);
  assert.deepEqual(s.camera, opposite);
});
test('UTC+8 midnight, fixed-camera events and azimuth wrap are unambiguous', () => {
  assert.equal(atMinute('2027-01-01', 0).toISOString(), '2026-12-31T16:00:00.000Z');
  assert.equal(wrapDelta(1 - 359), 2);
  const s = plan();
  s.body = 'moon';
  s.event = 'rise';
  assert.match(pickTime(s, s.target).instant.toISOString(), /^2026-12-27T12:5/);
});
test('selected body, including nocturnal deep sky objects, stays in line at 20 km', () => {
  for (const body of ['moon', 'milkyway', 'm31', 'm42', 'sun']) {
    const s = { ...plan(), body, event: 'manual', minutes: 1320, distance: 20 };
    const shot = calcShot(s);
    assert.ok(Math.abs(wrapDelta(measure(shot.camera, s.target).bearing - shot.azimuth)) < 0.001, body);
  }
});
test('pinning a distant camera leaves the reverse guide unchanged', () => {
  const s = { ...plan(), distance: 65.5, body: 'moon' };
  const before = calcShot(s);
  s.camera = before.camera;
  assert.ok(Math.abs(wrapDelta(calcShot(s).reverse - before.reverse)) < 0.00001);
});
