import { destination, measure } from './geo.js';
import { RAD } from './optics.js';

/**
 * A level, rectilinear camera. 'portion' is the subject's height as a percentage
 * of the oriented photo's height, center its horizontal position in [0, 1].
 * A 35 mm-equivalent focal length preserves the diagonal field of view.
 */
export function estimateCamera({ target, heading, focal, height, portion, aspect, center = 0.5 }) {
  if (![target?.lat, target?.lng, heading, focal, height, portion, aspect, center].every(Number.isFinite))
    return null;
  if (
    focal <= 0 ||
    height <= 0 ||
    aspect <= 0 ||
    portion <= 0 ||
    portion > 100 ||
    heading < 0 ||
    heading > 360 ||
    center < 0 ||
    center > 1
  )
    return null;

  const sensorHeight = Math.hypot(36, 24) / Math.hypot(1, aspect);
  const offset = Math.atan(((center - 0.5) * aspect * sensorHeight) / focal);
  const depth = (focal * height) / ((sensorHeight * portion) / 100);
  const distance = depth / Math.cos(offset) / 1000;
  if (!Number.isFinite(distance) || distance <= 0) return null;

  // The heading is measured at the camera. Solve the back azimuth at the
  // landmark, accounting for meridian convergence on longer sight lines.
  const bearing = heading + offset / RAD;
  let reverse = bearing + 180;
  let camera;
  for (let i = 0; i < 6; i++) {
    camera = destination(target, reverse, distance);
    const error = ((bearing - measure(camera, target).bearing + 540) % 360) - 180;
    if (Math.abs(error) < 1e-8) return camera;
    reverse += error;
  }
  return null;
}
