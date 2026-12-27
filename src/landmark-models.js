// Stylised silhouettes for the local building tiles. Dimensions between the
// mapped footprint and the documented roof height are approximate.
function scale(ring, x, z = x) {
  return ring.map(([a, b]) => [a * x, b * z]);
}

function rectangle(left, right, south, north) {
  return [
    [left, south],
    [right, south],
    [right, north],
    [left, north],
  ];
}

function circle(radius, count = 24) {
  return Array.from({ length: count }, (_, i) => {
    const angle = (2 * Math.PI * i) / count;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
}

function rotate(ring, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return ring.map(([x, z]) => [x * cos - z * sin, x * sin + z * cos]);
}

// The curved triangular skin turns 120° and narrows to about half its
// original width. OSM roof parts step up from the east to the west edge.
function shanghaiTower(ring, add) {
  let previous = ring;
  const roof = 590 / 632;
  for (let i = 1; i <= 20; i++) {
    const t = i / 20;
    const size = 1 - 0.7 * t + 0.19 * t ** 2;
    const next = rotate(scale(ring, size), (t * 2 * Math.PI) / 3);
    add(((i - 1) * roof) / 20, (i * roof) / 20, previous, next, 'glass');
    previous = next;
  }
  const crest = previous.map(([x, z]) => [x * 0.26 - 17, z * 0.78]);
  add(roof, 1, previous, crest, 'glass');
}

function orientalPearl(add) {
  // OSM building parts 520990194–6 describe the three upright shafts.
  // Detached outer braces meet the frame just below the first sphere.
  const post = (x, z, r) => circle(r, 12).map(([u, v]) => [x + u, z + v]);
  for (const [x, z] of [[-5.7, 7.1], [8.9, 1.5], [-3.5, -8.7]]) {
    const shaft = post(x, z, 4.7);
    add(0, 275 / 468, shaft, shaft, 'stone');
  }
  for (const [x, z] of [[-54.5, -7.9], [36.6, -40.8], [20.4, 50.5]]) {
    add(0, 85 / 468, post(x, z, 3.6), post(x * 0.13, z * 0.13, 3.3), 'stone');
  }
  for (const y of [118.6, 141, 163.4, 185.9, 208.3, 230.8]) {
    const link = circle(12, 12);
    add(y / 468, (y + 7.9) / 468, link, link, 'wall');
  }
  // Sample latitude rings on each observation sphere, keeping a thin
  // flat cap so there are no coincident vertices at the poles.
  for (const [centre, radius] of [[96.4, 24.5], [275, 22.1], [347.7, 7.3]]) {
    let prior = circle(0.1);
    let start = centre - radius;
    for (let i = 1; i <= 12; i++) {
      const angle = (i * Math.PI) / 12;
      const next = circle(Math.max(0.1, Math.sin(angle) * radius));
      const end = centre - Math.cos(angle) * radius;
      add(start / 468, end / 468, prior, next, i === 6 || i === 7 ? 'glass' : 'wall');
      prior = next;
      start = end;
    }
  }
  add(275 / 468, 347.7 / 468, circle(4.7), circle(4.7), 'stone');
  add(347.7 / 468, 406.2 / 468, circle(2.65), circle(2.65), 'wall');
  add(406.2 / 468, 1, circle(1.6), circle(0.6), 'stone');
}

// The long roof diagonal runs SW–NE. Leave the open trapezoid between
// the 430 m and 470 m OSM building parts by modelling two separate piers.
function worldFinancialCenter(add) {
  const align = (points) => rotate(points, (50 * Math.PI) / 180);
  const section = (depth) => align([
    [-42, 0], [-34, -8], [0, -depth], [34, -8],
    [42, 0], [34, 8], [0, depth], [-34, 8],
  ]);
  add(0, 430 / 492, section(42), section(18), 'glass');
  for (const side of [-1, 1]) {
    const pier = (inner, depth) => align([
      [inner, -depth], [34, -8], [42, 0], [34, 8], [inner, depth],
    ].map(([x, z]) => [side * x, side * z]));
    add(430 / 492, 470 / 492, pier(16, 13.3), pier(23, 9.6), 'glass');
  }
  add(470 / 492, 1, section(13), section(10), 'glass');
}

function jinMao(ring, add) {
  add(0, 10 / 420.5, ring, ring, 'stone');
  // Receding octagonal tiers become shorter towards the spire.
  const tiers = [10, 85, 150, 206, 252, 289, 319, 343, 361, 374, 383];
  for (let i = 1; i < tiers.length; i++) {
    const radius = 33 - i * 1.8;
    const base = tiers[i - 1] / 420.5;
    const lip = (tiers[i] - 3) / 420.5;
    const plan = circle(radius, 8);
    add(base, lip, plan, plan, 'glass');
    add(lip, tiers[i] / 420.5, circle(radius + 1.4, 8), circle(radius - 1.8, 8), 'stone');
  }
  add(383 / 420.5, 400 / 420.5, circle(12, 8), circle(3, 8), 'stone');
  add(400 / 420.5, 1, circle(1.8, 8), circle(0.5, 8), 'wall');
}

// The OSM building parts put the two towers in the NW and SE corners.
// The low podium wraps around the NE corner, the cantilever around the SW.
function cctv(add) {
  const podium = [
    [-19, 26],
    [26, 26],
    [26, -24],
    [80, -24],
    [80, 84],
    [-19, 84],
  ];
  const northWest = (t) => rectangle(-79, -19, 26 - 24 * t, 84 - 24 * t);
  const southEast = (t) => rectangle(26 - 24 * t, 80 - 24 * t, -84, -24);
  const overhang = (t) => {
    const corner = 26 - 24 * t;
    return [
      [-79, -84],
      [corner, -84],
      [corner, -24],
      [-19, -24],
      [-19, corner],
      [-79, corner],
    ];
  };
  const underside = 161 / 234;
  add(0, 46.45 / 234, podium, podium, 'glass');
  add(0, 1, northWest(0), northWest(1), 'glass');
  add(0, 1, southEast(0), southEast(1), 'glass');
  add(underside, 1, overhang(underside), overhang(1), 'glass');
}

function chinaZun(add) {
  // Rounded square, narrowing from 80 m to 54 m before flaring to 69 m.
  const rounded = (value) => Math.sign(value) * Math.abs(value) ** 0.35;
  const outline = circle(1).map(([x, z]) => [rounded(x), rounded(z)]);
  const width = (t) => (t < 0.6 ? 54 + 26 * (1 - t / 0.6) ** 2 : 54 + 15 * ((t - 0.6) / 0.4) ** 2);
  let prior = scale(outline, 40);
  for (let i = 1; i <= 20; i++) {
    const next = scale(outline, width(i / 20) / 2);
    add((i - 1) / 20, i / 20, prior, next, 'glass');
    prior = next;
  }
}

function stadium(ring, add) {
  // Separate sectors leave the field open. The saddle reaches its high
  // points on the east and west sides and dips over the north/south ends.
  for (let i = 0; i < ring.length; i++) {
    const left = ring[i];
    const right = ring[(i + 1) % ring.length];
    const angle = Math.atan2(left[1] + right[1], left[0] + right[0]);
    const rim = Math.min(1, 0.625 + 0.378 * Math.cos(angle) ** 2);
    const sector = (outer, inner) => [...scale([left, right], outer), ...scale([right, left], inner)];
    add(0, 0.5, sector(0.86, 0.64), sector(1, 0.61), 'stone');
    add(0.5, rim, sector(1, 0.61), sector(0.985, 0.54), 'stone');
  }
}

// Upright loops above the main observation platform. Each loop is formed
// by two curved strips, so the sky remains visible through the crown.
function olympicCrown(add) {
  const radius = 3.6;
  const halfWidth = 0.37;
  const postTop = 246.8 + 6.8;
  add(246.8 / 264.8, postTop / 264.8, circle(5), circle(4), 'stone');
  for (const x of [-8, -4, 0, 4, 8]) {
    const upper = x % 8 === 0;
    const centre = upper ? 264.8 - radius : postTop + radius;
    const z = upper ? 0.24 : -0.24;
    for (const side of [-1, 1]) {
      const strip = (offset) => {
        const middle = x + side * Math.sqrt(Math.max(0, radius ** 2 - offset ** 2));
        return rectangle(middle - halfWidth, middle + halfWidth, z - 0.36, z + 0.36);
      };
      const angles = [-90, -60, -30, 0, 30, 60, 90];
      const offsets = angles.map((a) => radius * Math.sin((a * Math.PI) / 180));
      for (let i = 1; i < offsets.length; i++) {
        const a = offsets[i - 1];
        const b = offsets[i];
        add((centre + a) / 264.8, (centre + b) / 264.8, strip(a), strip(b), 'gold');
      }
    }
  }
}

function gate(name, ring, add) {
  const tiananmen = name === '天安门城楼';
  const base = tiananmen ? 13 / 34.7 : 0.365;
  // Build piers around the gate openings along the mapped local east axis.
  const edges = ring.map(([x, z], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    return { length: Math.hypot(u - x, v - z), angle: Math.atan2(v - z, u - x) };
  });
  const { length: width, angle } = edges.reduce((a, b) => (a.length > b.length ? a : b));
  const depth = Math.min(...edges.map((edge) => edge.length));
  const slab = (lo, hi) =>
    rectangle(lo, hi, -depth / 2, depth / 2).map(([u, v]) => [
      u * Math.cos(angle) - v * Math.sin(angle),
      u * Math.sin(angle) + v * Math.cos(angle),
    ]);
  const openings = tiananmen ? [-0.23, -0.115, 0, 0.115, 0.23] : [0];
  let lo = -width / 2;
  for (const offset of openings) {
    const middle = offset * width;
    const radius = width * (middle === 0 ? 0.03 : 0.02);
    const pier = slab(lo, middle - radius);
    add(0, 0.19, pier, pier, 'wall');
    lo = middle + radius;
  }
  const lastPier = slab(lo, width / 2);
  add(0, 0.19, lastPier, lastPier, 'wall');
  add(0.19, base, ring, scale(ring, 0.97), 'wall');
  const hall = scale(ring, tiananmen ? 0.48 : 0.34, tiananmen ? 0.66 : 0.76);
  const tile = tiananmen ? 'gold' : 'roof';
  add(base, 0.6, hall, hall, 'wall');
  add(0.6, 0.69, scale(hall, 1.18, 1.32), scale(hall, 0.94), tile);
  add(0.69, 0.78, scale(hall, 0.94), scale(hall, 0.94), 'wall');
  add(0.78, 0.85, scale(hall, 1.09, 1.18), scale(hall, 0.9, 0.81), tile);
  add(0.85, 1, scale(hall, 0.9, 0.81), scale(hall, 0.72, 0.04), tile);
}

/**
 * Return CCW pairs of horizontal sections, in metres relative to the building
 * centre. Each input ring omits the closing vertex. Heights are above ground.
 */
export function landmarkParts(name, ring, height) {
  const parts = [];
  function add(low, high, bottom, top, material) {
    parts.push({ bottom, top, y0: low * height, y1: high * height, material });
  }
  // Each row is [top elevation, bottom scale, top scale, finish]. A break
  // between adjacent scales models a projecting eave or observation deck.
  function profile(plan, rows, low = 0) {
    for (const [high, bottom, top, material] of rows) {
      add(low, high, scale(plan, bottom), scale(plan, top), material);
      low = high;
    }
  }

  switch (name) {
    case '神武门':
      profile(rotate(rectangle(-26, 26, -12.9, 12.9), 0.038), [
        [0.33, 1, 0.98, 'stone'],
        [0.55, 0.66, 0.66, 'wall'],
        [0.66, 0.87, 0.54, 'gold'],
        [0.76, 0.53, 0.53, 'wall'],
        [1, 0.73, 0.23, 'gold'],
      ]);
      break;
    case '上海中心大厦':
      shanghaiTower(ring, add);
      break;
    case '东方明珠广播电视塔':
      orientalPearl(add);
      break;
    case '上海环球金融中心':
      worldFinancialCenter(add);
      break;
    case '金茂大厦':
      jinMao(ring, add);
      break;
    case '天津广播电视塔':
      profile(circle(1), [
        [0.1, 15, 12, 'stone'],
        [0.56, 12, 7, 'stone'],
        [0.6, 7, 21, 'stone'],
        [0.62, 21, 22, 'glass'],
        [0.645, 22, 19, 'glass'],
        [0.66, 19, 14, 'stone'],
        [0.68, 14, 7, 'wall'],
        [0.75, 7, 4.5, 'stone'],
        [0.86, 3.8, 2, 'wall'],
        [1, 2, 0.48, 'stone'],
      ]);
      break;
    case '天津环球金融中心':
      profile(ring, [
        [0.08, 1, 0.97, 'glass'],
        [0.52, 0.97, 0.85, 'glass'],
        [0.88, 0.85, 0.8, 'glass'],
        [0.96, 0.8, 0.76, 'glass'],
        [1, 0.76, 0.67, 'stone'],
      ]);
      break;
    case '中国尊':
      chinaZun(add);
      break;
    case '央视总部大楼':
      cctv(add);
      break;
    case '中央电视塔':
      profile(circle(1), [
        [0.05, 36, 24, 'stone'],
        [0.12, 24, 15, 'stone'],
        [0.49, 15, 9, 'stone'],
        [0.53, 9, 20, 'stone'],
        [0.55, 20, 22, 'glass'],
        [0.59, 22, 20, 'glass'],
        [0.61, 20, 13, 'wall'],
        [0.64, 13, 8, 'stone'],
        [0.71, 8, 4, 'stone'],
        [0.84, 3.6, 2.4, 'wall'],
        [0.93, 2.4, 1.4, 'stone'],
        [1, 1.4, 0.55, 'wall'],
      ]);
      break;
    case '天坛祈年殿':
      profile(circle(1), [
        [0.1, 21, 20, 'stone'],
        [0.2, 18, 17, 'stone'],
        [0.38, 12, 12, 'wall'],
        [0.43, 15, 12, 'roof'],
        [0.5, 12, 9.7, 'roof'],
        [0.56, 9.7, 9.7, 'wall'],
        [0.61, 12.4, 9.5, 'roof'],
        [0.68, 9.5, 7.5, 'roof'],
        [0.73, 7.5, 7.5, 'wall'],
        [0.8, 10, 6, 'roof'],
        [0.94, 6, 1.1, 'roof'],
        [1, 1.1, 0.32, 'gold'],
      ]);
      break;
    case '鼓楼':
      if (height < 35) return null; // Other temples also have a small 鼓楼.
      profile(ring, [
        [0.3, 1, 0.96, 'stone'],
        [0.5, 0.83, 0.83, 'wall'],
        [0.59, 1, 0.77, 'roof'],
        [0.66, 0.77, 0.77, 'wall'],
        [0.74, 0.92, 0.71, 'roof'],
        [0.81, 0.71, 0.71, 'wall'],
      ]);
      add(0.81, 1, scale(ring, 0.88), scale(ring, 0.53, 0.035), 'roof');
      break;
    case '国家体育场':
      stadium(ring, add);
      break;
    case '北海白塔':
      add(0, 0.14, ring, scale(ring, 0.93), 'stone');
      add(0.14, 0.22, scale(ring, 0.78), scale(ring, 0.83), 'stone');
      profile(
        circle(1),
        [
          [0.31, 5.4, 6.9, 'stone'],
          [0.39, 6.9, 7.1, 'stone'],
          [0.47, 7.1, 6.5, 'stone'],
          [0.57, 6.5, 3.9, 'stone'],
          [0.62, 3.9, 2.6, 'stone'],
          [0.88, 3.2, 1.6, 'stone'],
          [0.91, 3.1, 2.9, 'gold'],
          [0.95, 2.9, 0.9, 'gold'],
          [1, 0.9, 0.18, 'gold'],
        ],
        0.22,
      );
      break;
    case '景山万春亭':
    case '颐和园佛香阁': {
      const tiers = name === '景山万春亭' ? 3 : 4;
      add(0, 0.08, ring, ring, 'stone');
      const step = 0.88 / tiers;
      for (let i = 0; i < tiers; i++) {
        const base = 0.08 + i * step;
        const radius = 1 - i * 0.11;
        const wall = scale(ring, radius * 0.88);
        add(base, base + step * 0.55, wall, wall, 'wall');
        const upper = i === tiers - 1 ? 0.1 : radius * 0.79;
        add(base + step * 0.55, base + step, scale(ring, radius * 1.19), scale(ring, upper), 'gold');
      }
      add(0.96, 1, scale(ring, 0.1), scale(ring, 0.022), 'gold');
      break;
    }
    case '天安门城楼':
    case '正阳门城楼':
      gate(name, ring, add);
      break;
    case '北京奥林匹克塔':
    case '奥林匹克塔副塔': {
      const main = name === '北京奥林匹克塔';
      const deck = main ? 246.8 / 264.8 : 1;
      profile(circle(main ? 20 : 12, 16), [
        [deck - 0.09, 0.4, 0.4, 'stone'],
        [deck - 0.039, 0.4, 0.72, 'stone'],
        [deck - 0.02, 0.72, 1, 'glass'],
        [deck, 1, 1, 'stone'],
      ]);
      if (main) olympicCrown(add);
      break;
    }
    case '国家大剧院': {
      // Sample an elliptical half dome more closely at its apex.
      let previous = ring;
      let base = 0;
      for (let i = 1; i <= 10; i++) {
        const angle = (i * Math.PI) / 20;
        const next = scale(ring, Math.max(0.015, Math.cos(angle)));
        add(base, Math.sin(angle), previous, next, 'glass');
        base = Math.sin(angle);
        previous = next;
      }
      break;
    }
    case '国家游泳中心':
      profile(ring, [
        [0.075, 0.995, 1, 'stone'],
        [0.94, 1, 1, 'glass'],
        [1, 1, 0.975, 'glass'],
      ]);
      break;
    case '天宁寺塔':
      profile(ring, [
        [0.09, 1, 0.88, 'stone'],
        [0.2, 0.76, 0.76, 'stone'],
        [0.25, 0.82, 0.66, 'stone'],
        [0.48, 0.54, 0.52, 'stone'],
      ]);
      for (let i = 0; i < 13; i++) {
        const base = 0.48 + i * 0.034;
        const radius = 0.67 - i * 0.031;
        add(base, base + 0.018, scale(ring, radius), scale(ring, radius * 0.78), 'roof');
        add(base + 0.018, base + 0.034, scale(ring, radius * 0.78), scale(ring, radius * 0.78), 'stone');
      }
      add(0.922, 1, scale(ring, 0.16), scale(ring, 0.02), 'gold');
      break;
    default:
      return null;
  }
  return parts;
}
