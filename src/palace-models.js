import earcut from 'earcut';

// OSM 638741722, north wall ways 156148328/156148390, moat 4845030 and
// bridge 1031563877. Dimensions below are in metres in the gate's own axes,
// measured from the centre of the main plinth. Roof cuts, joinery and the
// individual parapet heights approximate the architecture within that plan.
const origin = { lng: 116.39058, lat: 39.920924 };
const angle = Math.atan2(1.98, 51.94);
const cos = Math.cos(angle);
const sin = Math.sin(angle);
const metresEast = 85492.25, metresNorth = 111033.1;

// Split OSM's continuous water polygon at the two bridge abutments. Cut
// the north arm off at the inner corners where the moat turns south.
const waterLevel = 49;
const northMoat = [
  [
    [116.3852997, 39.9210674], [116.3858938, 39.9210674], [116.3871051, 39.9211049],
    [116.3902969, 39.9212319], [116.3902712, 39.92168], [116.3853335, 39.9214983],
    [116.3852795, 39.9214278],
  ],
  [
    [116.3957631, 39.9213817], [116.3951662, 39.9213817], [116.390861, 39.921251],
    [116.3908352, 39.9216991], [116.3957382, 39.9218638],
  ],
].map((ring, i) => shoreline(ring.map(gateAxes), i === 0 ? 1 : -1));

// Chain the adjacent edge normals into a mitred offset. The lowered DEM
// and the paving along the bank then meet continuously around the bridge.
function shoreline(ring, side) {
  const normals = ring.map(([x, z], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    const scale = side / Math.hypot(u - x, v - z);
    return [(v - z) * scale, (x - u) * scale];
  });
  return ring.map(([x, z], i) => {
    const [ax, az] = normals.at(i - 1), [bx, bz] = normals[i];
    const scale = 1 / (1 + ax * bx + az * bz);
    return { x, z, dx: (ax + bx) * scale, dz: (az + bz) * scale };
  });
}

export function palaceWaterLevel(lat, lng, margin = 0) {
  // Reject terrain samples outside the moat plus the apron in one pass.
  if (lat < 39.9208 || lat > 39.9221 || lng < 116.3849 || lng > 116.3961) return null;
  const [east, north] = gateAxes([lng, lat]);
  const ring = northMoat[lng < 116.39058 ? 0 : 1];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    const z = a.z + a.dz * margin, v = b.z + b.dz * margin;
    if ((z > north) === (v > north)) continue;
    const x = a.x + a.dx * margin, u = b.x + b.dx * margin;
    if (east < x + (u - x) * (north - z) / (v - z)) inside = !inside;
  }
  return inside ? waterLevel : null;
}

export const palacePalette = {
  tile: [136, 77, 45],
  rib: [173, 114, 65],
  ridge: [94, 54, 36],
  gold: [221, 168, 88],
  vermilion: [133, 44, 40],
  timber: [95, 32, 34],
  recess: [54, 33, 40],
  soffit: [34, 33, 39],
  beam: [39, 74, 85],
  trim: [61, 111, 104],
  lattice: [188, 160, 127],
  stone: [76, 74, 78],
  coping: [102, 101, 103],
  marble: [207, 197, 178],
  slate: [71, 77, 86],
  granite: [115, 110, 104],
  mortar: [78, 76, 75],
  paving: [107, 99, 94],
  water: [71, 99, 108],
  bark: [65, 53, 46],
  foliage: [46, 68, 53],
  leaves: [62, 83, 58],
  shade: [33, 51, 46],
};

// Tile centroids with half-width and half-depth from the OSM footprints.
// Along the inner wall use the 6 m profile of the adjoining single-storey
// halls where the much coarser height samples also picked up the rampart.
const halls = [
  [116.389718, 39.921132, '西配房', 35.8, 2],
  [116.391387, 39.921196, '东配房', 36.9, 2.7],
  [116.390256, 39.921147, '西值房', 3.85, 5.3],
  [116.390894, 39.921167, '东值房', 4.15, 5.3],
  [116.391896, 39.920956, '房子22', 19.5, 3.5],
  [116.392509, 39.920977, '房子23', 32.75, 3.7],
  [116.39299, 39.920993, '房子24', 8.75, 3.75],
  [116.393541, 39.921012, '房子25', 38.1, 3.8],
  [116.394277, 39.921016, '房子26', 18.95, 3.7],
];
const heights = new Map([
  ['116.390582,39.920924', 31],
  ['116.386373,39.920749', 27.5],
  ['116.394813,39.92106', 27.5],
  ...halls.map(([lng, lat]) => [lng + ',' + lat, 6]),
]);

