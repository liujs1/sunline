// The big-wheel POI (OSM node 4283186307) lies between the two mapped
// carriageways of Yongle Bridge (ways 99322099 and 99323722). Their local
// bearings of 52.85° and 53.55° fix the wheel plane, not the camera angle.
export const tianjinEye = {
  name: '天津之眼',
  lat: 39.1533766,
  lng: 117.1804081,
  height: 120,
  source: 'reference',
};

export const tianjinEyePalette = {
  eyeRim: [163, 215, 241],
  eyeTruss: [109, 176, 213],
  eyeCable: [101, 115, 132],
  eyeSupport: [217, 198, 166],
  eyeHub: [133, 140, 147],
  eyeCabin: [50, 78, 104],
  eyeCanopy: [167, 185, 197],
  eyeStation: [78, 100, 113],
  eyeDeck: [137, 132, 127],
};

const bearing = 53.2 * Math.PI / 180;
const east = Math.sin(bearing), north = Math.cos(bearing);
const cabins = 48;
const step = 2 * Math.PI / cabins;
// 110 m overall diameter, 120 m to the highest cabin, 48 passenger cabins.
// https://en.wikipedia.org/wiki/Tianjin_Eye
// Individual chords, cable sections, cabin profile and support widths are approximate.
const hub = tianjinEye.height - 55;

function cross([x, y, z], [a, b, c]) {
  return [y * c - z * b, z * a - x * c, x * b - y * a];
}

function unit(vector) {
  const length = Math.hypot(...vector);
  return vector.map(value => value / length);
}

function join(face, material, a, b) {
  for (let i = 0; i < a.length; i++) {
    const j = (i + 1) % a.length;
    face(material, a[i], a[j], b[j], b[i]);
  }
}

// Extrude a polygon normal to the member centreline. Even cables retain
// their cross section in an edge-on view or a steep upward view.
function beam(face, material, a, b, radius, endRadius = radius, sides = 4) {
  const axis = unit(b.map((value, i) => value - a[i]));
  const u = unit(cross(axis, Math.abs(axis[2]) < 0.95 ? [0, 0, 1] : [0, 1, 0]));
  const v = cross(axis, u);
  const ring = (centre, size) => Array.from({ length: sides }, (_, i) => {
    const angle = i * 2 * Math.PI / sides;
    const dx = size * Math.cos(angle), dy = size * Math.sin(angle);
    return centre.map((value, k) => value + dx * u[k] + dy * v[k]);
  });
  const start = ring(a, radius), end = ring(b, endRadius);
  join(face, material, start, end);
  if (sides > 4) {
    for (let i = 1; i < sides - 1; i++) {
      face(material, start[0], start[i], start[i + 1]);
      face(material, end[0], end[i + 1], end[i]);
    }
  }
}

function rectangle(x, y, z, w, d) {
  return [[x - w, y, z - d], [x + w, y, z - d], [x + w, y, z + d], [x - w, y, z + d]];
}

function supports(face) {
  // The two roads are provided by the street mesh. Bridge them with the
  // central boarding gallery and attach the twin Y frames to the edge piers.
  const slab = (material, x, z, width, depth, low, high) => {
    const bottom = rectangle(x, low, z, width, depth);
    const top = rectangle(x, high, z, width, depth);
    join(face, material, bottom, top);
    face(material, ...bottom);
    face(material, ...top);
  };
  slab('eyeDeck', 0, 0, 54, 13.4, 4.65, 5.6);
  slab('eyeStation', 0, 0, 43, 2.5, 5.6, 9);
  slab('eyeCanopy', 0, 0, 43.7, 2.8, 9, 9.4);
  for (const sign of [-1, 1]) {
    const fork = [0, 35.5, sign * 10.7];
    for (const x of [-46, 46]) {
      slab('eyeDeck', x, sign * 11.5, 3.75, 2.8, 0, 6.4);
      beam(face, 'eyeSupport', [x, 6.3, sign * 12], fork, 1.85, 2.45, 8);
    }
    beam(face, 'eyeSupport', fork, [0, hub, sign * 9.6], 2.5, 1.85, 8);
  }
  beam(face, 'eyeHub', [0, hub, -11.9], [0, hub, 11.9], 2.5, 2.5, 12);
}

function wheelPoint(radius, angle, z) {
  return [radius * Math.sin(angle), hub + radius * Math.cos(angle), z];
}

function cabin(face, angle) {
  // Bearings move around the rim, while the passenger floor stays level.
  const [x, y] = wheelPoint(53.6, angle, 0);
  const floor = rectangle(x, y - 1.4, 0, 0.86, 1.18);
  const sill = rectangle(x, y - 0.82, 0, 1.16, 1.52);
  const windows = rectangle(x, y + 0.91, 0, 1.16, 1.52);
  const roof = rectangle(x, y + 1.4, 0, 0.9, 1.23);
  join(face, 'eyeHub', floor, sill);
  join(face, 'eyeCabin', sill, windows);
  join(face, 'eyeHub', windows, roof);
  face('eyeHub', ...floor);
  face('eyeCanopy', ...roof);
}

function wheel(face, detailed) {
  const outer = 51.65, inner = 47.05;
  for (let i = 0; i < cabins; i++) {
    const angle = i * step;
    cabin(face, angle);
    for (const radius of [outer, inner]) {
      const phase = radius === outer ? angle : angle + step / 2;
      beam(face, 'eyeTruss', wheelPoint(radius, phase, -1.3), wheelPoint(radius, phase, 1.3), 0.2);
    }
    for (const side of [-1, 1]) {
      const z = side * 1.3;
      const start = wheelPoint(outer, angle, z);
      const middle = wheelPoint(inner, angle + step / 2, z);
      const end = wheelPoint(outer, angle + step, z);
      beam(face, 'eyeRim', start, end, 0.4);
      beam(face, 'eyeRim', middle, wheelPoint(inner, angle + 1.5 * step, z), 0.34);
      beam(face, 'eyeTruss', start, middle, 0.23);
      beam(face, 'eyeTruss', middle, end, 0.23);
      if (detailed) {
        beam(face, 'eyeCable', [0, hub, side * 2.55], middle, 0.093);
        beam(face, 'eyeHub', start, wheelPoint(53.6, angle, z), 0.16);
      }
    }
  }
}

export function tianjinEyeModels(local, elevation) {
  const { lat, lng } = tianjinEye;
  const ground = elevation(lat, lng);
  if (ground === null) return [];
  const [x, y, z] = local(lat, lng, ground);
  const distance = Math.hypot(x, z);
  const faces = [];
  function world([along, up, across]) {
    return local(lat + (along * north + across * east) / 111018.38,
      lng + (along * east - across * north) / 86439.04, ground + up);
  }
  function face(material, ...points) {
    faces.push({ material, points: points.map(world) });
  }
  supports(face);
  wheel(face, distance < 3500);
  return [{ ...tianjinEye, x, y, z, distance, radius: 57, faces }];
}
