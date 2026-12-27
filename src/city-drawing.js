import { footprint } from './buildings.js';
import { landmarkParts } from './landmark-models.js';
import { drawGround } from './city-relief.js';

const font = '"PingFang SC", "Microsoft YaHei", sans-serif';
const landColors = { block: '#e3e6e2', wood: '#aacdb1', park: '#bddbc0', water: '#a0cfe5' };
const targetColor = '#eb7929';
const cameraColor = '#2774dc';
const selectionColor = '#087f91';
export const heightBands = [
  [0, '#d9e2eb'], [30, '#8bc5bf'], [60, '#4b9db0'],
  [100, '#f0b351'], [200, '#ed8050'], [300, '#c94e64'],
];

const colors = heightBands.map(([minimum, roof]) => {
  const rgb = roof.slice(1).match(/../g).map((hex) => parseInt(hex, 16));
  const faces = [0.63, 0.72, 0.81, 0.9, 0.98].map((n) =>
    'rgb(' + rgb.map((value) => Math.round(value * n)).join(',') + ')');
  return { minimum, roof, faces };
});

function heightColor(height) {
  return colors.findLast((band) => height >= band.minimum);
}

function heightLabel(b) {
  const approx = ['levels', 'estimate', 'cnbh', 'inferred', 'cmab'].includes(b.source) ? '约' : '';
  return approx + Math.round(b.height) + ' m';
}

function polygon(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
  ctx.closePath();
}

function visible(lens, x, y, radius, rise) {
  const r = radius * lens.scale + 3;
  return x >= -r && x <= lens.width + r && y + r >= 0 && y - rise * lens.rise - r <= lens.height;
}

function surface(ctx, lens, paths) {
  ctx.save();
  lens.transform(ctx);
  for (const [kind, color] of Object.entries(landColors)) {
    if (!paths[kind]) continue;
    ctx.fillStyle = color;
    ctx.fill(paths[kind]);
  }
  if (paths.river) {
    ctx.lineWidth = Math.max(3, 1 / lens.scale);
    ctx.strokeStyle = landColors.water;
    ctx.stroke(paths.river);
  }
  ctx.restore();
}

function overviewRoads(ctx, lens, city) {
  const widths = { rail: 0.85, secondary: 1.05, primary: 1.6, express: 2.15 };
  const factor = Math.max(0.6, Math.min(1.7, 2 ** ((lens.zoom - 12) / 3)));
  ctx.save();
  lens.transform(ctx);
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const [kind, width] of Object.entries(widths)) {
    if (!city.lines[kind] || (kind === 'secondary' && lens.zoom < 10.75)) continue;
    const line = width * factor / lens.scale;
    if (kind === 'express' || (kind === 'primary' && lens.zoom >= 12)) {
      ctx.strokeStyle = kind === 'express' ? '#d9c8a3' : '#d1d6d3';
      ctx.lineWidth = line + 1 / lens.scale;
      ctx.stroke(city.lines[kind]);
    }
    ctx.lineWidth = line;
    ctx.strokeStyle = { rail: '#b1bab7', express: '#fff2cb' }[kind] ?? '#ffffff';
    ctx.stroke(city.lines[kind]);
  }
  ctx.restore();
}

function groundReach(lens) {
  return Math.hypot(Math.max(lens.originX, lens.width - lens.originX),
    Math.max(lens.originY, lens.height - lens.originY) / lens.tilt) / lens.scale;
}

// During a gesture reuse north/east-aligned land and arterial geometry,
// including a margin for panning. The settled frame redraws native vectors.
function overviewSurface(ctx, lens, city, quick) {
  if (!quick) {
    surface(ctx, lens, city.land);
    overviewRoads(ctx, lens, city);
    return;
  }
  const [x, z] = lens.frame.xy(lens.center.lng, lens.center.lat);
  const reach = groundReach(lens);
  let map = city.backdrop;
  if (!map || reach + Math.max(Math.abs(x - map.x), Math.abs(z - map.z)) > map.radius ||
      map.radius > reach * 3) {
    const radius = reach * 1.6;
    const size = Math.min(2100, Math.round(2 * radius * lens.scale * 0.66));
    const image = typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(size, size)
      : ctx.canvas.ownerDocument.createElement('canvas');
    image.width = image.height = size;
    const paint = image.getContext('2d');
    const scale = size / (2 * radius);
    paint.setTransform(scale, 0, 0, scale, size / 2 - x * scale, size / 2 - z * scale);
    const flat = { ...lens, transform() {} };
    surface(paint, flat, city.land);
    overviewRoads(paint, flat, city);
    map = { x, z, image, radius };
    city.backdrop = map;
  }
  ctx.save();
  lens.transform(ctx);
  ctx.drawImage(map.image, map.x - map.radius, map.z - map.radius, map.radius * 2, map.radius * 2);
  ctx.restore();
}

