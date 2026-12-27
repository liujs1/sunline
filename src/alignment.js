import { measure } from './geo.js';
import { apparentAltitude, RAD } from './optics.js';
import { atMinute, skyAt } from './planning.js';
import { solarPosition } from './solar.js';

const DAY = 86_400_000;
const STEP = 30 * 60_000;

// Split at visibility transitions and retain the last millisecond on the
// allowed side. Clipping darkness first also catches a short interval between
// twilight and the target setting, even when both fall in the same time step.
function windows(times, allowed) {
  const groups = [];
  let inside = allowed(times[0]);
  let group = inside ? [times[0]] : [];
  for (let i = 1; i < times.length; i++) {
    const next = allowed(times[i]);
    if (inside !== next) {
      let good = inside ? times[i - 1] : times[i];
      let bad = inside ? times[i] : times[i - 1];
      while (Math.abs(good - bad) > 1) {
        const middle = Math.floor((good + bad) / 2);
        if (allowed(middle)) good = middle;
        else bad = middle;
      }
      group.push(good);
      if (inside) {
        groups.push(group);
        group = [];
      }
      inside = next;
    }
    if (inside) group.push(times[i]);
  }
  if (group.length) groups.push(group);
  return groups;
}

// Golden-section search within the two samples bracketing a local minimum.
// The sampled endpoint itself may be optimal (midnight, rise, set or dusk).
function refine(left, right, sample) {
  const ratio = (Math.sqrt(5) - 1) / 2;
  let a = sample(Math.round(right - ratio * (right - left)));
  let b = sample(Math.round(left + ratio * (right - left)));
  while (right - left > 25) {
    if (a.error < b.error) {
      right = +b.instant;
      b = a;
      a = sample(Math.round(right - ratio * (right - left)));
    } else {
      left = +a.instant;
      a = b;
      b = sample(Math.round(left + ratio * (right - left)));
    }
  }
  return a.error < b.error ? a : b;
}

function closestOnArc(arc, sample) {
  let best = sample(arc[0]);
  for (let i = 0; i < arc.length; i++) {
    const point = sample(arc[i]);
    const left = arc[i - 1] ?? arc[i];
    const right = arc[i + 1] ?? arc[i];
    if (point.error > sample(left).error || point.error > sample(right).error) continue;
    const refined = refine(left, right, sample);
    const candidate = refined.error < point.error ? refined : point;
    if (candidate.error < best.error) best = candidate;
  }
  return best;
}

/** Rank visible centre positions, at most one per civil day in UTC+8.
 * Both altitude and the returned error are in degrees, using the same
 * apparent sky as the viewfinder. Foreground terrain is not part of the fit.
 */
export function findAlignments({ camera, target, body, date, altitude, days = 365 }) {
  const start = +atMinute(date, 0);
  if (!Number.isFinite(start) || new Date(start + 8 * 3600000).toISOString().slice(0, 10) !== date) {
    throw new RangeError('Expected a valid YYYY-MM-DD date');
  }
  if (!Number.isInteger(days) || days < 0 || !Number.isFinite(altitude) || Math.abs(altitude) > 90) {
    throw new RangeError('Expected a whole number of days and altitude in [-90°, 90°]');
  }
  const { distance, bearing } = measure(camera, target);
  if (!(distance > 0)) return [];
  const deepSky = body !== 'sun' && body !== 'moon';
  const dark = (ms) => solarPosition(new Date(ms), camera.lat, camera.lng).altitude < -12;
  const cosTarget = Math.cos(altitude * RAD);
  const cache = new Map();
  function sample(ms) {
    const known = cache.get(ms);
    if (known) return known;
    const instant = new Date(ms);
    const sky = skyAt(body, instant, camera);
    const height = apparentAltitude(sky.altitude);
    // Haversine is stable for tiny angular separations and across true north.
    const halfAz = ((sky.azimuth - bearing) * RAD) / 2;
    const halfAlt = ((height - altitude) * RAD) / 2;
    const hav = Math.sin(halfAlt) ** 2 + cosTarget * Math.cos(height * RAD) * Math.sin(halfAz) ** 2;
    const error = height < 0 ? Infinity : (2 * Math.asin(Math.sqrt(Math.min(1, hav)))) / RAD;
    const result = { instant, azimuth: sky.azimuth, altitude: height, error };
    cache.set(ms, result);
    return result;
  }

  const results = [];
  for (let day = 0; day < days; day++) {
    cache.clear();
    const midnight = start + day * DAY;
    const times = [];
    for (let ms = midnight; ms < midnight + DAY; ms += STEP) times.push(ms);
    times.push(midnight + DAY - 1);
    const periods = deepSky ? windows(times, dark) : [times];
    const arcs = periods.flatMap((period) => windows(period, (ms) => sample(ms).altitude >= 0));
    let best;
    for (const arc of arcs) {
      const candidate = closestOnArc(arc, sample);
      if (!best || candidate.error < best.error) best = candidate;
    }
    if (best) results.push(best);
  }
  return results.sort((a, b) => a.error - b.error || a.instant - b.instant).slice(0, 8);
}
