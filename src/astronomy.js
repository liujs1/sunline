import {
  Body,
  C_AUDAY,
  DefineStar,
  Equator,
  HelioState,
  Horizon,
  HorizonFromVector,
  Illumination,
  KM_PER_AU,
  MakeTime,
  MoonPhase,
  Observer,
  RotateVector,
  Rotation_EQJ_HOR,
  SearchHourAngle,
  SearchRiseSet,
  Spherical,
  VectorFromSphere,
} from 'astronomy-engine';

// Fixed targets are J2000 catalogue centres. RA is in hours, Dec in degrees.
// The Galactic Centre is marked by Sagittarius A*. Distances are in light years.
export const bodies = [
  { id: 'sun', name: '太阳', body: Body.Sun, radiusKm: 695700 },
  { id: 'moon', name: '月亮', body: Body.Moon, radiusKm: 1737.4 },
  { id: 'milkyway', name: '银河中心', body: Body.Star1, ra: 17.761122, dec: -29.007806, ly: 26700 },
  { id: 'm31', name: '仙女座星系', body: Body.Star2, ra: 0.712306, dec: 41.269167, ly: 2540000 },
  { id: 'm33', name: '三角座星系', body: Body.Star3, ra: 1.564139, dec: 30.660222, ly: 2730000 },
  { id: 'm81', name: '波德星系', body: Body.Star4, ra: 9.925889, dec: 69.065278, ly: 11800000 },
  { id: 'm42', name: '猎户座大星云', body: Body.Star5, ra: 5.588139, dec: -5.391111, ly: 1340 },
  { id: 'm45', name: '昴星团', body: Body.Star6, ra: 3.783333, dec: 24.116667, ly: 444 },
  { id: 'm51', name: '涡状星系', body: Body.Star7, ra: 13.497972, dec: 47.195278, ly: 23000000 },
];

for (const target of bodies) {
  if (target.ly) DefineStar(target.body, target.ra, target.dec, target.ly);
}

function targetById(id) {
  const target = bodies.find((item) => item.id === id);
  if (!target) throw new RangeError(`Unknown celestial body: ${id}`);
  return target;
}

function observerAt({ lat, lng }) {
  return new Observer(lat, lng, 0);
}

/** Topocentric, clockwise from true north. Altitude is geometric, in degrees. */
export function position(id, instant, point) {
  const target = targetById(id);
  const time = MakeTime(instant);
  const observer = observerAt(point);
  // Equator of date, with observer parallax, precession, nutation and aberration.
  const { ra, dec, dist } = Equator(target.body, time, observer, true, true);
  const { azimuth, altitude } = Horizon(time, observer, ra, dec);
  if (!target.radiusKm) return { azimuth, altitude };
  const distanceKm = dist * KM_PER_AU;
  const angularRadius = (Math.asin(target.radiusKm / distanceKm) * 180) / Math.PI;
  return { azimuth, altitude, distanceKm, angularRadius };
}

/** Rotate a J2000 sky direction (hours, degrees) into the local geometric sky. */
export function equatorial(raHours, decDeg, instant, point) {
  const time = MakeTime(instant);
  const direction = VectorFromSphere(new Spherical(decDeg, raHours * 15, 1), time);
  const rotation = Rotation_EQJ_HOR(time, observerAt(point));
  const { lon, lat } = HorizonFromVector(RotateVector(rotation, direction), null);
  return { azimuth: lon, altitude: lat };
}

// Same annual aberration term as Equator(..., true, true) for distant
// targets. Add this J2000 velocity in units of c to each catalogue unit ray.
export function annualAberration(instant) {
  const { vx, vy, vz } = HelioState(Body.Earth, instant);
  return [vx / C_AUDAY, vy / C_AUDAY, vz / C_AUDAY];
}

/** First rise, upper transit and set within a civil day in China (UTC+8). */
export function dayEvents(id, dateISO, point) {
  const { body } = targetById(id);
  const observer = observerAt(point);
  const midnight = new Date(`${dateISO}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== dateISO) {
    throw new RangeError('Expected a valid YYYY-MM-DD date');
  }
  const start = new Date(midnight.getTime() - 8 * 3600_000);
  const end = start.getTime() + 24 * 3600_000;
  function withinDay(event) {
    return event && event.date >= start && event.date < end ? event.date : null;
  }
  // Rise/set include standard 34′ refraction and the Sun/Moon's varying radius.
  return {
    rise: withinDay(SearchRiseSet(body, observer, 1, start, 1)),
    transit: withinDay(SearchHourAngle(body, observer, 0, start).time),
    set: withinDay(SearchRiseSet(body, observer, -1, start, 1)),
  };
}

const principalPhases = ['新月', '上弦月', '满月', '下弦月'];
const intermediatePhases = ['蛾眉月', '盈凸月', '亏凸月', '残月'];

/** Elongation from new Moon toward full Moon, plus physical illuminated fraction. */
export function moonPhase(instant) {
  const time = MakeTime(instant);
  const angle = MoonPhase(time);
  const fraction = Illumination(Body.Moon, time).phase_fraction;
  // Use the principal phase name within ±6° (roughly half a day each side).
  const quarter = Math.round(angle / 90);
  const name =
    Math.abs(angle - quarter * 90) <= 6
      ? principalPhases[quarter % 4]
      : intermediatePhases[Math.floor(angle / 90)];
  return { fraction, angle, name };
}
