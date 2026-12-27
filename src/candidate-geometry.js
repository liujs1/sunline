import { destination, measure } from './geo.js';

const RAD = Math.PI / 180;
const COORD_EPS = 1e-10;
const DISTANCE_EPS = 1e-7; // km, well below the index's coordinate precision
const BEARING_EPS = 1e-6; // degrees
const valid = (p) => Number.isFinite(p?.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p.lng);
const same = (a, b) => Math.abs(a.lat - b.lat) <= COORD_EPS && Math.abs(a.lng - b.lng) <= COORD_EPS;

function between(a, b, p) {
  return (
    p.lng >= Math.min(a.lng, b.lng) - COORD_EPS &&
    p.lng <= Math.max(a.lng, b.lng) + COORD_EPS &&
    p.lat >= Math.min(a.lat, b.lat) - COORD_EPS &&
    p.lat <= Math.max(a.lat, b.lat) + COORD_EPS
  );
}

// Signed side of the directed line a → b in WGS84 longitude/latitude.
// Scale the tolerance by edge length so short edges do not swallow small lots.
function side(a, b, p) {
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const cross = dx * (p.lat - a.lat) - dy * (p.lng - a.lng);
  return Math.abs(cross) <= COORD_EPS * (Math.abs(dx) + Math.abs(dy)) ? 0 : Math.sign(cross);
}

function intersect(a, b, c, d) {
  const ac = side(a, b, c),
    ad = side(a, b, d);
  const ca = side(c, d, a),
    cb = side(c, d, b);
  return (
    (ac * ad < 0 && ca * cb < 0) ||
    (!ac && between(a, b, c)) ||
    (!ad && between(a, b, d)) ||
    (!ca && between(c, d, a)) ||
    (!cb && between(c, d, b))
  );
}

function simpleRing(points) {
  if (!Array.isArray(points) || points.length < 3 || !points.every(valid)) return [];
  const ring = same(points[0], points.at(-1)) ? points.slice(0, -1) : points;
  const n = ring.length;
  if (n < 3) return [];
  let hasTurn = false;
  for (let i = 0; i < n; i++) {
    const a = ring[i],
      b = ring[(i + 1) % n],
      c = ring[(i + 2) % n];
    if (same(a, b)) return [];
    if (side(a, b, c)) hasTurn = true;
    else if (!between(a, c, b)) return []; // adjacent edges double back
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (intersect(a, b, ring[j], ring[(j + 1) % n])) return [];
    }
  }
  return hasTurn ? ring : [];
}

export function usablePolygon(points) {
  return simpleRing(points).length > 0;
}

function insideRing(ring, point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j],
      b = ring[i];
    if (!between(a, b, point) && a.lat > point.lat === b.lat > point.lat) continue;
    const orientation = side(a, b, point);
    if (!orientation && between(a, b, point)) return true;
    // Half-open crossing test counts a ray through a vertex only once.
    if (a.lat > point.lat !== b.lat > point.lat && orientation > 0 === b.lat > a.lat) {
      inside = !inside;
    }
  }
  return inside;
}

function sectorOutline({ bearing, span, near, far }, target) {
  if (
    !valid(target) ||
    ![bearing, span, near, far].every(Number.isFinite) ||
    span < 0.1 ||
    span > 360 ||
    near < 0 ||
    far <= near
  )
    return [];
  const start = bearing - span / 2;
  const end = start + span;
  // Sample both the curved arcs and the geodesic sides for the map. The
  // analytic sector test below never substitutes these chords for the arcs.
  const arcSteps = Math.max(2, Math.ceil(span / 3), Math.ceil(span * RAD * Math.sqrt(far / 0.004)));
  const radialSteps = Math.ceil((far - near) / 2);
  const outline = [];
  for (let i = 0; i <= arcSteps; i++) {
    outline.push(destination(target, start + (span * i) / arcSteps, far));
  }
  if (span < 360) {
    for (let i = 1; i < radialSteps; i++) {
      outline.push(destination(target, end, far - ((far - near) * i) / radialSteps));
    }
  }
  if (near > 0) {
    // Counter-wound inner arc also gives a hole for a 360° annulus.
    for (let i = arcSteps; i >= 0; i--) {
      outline.push(destination(target, start + (span * i) / arcSteps, near));
    }
  } else if (span < 360) {
    outline.push({ lat: target.lat, lng: target.lng });
  }
  if (span < 360) {
    for (let i = 1; i < radialSteps; i++) {
      outline.push(destination(target, start, near + ((far - near) * i) / radialSteps));
    }
  }
  return outline;
}

export function shapePolygon(shape, target) {
  if (shape?.type === 'sector') return sectorOutline(shape, target);
  if (shape?.type === 'polygon') return simpleRing(shape.points).map(({ lat, lng }) => ({ lat, lng }));
  if (shape?.type !== 'box' || shape.points?.length !== 2) return [];
  const [a, b] = shape.points;
  if (!valid(a) || !valid(b) || a.lat === b.lat || a.lng === b.lng) return [];
  return [
    { lat: a.lat, lng: a.lng },
    { lat: a.lat, lng: b.lng },
    { lat: b.lat, lng: b.lng },
    { lat: b.lat, lng: a.lng },
  ];
}

export function filterCandidates(rows, shape, target, minHeight = 0) {
  if (!valid(target)) return [];
  const ring = shapePolygon(shape, target);
  if (!ring.length) return [];
  const sector = shape.type === 'sector';
  const center = sector ? ((shape.bearing % 360) + 360) % 360 : 0;
  let south = Infinity,
    north = -Infinity,
    west = Infinity,
    east = -Infinity;
  for (const { lat, lng } of ring) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lng);
    east = Math.max(east, lng);
  }
  // A sector edge can reach beyond its sampled extrema. Include at least
  // half a sample interval in each direction before the exact WGS84 test.
  const pad = sector ? Math.max(1, Math.sqrt(0.001 * shape.far)) / 110 : COORD_EPS;
  const lonPad = sector
    ? pad / Math.max(0.001, Math.cos((Math.max(Math.abs(south), Math.abs(north)) + pad) * RAD))
    : pad;
  // A sector containing a pole can extend beyond every latitude on its
  // outline. Each degree of latitude costs at least 110 km on WGS84.
  const useBounds = !sector || shape.far < (90 - Math.abs(target.lat)) * 110;
  const found = [];
  for (const row of rows) {
    if (!valid(row)) continue;
    if (
      useBounds &&
      (row.lat < south - pad || row.lat > north + pad || row.lng < west - lonPad || row.lng > east + lonPad)
    )
      continue;
    if (row.kind === 'roof' && minHeight > 0 && !(row.height >= minHeight)) continue;
    if (shape.type === 'polygon' && !insideRing(ring, row)) continue;
    const { distance, bearing } = measure(target, row);
    let angleDelta = 0;
    if (sector) {
      if (distance < shape.near - DISTANCE_EPS || distance > shape.far + DISTANCE_EPS) continue;
      // The apex belongs to every filled sector and has no preferred direction.
      if (distance > 0) angleDelta = ((bearing - center + 540) % 360) - 180;
      if (Math.abs(angleDelta) > shape.span / 2 + BEARING_EPS) continue;
    }
    found.push({ ...row, distance, bearing, angleDelta });
  }
  return found;
}
