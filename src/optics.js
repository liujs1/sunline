import { position } from './astronomy.js';

export const RAD = Math.PI / 180;
// Rectilinear 3:2 sensor. The frame width, in physical pixels, includes
// neither the viewfinder controls nor the metadata strip in a PNG export.
export function focalPixels(width, focal, crop = 1) {
  return (width * focal) / (36 / crop);
}
// Leave framing room on both sides of a 24 mm full-frame lens.
export const SCENE_HALF_ANGLE = 60;
export function fieldOfView(focal, crop) {
  const halfAngle = (halfSize) => (2 * Math.atan(halfSize / (focal * crop))) / RAD;
  return { x: halfAngle(18), y: halfAngle(12) };
}

// NOAA refraction curve above the horizon. Near sunrise interpolate to the
// same 34 arcmin of refraction used when deriving the time of first contact.
export function apparentAltitude(h) {
  if (h > 85) return h;
  const tangent = Math.tan(h * RAD);
  if (h > 5) return h + (58.1 / tangent - 0.07 / tangent ** 3 + 0.000086 / tangent ** 5) / 3600;
  if (h < -0.575) return h + 34 / 60 + 0.008 * Math.max(0, (h + 50 / 60) / (0.833333 - 0.575));
  return h + (1735 - 518.2 * h + 103.4 * h * h - 12.79 * h ** 3 + 0.711 * h ** 4) / 3600;
}

/** Unit ray and projected centre in camera axes (right, down, forward). */
export function projectDirection(body, settings, width, height) {
  const az = (body.azimuth - settings.yaw) * RAD;
  const alt = apparentAltitude(body.altitude) * RAD;
  const pitch = settings.pitch * RAD;
  const forward = Math.cos(az) * Math.cos(alt);
  const up = Math.sin(alt);
  const depth = forward * Math.cos(pitch) + up * Math.sin(pitch);
  const right = Math.cos(alt) * Math.sin(az);
  const down = forward * Math.sin(pitch) - up * Math.cos(pitch);
  const pixels = focalPixels(width, settings.focal, settings.crop);
  const x = width / 2 + (pixels * right) / depth;
  const y = height / 2 + (pixels * down) / depth;
  return { x, y, depth, altitude: alt / RAD, pixels, direction: [right, down, depth] };
}

/** Intersect the circular cone of limb rays with the flat sensor. Off axis
 * the centre of the ellipse is slightly beyond the projected central ray. */
export function projectSun(sun, settings, width, height) {
  const point = projectDirection(sun, settings, width, height);
  const {
    depth,
    pixels,
    direction: [right, down],
  } = point;
  // The caller supplies the NOAA centre. Use the ephemeris only for distance.
  const angularRadius =
    sun.angularRadius ??
    (sun.at && settings.camera ? position('sun', sun.at, settings.camera).angularRadius : 16 / 60);
  const half = angularRadius * RAD;
  const sine = Math.sin(half);
  const denominator = depth * depth - sine * sine;
  if (depth <= sine) return { ...point, radius: 0, majorRadius: 0, rotation: 0 };
  return {
    ...point,
    x: width / 2 + (pixels * right * depth) / denominator,
    y: height / 2 + (pixels * down * depth) / denominator,
    radius: (pixels * sine) / Math.sqrt(denominator),
    majorRadius: (pixels * sine * Math.cos(half)) / denominator,
    rotation: Math.atan2(down, right),
  };
}

function earth(lat, lng, h) {
  const phi = lat * RAD,
    lon = lng * RAD;
  const e2 = 0.00669437999014;
  const n = 6378137 / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const r = (n + h) * Math.cos(phi);
  return [r * Math.cos(lon), r * Math.sin(lon), (n * (1 - e2) + h) * Math.sin(phi)];
}

// WGS84 ECEF → local right/up/forward axes. Curvature matters for distant
// hills and telephoto shots. Camera height is applied later in the renderer.
export function localFrame(camera, ground, azimuth) {
  const [x0, y0, z0] = earth(camera.lat, camera.lng, ground);
  const lat = camera.lat * RAD,
    lon = camera.lng * RAD;
  const sinLat = Math.sin(lat),
    cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon),
    cosLon = Math.cos(lon);
  const sinA = Math.sin(azimuth * RAD),
    cosA = Math.cos(azimuth * RAD);
  return (lat, lng, h) => {
    const p = earth(lat, lng, h);
    const x = p[0] - x0,
      y = p[1] - y0,
      z = p[2] - z0;
    const east = cosLon * y - sinLon * x;
    const meridian = cosLon * x + sinLon * y;
    const north = cosLat * z - sinLat * meridian;
    const up = cosLat * meridian + sinLat * z;
    return [east * cosA - north * sinA, up, east * sinA + north * cosA];
  };
}
