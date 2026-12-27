import { RAD } from './optics.js';
import { palaceReplacement } from './palace-models.js';

// Tile and footprint coordinates are WGS84 microdegrees. Each footprint lives
// in exactly one tile, with a radius that includes any extension over its edge.
const SOURCES = ['height', 'levels', 'reference', 'estimate', 'cnbh', 'inferred', 'cmab'];
const cache = new Map();
const inventories = new Map();

async function fetchData(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`楼宇数据读取失败 (${response.status})`);
  return response;
}

function loadTile(url) {
  const hit = cache.get(url);
  cache.delete(url);
  const tile =
    hit ||
    fetchData(url)
      .then((response) => new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json())
      .catch((error) => {
        if (cache.get(url) === tile) cache.delete(url);
        throw error;
      });
  cache.set(url, tile);
  if (cache.size > 112) cache.delete(cache.keys().next().value);
  return tile;
}

// Decode only footprints that intersect the current view, camera or target.
export function footprint({ row }) {
  const ring = [];
  for (let i = 6; i < row.length; i += 2) {
    ring.push([(row[0] + row[i]) / 1e6, (row[1] + row[i + 1]) / 1e6]);
  }
  return ring;
}

function inventory(path) {
  if (!inventories.has(path)) {
    inventories.set(
      path,
      fetchData(path + 'index.json')
        .then((response) => response.json())
        .catch((error) => {
          inventories.delete(path);
          throw error;
        }),
    );
  }
  return inventories.get(path);
}

export function buildingHeight(lat, lng, height, source) {
  const replacement = palaceReplacement({ lat, lng });
  return replacement === undefined
    ? { height, source: SOURCES[source] }
    : { height: replacement, source: 'model' };
}

export function decodeBuilding(row, structure) {
  const [x, y, height, source, name, radius] = row;
  const lat = y / 1e6,
    lng = x / 1e6;
  const size = buildingHeight(lat, lng, height, source);
  return {
    lat,
    lng,
    height: size.height,
    source: size.source,
    name,
    radius,
    row,
    kind: structure?.[0] ?? 'building',
    minHeight: structure?.[1] ?? 0,
  };
}

/** Load all bearings out to the subject distance plus 3.25 km. */
export async function loadBuildings(
  camera,
  target,
  { base = '', buildingLayers = ['buildings'] } = {},
  radius,
) {
  const xScale = 111320 * Math.cos(camera.lat * RAD);
  const yScale = 111100;
  const dx = (target.lng - camera.lng) * xScale;
  const dy = (target.lat - camera.lat) * yScale;
  const far = radius ?? Math.hypot(dx, dy) + 3250;
  function inRange(lng, lat, radius) {
    const x = (lng - camera.lng) * xScale;
    const y = (lat - camera.lat) * yScale;
    return x * x + y * y <= (far + radius) ** 2;
  }

  const tiles = (
    await Promise.all(
      buildingLayers.map(async (layer) => {
        const path = base + '/' + layer + '/';
        const index = await inventory(path);
        return index
          .filter(([, lng, lat, extent]) => inRange(lng, lat, extent))
          .map(([key]) => path + key + '.bin');
      }),
    )
  ).flat();
  const buildings = [];
  // Bound simultaneous downloads and decompression buffers for long views.
  for (let i = 0; i < tiles.length; i += 8) {
    const batch = tiles.slice(i, i + 8);
    const cells = await Promise.all(batch.map(loadTile));
    for (const cell of cells) {
      const rows = cell.rows ?? cell;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (inRange(row[0] / 1e6, row[1] / 1e6, row[5]))
          buildings.push(decodeBuilding(row, cell.metadata?.[i]));
      }
    }
  }
  return buildings;
}
