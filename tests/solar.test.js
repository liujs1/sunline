import assert from 'node:assert/strict';
import test from 'node:test';
import { solarPosition, sunrise } from '../src/solar.js';

const lat = 39.91;
const lng = 116.4;

// US Naval Observatory, Beijing, UTC+8. Substitute each date in the two tables:
// https://aa.usno.navy.mil/api/rstt/oneday?date=2026-03-20&coords=39.91,116.40&tz=8
// https://aa.usno.navy.mil/calculated/altaz?body=10&date=2026-03-20&intv_mag=1&lat=39.91&lon=116.40&label=Beijing&tz=8&tz_sign=1&submit=Get+Data
// Azimuth is tabulated at the whole minute of sunrise, to the nearest 0.1°.
for (const [date, time, azimuth] of [
  ['2026-03-20', '06:19', 89.7],
  ['2026-06-21', '04:46', 58.0],
  ['2026-09-23', '06:03', 89.3],
  ['2026-12-22', '07:33', 120.5],
  ['2026-12-26', '07:34', 120.3],
]) {
  test(`Beijing sunrise matches USNO on ${date}`, () => {
    const rise = sunrise(date, lat, lng);
    const reference = new Date(`${date}T${time}:00+08:00`);
    assert.ok(Math.abs(rise.instant - reference) < 60_000, rise.instant.toISOString());
    assert.equal(rise.time, time);
    assert.ok(Math.abs(rise.azimuth - azimuth) < 0.15, String(rise.azimuth));
    const atMinute = solarPosition(reference, lat, lng);
    assert.ok(Math.abs(atMinute.azimuth - azimuth) < 0.08, String(atMinute.azimuth));
    const atRise = solarPosition(rise.instant, lat, lng);
    assert.ok(Math.abs(atRise.altitude + 50 / 60) < 0.001, String(atRise.altitude));
  });
}

test('afternoon Sun is west of south, with altitude measured above the horizon', () => {
  const instant = new Date('2026-06-21T14:00:00+08:00');
  const { azimuth, altitude } = solarPosition(instant, lat, lng);
  assert.ok(Math.abs(azimuth - 240.8) < 0.08);
  assert.ok(Math.abs(altitude - 62.6) < 0.1);
});

test('invalid calendar dates cannot silently select another morning', () => {
  assert.throws(() => sunrise('2026-02-29', lat, lng), RangeError);
});
