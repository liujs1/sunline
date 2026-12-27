import { dayEvents, position, bodies } from './astronomy.js';
import { destination, measure, planShot } from './geo.js';
import { solarPosition, sunrise } from './solar.js';

export const wrap = (deg) => ((deg % 360) + 360) % 360;
export const wrapDelta = (deg) => wrap(deg + 180) - 180;
export const clamp = (number, lo, hi) => Math.min(hi, Math.max(lo, number));
export const clock = (date) =>
  new Date(Math.round(+date / 60000) * 60000 + 8 * 3600000).toISOString().slice(11, 16);
export const atMinute = (date, m) => new Date(Date.parse(date + 'T00:00:00+08:00') + m * 60000);
export const minuteOf = (date, instant) =>
  clamp(Math.round((instant - atMinute(date, 0)) / 60000), 0, 1439);
export const bodyName = (id) => bodies.find((o) => o.id === id)?.name;
export const skyAt = (id, instant, point) =>
  id === 'sun' ? solarPosition(instant, point.lat, point.lng) : position(id, instant, point);

export function eventsFor(body, date, point) {
  const events = dayEvents(body, date, point);
  if (body === 'sun') events.rise = sunrise(date, point.lat, point.lng).instant;
  return events;
}
export function pickTime(state, point) {
  const { body, date, event, minutes } = state;
  if (event === 'manual') return { instant: atMinute(date, minutes), fallback: false };
  const instant =
    body === 'sun' && event === 'rise'
      ? sunrise(date, point.lat, point.lng).instant
      : dayEvents(body, date, point)[event];
  return instant ? { instant, fallback: false } : { instant: atMinute(date, minutes), fallback: true };
}

function aligned(state) {
  const { target, date, distance, body, event } = state;
  if (body === 'sun' && event === 'rise') {
    const shot = planShot(target, date, distance);
    return { ...shot, ...skyAt(body, shot.instant, shot.camera), fallback: false };
  }
  let timing = pickTime(state, target);
  let reverse = wrap(skyAt(body, timing.instant, target).azimuth + 180);
  // Solve at the actual camera. At long distances the local north vectors
  // and the rising times at the camera and the building are different.
  let best;
  for (let i = 0; i < 7; i++) {
    const camera = destination(target, reverse, distance);
    timing = pickTime(state, camera);
    const sky = skyAt(body, timing.instant, camera);
    const residual = wrapDelta(sky.azimuth - measure(camera, target).bearing);
    if (!best || Math.abs(residual) < best.error) {
      best = {
        ...timing,
        ...sky,
        camera,
        reverse,
        targetAzimuth: wrap(reverse + 180),
        error: Math.abs(residual),
      };
    }
    if (Math.abs(residual) < 1e-6) break;
    reverse = wrap(reverse + residual);
  }
  return best;
}

export function calcShot(state) {
  const { target, camera, body } = state;
  if (Number.isFinite(state.freeBearing)) {
    const timing = pickTime(state, camera);
    const sky = skyAt(body, timing.instant, camera);
    const bearing = wrap(state.freeBearing);
    return {
      ...timing, ...sky, camera, bearing, targetAzimuth: sky.azimuth,
      reverse: wrap(sky.azimuth + 180), delta: wrapDelta(sky.azimuth - bearing),
      time: clock(timing.instant),
    };
  }
  let shot;
  if (camera) {
    const timing = pickTime(state, camera);
    const sky = skyAt(body, timing.instant, camera);
    // Transport the observer's direction to the target's local north.
    const delta = wrapDelta(sky.azimuth - measure(camera, target).bearing);
    const reverse = wrap(measure(target, camera).bearing + delta);
    shot = { ...timing, ...sky, camera, reverse, targetAzimuth: wrap(reverse + 180) };
  } else shot = aligned(state);
  const bearing = measure(shot.camera, target).bearing;
  return { ...shot, bearing, delta: wrapDelta(shot.azimuth - bearing), time: clock(shot.instant) };
}

export function setDistance(state, value) {
  state.distance = Math.max(0.01, Math.round(value * 1000) / 1000);
  if (state.camera)
    state.camera = destination(state.target, measure(state.target, state.camera).bearing, state.distance);
}

// Pixel thresholds keep magnet behaviour identical at city and street zoom.
// The wider release zone prevents oscillation at the edge of the magnet.
export function moveCamera(state, point, gap, wasSnapped, bypass = false) {
  if (Number.isFinite(state.freeBearing)) {
    state.camera = { lat: point.lat, lng: point.lng };
    return false;
  }
  const polar = measure(state.target, point);
  const distance = Math.max(0.01, Math.round(polar.distance * 1000) / 1000);
  const canSnap = state.snap && state.backward && !bypass && gap <= (wasSnapped ? 22 : 12);
  const reverse = state.shot?.reverse ?? calcShot(state).reverse;
  const snap = canSnap && Math.abs(wrapDelta(polar.bearing - reverse)) < 90;
  state.distance = distance;
  state.camera = snap
    ? null
    : polar.distance < 0.01
      ? destination(state.target, polar.bearing, distance)
      : { lat: point.lat, lng: point.lng };
  return snap;
}