export function palaceReplacement({ lat, lng }) {
  if (Math.abs(lat - origin.lat) > 0.0004 || Math.abs(lng - origin.lng) > 0.0045) return;
  return heights.get(lng + ',' + lat);
}

// Reuse a local north-facing detail on any of the four façades.
function sides(face, width, depth, draw) {
  draw(face, width, depth);
  draw((material, ...points) => face(material, ...points.map(([x, y, z]) => [z, y, -x])), depth, width);
  draw((material, ...points) => face(material, ...points.map(([x, y, z]) => [-x, y, -z])), width, depth);
  draw((material, ...points) => face(material, ...points.map(([x, y, z]) => [-z, y, x])), depth, width);
}

function panel(face, material, left, right, z, low, high) {
  face(material, [left, low, z], [right, low, z], [right, high, z], [left, high, z]);
}

function box(face, material, left, right, back, front, low, high) {
  if (right < left) [left, right] = [right, left];
  if (front < back) [back, front] = [front, back];
  panel(face, material, left, right, front, low, high);
  panel(face, material, right, left, back, low, high);
  face(material, [left, low, back], [left, low, front], [left, high, front], [left, high, back]);
  face(material, [right, low, front], [right, low, back], [right, high, back], [right, high, front]);
  face(material, [left, high, front], [right, high, front], [right, high, back], [left, high, back]);
}

function post(face, material, x, z, radius, low, high) {
  const edge = i => [x + radius * Math.cos(i * Math.PI / 4), z + radius * Math.sin(i * Math.PI / 4)];
  for (let i = 0; i < 8; i++) {
    const [a, b] = edge(i);
    const [c, d] = edge(i + 1);
    face(material, [c, low, d], [a, low, b], [a, high, b], [c, high, d]);
  }
}

// The two roof slopes meet at the hips. Each section narrows towards the
// ridge; a second curve lifts just the four corners clear of the fascia.
function hipRoof(face, width, depth, eave, top, ridgeWidth, ridgeDepth, detailed) {
  sides(face, width, depth, (side, w, d) => {
    const endW = w === width ? ridgeWidth : ridgeDepth;
    const endD = w === width ? ridgeDepth : ridgeWidth;
    const lift = Math.min(1.15, (top - eave) * 0.38);
    function point(u, t, offset = 0) {
      const curve = (top - eave) * t * (0.35 + 0.65 * t);
      const corner = lift * (1 - t) ** 2 * u ** 6;
      return [u * (w + t * (endW - w)), eave + curve + corner + offset, d + t * (endD - d)];
    }
    const cuts = [-1, -0.92, -0.8, -0.6, 0, 0.6, 0.8, 0.92, 1];
    const steps = detailed ? 5 : 3;
    function strip(material, a, b) {
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        const next = (i + 1) / steps;
        side(material, point(a, t), point(b, t), point(b, next), point(a, next));
      }
    }
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1], b = cuts[i];
      if (!detailed) strip('tile', a, b);
      side('ridge', point(a, 0, -0.25), point(b, 0, -0.25), point(b, 0), point(a, 0));
      side('soffit', point(b, 0, -0.25), point(a, 0, -0.25),
        [a * w * 0.72, eave - 0.85, d * 0.65], [b * w * 0.72, eave - 0.85, d * 0.65]);
    }
    if (detailed) {
      // Adjacent strips share every slope sample so a grazing view cannot
      // see the ribs cutting through the roof surface.
      const count = Math.round(2 * w / 0.52);
      for (let i = 0; i < count; i++) {
        const a = 2 * i / count - 1, b = 2 * (i + 1) / count - 1;
        strip('tile', a, b - 0.096 / w);
        strip('rib', b - 0.096 / w, b);
      }
      const length = Math.hypot(w - endW, d - endD);
      for (let i = 1; i <= 7; i++) {
        const [x, y, z] = point(1, i * 0.4 / length);
        const tip = [x + 0.06, y + (i === 7 ? 0.59 : 0.37), z + 0.06];
        const base = [[x - 0.14, y, z], [x, y, z + 0.14], [x + 0.14, y, z], [x, y, z - 0.14]];
        for (let j = 0; j < 4; j++) side('ridge', base[j], base[(j + 1) % 4], tip);
      }
    }
  });
  box(face, 'ridge', -ridgeWidth, ridgeWidth, -ridgeDepth, ridgeDepth, top - 0.2, top + 0.1);
}

