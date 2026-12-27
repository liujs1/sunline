// The first vertex is absolute WGS84 in microdegrees, the rest are deltas.
// A way is listed in each cell it crosses. Its OSM ID is stable across cells.
const kinds = ['express', 'primary', 'secondary', 'tertiary', 'local', 'service', 'link', 'walk', 'rail'];
const heightSources = ['ground', 'height', 'layer', 'estimate'];
const inventories = new Map();
const tiles = new Map();

async function fetchRows(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`路网数据读取失败 (${response.status})`);
  if (url.endsWith('.json')) return new Set(await response.json());
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

function load(cache, url) {
  const cached = cache.get(url);
  cache.delete(url);
  const pending = cached || fetchRows(url).catch((error) => {
    if (cache.get(url) === pending) cache.delete(url);
    throw error;
  });
  cache.set(url, pending);
  if (cache.size > 32) cache.delete(cache.keys().next().value);
  return pending;
}

function nearbyPath(row, x0, y0, xScale, radius) {
  // Test segments rather than vertices so a long straight bridge crossing
  // the search circle is included even if both ends lie outside it.
  const radiusSq = radius * radius;
  let lng = row[7], lat = row[8];
  let x = (lng - x0) * xScale, y = (lat - y0) * 0.1111;
  let nearby = x * x + y * y <= radiusSq;
  for (let i = 9; !nearby && i < row.length; i += 2) {
    const dx = row[i] * xScale, dy = row[i + 1] * 0.1111;
    const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy)));
    nearby = (x + t * dx) ** 2 + (y + t * dy) ** 2 <= radiusSq;
    x += dx;
    y += dy;
  }
  if (!nearby) return;
  const path = [[lng / 1e6, lat / 1e6]];
  for (let i = 9; i < row.length; i += 2) {
    lng += row[i];
    lat += row[i + 1];
    path.push([lng / 1e6, lat / 1e6]);
  }
  return path;
}

/** Nearby OSM centre lines. Width and above-ground deck height are in metres. */
export async function loadStreets(point, region, radiusMeters = 2000) {
  const { lat, lng } = point;
  if (![lat, lng, radiusMeters].every(Number.isFinite) || Math.abs(lat) >= 90 || radiusMeters < 0) return [];
  const base = (region?.base ?? '') + '/streets/';
  const inventory = await load(inventories, base + 'index.json');
  const xScale = 0.11132 * Math.cos((lat * Math.PI) / 180);
  const x0 = lng * 1e6, y0 = lat * 1e6;
  const radius = radiusMeters + 30; // Include carriageways whose edge is in range.
  const dx = radius / xScale, dy = radius / 0.1111;
  const cells = [];
  for (const key of inventory) {
    const [i, j] = key.split('-').map(Number);
    if ((i + 1) * 50000 < x0 - dx || i * 50000 > x0 + dx) continue;
    if ((j + 1) * 50000 < y0 - dy || j * 50000 > y0 + dy) continue;
    cells.push(key);
  }
  const rows = [];
  const seen = new Set();
  for (let i = 0; i < cells.length; i += 6) {
    const batch = await Promise.all(cells.slice(i, i + 6).map((key) => load(tiles, base + key + '.bin')));
    for (const cell of batch) {
      for (const row of cell) {
        const [id, type, name, width, height, layer, source] = row;
        if (seen.has(id)) continue;
        seen.add(id);
        const path = nearbyPath(row, x0, y0, xScale, radiusMeters + width / 20);
        if (!path) continue;
        rows.push({
          id, path, kind: type === 9 ? 'walk' : kinds[type], name, width: width / 10, height: height / 10,
          footbridge: type === 9,
          bridge: height > 0, layer, heightSource: heightSources[source],
        });
      }
    }
  }
  return rows;
}
