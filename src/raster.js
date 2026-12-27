// Small CPU depth renderer for the viewfinder. No GPU context required.
// x points right, y points up, z is forward. The depth buffer stores 1/z.
import { geometryFor } from './scene.js';
import { focalPixels, RAD } from './optics.js';
import { palacePalette } from './palace-models.js';
import { tianjinEyePalette } from './tianjin-eye.js';
import { drawTrees } from './tree-raster.js';

const NEAR = 0.01;

function projection(frame, heading, pitch, eye) {
  const { w, h, f, depth } = frame;
  const sy = Math.sin(heading * RAD),
    cy = Math.cos(heading * RAD);
  const sp = Math.sin(pitch * RAD),
    cp = Math.cos(pitch * RAD);
  const halfX = w / (2 * f);
  const halfY = h / (2 * f);
  // The upper or lower edge can cross the zenith or nadir. In that case
  // even directions behind the camera heading fall inside the photograph.
  const edge = cp - Math.abs(sp) * halfY;
  const horizontal = edge <= 0 ? 180 : Math.atan2(halfX, edge) / RAD;
  const minSlope = (Math.abs(sp) - cp * halfY) / Math.hypot(cp + Math.abs(sp) * halfY, halfX);

  function project(x, y, z, result) {
    const forward = z * cy + x * sy;
    const up = y - eye;
    result[0] = x * cy - z * sy;
    result[1] = up * cp - forward * sp;
    result[2] = forward * cp + up * sp;
    return result;
  }

  // Bound each upright footprint by a cylinder in camera coordinates. This
  // avoids angle subtraction at ±180° and works at vertical pitches too.
  function visible(b) {
    const forward = b.z * cy + b.x * sy;
    const right = b.x * cy - b.z * sy;
    const half = b.height / 2;
    const center = b.y + half - eye;
    const up = center * cp - forward * sp;
    const vertical = half * cp + b.radius * Math.abs(sp);
    const z = forward * cp + center * sp;
    const span = b.radius * cp + half * Math.abs(sp);
    const far = z + span;
    if (far <= NEAR || Math.abs(right) > far * halfX + b.radius || Math.abs(up) > far * halfY + vertical)
      return false;
    const near = z - span;
    if (near <= NEAR) return true;

    // Exact pixel-centre bounds of the enclosing box. For a small, distant
    // footprint, reject it only if every possible pixel is already nearer.
    const left = right - b.radius;
    const rightEdge = right + b.radius;
    const top = -up - vertical;
    const bottom = -up + vertical;
    const x0 = Math.max(0, Math.ceil(w / 2 - 0.5 + f * left / (left < 0 ? near : far)));
    const x1 = Math.min(w - 1, Math.floor(w / 2 - 0.5 + f * rightEdge / (rightEdge > 0 ? near : far)));
    const y0 = Math.max(0, Math.ceil(h / 2 - 0.5 + f * top / (top < 0 ? near : far)));
    const y1 = Math.min(h - 1, Math.floor(h / 2 - 0.5 + f * bottom / (bottom > 0 ? near : far)));
    if (x0 > x1 || y0 > y1) return false;
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 1024) return true;
    const closest = 1 / near;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (depth[y * w + x] < closest) return true;
      }
    }
    return false;
  }
  const projectPoint = ([x, y, z]) => project(x, y, z, [0, 0, 0, 0, 0]);
  return { horizontal, minSlope, project, projectPoint, visible };
}

function nearClip(vertices) {
  const result = [];
  const near = NEAR;
  let a = vertices.at(-1);
  for (const b of vertices) {
    if (a[2] > near !== b[2] > near) {
      const t = (near - a[2]) / (b[2] - a[2]);
      result.push(a.map((v, i) => v + t * (b[i] - v)));
    }
    if (b[2] > near) result.push(b);
    a = b;
  }
  return result;
}

function toScreen(p, w, h, f) {
  const d = 1 / p[2];
  return [w / 2 + f * p[0] * d, h / 2 - f * p[1] * d, d, p[3] * d, p[4] * d];
}

