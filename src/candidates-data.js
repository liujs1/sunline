// A regional index and the new roof-only supplement use the same point IDs.
// All positions are WGS84. Height is above local ground; elevation is DEM
// height above sea level. A mapped point does not imply right of access.
import { buildingHeight } from './buildings.js';
const bridgeSources = ['ground', 'height', 'layer', 'estimate'];
const roadKinds = [
  'express',
  'primary',
  'secondary',
  'tertiary',
  'local',
  'service',
  'link',
  'walk',
  'rail',
  'walk',
];
const features = ['peak', 'hill', 'saddle', 'viewpoint', 'trailhead', 'trail'];
const featureNames = ['山峰', '山丘', '山口', '观景点', '步道入口', '山地步道'];
const cities = new Map();

async function readCompressed(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('机位索引读取失败 (' + response.status + ')');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

async function readIndex(region) {
  const data = await readCompressed((region.base ?? '') + '/candidates.bin');
  if (
    data.version !== 1 ||
    data.city !== region.id ||
    !Array.isArray(data.names) ||
    !Object.keys(decode).every((kind) => Array.isArray(data[kind]))
  ) {
    throw new Error('机位索引与当前城市或版本不符');
  }
  return { data, decoded: new Map() };
}

function roofPoint(row, names, prefix) {
  const [x, y, radius, height, source] = row;
  const dx = row[names ? 6 : 5] ?? 0;
  const dy = row[names ? 7 : 6] ?? 0;
  const [name, nameSource] = names ? names[row[5]] : [row[7], row[7] ? 'osm' : 'unnamed'];
  const size = buildingHeight(y / 1e6, x / 1e6, height, source);
  return {
    id: [prefix, x.toString(36), y.toString(36), radius.toString(36)].join(':'),
    kind: 'roof',
    name: name || '未命名楼宇',
    named: !!name,
    nameSource,
    lat: (y * 10 + dy) / 1e7,
    lng: (x * 10 + dx) / 1e7,
    // The sampled roof may sit away from a courtyard or a concave center.
    ...(dx || dy ? { center: { lat: y / 1e6, lng: x / 1e6 } } : {}),
    height: size.height,
    heightSource: size.source,
  };
}

function bridgePoint(row, names, prefix, kind) {
  const [x, y, streetId, sample, type, width, height, layer, source, label] = row;
  const [name, nameSource] = names[label];
  const footbridge = kind === 'footbridge';
  const fallback = footbridge ? '未命名人行天桥' : type === 8 ? '高架轨道' : '未命名桥梁';
  return {
    id: [prefix, streetId, sample].join(':'),
    kind,
    name: name || fallback,
    named: !!name,
    nameSource,
    lat: y / 1e7,
    lng: x / 1e7,
    height: height / 10,
    heightSource: bridgeSources[source],
    streetId,
    bridge: true,
    footbridge,
    roadKind: roadKinds[type],
    width: width / 10,
    layer,
  };
}

function mountainPoint(row, names, prefix) {
  const [x, y, osmId, type, elevation, label, way, osmElevation, trailWayId] = row;
  const [name, nameSource] = names[label];
  return {
    id: [prefix, ':', way ? 'w' : 'n', osmId].join(''),
    kind: 'mountain',
    name: name || featureNames[type],
    named: !!name,
    nameSource,
    lat: y / 1e7,
    lng: x / 1e7,
    height: 0,
    heightSource: 'ground',
    elevation: elevation / 10,
    elevationSource: 'dem',
    osmElevation,
    trailWayId: trailWayId ?? null,
    feature: features[type],
    osmId,
    osmType: way ? 'way' : 'node',
  };
}

const decode = { roof: roofPoint, footbridge: bridgePoint, bridge: bridgePoint, mountain: mountainPoint };

/** Complete, shared arrays. Filter a copy before sorting by camera or viewport. */
export async function loadCandidates(region, kind) {
  if (!Object.hasOwn(decode, kind)) throw new RangeError('未知机位类型 ' + kind);
  const key = region.base ?? '';
  if (!cities.has(key)) {
    const request = readIndex(region).catch((error) => {
      if (cities.get(key) === request) cities.delete(key);
      throw error;
    });
    cities.set(key, request);
    if (cities.size > 1) cities.delete(cities.keys().next().value);
  }
  const { data, decoded } = await cities.get(key);
  if (!decoded.has(kind)) {
    const prefix = region.id + ':' + kind;
    const loadRows = async () => {
      const supplement =
        kind === 'roof' && region.buildingLayers?.includes('cmab')
          ? await readCompressed(key + '/roof-supplement.bin')
          : [];
      const points = data[kind].map((row) => decode[kind](row, data.names, prefix, kind));
      for (const row of supplement) points.push(roofPoint(row, null, prefix));
      delete data[kind];
      return points;
    };
    // Share the pending decode so two overlapping searches never consume
    // the same raw rows twice, and leave a failed download retryable.
    decoded.set(
      kind,
      loadRows().catch((error) => {
        decoded.delete(kind);
        throw error;
      }),
    );
  }
  return decoded.get(kind);
}