function plinth(face, detailed) {
  // Three through passages with semicircular vaults. Leave the openings
  // clear all the way to the south side, including when looking upwards.
  const front = 12.9, back = -12.8, top = 9.8;
  let left = -16;
  for (const x of [-9, 0, 9]) {
    const radius = x === 0 ? 2.65 : 2.15;
    box(face, 'vermilion', left, x - radius, back, front, -1, top);
    left = x + radius;
    const arch = (i, z) => [
      x + radius * Math.cos(i * Math.PI / 12), 3.8 + radius * Math.sin(i * Math.PI / 12), z,
    ];
    for (let i = 0; i < 12; i++) {
      for (const z of [front, back]) {
        const a = arch(i, z), b = arch(i + 1, z);
        face('vermilion', a, b, [b[0], top, z], [a[0], top, z]);
      }
      face('recess', arch(i, front), arch(i + 1, front), arch(i + 1, back), arch(i, back));
    }
  }
  box(face, 'vermilion', left, 16, back, front, -1, top);
  for (const sign of [-1, 1]) {
    box(face, 'stone', sign * 16, sign * 24, back, front, -1, top);
    box(face, 'stone', sign * 24, sign * 26, -2, front, -1, top);
    const end = sign < 0 ? -58 : 56.9;
    const edge = sign < 0 ? 5.7 : 7;
    box(face, 'stone', sign * 24, end, -2, edge, -1, top);
    for (const z of [-8.4, -2]) {
      face('stone', [sign * 24, -1, z], [end, -1, z], [end, 0, z], [sign * 24, top, z]);
    }
    face('coping', [sign * 24, top, -8.4], [end, 0, -8.4], [end, 0, -2], [sign * 24, top, -2]);
  }
  box(face, 'coping', -24.1, 24.1, -12.9, 13, top, 10.05);
  box(face, 'coping', -3.7, 3.7, 12.9, 13.02, 7.25, 9.25);
  panel(face, 'marble', -3.5, 3.5, 13.04, 7.4, 9.1);
  sides(face, 22.8, 11.6, (side, w, d) => {
    panel(side, 'marble', -w, w, d, 10.05, 10.23);
    panel(side, 'marble', -w, w, d, 10.5, 10.62);
    const count = Math.ceil(w * 2 / 1.75);
    for (let i = 0; i < count; i++) {
      const x = w * (2 * i / count - 1);
      if (detailed) box(side, 'marble', x - 0.11, x + 0.11, d - 0.11, d + 0.11, 10.05, 10.96);
      else panel(side, 'marble', x - 0.11, x + 0.11, d, 10.05, 10.96);
    }
  });
}

// Chiwen sweep out from the ends of the horizontal roof ridge.
function ridgeEnd(face, sign) {
  let prior;
  for (const [x, y, half] of [[11.6, 29, 0.56], [11.75, 29.65, 0.43],
    [11.48, 30.35, 0.4], [11.64, 30.8, 0.24], [11.88, 31, 0.06]]) {
    const ring = [[-half, -half], [-half, half], [half, half], [half, -half]]
      .map(([dx, z]) => [sign * (x + dx), y, z]);
    if (prior) {
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        face('ridge', prior[i], prior[j], ring[j], ring[i]);
      }
    }
    prior = ring;
  }
  face('ridge', ...prior);
}

