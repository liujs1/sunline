import { measure } from './geo.js';

// WGS84 cells and deterministic tree positions from build-vegetation.py.
// Woodland bytes index a profile, with zero reserved for open ground.
const tilesPerDegree = 20;
const columns = 400;
const rows = 500;
const heightCells = 200;
const xScale = columns * tilesPerDegree;
const yScale = rows * tilesPerDegree;
const cache = new Map();
const worldCoverProfile = [null, null, 'unknown'];

async function read(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`树木数据读取失败 (${response.status})`);
  if (url.endsWith('.json')) {
    const { cells, profiles } = await response.json();
    return { cells: cells.map((key) => key.split('-').map(Number)), profiles };
  }
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const end = bytes.indexOf(10);
  const grids = bytes.subarray(end + 1);
  const woodland = grids.subarray(0, columns * rows);
  const heights = grids.subarray(columns * rows);
  if (end < 0 || (woodland.length && woodland.length !== columns * rows) ||
      (heights.length && heights.length !== heightCells * heightCells)) {
    throw new Error('树木分片数据不完整');
  }
  return { points: JSON.parse(new TextDecoder().decode(bytes.subarray(0, end))), woodland, heights };
}

function load(url) {
  const existing = cache.get(url);
  cache.delete(url);
  const pending = existing || read(url).catch((error) => {
    if (cache.get(url) === pending) cache.delete(url);
    throw error;
  });
  cache.set(url, pending);
  if (cache.size > 32) cache.delete(cache.keys().next().value);
  return pending;
}

// The high bytes vary estimated dimensions. The low bytes select exactly
// the same point tested against the original OSM polygons at build time.
function seedFor(i, j) {
  const seed = Math.imul(i, 0x1f123bb5) ^ Math.imul(j, 0x5f356495);
  const mixed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

function tree(lat, lng, profile, heights, seed, source, osmId) {
  const [taggedHeight, taggedCrown, leafType] = profile;
  const col = Math.floor(lng * tilesPerDegree * heightCells) % heightCells;
  const row = Math.floor(lat * tilesPerDegree * heightCells) % heightCells;
  const canopy = heights[row * heightCells + col];
  const woodland = source === 'wood' || source === 'worldcover';
  const fallback = woodland ? 8 + (seed % 81) / 10 : 6 + (seed % 61) / 10;
  const height = taggedHeight ?? (canopy || fallback);
  const ratio = (leafType === 'needleleaved' ? 0.34 : 0.55) + (seed >>> 8) % 20 / 100;
  const crown = taggedCrown ?? Math.min(12, Math.round(height * ratio * 10) / 10);
  return {
    lat, lng, height, crown, source, osmId, leafType,
    heightSource: taggedHeight !== null ? 'osm' : canopy ? 'canopy' : 'estimate',
    crownSource: taggedCrown === null ? 'estimate' : 'osm',
  };
}

/** Trees centred within the requested radius. Height and crown diameter are
 * metres. Only tree uses individually mapped stem positions. */
export async function loadVegetation(camera, region, radiusMeters = 600) {
  const { lat, lng } = camera;
  if (![lat, lng, radiusMeters].every(Number.isFinite) || Math.abs(lat) >= 90 || radiusMeters < 0) return [];
  const base = (region?.base ?? '') + '/vegetation/';
  const { cells, profiles } = await load(base + 'index.json');
  const east = 111320 * Math.cos(lat * Math.PI / 180);
  const north = 111100;
  // The local planar approximation is cheap for interior cells. Resolve
  // the fringe against the same WGS84 geodesic as the camera controls.
  const outer = radiusMeters * 1.01;
  const inner = radiusMeters * 0.99;
  const westEdge = Math.floor((lng - outer / east) * xScale);
  const eastEdge = Math.floor((lng + outer / east) * xScale);
  const southEdge = Math.floor((lat - outer / north) * yScale);
  const northEdge = Math.floor((lat + outer / north) * yScale);
  const nearby = cells.filter(([i, j]) =>
    (i + 1) * columns > westEdge && i * columns <= eastEdge &&
    (j + 1) * rows > southEdge && j * rows <= northEdge,
  );
  const result = [];
  function inside(x, y) {
    const squared = ((x - lng) * east) ** 2 + ((y - lat) * north) ** 2;
    if (squared <= inner * inner) return true;
    return squared <= outer * outer && measure(camera, { lat: y, lng: x }).distance * 1000 <= radiusMeters;
  }
  function collect({ points, woodland, heights }, i, j) {
    for (const [x, y, profile, source, id] of points) {
      if (inside(x / 1e7, y / 1e7)) {
        result.push(tree(y / 1e7, x / 1e7, profile, heights, seedFor(x, y), source, id));
      }
    }
    if (!woodland.length) return;
    const left = i * columns, bottom = j * rows;
    const right = Math.min(left + columns, eastEdge + 1);
    const top = Math.min(bottom + rows, northEdge + 1);
    for (let b = Math.max(bottom, southEdge); b < top; b++) {
      for (let a = Math.max(left, westEdge); a < right; a++) {
        const code = woodland[(b - bottom) * columns + a - left];
        if (!code) continue;
        const seed = seedFor(a, b);
        const x = (a + 0.2 + (seed & 255) * (0.6 / 255)) / xScale;
        const y = (b + 0.2 + ((seed >>> 8) & 255) * (0.6 / 255)) / yScale;
        if (!inside(x, y)) continue;
        if (code === 255) result.push(tree(y, x, worldCoverProfile, heights, seed >>> 16, 'worldcover'));
        else result.push(tree(y, x, profiles[code], heights, seed >>> 16, 'wood'));
      }
    }
  }
  for (let start = 0; start < nearby.length; start += 6) {
    const batch = nearby.slice(start, start + 6);
    const data = await Promise.all(batch.map(([i, j]) => load(`${base}${i}-${j}.bin`)));
    for (const [index, tile] of data.entries()) collect(tile, ...batch[index]);
  }
  return result;
}