function triangle(frame, a, b, c, tone) {
  const { w, h, depth, rgba } = frame;
  const x0 = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]) - 0.5));
  const x1 = Math.min(w - 1, Math.floor(Math.max(a[0], b[0], c[0]) - 0.5));
  const y0 = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]) - 0.5));
  const y1 = Math.min(h - 1, Math.floor(Math.max(a[1], b[1], c[1]) - 0.5));
  if (x0 > x1 || y0 > y1) return;
  const bx = b[0] - a[0],
    by = b[1] - a[1],
    cx = c[0] - a[0],
    cy = c[1] - a[1];
  const area = bx * cy - by * cx;
  if (Math.abs(area) < 1e-6) return;
  const db = cy / area,
    dc = -by / area;
  const da = -db - dc;
  const screenX = x0 + 0.5 - a[0];
  const [r, g, blue, pattern, gain, seed] = tone;
  for (let y = y0; y <= y1; y++) {
    const screenY = y + 0.5 - a[1];
    let u = (cy * screenX - cx * screenY) / area;
    let v = (bx * screenY - by * screenX) / area;
    let first = 0;
    let last = x1 - x0;
    // Ground triangles can span the entire image but be less than a pixel
    // wide near the nadir. Intersect the scanline with their three edges.
    if (last > 24) {
      const t = 1 - u - v;
      if (db > 0) first = Math.max(first, (-0.000001 - u) / db);
      if (db < 0) last = Math.min(last, (-0.000001 - u) / db);
      if (dc > 0) first = Math.max(first, (-0.000001 - v) / dc);
      if (dc < 0) last = Math.min(last, (-0.000001 - v) / dc);
      if (da > 0) first = Math.max(first, (-0.000001 - t) / da);
      if (da < 0) last = Math.min(last, (-0.000001 - t) / da);
      first = Math.ceil(first);
      u += db * first;
      v += dc * first;
    }
    let index = y * w + x0 + first;
    for (let x = first; x <= last; x++, u += db, v += dc, index++) {
      if (u < -0.000001 || v < -0.000001 || u + v > 1.000001) continue;
      const t = 1 - u - v;
      const inv = a[2] * t + b[2] * u + c[2] * v;
      if (inv <= depth[index]) continue;
      depth[index] = inv;
      frame.windows[index] = 0;
      let tint = 0;
      if (pattern === 5) {
        const across = (a[3] * t + b[3] * u + c[3] * v) / inv;
        const along = (a[4] * t + b[4] * u + c[4] * v) / inv;
        tint = 4 * Math.sin(along * 6 + Math.sin(across * 0.9)) + 3 * Math.cos(along * 3.2 - across);
      } else if (pattern === 3 || pattern === 4) {
        // Street markings use the mapped width and distance along the way.
        const across = (a[3] * t + b[3] * u + c[3] * v) / inv;
        const along = (a[4] * t + b[4] * u + c[4] * v) / inv;
        const middle = Math.abs(across - seed / 2);
        if (pattern === 4) {
          if (Math.abs(middle - 0.72) < 0.07) tint = 60;
          else if (along % 0.7 < 0.2 && middle < 1.15) tint = -15;
        } else {
          const lane = seed / Math.max(1, Math.round(seed / 3.5));
          const stripe = Math.abs(across - Math.round(across / lane) * lane) < 0.08;
          if (Math.abs(middle - seed / 2 + 0.25) < 0.075 || (stripe && along % 8 < 3.5)) tint = 64;
        }
        tint *= gain;
      } else if (pattern) {
        // Perspective-correct façade coordinates in metres. These details
        // indicate scale, they are not a reconstruction of individual windows.
        const across = (a[3] * t + b[3] * u + c[3] * v) / inv;
        const above = (a[4] * t + b[4] * u + c[4] * v) / inv;
        const col = across / (pattern === 2 ? 2.1 : 3.3);
        const floor = above / (pattern === 2 ? 4.15 : 3.1);
        const ix = Math.floor(col),
          iy = Math.floor(floor);
        const gridX = col - ix,
          gridY = floor - iy;
        const light = (ix * 48271 + iy * 7919 + ix * iy * 191 + seed) % 337;
        if (pattern === 2) {
          tint = gridX < 0.11 || gridY < 0.11 ? -8 : (ix % 5) * 1.2 + (iy % 6) * 0.45;
          if (iy % 11 === 0) tint -= 5;
        } else {
          tint = gridX < 0.55 && gridY > 0.29 && gridY < 0.82 ? -13 : 1;
        }
        if (light < 48 && gridY > 0.24 && gridY < 0.79 && gridX > 0.15 && gridX < 0.81) {
          frame.windows[index] = (110 + (light % 8) * 18) * gain;
          if (light < 10) tint += 60;
        }
        tint *= gain;
      }
      const off = index * 4;
      rgba[off] = r + tint * 1.23;
      rgba[off + 1] = g + tint;
      rgba[off + 2] = blue + tint * 0.64;
      rgba[off + 3] = 255;
    }
  }
}