function roadStroke(ctx, lens, street, color, width, height, offset = 0) {
  ctx.save();
  if (offset) ctx.translate(offset, offset);
  lens.transform(ctx, height);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke(street.path);
  ctx.restore();
}

function piers(ctx, lens, street) {
  const { road, points } = street;
  const spacing = road.footbridge ? 24 : 43;
  let next = spacing / 2;
  ctx.lineWidth = Math.max(1.4, Math.min(3, road.width * 0.25) * lens.scale);
  ctx.strokeStyle = road.footbridge ? '#a87b44' : '#89979e';
  ctx.beginPath();
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i - 1];
    const dx = points[i][0] - x, dz = points[i][1] - z;
    const length = Math.hypot(dx, dz);
    while (next < length) {
      const [px, py] = lens.project(x + dx * next / length, z + dz * next / length);
      ctx.moveTo(px, py);
      ctx.lineTo(px, py - road.height * lens.rise);
      next += spacing;
    }
    next -= length;
  }
  ctx.stroke();
}

function drawStreets(ctx, lens, roads, selectedId, quick) {
  const unit = 1 / lens.scale;
  ctx.lineCap = ctx.lineJoin = 'round';
  // Draw casings together underneath the road surfaces to join intersections.
  for (const street of roads) {
    const { road } = street;
    if (road.bridge) {
      roadStroke(ctx, lens, street, '#253e5330', road.width + 1.6 * unit, 0, road.height * lens.scale * 0.3);
    } else if (!quick && road.width > 4) {
      roadStroke(ctx, lens, street, '#c9cecd', road.width + 1.45 * unit, 0);
    }
  }
  let layer = -1;
  for (const street of roads) {
    const { road } = street;
    const { height, bridge, footbridge, kind } = road;
    const chosen = selectedId === road.id;
    const width = Math.max(road.width, unit * (footbridge ? 4 : bridge ? 2.8 : 1));
    if (bridge && height !== layer) {
      layer = height;
      for (const segment of roads) {
        const r = segment.road;
        if (r.height !== layer) continue;
        const span = Math.max(r.width, unit * (r.footbridge ? 4 : 2.8));
        if (!quick && lens.rise * layer > 3) piers(ctx, lens, segment);
        roadStroke(ctx, lens, segment, r.footbridge ? '#b77a28' : '#8897a1', span + 2 * unit, Math.max(0, layer - 1.4));
        roadStroke(ctx, lens, segment, r.footbridge ? '#bd7e2c' : '#97a6ac', span + 1.4 * unit, layer);
      }
    }
    let color = bridge ? '#fff5d8' : '#fcfcfa';
    if (kind === 'express') color = '#fff2ce';
    if (kind === 'rail') color = '#9da7a9';
    if (footbridge) color = '#ffcf77';
    if (chosen) color = '#3cb1be';
    roadStroke(ctx, lens, street, color, width, height);
    if (quick || chosen) continue;
    if (kind === 'rail') {
      ctx.setLineDash([4, 3]);
      roadStroke(ctx, lens, street, '#f2f4f2', width * 0.5, height);
      ctx.setLineDash([]);
    } else if (width * lens.scale >= 8 && !footbridge) {
      ctx.setLineDash([5, 4]);
      roadStroke(ctx, lens, street, bridge ? '#bda772' : '#d9d9d3', Math.max(0.25, unit * 0.8), height);
      ctx.setLineDash([]);
    }
  }
}

