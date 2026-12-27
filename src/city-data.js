import { decodeBuilding, loadBuildings } from './buildings.js';
import { loadStreets } from './streets.js';
import { loadVegetation } from './vegetation.js';

const pixelWorld = 2 ** 26; // Map cells use Web Mercator pixels at zoom 18.
const cache = new Map();
const landTypes = new Set(['block', 'water', 'park', 'wood', 'river']);

function readCell(url) {
  if (cache.has(url)) return cache.get(url);
  const request = fetch(url)
    .then(async (response) => {
      if (!response.ok) throw new Error('城市地表数据加载失败');
      if (url.endsWith('.json')) return new Set(await response.json());
      const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
      const rows = await new Response(stream).json();
      return rows.filter((row) => landTypes.has(row[1]));
    })
    .catch((error) => {
      if (cache.get(url) === request) cache.delete(url);
      throw error;
    });
  cache.set(url, request);
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  return request;
}

async function loadLand(region, frame, radius) {
  const root = region.base + '/map/';
  const index = await readCell(root + 'index.json');
  const corner = (x, z) => {
    const { lat, lng } = frame.location(x, z);
    const north = Math.asinh(Math.tan(lat * Math.PI / 180));
    return [Math.floor((lng + 180) / 360 * 4096), Math.floor((1 - north / Math.PI) * 2048)];
  };
  const [left, top] = corner(-radius, radius);
  const [right, bottom] = corner(radius, -radius);
  const jobs = [];
  for (let x = left; x <= right; x++) {
    for (let y = top; y <= bottom; y++) {
      const key = `city-${x}-${y}`;
      if (index.has(key)) jobs.push(readCell(root + key + '.bin'));
    }
  }
  return landPaths(await Promise.all(jobs), frame);
}

function localPixel(x, y, frame) {
  const lng = x * 360 / pixelWorld - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / pixelWorld))) * 180 / Math.PI;
  return frame.xy(lng, lat);
}

function landPaths(cells, frame) {
  const paths = {};
  const seen = new Set();
  for (const cell of cells) {
    for (const [id, kind, , ...rings] of cell) {
      if (seen.has(id)) continue;
      seen.add(id);
      const path = paths[kind] ??= new Path2D();
      // fill() implicitly closes land rings. River polylines stay open.
      for (const ring of rings) {
        let x = 0, y = 0;
        for (let i = 0; i < ring.length; i += 2) {
          x += ring[i];
          y += ring[i + 1];
          const [east, north] = localPixel(x, y, frame);
          if (i) path.lineTo(east, north);
          else path.moveTo(east, north);
        }
      }
    }
  }
  return paths;
}

// Local ground coordinates are metres east and north of the data anchor.
// A single frame is shared by map polygons, buildings, decks and picking.
export function groundFrame(center) {
  const xScale = 111320 * Math.cos(center.lat * Math.PI / 180);
  const yScale = 111100;
  return {
    xy: (lng, lat) => [(lng - center.lng) * xScale, (lat - center.lat) * yScale],
    location: (x, z) => ({ lng: center.lng + x / xScale, lat: center.lat + z / yScale }),
  };
}

function streetGeometry(road, frame, path = new Path2D()) {
  const points = road.path.map(([lng, lat]) => frame.xy(lng, lat));
  path.moveTo(...points[0]);
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, z);
    top = Math.max(top, z);
    if (i) path.lineTo(x, z);
  }
  return {
    road, path, points,
    x: (left + right) / 2,
    z: (top + bottom) / 2,
    radius: Math.hypot(right - left, top - bottom) / 2 + road.width,
  };
}

export async function loadCity(region, center, radius) {
  const frame = groundFrame(center);
  const [buildings, streets, land] = await Promise.all([
    loadBuildings(center, center, region, radius),
    loadStreets(center, region, radius),
    loadLand(region, frame, radius),
  ]);
  const blocks = [];
  for (const building of buildings) {
    const [x, z] = frame.xy(building.lng, building.lat);
    if (x * x + z * z <= (radius + building.radius) ** 2) blocks.push({ x, z, building });
  }
  const roads = streets.map((road) => streetGeometry(road, frame));
  roads.sort((a, b) => a.road.height - b.road.height || a.road.width - b.road.width);
  return { frame, blocks, roads, land, radius };
}

// A high-pitch city view can extend kilometres beyond the area where
// individual crowns are legible. Load a smaller independent neighbourhood.
export function createCanopy(region, redraw, onError) {
  let layer, pending;
  function update(center, extent) {
    const reach = Math.min(1600, extent + 50);
    function covers(area) {
      if (!area) return false;
      const [x, z] = area.frame.xy(center.lng, center.lat);
      return Math.hypot(x, z) + reach <= area.radius;
    }
    if (covers(layer)) {
      pending = null;
      return;
    }
    if (covers(pending)) return;
    const request = { frame: groundFrame(center), radius: reach * 1.15 + 120 };
    pending = request;
    loadVegetation(center, region, request.radius).then((trees) => {
      if (request !== pending) return;
      layer = { ...request, trees };
      pending = null;
      redraw();
    }).catch((error) => {
      if (request !== pending) return;
      pending = null;
      onError?.(error);
    });
  }
  return {
    update,
    get trees() { return layer?.trees; },
    clear() { layer = pending = null; },
  };
}

const roadKinds = { 0: 'express', 1: 'primary', 2: 'secondary', 8: 'rail' };
const deckSources = ['ground', 'height', 'layer', 'estimate'];
let overview;

async function readOverview(region) {
  const response = await fetch(region.base + '/overview.bin');
  if (!response.ok) throw new Error('城市概览加载失败');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const data = await new Response(stream).json();
  const [[s, w], [n, e]] = region.bounds;
  const frame = groundFrame({ lat: (s + n) / 2, lng: (w + e) / 2 });
  const blocks = data.buildings.map((row, i) => {
    const building = decodeBuilding(row, data.metadata?.[i]);
    const [x, z] = frame.xy(building.lng, building.lat);
    return { x, z, building };
  });
  // One stroke per road class, while keeping individual ways for hit tests.
  const lines = {};
  const roads = [];
  for (const row of data.streets) {
    const [id, type, name, width, height, layer, source] = row;
    const kind = roadKinds[type];
    const path = [];
    let x = 0, y = 0;
    for (let i = 7; i < row.length; i += 2) {
      x += row[i];
      y += row[i + 1];
      path.push([x / 1e6, y / 1e6]);
    }
    const road = {
      id, kind, name, path, width: width / 10, height: height / 10,
      layer, heightSource: deckSources[source], bridge: !!height, footbridge: false,
    };
    const group = lines[kind] ??= new Path2D();
    roads.push(streetGeometry(road, frame, group));
  }
  const labels = data.labels.map(([, kind, name, [px, py]]) => {
    const [x, z] = localPixel(px, py, frame);
    return { name, kind, x, z };
  });
  const land = landPaths([data.land], frame);
  return { frame, land, blocks, roads, lines, labels, overview: true, radius: Infinity };
}

export function loadOverview(region) {
  // Only retain a single city's complete, generalised context between views.
  if (overview?.region !== region.id) {
    const pending = readOverview(region).catch((error) => {
      if (overview?.pending === pending) overview = null;
      throw error;
    });
    overview = { region: region.id, pending };
  }
  return overview.pending;
}
