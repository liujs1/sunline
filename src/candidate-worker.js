import { loadCandidates } from './candidates-data.js';
import { filterCandidates } from './candidate-geometry.js';
import { measure } from './geo.js';
import { regions } from './regions.js';

const kinds = ['roof', 'bridge', 'footbridge', 'mountain'];
const altitude = point => point.kind === 'mountain' ? point.osmElevation ?? point.elevation : point.height;
const byDistance = (a, b) => a.distance - b.distance;
const byBearing = (a, b) => Math.abs(a.angleDelta) - Math.abs(b.angleDelta) || byDistance(a, b);
const byHeight = (a, b) => altitude(b) - altitude(a) || Number(b.named) - Number(a.named);

function measured(point, target) {
  return { ...point, ...measure(target, point), angleDelta: 0 };
}

// A shared grid supports both viewport lookup and lazy whole-city ranking.
// Every point belongs to exactly one 0.01° cell.
function makeCells(points) {
  const cells = new Map();
  for (const point of points) {
    const row = Math.floor(point.lat * 100);
    const col = Math.floor(point.lng * 100);
    const key = row * 36000 + col;
    let cell = cells.get(key);
    if (!cell) {
      cell = { south: row / 100, west: col / 100, north: (row + 1) / 100, east: (col + 1) / 100, points: [] };
      cells.set(key, cell);
    }
    cell.points.push(point);
  }
  return Array.from(cells.values());
}

// A route from the cell centre along a parallel then a meridian is at most
// 1.12 km anywhere in these regions. The triangle inequality gives a safe
// lower bound for all as-yet unmeasured points in the cell.
function nearestPages(cells, target, total) {
  const pending = cells.map(cell => {
    const center = { lat: (cell.south + cell.north) / 2, lng: (cell.west + cell.east) / 2 };
    return { points: cell.points, bound: Math.max(0, measure(target, center).distance - 1.12) };
  });
  pending.sort((a, b) => b.bound - a.bound);
  const ranked = [];
  let confirmed = 0;
  function includeCell() {
    for (const point of pending.pop().points) ranked.push(measured(point, target));
  }
  return (offset, limit) => {
    const end = Math.min(total, offset + limit);
    if (offset >= end) return [];
    if (end > confirmed) {
      const goal = Math.min(total, Math.max(end, confirmed * 2));
      while (pending.length && ranked.length < goal) includeCell();
      ranked.sort(byDistance);
      const cutoff = ranked[goal - 1].distance;
      const size = ranked.length;
      while (pending.length && pending.at(-1).bound <= cutoff) includeCell();
      if (ranked.length !== size) ranked.sort(byDistance);
      confirmed = pending.length ? goal : total;
    }
    return ranked.slice(offset, end);
  };
}

function representativeScore(p) {
  const named = p.named ? 50 : 0;
  const preset = p.nameSource === 'preset' ? 150 : 0;
  if (p.kind === 'mountain') {
    const landmark = p.feature === 'peak' ? 500 : p.feature === 'trail' ? 0 : 250;
    return landmark + named + altitude(p) / 10;
  }
  return preset + named + p.height;
}

function combine(existing, point) {
  const cluster = existing.cluster ? existing : {
    cluster: true, kind: existing.kind, count: 1, lat: existing.lat, lng: existing.lng,
    height: existing.height, bridge: existing.bridge,
    bounds: [[existing.lat, existing.lng], [existing.lat, existing.lng]],
  };
  cluster.count++;
  cluster.lat += (point.lat - cluster.lat) / cluster.count;
  cluster.lng += (point.lng - cluster.lng) / cluster.count;
  cluster.height += (point.height - cluster.height) / cluster.count;
  const [lo, hi] = cluster.bounds;
  lo[0] = Math.min(lo[0], point.lat);
  lo[1] = Math.min(lo[1], point.lng);
  hi[0] = Math.max(hi[0], point.lat);
  hi[1] = Math.max(hi[1], point.lng);
  return cluster;
}

const mercator = lat => Math.asinh(Math.tan(lat * Math.PI / 180)) / (2 * Math.PI);

function gridKey(point, scale) {
  const x = Math.floor((point.lng / 360 + 0.5) * scale);
  const y = Math.floor((0.5 - mercator(point.lat)) * scale);
  return (y * (Math.ceil(scale) + 1) + x) * 4 + kinds.indexOf(point.kind);
}