function prepareBlock(block, frame) {
  if (block.sections) return;
  const b = block.building;
  const ring = footprint(b).map(([lng, lat]) => {
    const [x, z] = frame.xy(lng, lat);
    return [x - block.x, z - block.z];
  });
  block.ring = ring;
  const parts = !b.kind || b.kind === 'building' ? landmarkParts(b.name, ring, b.height) : null;
  block.sections = parts ?? [
    { bottom: ring, top: ring, y0: b.minHeight ?? 0, y1: b.height, material: b.height >= 65 ? 'glass' : 'wall' },
  ];
}

function shadows(ctx, lens, blocks) {
  // Sweep each footprint away from a common northwest light. One combined
  // fill keeps adjacent shadows at the same opacity where they overlap.
  // fill() closes each subpath implicitly. Keep this large path off the
  // context so later street transforms don't repeatedly transform it.
  ctx.save();
  lens.transform(ctx);
  ctx.fillStyle = '#3c556b25';
  const path = new Path2D();
  for (const { block } of blocks) {
    const { x, z, building, ring } = block;
    const east = building.height * 0.33, north = -building.height * 0.26;
    path.moveTo(x + ring[0][0] + east, z + ring[0][1] + north);
    for (const [u, v] of ring) path.lineTo(x + u + east, z + v + north);
    let [a, b] = ring.at(-1);
    for (const [u, v] of ring) {
      if ((u - a) * north - (v - b) * east < 0) {
        path.moveTo(x + a, z + b);
        path.lineTo(x + a + east, z + b + north);
        path.lineTo(x + u + east, z + v + north);
        path.lineTo(x + u, z + v);
      }
      a = u;
      b = v;
    }
  }
  ctx.fill(path);
  ctx.restore();
}

function projectSection(block, section, lens) {
  const base = lens.ground(block.building);
  const ring = (points, height) => points.map(([u, v]) =>
    lens.project(block.x + u, block.z + v, base + height * lens.boost));
  return { low: ring(section.bottom, section.y0), high: ring(section.top, section.y1) };
}