function gatehouse(face, detailed) {
  plinth(face, detailed);
  box(face, 'timber', -15.2, 15.2, -6.2, 6.2, 10.05, 16.9);
  sides(face, 15.2, 6.2, (side, w, d) => {
    const bays = w > d ? 5 : 3;
    for (let i = 0; i < bays; i++) {
      const x = w * ((2 * i + 1) / bays - 1);
      const half = w / bays - 0.35;
      panel(side, 'recess', x - half, x + half, d + 0.02, 11.1, 14.6);
      if (!detailed) continue;
      for (let bar = -5; bar <= 5; bar++) {
        const u = x + half * bar / 6;
        panel(side, 'lattice', u - 0.035, u + 0.035, d + 0.04, 11.1, 14.6);
      }
      for (let y = 11.5; y < 14.6; y += 0.43) {
        panel(side, 'lattice', x - half, x + half, d + 0.04, y, y + 0.065);
      }
    }
  });
  sides(face, 18.4, 9, (side, w, d) => {
    const bays = w > d ? 7 : 5;
    for (let i = 0; i < bays; i++) {
      const x = w * (2 * i / bays - 1);
      post(side, 'vermilion', x, d, 0.37, 10.05, 15.8);
      box(side, 'trim', x - 0.58, x + 0.58, d - 0.46, d + 0.46, 15.2, 15.64);
    }
  });
  for (const [w, d, y] of [[18.9, 9.5, 15.45], [16.5, 7.65, 20.95]]) {
    box(face, 'beam', -w, w, -d, d, y, y + 1.42);
    sides(face, w, d, (side, width, depth) => {
      for (const h of [y + 0.1, y + 1.08]) panel(side, 'trim', -width, width, depth + 0.02, h, h + 0.14);
      if (!detailed) return;
      for (let x = -width + 0.6; x < width; x += 1.2) {
        side('gold', [x - 0.13, y + 0.67, depth + 0.04], [x, y + 0.5, depth + 0.04],
          [x + 0.13, y + 0.67, depth + 0.04], [x, y + 0.84, depth + 0.04]);
      }
    });
  }
  box(face, 'soffit', -16.1, 16.1, -7.35, 7.35, 16.7, 22.95);
  hipRoof(face, 21.5, 11.65, 17.25, 20.6, 16.1, 7.35, detailed);
  hipRoof(face, 19.65, 10.25, 23.05, 29.1, 11.7, 0.2, detailed);
  box(face, 'rib', -11.9, 11.9, -0.24, 0.24, 29.1, 29.48);
  for (const sign of [-1, 1]) {
    ridgeEnd(face, sign);
    box(face, 'rib', -1.3, 1.3, 7.65 * sign, 7.98 * sign, 20.34, 22.93);
    panel(face, 'beam', -1.15, 1.15, 8 * sign, 20.49, 22.78);
  }
}

function wall(face, sign, detailed) {
  const start = sign * 26, end = sign < 0 ? -345.9 : 347.8;
  const front = 12.9;
  const far = sign < 0 ? 8.9 : 15.5;
  const edge = (t, y, setback = 0) => [start + t * (end - start), y, front + t * (far - front) - setback];
  for (const setback of [0, 6.6]) {
    face('stone', edge(0, -2, setback), edge(1, -2, setback), edge(1, 9.3, setback), edge(0, 9.3, setback));
    face('coping', edge(0, 9.3, setback), edge(1, 9.3, setback), edge(1, 9.8, setback), edge(0, 9.8, setback));
  }
  face('stone', edge(0, 9.8), edge(1, 9.8), edge(1, 9.8, 6.6), edge(0, 9.8, 6.6));
  if (!detailed) return;
  const count = Math.round(Math.abs(end - start) / 1.7);
  for (let i = 0; i < count; i++) {
    const a = i / count, b = (i + 0.66) / count;
    face('stone', edge(a, 9.8), edge(b, 9.8), edge(b, 10.24), edge(a, 10.24));
    face('coping', edge(a, 10.24), edge(b, 10.24), edge(b, 10.24, 0.5), edge(a, 10.24, 0.5));
  }
}