function face(frame, points, color) {
  const { w, h, f } = frame;
  const poly = points.some((p) => p[2] <= NEAR) ? nearClip(points) : points;
  if (poly.length < 3) return;
  const first = toScreen(poly[0], w, h, f);
  let last = toScreen(poly[1], w, h, f);
  for (let i = 2; i < poly.length; i++) {
    const next = toScreen(poly[i], w, h, f);
    triangle(frame, first, last, next, color);
    last = next;
  }
}

const palette = {
  glass: [49, 53, 75],
  wall: [75, 71, 88],
  roof: [45, 47, 66],
  stone: [104, 91, 89],
  gold: [209, 143, 69],
  top: [111, 97, 99],
  shadow: [40, 40, 56],
};
function buildingTone(material, depth, light, seed, focalPx) {
  const rgb = palette[material] || palette.wall;
  const fog = 0.93 * (1 - Math.exp(-depth / 9500));
  const near = 1 - fog;
  const tint = (seed % 25) - 12 + light * 22;
  const texture = material === 'glass' ? 2 : material === 'wall' ? 1 : 0;
  const gain = near * Math.min(1, Math.max(0, (focalPx / depth) * 1.75 - 0.38));
  return [
    (rgb[0] + tint * 1.35) * near + 245 * fog,
    (rgb[1] + tint * 0.82) * near + 171 * fog,
    (rgb[2] + tint * 0.62) * near + 132 * fog,
    gain > 0.05 ? texture : 0,
    gain,
    seed,
  ];
}

function drawBuilding(frame, b, projectPoint, azimuth) {
  const seed = Math.abs(Math.round(b.lat * 1390429 + b.lng * 29071));
  const distance = b.distance;
  const topTone = buildingTone('top', distance, 0.7, seed, frame.f);
  const shadow = buildingTone('shadow', distance, 0, seed, frame.f);
  for (const part of geometryFor(b, azimuth)) {
    const { top, bottom, material, roof, base, y0, y1 } = part;
    const low = bottom.map(projectPoint),
      high = top.map(projectPoint);
    const lid = (indices, ring, tone) => {
      for (let j = 0; j < indices.length; j += 3) {
        face(frame, [ring[indices[j]], ring[indices[j + 1]], ring[indices[j + 2]]], tone);
      }
    };
    lid(roof, high, topTone);
    lid(base, low, shadow);
    for (let i = 0; i < low.length; i++) {
      const j = (i + 1) % low.length;
      const dx = bottom[j][0] - bottom[i][0],
        dz = bottom[j][2] - bottom[i][2];
      const length = Math.hypot(dx, dz);
      const light = (0.92 * dz - 0.28 * dx) / Math.max(0.01, length);
      const tone = buildingTone(material, distance, light, seed, frame.f);
      const a = low[i],
        b = low[j],
        c = high[j],
        d = high[i];
      a[3] = d[3] = 0;
      b[3] = c[3] = length;
      a[4] = b[4] = y0;
      c[4] = d[4] = y1;
      face(frame, [a, b, c, d], tone);
    }
  }
}

const streetPalette = {
  asphalt: [54, 58, 69],
  walk: [134, 128, 125],
  underside: [47, 46, 58],
  beam: [105, 103, 113],
  concrete: [155, 147, 143],
  handrail: [174, 168, 160],
  pier: [121, 116, 116],
  shade: [77, 77, 88],
};

function drawStreet(frame, patch, projectPoint) {
  const { road, start, end, distance } = patch;
  const fog = 0.93 * (1 - Math.exp(-distance / 9500));
  const gain = (1 - fog) * Math.min(1, frame.f / Math.max(1, distance) * 0.18);
  for (const { points, material } of patch.faces) {
    const projected = points.map(projectPoint);
    let pattern = 0;
    if (material === 'asphalt' && gain > 0.05) {
      pattern = road.kind === 'rail' ? 4 : road.width > 4.5 ? 3 : 0;
      projected[1][3] = projected[2][3] = road.width;
      projected[0][4] = projected[1][4] = start.along;
      projected[2][4] = projected[3][4] = end.along;
    }
    const [r, g, b] = streetPalette[material];
    face(frame, projected, [
      r + (245 - r) * fog,
      g + (171 - g) * fog,
      b + (132 - b) * fog,
      pattern,
      gain,
      road.width,
    ]);
  }
}

const landmarkPalette = { ...palacePalette, ...tianjinEyePalette };