function wallLines(ctx, a, b, c, d, glass) {
  const width = Math.abs(b[0] - a[0]);
  const height = Math.abs(d[1] - a[1]);
  if (width < 5 || height < 5) return;
  ctx.beginPath();
  const floors = Math.min(60, Math.floor(height / (glass ? 3.5 : 4.5)));
  for (let i = 1; i < floors; i++) {
    const t = i / floors;
    ctx.moveTo(a[0] + (d[0] - a[0]) * t, a[1] + (d[1] - a[1]) * t);
    ctx.lineTo(b[0] + (c[0] - b[0]) * t, b[1] + (c[1] - b[1]) * t);
  }
  const columns = Math.min(45, Math.floor(width / (glass ? 5 : 8)));
  for (let i = 1; i < columns; i++) {
    const t = i / columns;
    ctx.moveTo(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
    ctx.lineTo(d[0] + (c[0] - d[0]) * t, d[1] + (c[1] - d[1]) * t);
  }
  ctx.lineWidth = 0.72;
  ctx.strokeStyle = glass ? '#f8fdff91' : '#71829651';
  ctx.stroke();
}

const walls = ['#9caeba', '#adbdc7', '#c2cdd2', '#d4ddde', '#e0e6e6'];
const glassWalls = ['#7c99ae', '#94afbf', '#acc1cf', '#c2d5de', '#d6e4eb'];
const warmWalls = ['#d18045', '#e59553', '#efa665', '#f6b97b', '#ffce98'];
const pickedWalls = ['#277e90', '#3696a7', '#62b1b9', '#82c5c8', '#9dd6d6'];

function drawBuilding(ctx, lens, entry, quick) {
  const { block, target, selected } = entry;
  const { building, sections } = block;
  const diameter = building.radius * lens.scale * 2;
  const detailed = !quick && diameter > 13 && building.kind !== 'wall' && building.kind !== 'roof';
  const band = lens.heightColors ? heightColor(building.height) : null;
  for (const section of sections) {
    const { low, high } = projectSection(block, section, lens);
    const glass = section.material === 'glass';
    const palette = band?.faces ?? (selected ? pickedWalls : target ? warmWalls : glass ? glassWalls : walls);
    if (lens.rise > 0 || section.bottom !== section.top) {
      for (let i = 0; i < low.length; i++) {
        const j = (i + 1) % low.length;
        if (low[j][0] <= low[i][0] && high[j][0] <= high[i][0]) continue;
        const dx = section.bottom[j][0] - section.bottom[i][0];
        const dz = section.bottom[j][1] - section.bottom[i][1];
        const light = -(dx * 0.6 + dz * 0.8) / (Math.hypot(dx, dz) || 1);
        ctx.fillStyle = palette[Math.round(2 + 2 * light)];
        const a = low[i], b = low[j], c = high[j], d = high[i];
        polygon(ctx, [a, b, c, d]);
        ctx.fill();
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 0.55;
        ctx.stroke();
        if (detailed) wallLines(ctx, a, b, c, d, glass);
      }
    }
    polygon(ctx, high);
    ctx.fillStyle = band?.roof ?? (selected ? '#c1eeeb' : target ? '#ffe0b8' : glass ? '#ecf5fa' : '#fafbf9');
    if (!band && !target && !selected && section.material === 'gold') ctx.fillStyle = '#dfb36f';
    ctx.fill();
    if (quick || diameter < 6) continue;
    ctx.strokeStyle = selected ? '#157b87' : target ? '#d47732' : '#95a7ae97';
    ctx.lineWidth = selected || target ? 1.2 : 0.65;
    ctx.stroke();
    if (diameter > 45 && sections.length === 1) {
      const [cx, cy] = lens.project(block.x, block.z, lens.ground(building) + building.height * lens.boost);
      polygon(ctx, high.map(([x, y]) => [cx + (x - cx) * 0.91, cy + (y - cy) * 0.91]));
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = '#91a5af55';
      ctx.stroke();
    }
  }
}

function visibleCrowns(lens, trees, quick) {
  if (!trees?.length || lens.zoom < 16) return [];
  const crowns = [], occupied = new Set();
  const spacing = Math.max(5, Math.sqrt(lens.width * lens.height / (quick ? 4500 : 16000)));
  for (const tree of trees) {
    const radius = tree.crown * lens.scale / 2;
    if (radius < (quick ? 1.8 : 1.15)) continue;
    const [east, north] = lens.frame.xy(tree.lng, tree.lat);
    const [x, y] = lens.project(east, north, lens.ground(tree));
    const lift = tree.height * lens.rise;
    if (x < -radius || x > lens.width + radius || y < -radius || y - lift - radius > lens.height) continue;
    const cell = Math.floor(x / spacing) + 65536 * Math.floor(y / spacing);
    if (occupied.has(cell)) continue;
    occupied.add(cell);
    const vertical = Math.min(tree.height * .34, tree.crown * .85) * lens.rise;
    const ry = Math.hypot(radius * lens.tilt, vertical);
    crowns.push({ x, y, radius, ry, top: y - lift + vertical, conifer: tree.leafType === 'needleleaved' });
  }
  return crowns.sort((a, b) => a.y - b.y);
}

function drawCrown(ctx, { x, y, radius, ry, top, conifer }, quick) {
  if (!quick && radius >= 3 && top + ry < y) {
    ctx.fillStyle = '#897759';
    const width = Math.max(1, radius * .18);
    ctx.fillRect(x - width / 2, top, width, y - top);
  }
  ctx.fillStyle = conifer ? '#4d816a' : '#69a072';
  ctx.beginPath();
  ctx.ellipse(x, top, radius, ry, 0, 0, 2 * Math.PI);
  ctx.fill();
  if (quick || radius < 2.4) return;
  ctx.fillStyle = conifer ? '#79a58a' : '#94c283';
  ctx.beginPath();
  ctx.ellipse(x - radius * .18, top - ry * .21, radius * .69, ry * .68, 0, 0, 2 * Math.PI);
  ctx.fill();
}

function drawTower(ctx, lens, entry, quick) {
  const { x, y, block, target, selected, span, lift } = entry;
  const band = heightColor(block.building.height);
  const wall = lens.heightColors ? band.faces : selected ? pickedWalls : target ? warmWalls : glassWalls;
  const left = x - span / 2;
  const visibleHeight = lift - (block.building.minHeight ?? 0) * lens.rise * lens.boost;
  if (quick) {
    ctx.fillStyle = wall[2];
    ctx.fillRect(left, y - lift - span * lens.tilt / 2, span, Math.max(1, visibleHeight + span * lens.tilt));
    return;
  }
  if (visibleHeight > 0) {
    ctx.fillStyle = wall[0];
    ctx.fillRect(left, y - lift, span, visibleHeight);
    ctx.fillStyle = wall[3];
    ctx.fillRect(left, y - lift, span * 0.45, visibleHeight);
  }
  ctx.fillStyle = lens.heightColors ? band.roof : '#f9fbfc';
  ctx.fillRect(left, y - lift - span * lens.tilt / 2, span, Math.max(1, span * lens.tilt));
}

function matchesBuilding(point, building) {
  return point && Math.abs(point.lng - building.lng) < 0.000014 && Math.abs(point.lat - building.lat) < 0.000012;
}

function labeler(ctx, lens, blocks) {
  const used = new Set(), zones = [];
  const towers = blocks.filter(({ block }) => block.building.height * lens.rise > 55);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  return (name, x, y, color, priority = false) => {
    if (!name || used.has(name) || name.length > 28) return;
    ctx.font = (priority ? '600 13px ' : '500 12px ') + font;
    const half = ctx.measureText(name).width / 2 + 8;
    if (x < half || x > lens.width - half || y < 16 || y > lens.height - 16) return;
    if (zones.some((z) => Math.abs(z.x - x) < z.half + half && Math.abs(z.y - y) < 36)) return;
    if (!priority && towers.some((tower) => {
      const b = tower.block.building;
      const r = b.radius * lens.scale * 0.68;
      return Math.abs(tower.x - x) < half + r && y < tower.y + r && y > tower.y - tower.lift;
    })) return;
    used.add(name);
    zones.push({ x, y, half });
    ctx.strokeStyle = '#ffffffef';
    ctx.lineWidth = 3.6;
    ctx.strokeText(name, x, y);
    ctx.fillStyle = color;
    ctx.fillText(name, x, y);
  };
}

function drawMarkers(ctx, lens, markers, blocks, roads, quick, labels) {
  const label = labeler(ctx, lens, blocks);
  function mark(point, elevation, color, name, size) {
    if (!point) return;
    const [x, y] = lens.project(...lens.frame.xy(point.lng, point.lat), lens.ground(point) + elevation);
    ctx.beginPath();
    ctx.arc(x, y, size + 2.5, 0, 2 * Math.PI);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, size, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 2.2, 0, 2 * Math.PI);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    label(name, x, y - size - 13, color, true);
  }
  const floor = (p) => p?.bridgeHeight ?? p?.height ?? 0;
  const selected = markers.selected;
  const target = blocks.find((item) => item.target);
  const subject = target?.block.building;
  const title = markers.target?.name || '目标';
  const targetLabel = subject && lens.heightColors ? title + ' · ' + heightLabel(subject) : title;
  const targetScale = markers.target?.bridge ? 1 : lens.boost;
  mark(markers.target, (subject?.height ?? floor(markers.target)) * targetScale, targetColor, targetLabel, 6);
  mark(markers.camera, floor(markers.camera), cameraColor, '机位', 6);
  if (selected?.building && !matchesBuilding(markers.target, selected.building)) {
    const b = selected.building;
    mark(selected.point ?? b, b.height * lens.boost, selectionColor, (b.name || '建筑') + ' · ' + heightLabel(b), 5);
  }
  if (selected && !selected.building) {
    mark(selected.point ?? selected, selected.street?.height ?? floor(selected), selectionColor, '', 5);
  }
  if (quick) return;
  const named = blocks.filter(({ block, target, selected }) =>
    !target && !selected && (block.building.name || lens.heightColors) &&
    block.building.height >= (labels ? 60 : 30) && (lens.heightColors || block.building.radius * lens.scale > 6));
  named.sort((a, b) => b.block.building.height - a.block.building.height);
  for (const { block, x, y, lift } of named.slice(0, 28)) {
    const b = block.building;
    const name = lens.heightColors ? [b.name, heightLabel(b)].filter(Boolean).join(' · ') : b.name;
    label(name, x, y - lift - 9, lens.heightColors ? '#374957' : '#5e6a76');
  }
  if (labels) {
    for (const { x, z, name, kind } of labels) {
      if (kind !== 'city' && lens.zoom < 11) continue;
      const [sx, sy] = lens.project(x, z, lens.ground(lens.frame.location(x, z)));
      label(name, sx, sy, kind === 'city' ? '#3d525a' : '#697b7c', kind === 'city');
    }
    return;
  }
  for (const street of roads) {
    const { road, points } = street;
    if (!road.name || (!road.bridge && road.width < 9)) continue;
    if (!road.footbridge && street.radius * 2 * lens.scale < 11 * road.name.length) continue;
    const middle = Math.floor(points.length / 2);
    const a = points[middle - 1], b = points[middle];
    const east = (a[0] + b[0]) / 2, north = (a[1] + b[1]) / 2;
    const [x, y] = lens.project(east, north, lens.ground(lens.frame.location(east, north)) + road.height);
    label(road.name, x, y, road.footbridge ? '#975e1f' : '#707c83');
  }
}