function cornerTower(face) {
  box(face, 'stone', -14.4, 14.4, -14.3, 14.3, -2, 9.8);
  box(face, 'timber', -7.4, 7.4, -7.4, 7.4, 9.8, 20.5);
  for (const [y, width] of [[13.6, 10.6], [17.1, 9.2]]) {
    box(face, 'beam', -7.6, 7.6, -7.6, 7.6, y - 1.05, y - 0.5);
    hipRoof(face, width, width, y, y + 3.1, 5.5, 5.5, false);
  }
  // Four small gables meet under a shared finial on the cruciform roof.
  hipRoof(face, 8, 8, 20.9, 23.45, 5.5, 5.5, false);
  sides(face, 5.5, 5.5, side => {
    side('timber', [-5.5, 23.45, 5.5], [5.5, 23.45, 5.5], [0, 26, 5.5]);
    for (const sign of [-1, 1]) {
      const x = sign * 5.5;
      side('tile', [x, 23.5, 5.85], [0, 26, 5.85], [0, 26, 0], [x, 23.5, 0]);
      side('rib', [x, 23.5, 5.85], [0, 26, 5.85], [0, 26.26, 5.85], [x, 23.76, 5.85]);
    }
    box(side, 'ridge', -0.24, 0.24, 5.38, 5.85, 26, 26.85);
  });
  box(face, 'gold', -0.32, 0.32, -0.32, 0.32, 26, 27.5);
}

function hall(face, width, depth) {
  box(face, 'stone', -width, width, -depth, depth, -1.5, 1.05);
  box(face, 'vermilion', -width, width, -depth, depth, 1.05, 3.55);
  box(face, 'timber', -width - 0.06, width + 0.06, -depth - 0.06, depth + 0.06, 1.05, 1.2);
  box(face, 'soffit', -width - 0.45, width + 0.45, -depth - 0.55, depth + 0.55, 3.33, 3.55);
  for (const sign of [-1, 1]) {
    const edge = (x, t) => [x, 3.55 + 2.2 * t ** 1.5, sign * (depth + 0.55) * (1 - t)];
    const a = -width - 0.45, b = width + 0.45;
    for (let i = 0; i < 4; i++) {
      const t = i / 4, next = (i + 1) / 4;
      face('slate', edge(a, t), edge(b, t), edge(b, next), edge(a, next));
      for (const x of [-width, width]) face('timber', edge(x, t), edge(x, next), [x, 3.55, 0]);
    }
  }
  box(face, 'soffit', -width - 0.55, width + 0.55, -0.12, 0.12, 5.7, 6);
}

function embankment(face, a, b, detailed) {
  const level = ({ x, z, dx, dz }, y, offset = 0) => [x + dx * offset, y, z + dz * offset];
  const courses = [-4.2, -2.7, -2.15, -1.6, -1.05, -0.5, 0, 0.36];
  const bridge = Math.abs(a.x) < 26 && Math.abs(b.x) < 26;
  const stones = Math.round(Math.hypot(a.x - b.x, a.z - b.z) / 1.6);
  for (let i = 1; i < courses.length; i++) {
    const low = courses[i - 1], high = courses[i] - 0.045;
    face('granite', level(a, low), level(b, low), level(b, high), level(a, high));
    face('mortar', level(a, high), level(b, high), level(b, courses[i]), level(a, courses[i]));
    if (!bridge || !detailed) continue;
    // Stagger the vertical joints in the cut stone of the two abutments.
    const joint = (t, y) => {
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      return [x + Math.sign(x) * 0.012, y, z];
    };
    for (let j = 1; j < stones; j++) {
      const t = (j - (i % 2) / 2) / stones;
      const end = t + 0.035 / stones;
      face('mortar', joint(t, low), joint(end, low), joint(end, high), joint(t, high));
    }
  }
  face('granite', level(a, 0.36), level(b, 0.36), level(b, 0.36, 0.32), level(a, 0.36, 0.32));
  face('coping', level(a, 0.36, 0.32), level(b, 0.36, 0.32), level(b, 0, 0.32), level(a, 0, 0.32));
  // Overlap the terrain cut (at most 18 m) into the unmodified DEM.
  face('paving', level(a, 0, 0.32), level(b, 0, 0.32), level(b, 0, 22), level(a, 0, 22));
}

function gateAxes([lng, lat]) {
  const east = (lng - origin.lng) * metresEast;
  const north = (lat - origin.lat) * metresNorth;
  return [cos * east + sin * north, cos * north - sin * east];
}

// OSM tree rows 638741714 and 638741715 give the two alignments, but
// neither individual trunk positions nor heights. Space them about 6.7 m
// apart, keeping each crown separate and the lower trunks visible.
const bridgeRows = [
  [[116.3907601, 39.9216198], [116.3907789, 39.9212557]],
  [[116.3903081, 39.9216105], [116.3903269, 39.9212464]],
];