function viewport(cells, { bounds, zoom, detailed = false, limit = 3000 }, queryId, viewId) {
  const [[south, west], [north, east]] = bounds;
  if (![south, west, north, east, zoom].every(Number.isFinite) ||
      !Number.isSafeInteger(limit) || limit < 1) throw new RangeError('视域或显示数量无效');
  const visible = [];
  for (const cell of cells) {
    if (cell.north < south || cell.south > north || cell.east < west || cell.west > east) continue;
    for (const p of cell.points) {
      if (p.lat >= south && p.lat <= north && p.lng >= west && p.lng <= east) visible.push(p);
    }
  }
  const aggregate = detailed || zoom >= 16.5;
  const cap = aggregate ? limit : Math.min(140, limit);
  // All markers share one small, cloneable snapshot. A later pan must not
  // change which points were inside the clicked cell at the viewport edge.
  const view = { queryId, viewId, bounds: [[south, west], [north, east]], scale: 0 };
  const marker = (point, key) => ({ ...point, groupRef: { view, key: point.cluster ? key : point.id } });
  if (zoom >= 18 && visible.length <= cap) return visible.map(point => marker(point));
  // Higher zoom levels show every individual result when it fits. Cap the
  // clustering scale so encoded cell keys remain exact safe integers.
  const world = 256 * 2 ** Math.min(22, Math.max(0, zoom));
  let pixels = aggregate ? (zoom >= 16.5 ? 15 : 34) : Math.max(78, 138 - (zoom - 10) * 9);
  // Grid coordinates are fixed in Web Mercator, independent of panning.
  // If the result is too dense, enlarge cells instead of truncating a list.
  for (;;) {
    const scale = world / pixels;
    const groups = new Map();
    for (const point of visible) {
      const key = gridKey(point, scale);
      const existing = groups.get(key);
      if (!existing) groups.set(key, point);
      else if (aggregate) groups.set(key, combine(existing, point));
      else if (representativeScore(point) > representativeScore(existing)) groups.set(key, point);
    }
    // Different kinds are never mixed, even with a cap of fewer than four.
    if (groups.size <= cap || pixels >= world) {
      view.scale = scale;
      return Array.from(groups, ([key, point]) => marker(point, key));
    }
    pixels *= Math.max(1.25, Math.sqrt(groups.size / cap));
  }
}

function checkPage(offset, limit) {
  if (![offset, limit].every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new RangeError('分页范围无效');
  }
}

let nextQueryId = 0;
export async function prepareCandidates(params, current = () => true, queryId = ++nextQueryId) {
  const { regionId, target, shape, kinds: selected, minHeight = 0, sort = 'distance' } = params;
  const region = regions.find(r => r.id === regionId);
  if (!region) throw new RangeError('未知城市');
  if (!Number.isFinite(target?.lat) || !Number.isFinite(target?.lng)) throw new RangeError('目标坐标无效');
  const enabled = new Set(selected ?? kinds);
  const source = await Promise.all(kinds.filter(k => enabled.has(k)).map(k => loadCandidates(region, k)));
  if (!current()) return;
  const points = shape
    ? filterCandidates(source.flat(), shape, target, minHeight)
    : source.flatMap(rows => minHeight > 0 && rows[0]?.kind === 'roof'
      ? rows.filter(p => p.height >= minHeight) : rows);
  const counts = { roof: 0, bridge: 0, footbridge: 0, mountain: 0 };
  let maxHeight = 0;
  for (const point of points) {
    counts[point.kind]++;
    maxHeight = Math.max(maxHeight, point.height);
  }
  const cells = makeCells(points);
  if (shape || sort === 'height') {
    points.sort(sort === 'height' ? byHeight : sort === 'bearing' ? byBearing : byDistance);
  }
  function pages(rows, grid) {
    if (!shape && sort !== 'height') return nearestPages(grid ?? makeCells(rows), target, rows.length);
    return (offset, limit) => {
      const slice = rows.slice(offset, offset + limit);
      return shape ? slice : slice.map(p => measured(p, target));
    };
  }
  const readPage = pages(points, cells);
  let viewId = 0;
  let memberSelection;
  return {
    summary: { counts, total: points.length, maxHeight, rows: readPage(0, 30) },
    page(offset, limit) {
      checkPage(offset, limit);
      return readPage(offset, limit);
    },
    viewport: params => viewport(cells, params, queryId, ++viewId),
    members(groups, offset = 0, limit = 30) {
      checkPage(offset, limit);
      if (!groups.length) return { total: 0, rows: [] };
      const view = groups[0].groupRef?.view;
      const keys = new Set();
      for (const { groupRef } of groups) {
        if (groupRef?.view?.queryId !== queryId) throw new Error('候选范围已更新，请重新选择');
        if (groupRef.view.viewId !== view.viewId) throw new Error('请选择同一视域内的点位');
        keys.add(groupRef.key);
      }
      // Filter the ranked selection in its original order, including ties. Keep
      // only the latest group's pagination state, never a history of pans.
      if (memberSelection?.viewId !== view.viewId || memberSelection.keys.size !== keys.size ||
          !Array.from(keys).every(key => memberSelection.keys.has(key))) {
        const [[south, west], [north, east]] = view.bounds;
        const rows = points.filter(p => p.lat >= south && p.lat <= north && p.lng >= west && p.lng <= east &&
          (keys.has(p.id) || (view.scale && keys.has(gridKey(p, view.scale)))));
        memberSelection = { viewId: view.viewId, keys, total: rows.length, page: pages(rows) };
      }
      return { total: memberSelection.total, rows: memberSelection.page(offset, limit) };
    },
  };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let revision = 0;
  let active;
  self.onmessage = async ({ data }) => {
    const { id, generation, action, params } = data;
    if (action === 'query') {
      revision = generation;
      active = prepareCandidates(params, () => generation === revision, generation);
    }
    try {
      const selection = await active;
      if (generation !== revision) return;
      if (!selection) throw new Error('请先选择候选点范围');
      let result;
      if (action === 'query') result = selection.summary;
      else if (action === 'viewport') result = selection.viewport(params);
      else if (action === 'members') result = selection.members(params.groups, params.offset, params.limit);
      else result = selection.page(params.offset, params.limit);
      self.postMessage({ id, result });
    } catch (error) {
      if (generation === revision) self.postMessage({ id, error: error.message || String(error) });
    }
  };
}