// Preserve the bundle's tallest-first order. Reuse a padded circular subset
// through rotations and short pans instead of projecting the whole city.
function overviewSubset(city, lens) {
  const [x, z] = lens.frame.xy(lens.center.lng, lens.center.lat);
  const tallest = city.blocks[0]?.building.height ?? 0;
  const relief = lens.terrain ? (lens.terrain.maximum - lens.terrain.minimum) * lens.relief : 0;
  const extent = groundReach(lens) + (tallest * lens.boost + relief) * lens.rise / (lens.scale * lens.tilt);
  const cached = city.subset;
  if (cached && cached.radius >= extent + Math.hypot(x - cached.x, z - cached.z) &&
      cached.radius < extent * 2.5) return cached;
  const radius = extent * 1.25 + 200;
  const near = (item, margin) => (item.x - x) ** 2 + (item.z - z) ** 2 <= (radius + margin) ** 2;
  city.subset = {
    x, z, radius,
    blocks: city.blocks.filter((block) => near(block, block.building.radius)),
    roads: city.roads.filter((road) => near(road, road.radius)),
  };
  return city.subset;
}

export function drawCity(ctx, lens, city, markers, quick, trees) {
  ctx.fillStyle = '#e9ebe6';
  ctx.fillRect(0, 0, lens.width, lens.height);
  const blocks = [], roads = [];
  if (city) {
    const wide = city.overview;
    const subset = wide ? overviewSubset(city, lens) : city;
    const spacing = Math.max(quick ? 9 : 6, (15 - lens.zoom) * 3.5) * (quick ? 1.5 : 1);
    const occupied = new Set();
    const minHeight = lens.zoom < 10 ? 65 : lens.zoom < 12 ? 32 : lens.zoom < 13 ? 18 : 0;
    for (const street of subset.roads) {
      if (wide && street.road.kind === 'secondary' && lens.zoom < 10.75) continue;
      const [x, y] = lens.project(street.x, street.z);
      if (visible(lens, x, y, street.radius, street.road.height)) roads.push(street);
    }
    for (const block of subset.blocks) {
      const { building } = block;
      const target = matchesBuilding(markers.target, building);
      const selected = matchesBuilding(markers.selected?.building ?? markers.selected, building);
      if (wide && !target && !selected && building.height < minHeight) continue;
      if (lens.terrain && block.terrainHeight === undefined) {
        block.terrainHeight = lens.terrain(building.lat, building.lng);
      }
      const ground = lens.terrain ? ((block.terrainHeight ?? lens.seaLevel) - lens.seaLevel) * lens.relief : 0;
      const [x, y] = lens.project(block.x, block.z, ground);
      const lift = building.height * lens.rise * lens.boost;
      if (!visible(lens, x, y, building.radius, building.height * lens.boost)) continue;
      const radius = building.radius * lens.scale;
      if (!selected && !target) {
        if (!wide && radius < (quick ? 2.5 : 0.8)) continue;
        if (wide) {
          // Overview rows arrive tallest first. Resolve close neighbours in
          // projected space, including after rotating or tilting the map.
          const cell = Math.floor(x / spacing) + 65536 * Math.floor(y / spacing);
          if (occupied.has(cell)) continue;
          occupied.add(cell);
        }
      }
      const simple = wide && (radius < 4 || lens.zoom < 13 || quick);
      const span = Math.max(building.height >= 100 ? 3.8 : 2.2, Math.min(15, radius * 1.4));
      if (!simple) prepareBlock(block, city.frame);
      blocks.push({ block, x, y, target, selected, simple, lift, span });
    }
    blocks.sort((a, b) => a.y - b.y);
    drawGround(ctx, lens, quick, (ground) => {
      if (wide) overviewSurface(ground, lens, city, quick);
      else {
        surface(ground, lens, city.land);
        drawStreets(ground, lens, roads, markers.selected?.street?.id, quick);
      }
      if (!quick && !wide) shadows(ground, lens, blocks);
    });
    // Merge the two depth orders without adding vegetation to the hit index.
    const crowns = wide ? [] : visibleCrowns(lens, trees, quick);
    let next = 0;
    for (const entry of blocks) {
      while (next < crowns.length && crowns[next].y < entry.y) drawCrown(ctx, crowns[next++], quick);
      if (entry.simple) drawTower(ctx, lens, entry, quick);
      else drawBuilding(ctx, lens, entry, quick);
    }
    while (next < crowns.length) drawCrown(ctx, crowns[next++], quick);
  }
  drawMarkers(ctx, lens, markers, blocks, roads, quick, city?.labels);
  return { lens, blocks, roads };
}

