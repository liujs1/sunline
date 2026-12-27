import assert from 'node:assert/strict';
import test from 'node:test';
import { findAlignments } from '../src/alignment.js';
import { destination, measure } from '../src/geo.js';
import { apparentAltitude, RAD } from '../src/optics.js';
import { skyAt } from '../src/planning.js';
import { solarPosition } from '../src/solar.js';

const camera = { lat: 39.91, lng: 116.4 };
const date = '2026-12-27';
const localDate = instant => new Date(+instant + 8 * 3600000).toISOString().slice(0, 10);

for (const [body, local, azimuth, altitude] of [
  ['sun', '2026-12-27T07:53:12', 123.2665209, 2.4476615],
  ['moon', '2026-12-27T20:58:12', 73.7832997, 0.5909701],
  ['moon', '2026-12-28T00:00:04', 103.1143186, 33.1232334],
  ['m81', '2026-06-21T23:59:57', 338.6419065, 28.3475877],
  ['m31', '2026-12-27T20:22:45', 283.0423509, 69.5270218],
]) {
  test(`recovers the ${body} alignment at Beijing time ${local}`, () => {
    const target = destination(camera, azimuth, 5);
    const results = findAlignments({ camera, target, body, date: local.slice(0, 10), altitude, days: 1 });
    assert.equal(results.length, 1);
    const [best] = results;
    assert.ok(best.instant instanceof Date);
    assert.ok(Math.abs(best.instant - new Date(local + '+08:00')) < 150, best.instant.toISOString());
    assert.ok(best.error < 0.0005, String(best.error));
    assert.ok(Math.abs(best.altitude - altitude) < 0.0005);
  });
}

test('a deep-sky match during twilight moves to the first dark instant', () => {
  const target = destination(camera, 9.4491155, 1);
  const [best] = findAlignments({ camera, target, body: 'm81', date, altitude: 20.4980658, days: 1 });
  const sun = solarPosition(best.instant, camera.lat, camera.lng);
  assert.ok(sun.altitude < -12 && sun.altitude > -12.001, String(sun.altitude));
  assert.ok(best.error > 1);
});

test('only visible deep-sky objects qualify, even when the search spans a short night', () => {
  const target = destination(camera, 180, 1);
  const results = findAlignments({ camera, target, body: 'm42', date: '2026-06-21', altitude: 25, days: 1 });
  assert.deepEqual(results, []);
});

test('finds a short window between the end of nautical twilight and the Pleiades setting', () => {
  const target = destination(camera, 303, 1);
  const [best] = findAlignments({ camera, target, body: 'm45', date: '2026-05-08', altitude: 0, days: 1 });
  assert.ok(best.instant > new Date('2026-05-08T20:20:00+08:00'));
  assert.ok(best.instant < new Date('2026-05-08T20:30:00+08:00'));
  assert.ok(solarPosition(best.instant, camera.lat, camera.lng).altitude < -12);
  assert.ok(best.altitude >= 0 && best.altitude < 0.1);
});

test('ranks at most eight distinct local days by actual great-circle angle', () => {
  const target = destination(camera, 359.98, 50);
  const altitude = 4;
  const body = 'moon';
  const results = findAlignments({ camera, target, body, date, altitude, days: 15 });
  assert.equal(results.length, 8);
  assert.equal(new Set(results.map(result => localDate(result.instant))).size, 8);
  let last = 0;
  for (const result of results) {
    const { instant, error } = result;
    assert.ok(localDate(instant) >= date && localDate(instant) < '2027-01-11');
    assert.ok(result.altitude >= 0);
    assert.ok(error >= last && error > 40);
    const sky = skyAt(body, instant, camera);
    const h = apparentAltitude(sky.altitude) * RAD;
    const delta = (sky.azimuth - measure(camera, target).bearing) * RAD;
    const dot = Math.sin(h) * Math.sin(altitude * RAD) + Math.cos(h) * Math.cos(altitude * RAD) * Math.cos(delta);
    assert.ok(Math.abs(error - Math.acos(dot) / RAD) < 1e-7);
    last = error;
  }
});

test('invalid calendar dates cannot silently start the search in a different month', () => {
  const target = destination(camera, 160, 1);
  assert.throws(() => findAlignments({ camera, target, body: 'sun', date: '2026-02-29', altitude: 5 }), RangeError);
});
