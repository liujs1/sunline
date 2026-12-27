import { RAD } from './optics.js';

function hash(x, y, seed) {
  let n = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ seed;
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function foliage(x, y, seed) {
  const col = Math.floor(x),
    row = Math.floor(y);
  const u = x - col,
    v = y - row;
  const top = hash(col, row, seed) * (1 - u) + hash(col + 1, row, seed) * u;
  const bottom = hash(col, row + 1, seed) * (1 - u) + hash(col + 1, row + 1, seed) * u;
  return top * (1 - v) + bottom * v;
}

// Ray/ellipsoid intersection in the same camera space and 1/z buffer as the
// buildings. The extra vertical term lets the crowns stay upright at any pitch.
export function drawTrees(frame, trees, view, pitch) {
  const { w, h, f, depth, windows, rgba } = frame;
  const sin = Math.sin(pitch * RAD);
  const cos = Math.cos(pitch * RAD);
  const center = [0, 0, 0];

  function volume(tree, dx, dy, dz, radius, halfHeight, bark, tone) {
    const [cx, cy, cz] = view.project(tree.x + dx, tree.y + dy, tree.z + dz, center);
    const span = Math.max(radius, halfHeight);
    if (cz + span <= 0.01) return;
    const vertical = cy * cos + cz * sin;
    const k = (radius / halfHeight) ** 2 - 1;
    const c = cx * cx + cy * cy + cz * cz + k * vertical * vertical - radius * radius;
    const near = Math.max(0.01, cz - span);
    const far = cz + span;
    const left = Math.max(0, Math.floor(w / 2 + (f * (cx - radius)) / (cx > radius ? far : near)));
    const right = Math.min(w, Math.ceil(w / 2 + (f * (cx + radius)) / (cx < -radius ? far : near)));
    const top = Math.max(0, Math.floor(h / 2 - (f * (cy + span)) / (cy < -span ? far : near)));
    const bottom = Math.min(h, Math.ceil(h / 2 - (f * (cy - span)) / (cy > span ? far : near)));
    const fog = 1 - Math.exp(-tree.distance / 6500);
    for (let y = top; y < bottom; y++) {
      const v = (h / 2 - y - 0.5) / f;
      const up = v * cos + sin;
      const aa = 1 + v * v + k * up * up;
      const bb = cz + cy * v + k * vertical * up;
      for (let x = left; x < right; x++) {
        const u = (x + 0.5 - w / 2) / f;
        const a = aa + u * u;
        const b = bb + u * cx;
        const disc = b * b - a * c;
        if (disc <= 0) continue;
        const root = Math.sqrt(disc);
        const z = (b + (c < 0 ? root : -root)) / a;
        const index = y * w + x;
        if (z <= 0.01 || depth[index] >= 1 / z) continue;
        // Anchor leaf gaps and mottling in metres, independent of resolution.
        const rise = up * z - vertical;
        let shade = tone;
        if (!bark) {
          const east = u * z - cx + (z - cz) * 0.38;
          const above = rise - (z - cz) * 0.58;
          const mass = foliage(east * 5 + above * 2, above * 6 - east * 2, tree.seed);
          const leaf = foliage(east * 42 - above * 21, above * 51 + east * 15, tree.seed);
          const density = mass * 0.55 + leaf * 0.45;
          if (density + (0.9 * disc) / (radius * radius) < 0.62) continue;
          shade += (density - 0.4) * 55 + (rise / halfHeight) * 12;
        }
        const offset = index * 4;
        rgba[offset] = (bark ? 63 : 36 + shade) * (1 - fog) + 214 * fog;
        rgba[offset + 1] = (bark ? 48 : 65 + shade) * (1 - fog) + 180 * fog;
        rgba[offset + 2] = (bark ? 41 : 50 + shade * 0.56) * (1 - fog) + 156 * fog;
        rgba[offset + 3] = 255;
        windows[index] = 0;
        depth[index] = 1 / z;
      }
    }
  }

  for (const tree of trees) {
    if (!view.visible(tree)) continue;
    const { radius, height, seed, distance } = tree;
    const pine = tree.leafType === 'needleleaved';
    const tone = (seed % 23) - (pine ? 17 : 10);
    const pixels = (radius * f) / Math.max(0.1, distance);
    const detailed = pixels >= 6;
    if (pixels > 2) volume(tree, 0, height * 0.33, 0, Math.min(0.36, radius * 0.06), height * 0.34, true, 0);
    const width = detailed ? radius * 0.76 : radius;
    volume(tree, 0, height * 0.68, 0, width, height * 0.32, false, tone);
    if (!detailed) continue;
    for (let j = 0; j < 5; j++) {
      const angle = j * Math.PI * 0.4 + seed;
      const spread = radius * 0.56;
      const dy = height * ((pine ? 0.44 : 0.6) + Math.sin(angle * 3) * 0.1);
      volume(
        tree,
        spread * Math.cos(angle),
        dy,
        spread * Math.sin(angle),
        radius * 0.45,
        height * 0.22,
        false,
        tone - 7 + j * 2,
      );
    }
  }
}