function contains(points, x, y) {
  let inside = false;
  let [a, b] = points.at(-1);
  for (const [u, v] of points) {
    if (v > y !== b > y && x < u + (a - u) * (y - v) / (b - v)) inside = !inside;
    a = u;
    b = v;
  }
  return inside;
}

function buildingPoint(block, lens, x, y) {
  // Test topmost sections first, in reverse drawing order. A roof click
  // projects onto its horizontal surface, not the ground behind the tower.
  for (let k = block.sections.length - 1; k >= 0; k--) {
    const section = block.sections[k];
    const { low, high } = projectSection(block, section, lens);
    if (contains(high, x, y)) {
      return lens.flatPoint(x, y, lens.ground(block.building) + section.y1 * lens.boost);
    }
    for (let i = 0; i < low.length; i++) {
      const j = (i + 1) % low.length;
      if (contains([low[i], low[j], high[j], high[i]], x, y)) {
        return { lat: block.building.lat, lng: block.building.lng };
      }
    }
  }
}

export function pickCity({ lens, blocks, roads }, x, y) {
  // Reverse paint order so a tap on a tower's façade selects that tower.
  for (let i = blocks.length - 1; i >= 0; i--) {
    const entry = blocks[i];
    const b = entry.block.building;
    if (b.kind === 'wall' || b.kind === 'roof') continue;
    const r = entry.simple ? entry.span / 2 + 2 : b.radius * lens.scale + 2;
    if (Math.abs(entry.x - x) > r || y > entry.y + r || y < entry.y - r - entry.lift) continue;
    const point = entry.simple ? { lat: b.lat, lng: b.lng } : buildingPoint(entry.block, lens, x, y);
    if (point) return { point, building: { ...b, ring: footprint(b) } };
  }
  let best;
  const levels = new Map();
  for (const { road, points, x: cx, z: cz, radius } of roads) {
    if (!levels.has(road.height)) {
      const geo = lens.unproject(x, y, road.height);
      levels.set(road.height, lens.frame.xy(geo.lng, geo.lat));
    }
    const [px, pz] = levels.get(road.height);
    const reach = radius + 5 / lens.scale;
    if (Math.abs(cx - px) > reach || Math.abs(cz - pz) > reach) continue;
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1];
      const dx = points[i][0] - ax, dz = points[i][1] - az;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
      const u = ax + dx * t, v = az + dz * t;
      const gap = Math.max(0, Math.hypot(px - u, pz - v) - road.width / 2) * lens.scale;
      if (gap > (road.bridge ? 5 : 2.5)) continue;
      const score = gap - (road.bridge ? 3 : 0) - road.height * 0.01;
      if (!best || score < best.score) best = { score, point: lens.frame.location(u, v), street: road };
    }
  }
  if (best) return { point: best.point, street: best.street };
  return { point: lens.unproject(x, y) };
}
