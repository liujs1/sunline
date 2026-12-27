import { sunrise } from './solar.js';

// Vincenty's direct and inverse geodesics on WGS84. Distances are in km.
// The short baselines around Beijing are far from the antipodal singularity.
const RAD = Math.PI / 180;
const F = 1 / 298.257223563;
const MINOR = 6378.137 * (1 - F);
const wrap = (deg) => ((deg % 360) + 360) % 360;
const reducedLat = (lat) => Math.atan((1 - F) * Math.tan(lat * RAD));

function coefficients(cosSqAlpha) {
  const u = (cosSqAlpha * F * (2 - F)) / (1 - F) ** 2;
  const A = 1 + (u / 16384) * (4096 + u * (-768 + u * (320 - 175 * u)));
  const B = (u / 1024) * (256 + u * (-128 + u * (74 - 47 * u)));
  return { A, B };
}

function arcCorrection(B, sigma, mid) {
  const sin = Math.sin(sigma);
  return (
    B *
    sin *
    (mid +
      (B / 4) *
        (Math.cos(sigma) * (2 * mid ** 2 - 1) - (B / 6) * mid * (4 * sin ** 2 - 3) * (4 * mid ** 2 - 3)))
  );
}

function longitudeCorrection(sinAlpha, cosSqAlpha, sigma, mid) {
  const C = (F / 16) * cosSqAlpha * (4 + F * (4 - 3 * cosSqAlpha));
  return (
    (1 - C) *
    F *
    sinAlpha *
    (sigma + C * Math.sin(sigma) * (mid + C * Math.cos(sigma) * (2 * mid ** 2 - 1)))
  );
}

function direct(origin, bearing, distance) {
  const u = reducedLat(origin.lat);
  const sinU = Math.sin(u),
    cosU = Math.cos(u);
  const sinA = Math.sin(bearing * RAD),
    cosA = Math.cos(bearing * RAD);
  const sinAlpha = cosU * sinA;
  const cosSqAlpha = 1 - sinAlpha ** 2;
  const { A, B } = coefficients(cosSqAlpha);
  const sigma1 = Math.atan2(Math.tan(u), cosA);
  const arc = distance / (MINOR * A);
  let sigma = arc;
  for (let i = 0; i < 5; i++) {
    sigma = arc + arcCorrection(B, sigma, Math.cos(2 * sigma1 + sigma));
  }
  const sin = Math.sin(sigma),
    cos = Math.cos(sigma);
  const tangent = cosU * cos * cosA - sinU * sin;
  const phi = Math.atan2(sinU * cos + cosU * sin * cosA, (1 - F) * Math.hypot(sinAlpha, tangent));
  const lambda = Math.atan2(sin * sinA, cosU * cos - sinU * sin * cosA);
  const correction = longitudeCorrection(sinAlpha, cosSqAlpha, sigma, Math.cos(2 * sigma1 + sigma));
  return {
    point: { lat: phi / RAD, lng: origin.lng + (lambda - correction) / RAD },
    arrival: wrap(Math.atan2(sinAlpha, tangent) / RAD),
  };
}

export function destination(origin, bearingDeg, distanceKm) {
  return direct(origin, bearingDeg, distanceKm).point;
}

export function sightLine(point, angle, anchor) {
  // A geodesic curves in Web Mercator. At z18, use short segments near the
  // subject and explicitly include the camera, even for fractional distances.
  const path = [point];
  let previous = 0;
  const extent = Math.max(340, Math.min(20005, (anchor?.km || 0) + 10));
  for (let km = 2; km <= extent; km += km < 340 ? 2 : 10) {
    if (anchor && anchor.km > previous && anchor.km <= km) path.push(anchor.point);
    if (km !== anchor?.km) path.push(destination(point, angle, km));
    previous = km;
  }
  return path;
}

export function measure(origin, end) {
  const u1 = reducedLat(origin.lat),
    u2 = reducedLat(end.lat);
  const s1 = Math.sin(u1),
    c1 = Math.cos(u1),
    s2 = Math.sin(u2),
    c2 = Math.cos(u2);
  const delta = (end.lng - origin.lng) * RAD;
  let lambda = delta;
  let east, north, sigma, cosSqAlpha, mid;
  for (let i = 0; i < 8; i++) {
    east = c2 * Math.sin(lambda);
    north = c1 * s2 - s1 * c2 * Math.cos(lambda);
    const sin = Math.hypot(east, north);
    if (sin === 0) return { distance: 0, bearing: 0 };
    const cos = s1 * s2 + c1 * c2 * Math.cos(lambda);
    sigma = Math.atan2(sin, cos);
    const sinAlpha = (c1 * east) / sin;
    cosSqAlpha = 1 - sinAlpha ** 2;
    mid = cosSqAlpha === 0 ? 0 : cos - (2 * s1 * s2) / cosSqAlpha;
    const next = delta + longitudeCorrection(sinAlpha, cosSqAlpha, sigma, mid);
    if (Math.abs(next - lambda) < 1e-15) break;
    lambda = next;
  }
  const { A, B } = coefficients(cosSqAlpha);
  return {
    distance: MINOR * A * (sigma - arcCorrection(B, sigma, mid)),
    bearing: wrap(Math.atan2(east, north) / RAD),
  };
}

export function planShot(target, dateISO, distanceKm) {
  let reverse = wrap(sunrise(dateISO, target.lat, target.lng).azimuth + 180);
  for (let i = 0; i < 4; i++) {
    const { point: camera, arrival } = direct(target, reverse, distanceKm);
    const rise = sunrise(dateISO, camera.lat, camera.lng);
    // At the camera the sight line is opposite the *arrival* bearing, which
    // differs from the departure bearing due to convergence of meridians.
    const error = rise.azimuth - wrap(arrival + 180);
    if (Math.abs(error) < 1e-9 || i === 3) {
      return { camera, reverse, targetAzimuth: wrap(reverse + 180), ...rise };
    }
    reverse = wrap(reverse + error);
  }
}