function drawLandmark(frame, patch, projectPoint) {
  const fog = 0.93 * (1 - Math.exp(-patch.distance / 9500));
  for (const { material, points } of patch.faces) {
    const projected = points.map(projectPoint);
    const [a, b, c] = points;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    const light = 0.84 + 0.26 * Math.abs(0.44 * nx + 0.82 * ny + 0.36 * nz) / length;
    const [r,g,bColor] = landmarkPalette[material];
    const gain = (1 - fog) * light;
    const water = material === 'water';
    if (water) {
      for (const [i, vertex] of projected.entries()) {
        vertex[3] = points[i][0];
        vertex[4] = points[i][2];
      }
    }
    face(frame, projected, [r*gain+245*fog,g*gain+171*fog,bColor*gain+132*fog,water ? 5 : 0,0,0]);
  }
}

function drawTerrain(frame, terrain, view, angle, pitch, eye) {
  const { step, radii, column, minHeight, maxHeight } = terrain;
  const { horizontal, minSlope, project } = view;
  const first = horizontal === 180 ? 0 : Math.floor((angle - horizontal) / step) - 1;
  const last = horizontal === 180 ? 360 / step : Math.ceil((angle + horizontal) / step) + 1;

  // Bound the drop from Earth's curvature by distance² / (2 × minimum
  // Earth radius), then exclude terrain outside a steeply tilted lens.
  let limit = radii.length;
  const dropSlope = radii.at(-1) / (2 * 6300000);
  if (minSlope > dropSlope) {
    const far = pitch > 0 ? (maxHeight - eye) / minSlope : (eye - minHeight) / (minSlope - dropSlope);
    if (far <= 0) return;
    while (limit > 2 && radii[limit - 2] > far * 1.01) limit--;
  }

  // Reuse the two projected edges of the strip for the whole pass.
  let previous = Array.from({ length: limit }, () => [0, 0, 0, 0, 0]);
  let current = Array.from({ length: limit }, () => [0, 0, 0, 0, 0]);
  const halfX = frame.w / (2 * frame.f);
  const halfY = frame.h / (2 * frame.f);
  let prior = null;
  for (let i = first; i <= last; i++) {
    const ray = column(i, limit);
    const count = Math.min(limit, ray.count);
    for (let j = 0; j < count; j++) {
      const k = j * 3;
      project(ray.xyz[k], ray.xyz[k + 1], ray.xyz[k + 2], current[j]);
      if (!prior || !j || j >= prior.count) continue;
      const a = previous[j - 1],
        b = current[j - 1],
        c = current[j],
        d = previous[j];
      const far = Math.max(a[2], b[2], c[2], d[2]);
      if (
        far <= NEAR ||
        Math.min(a[1], b[1], c[1], d[1]) > far * halfY ||
        Math.max(a[1], b[1], c[1], d[1]) < -far * halfY ||
        Math.min(a[0], b[0], c[0], d[0]) > far * halfX ||
        Math.max(a[0], b[0], c[0], d[0]) < -far * halfX
      ) continue;
      const fog = 1 - Math.exp(-far / 24000);
      const slope = (ray.xyz[k + 1] - prior.xyz[k + 1]) / Math.max(2, radii[j] * step * RAD);
      const shade = Math.max(-13, Math.min(15, slope * 30));
      const near = 1 - fog;
      const color = [
        (80 + shade) * near + 245 * fog,
        (78 + shade) * near + 177 * fog,
        (89 + shade) * near + 146 * fog,
        0,
        0,
        0,
      ];
      face(frame, [a, b, c, d], color);
    }
    prior = ray;
    [previous, current] = [current, previous];
  }
}

export function rasterize(scene, settings, w, h) {
  const { focal, crop, pitch, yaw, eye } = settings;
  const angle = ((yaw - scene.azimuth) % 360 + 360) % 360;
  const f = focalPixels(w, focal, crop);
  const image = new ImageData(w, h);
  const frame = {
    w, h, f,
    rgba: image.data,
    depth: new Float32Array(w * h),
    windows: new Uint8Array(w * h),
  };
  const view = projection(frame, angle, pitch, eye);
  if (settings.trees !== false && scene.trees) drawTrees(frame, scene.trees, view, pitch);
  for (const patch of scene.landmarks ?? []) {
    if (settings.trees === false && patch.name === '神武门桥行道树') continue;
    if (view.visible(patch)) drawLandmark(frame, patch, view.projectPoint);
  }
  for (const b of scene.buildings) {
    if (view.visible(b)) drawBuilding(frame, b, view.projectPoint, scene.azimuth);
  }
  for (const patch of scene.streets ?? []) {
    if (view.visible(patch)) drawStreet(frame, patch, view.projectPoint);
  }
  drawTerrain(frame, scene.terrain, view, angle, pitch, eye);
  const surface = document.createElement('canvas');
  surface.width = w;
  surface.height = h;
  surface.getContext('2d').putImageData(image, 0, 0);
  return { surface, depth: frame.depth, rgba: frame.rgba, windows: frame.windows };
}
