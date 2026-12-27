import { regions } from './regions.js';
import { extraTargets, bridgeTargets } from './extra-targets.js';

const normalize = (str) => str.normalize('NFKC').toLowerCase().replace(/\s/g, '');
export const categories = {
  building: new Set(['高楼', '古建', '场馆', '地标', '车站', '建筑']),
  road: new Set(['道路', '路口', '街道']),
  residential: new Set(['小区', '社区', '街区']),
  subway: new Set(['地铁站']),
};
const curated = new Map();
const data = new Map();
const coordinateKey = (lat, lng) => lat.toFixed(5) + ',' + lng.toFixed(5);

function placeKind(name) {
  if (name.endsWith('地铁站')) return '地铁站';
  if (name.endsWith('站')) return '车站';
  if (/大厦|大楼|博物馆|美术馆|图书馆|体育馆|剧院|写字楼|酒店|饭店|SOHO|[楼塔阁殿寺堂馆]$/i.test(name))
    return '建筑';
  if (/桥$/.test(name)) return '桥梁';
  if (/公园$/.test(name)) return '公园';
  return '地点';
}

function presets(region) {
  if (!curated.has(region.id)) {
    const landmarks = region.landmarks.map((point) => ({ kind: '地标', ...point }));
    const buildings = extraTargets[region.id] ?? [];
    const bridges = bridgeTargets[region.id] ?? [];
    const points = [...landmarks, ...buildings, ...bridges];
    const keys = new Set(points.map((point) => normalize(point.name)));
    const centers = new Set(points.map((point) => coordinateKey(point.lat, point.lng)));
    const entries = points.map((point) => ({ point, labels: [point.name, ...point.aliases].map(normalize) }));
    curated.set(region.id, { entries, keys, centers });
  }
  return curated.get(region.id);
}

async function readIndex(region, file) {
  const response = await fetch(region.base + '/' + file);
  if (!response.ok) throw new Error('地点索引加载失败');
  const rows = file.endsWith('.bin')
    ? await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json()
    : await response.json();
  const { keys, centers } = presets(region);
  const index = [];
  for (const row of rows) {
    const [name, lat, lng, kind] = row;
    const key = normalize(name);
    if (keys.has(key) || centers.has(coordinateKey(lat, lng))) continue;
    row[3] = kind || placeKind(name);
    row[5] = key;
    index.push(row);
  }
  return index;
}

function loadIndex(region, file) {
  const key = region.id + '/' + file;
  if (!data.has(key)) {
    data.set(
      key,
      readIndex(region, file).catch((error) => {
        data.delete(key);
        throw error;
      }),
    );
  }
  return data.get(key);
}

function accepts(kind, point) {
  if (kind === 'all') return true;
  if (kind === 'footbridge') return point.footbridge;
  if (kind === 'interchange') return point.kind === '立交桥';
  if (kind === 'bridge') return point.bridge;
  return categories[kind]?.has(point.kind);
}

function rank(name, term) {
  if (name === term) return 0;
  if (name.startsWith(term)) return 1;
  return name.includes(term) ? 2 : Infinity;
}

// Intersections use one canonical OSM name. Accept either order of the roads.
function intersection(text) {
  const parts = text.replace(/(?:交叉口|交会处|路口)$/, '').split(/(?:与|和|交叉|[&+×、/]|\s+)/);
  if (parts.length === 2 && parts.every((s) => s.length > 1)) return parts.map(normalize);
}