function bridgeTree(face, seed, detailed) {
  const height = 7.9 + 0.86 * Math.sin(2.34 * seed);
  post(face, 'bark', 0, 0, 0.18, -0.12, height * 0.63);
  function crown(x, y, z, width, half, phase) {
    const ring = Array.from({ length: 6 }, (_, i) => {
      const angle = i * Math.PI / 3 + phase;
      const radius = width * (1 + 0.15 * Math.sin(angle * 4 + seed));
      const u = radius * Math.cos(angle), v = radius * Math.sin(angle);
      const tilt = 0.14 * Math.cos(2 * angle + seed);
      return [[x + u, y - half * (0.49 + tilt), z + v],
        [x + u * 0.79, y + half * (0.68 + tilt), z + v * 0.79]];
    });
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = ring[i], [c, d] = ring[(i + 1) % ring.length];
      face('shade', a, c, [x, y - half, z]);
      face('foliage', a, b, d, c);
      face('leaves', b, [x, y + half, z], d);
    }
  }
  crown(0, height * 0.71, 0, detailed ? 1.65 : 2.6, height * 0.29, seed);
  if (!detailed) return;
  for (let i = 0; i < 5; i++) {
    const angle = seed + i * 2 * Math.PI / 5;
    const dx = Math.cos(angle), dz = Math.sin(angle);
    const y = height * (0.57 + 0.075 * Math.sin(3 * angle));
    const x = 1.46 * dx, z = 1.46 * dz;
    face('bark', [0, 2.15, 0], [x, y, z], [0, 2.55, 0]);
    crown(x, y, z, 1.24 + 0.21 * Math.cos(angle * 3), 1.72, angle);
  }
}

function moat(face, bank, ground, detailed) {
  const surface = bank.map(({ x, z }) => [x, waterLevel - ground, z]);
  const indices = earcut(bank.flatMap(({ x, z }) => [x, z]));
  for (let i = 0; i < indices.length; i += 3) {
    face('water', surface[indices[i]], surface[indices[i + 1]], surface[indices[i + 2]]);
  }
  for (let i = 1; i < bank.length; i++) {
    embankment(face, bank[i], bank[(i + 1) % bank.length], detailed);
  }
}

export function palaceModels(local, elevation) {
  const ground = elevation(origin.lat, origin.lng);
  if (ground === null) return [];
  const patches = [];
  function patch(name, east, north, draw) {
    const world = ([x, y, z]) => {
      x += east;
      z += north;
      return local(origin.lat + (x * sin + z * cos) / metresNorth,
        origin.lng + (x * cos - z * sin) / metresEast, ground + y);
    };
    const [x, , z] = world([0, 0, 0]);
    const distance = Math.hypot(x, z);
    let low = Infinity, high = -Infinity, radius = 0;
    const faces = [];
    function face(material, ...vertices) {
      const points = vertices.map(world);
      for (const [u, v, w] of points) {
        low = Math.min(low, v);
        high = Math.max(high, v);
        radius = Math.max(radius, Math.hypot(u - x, w - z));
      }
      faces.push({ material, points });
    }
    draw(face, distance < 1500);
    patches.push({ name, x, y: low, z, distance, radius, height: high - low, faces });
  }

  patch('神武门', 0, 0, gatehouse);
  patch('西北角楼', -360.2, -5.7, cornerTower);
  patch('东北角楼', 362.2, 1.3, cornerTower);
  for (const sign of [-1, 1]) {
    patch('北城墙', 0, 0, (face, detailed) => wall(face, sign, detailed));
  }
  for (const [lng, lat, name, w, d] of halls) {
    patch(name, ...gateAxes([lng, lat]), face => hall(face, w, d));
  }
  for (const [row, [start, end]] of bridgeRows.entries()) {
    const [x, z] = gateAxes(start), [u, v] = gateAxes(end);
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      patch('神武门桥行道树', x + t * (u - x), z + t * (v - z),
        (face, detailed) => bridgeTree(face, 7 * row + i + 1, detailed));
    }
  }
  for (const bank of northMoat) patch('筒子河', 0, 0, (face, detailed) => moat(face, bank, ground, detailed));
  return patches;
}
