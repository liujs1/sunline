import assert from 'node:assert/strict';
import test from 'node:test';
import { bodies, dayEvents, equatorial, moonPhase, position } from '../src/astronomy.js';

const beijing = { lat: 39.91, lng: 116.4 };
const shanghai = { lat: 31.23, lng: 121.47 };

// US Naval Observatory, UTC+8. Substitute the date and coordinates for each row.
// https://aa.usno.navy.mil/api/rstt/oneday?date=2026-12-27&coords=39.91,116.40&tz=8
for (const [city, point, id, date, rise, transit, set] of [
  ['Beijing', beijing, 'moon', '2026-03-20', '06:38', '13:13', '20:02'],
  ['Beijing', beijing, 'moon', '2026-06-21', '11:33', '17:51', '23:58'],
  ['Beijing', beijing, 'moon', '2026-06-22', '12:38', '18:34', null],
  ['Beijing', beijing, 'moon', '2026-12-24', '16:55', null, '07:51'],
  ['Beijing', beijing, 'moon', '2026-12-27', '20:53', '02:58', '10:08'],
  ['Shanghai', shanghai, 'moon', '2026-12-27', '20:44', '02:37', '09:31'],
  ['Beijing', beijing, 'sun', '2026-06-21', '04:46', '12:16', '19:46'],
  ['Shanghai', shanghai, 'sun', '2026-12-27', '06:51', '11:55', '16:59'],
]) {
  test(`${city} ${id} events match USNO for the local day ${date}`, () => {
    const events = dayEvents(id, date, point);
    for (const [key, time] of Object.entries({ rise, transit, set })) {
      if (!time) {
        assert.equal(events[key], null, key);
        continue;
      }
      const reference = new Date(`${date}T${time}:00+08:00`);
      assert.ok(events[key] instanceof Date, key);
      assert.ok(Math.abs(events[key] - reference) < 60_000, `${key} at ${events[key].toISOString()}`);
    }
  });
}

test('lunar elongation and illuminated area agree with USNO phases', () => {
  for (const [time, name, degrees, fraction] of [
    ['2026-03-19T09:23', '新月', 0, 0],
    ['2026-06-22T05:55', '上弦月', 90, 0.5],
    ['2026-12-24T09:28', '满月', 180, 1],
  ]) {
    const phase = moonPhase(new Date(`${time}:00+08:00`));
    assert.equal(phase.name, name);
    assert.ok(phase.angle >= 0 && phase.angle < 360);
    assert.ok(Math.abs((phase.angle - degrees + 540) % 360 - 180) < 0.05);
    assert.ok(Math.abs(phase.fraction - fraction) < 0.005);
  }
  const waning = moonPhase(new Date('2026-12-27T12:00:00+08:00'));
  assert.equal(waning.name, '亏凸月');
  assert.equal(Math.round(waning.fraction * 100), 86);
});

test('a circumpolar galaxy has a transit but no rise or set in Beijing', () => {
  const { rise, set, transit } = dayEvents('m81', '2026-12-27', beijing);
  assert.equal(rise, null);
  assert.equal(set, null);
  assert.ok(transit instanceof Date);
  const { altitude } = position('m81', transit, beijing);
  assert.ok(altitude > 60 && altitude < 62);
});

// Independent PyEphem 4.2.1 calculation, ephem.Observer.pressure = 0,
// ephem.FixedBody._epoch = ephem.J2000, Beijing, instants in UTC.
for (const [id, time, azimuth, altitude] of [
  ['milkyway', '2026-06-21T16:00:00Z', 179.456, 21.069],
  ['m31', '2026-12-27T12:00:00Z', 282.274, 73.790],
  ['m42', '2026-12-27T12:00:00Z', 120.847, 24.360],
  ['m81', '2026-12-27T12:00:00Z', 21.308, 28.245],
  ['moon', '2026-06-21T16:00:00Z', 268.974, -1.216],
]) {
  test(`${id} topocentric direction at ${time} agrees with PyEphem`, () => {
    const instant = new Date(time);
    const actual = position(id, instant, beijing);
    assert.ok(Math.abs(actual.azimuth - azimuth) < 0.03, String(actual.azimuth));
    assert.ok(Math.abs(actual.altitude - altitude) < 0.03, String(actual.altitude));
    if (id === 'moon') {
      assert.ok(actual.distanceKm > 350_000 && actual.distanceKm < 415_000);
      assert.ok(actual.angularRadius > 0.23 && actual.angularRadius < 0.29);
    } else {
      const { ra, dec } = bodies.find(body => body.id === id);
      const rotated = equatorial(ra, dec, instant, beijing);
      assert.ok(Math.abs(rotated.azimuth - azimuth) < 0.04, String(rotated.azimuth));
      assert.ok(Math.abs(rotated.altitude - altitude) < 0.04, String(rotated.altitude));
    }
  });
}

test('catalogue positions are measured clockwise from true north', () => {
  const instant = new Date('2026-12-27T20:00:00+08:00');
  const required = ['sun', 'moon', 'milkyway', 'm31', 'm33', 'm81', 'm42', 'm45', 'm51'];
  for (const id of required) {
    assert.ok(bodies.find(body => body.id === id)?.name, id);
    const { azimuth, altitude } = position(id, instant, beijing);
    assert.ok(azimuth >= 0 && azimuth < 360, id);
    assert.ok(altitude >= -90 && altitude <= 90, id);
  }
  const pole = equatorial(0, 90, instant, beijing);
  assert.ok(Math.min(pole.azimuth, 360 - pole.azimuth) < 0.25);
  assert.ok(Math.abs(pole.altitude - beijing.lat) < 0.2);
});

test('invalid civil dates and unknown objects cannot select a different target', () => {
  assert.throws(() => dayEvents('moon', '2026-02-29', beijing), RangeError);
  assert.throws(() => position('unknown', new Date(), beijing), RangeError);
});