function candidates(text, active, kind) {
  const term = normalize(text);
  const explicit = regions.find(
    ({ name }) =>
      term.startsWith(name + '市') ||
      (term.startsWith(name) && (term === name || term.length >= name.length + 2)),
  );
  const cities = explicit ? [explicit] : [active, ...regions.filter((r) => r.id !== active.id)];
  const local = explicit ? term.slice(explicit.name.length).replace(/^市/, '') : term;
  const junction = intersection(
    explicit ? text.trim().replace(new RegExp('^' + explicit.name + '市?'), '') : text.trim(),
  );
  const hits = [];
  for (const region of cities) {
    for (const { point, labels } of presets(region).entries) {
      if (!accepts(kind, point)) continue;
      if (!local && region !== cities[0]) continue;
      let score = local ? Math.min(...labels.map((s) => Math.min(rank(s, term), rank(s, local)))) : 0;
      if (local && score === 0 && labels[0] !== term && labels[0] !== local) score = 0.25;
      if (point.footbridge && ['天桥', '人行天桥', '过街天桥', '步行桥'].includes(local)) score = -1;
      if (point.kind === '立交桥' && ['立交', '立交桥'].includes(local)) score = -1;
      if (point.bridge && local === '桥梁') score = -1;
      if (!Number.isFinite(score) && point.district && local.startsWith(point.district)) {
        score = rank(labels[0], local.slice(point.district.length));
      }
      if (Number.isFinite(score)) hits.push({ region, point, score, featured: true });
    }
  }
  return { hits, cities, local, term, junction };
}

function ordered(hits, active, limit) {
  return hits
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(b.featured) - Number(a.featured) ||
        Number(b.region.id === active.id) - Number(a.region.id === active.id) ||
        (a.featured ? 0 : a.point.name.length - b.point.name.length),
    )
    .slice(0, limit)
    .map(({ point, region }) => ({ point, region }));
}

// The worker preloads on opening a picker, not during initial map startup.
// A failed preload is evicted by loadIndex and can be retried on demand.
export function warmIndexes() {
  return Promise.allSettled(
    regions.flatMap((city) => [loadIndex(city, 'locations.bin'), loadIndex(city, 'places.json')]),
  );
}

export function presetLocations(text, region, kind, limit) {
  const { hits, local } = candidates(text, region, kind);
  if ((!local && hits.length) || ['bridge', 'footbridge', 'interchange'].includes(kind)) {
    return ordered(hits, region, limit);
  }
  return null;
}

export async function searchIndex(text, region, kind, limit) {
  const { hits, cities, term, local, junction } = candidates(text, region, kind);
  if ((!local && hits.length) || ['bridge', 'footbridge', 'interchange'].includes(kind)) {
    return ordered(hits, region, limit);
  }
  const files = kind === 'building' ? ['places.json'] : ['locations.bin', 'places.json'];
  const jobs = [];
  for (const city of local ? cities : cities.slice(0, 1)) {
    for (const file of files) jobs.push({ city, request: loadIndex(city, file) });
  }
  const results = await Promise.allSettled(jobs.map((job) => job.request));
  if (!hits.length && results.every((result) => result.status === 'rejected')) {
    throw new Error('地点索引加载失败，请重试');
  }
  for (const [i, result] of results.entries()) {
    if (result.status !== 'fulfilled') continue;
    const city = jobs[i].city;
    const center = city.landmarks[0];
    for (const row of result.value) {
      const type = row[3],
        district = row[4],
        key = row[5];
      if (kind !== 'all' && !categories[kind]?.has(type)) continue;
      const lat = row[1],
        lng = row[2];
      let score = rank(key, local);
      if (term !== local && key === term) score = 0;
      if (!local) {
        // Give empty category tabs useful city-centre suggestions, independent
        // of the order in which POIs or neighbourhoods were stored on disk.
        const secondary = kind === 'road' && type !== '道路';
        score = (secondary ? 1 : 0) + (lat - center.lat) ** 2 + (lng - center.lng) ** 2;
      }
      if (district && local.startsWith(district) && local.length > district.length) {
        score = Math.min(score, rank(key, local.slice(district.length)));
      }
      if (type === '路口' && junction && junction.every((part) => key.includes(part))) score = 0;
      if (!Number.isFinite(score)) continue;
      hits.push({
        point: { name: row[0], lat, lng, kind: type, district },
        region: city,
        score,
        featured: false,
      });
    }
  }
  return ordered(hits, region, limit);
}
