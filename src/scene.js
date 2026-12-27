import earcut from 'earcut';
import { footprint, loadBuildings } from './buildings.js';
import { loadElevation } from './elevation.js';
import { localFrame, RAD } from './optics.js';
import { landmarkParts } from './landmark-models.js';
import { destination, measure } from './geo.js';
import { loadStreetMesh } from './streets-mesh.js';
import { palaceModels, palaceWaterLevel } from './palace-models.js';
import { loadTreeScene } from './tree-scene.js';
import { tianjinEye, tianjinEyeModels } from './tianjin-eye.js';

function contains(ring, { lng, lat }) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, y] = ring[i],
      [x0, y0] = ring[j];
    if (y > lat !== y0 > lat && lng < ((x0 - x) * (lat - y)) / (y0 - y) + x) inside = !inside;
  }
  return inside;
}

// Generate geometry lazily, only for buildings intersecting the current lens.
export function geometryFor(b, azimuth) {
  if (b.parts) return b.parts;
  const cos = Math.cos(azimuth * RAD),
    sin = Math.sin(azimuth * RAD);
  const ring = (b.ring ?? footprint(b)).map(([lng, lat]) => [
    (lng - b.lng) * 111320 * Math.cos(b.lat * RAD),
    (lat - b.lat) * 111035,
  ]);
  const model = !b.kind || b.kind === 'building' ? landmarkParts(b.name, ring, b.height) : null;
  const parts = model || [
    {
      bottom: ring,
      top: ring,
      y0: b.minHeight ?? 0,
      y1: b.height,
      material: b.kind === 'wall' || b.kind === 'roof' ? 'stone' : b.height >= 65 ? 'glass' : 'wall',
    },
  ];
  const world = ([x, z], y) => [b.x + x * cos - z * sin, b.y + y, b.z + x * sin + z * cos];
  const geometry = parts.map(({ bottom, top, y0, y1, material }) => ({
    bottom: bottom.map((p) => world(p, y0)),
    top: top.map((p) => world(p, y1)),
    y0,
    y1,
    material,
    roof: earcut(top.flat()),
    base: y0 > 0 ? earcut(bottom.flat()) : [],
  }));
  if (b.cacheGeometry) b.parts = geometry;
  return geometry;
}

function terrain(camera, ground, azimuth, local, elevation, range) {
  // Sample only the azimuths the lens sees. Column zero is also the final
  // edge of the last sector, so the mesh closes without a seam at 360°.
  const columns = new Array(1080);
  const step = 360 / columns.length;
  const radii = [0];
  const far = Math.max(74000, range + 3500);
  for (let radius = 0.3; radius < far; radius += Math.min(200, Math.max(5, radius * 0.035))) {
    radii.push(radius);
  }
  function column(index, limit) {
    const i = ((index % columns.length) + columns.length) % columns.length;
    const ray = (columns[i] ??= { xyz: new Float32Array(radii.length * 3), count: 1, edge: false });
    while (!ray.edge && ray.count < limit) {
      const p = destination(camera, azimuth + i * step, radii[ray.count] / 1000);
      const height = elevation(p.lat, p.lng);
      if (height === null) {
        ray.edge = true;
        break;
      }
      // The DEM samples the surface of the moat. Leave the water plane and
      // the stone banks to the architectural mesh.
      const margin = Math.min(18, Math.max(4, radii[ray.count] * 0.036));
      const water = palaceWaterLevel(p.lat, p.lng, margin);
      ray.xyz.set(local(p.lat, p.lng, water === null ? height : water - 0.3), ray.count * 3);
      ray.count++;
    }
    return ray;
  }
  return {
    step,
    radii,
    column,
    minHeight: elevation.minimum - ground,
    maxHeight: elevation.maximum - ground,
  };
}

export async function loadScene({ target: subjectPoint, shot, region, freeBearing }) {
  const { camera } = shot;
  const free = Number.isFinite(freeBearing);
  const target = free ? camera : subjectPoint;
  const elevation = await loadElevation(region);
  const ground = elevation(camera.lat, camera.lng);
  if (ground === null) throw new Error('当前城市的高程数据未覆盖此机位。');
  const targetGround = elevation(target.lat, target.lng);
  if (targetGround === null) throw new Error('当前城市的高程数据未覆盖目标位置。');
  const { bearing, distance } = measure(camera, target);
  const azimuth = shot.bearing ?? bearing;
  const local = localFrame(camera, ground, azimuth);
  const [targetX, base, targetZ] = local(target.lat, target.lng, targetGround);
  const [rows, streets, trees] = await Promise.all([
    loadBuildings(camera, target, region, free ? 12000 : undefined),
    loadStreetMesh(camera, target, region, local, elevation),
    loadTreeScene(camera, region, local, elevation, azimuth, distance),
  ]);
  const buildings = [];
  let landmarks;
  let subject = null,
    insideHeight = 0,
    estimated = 0;
  for (const b of rows) {
    const h = elevation(b.lat, b.lng);
    if (h === null) continue;
    [b.x, b.y, b.z] = local(b.lat, b.lng, h);
    b.distance = Math.hypot(b.x, b.z);
    const centerHit = Math.abs(b.lat - target.lat) < 0.000012 && Math.abs(b.lng - target.lng) < 0.000014;
    const nearTarget = Math.abs(b.x - targetX) <= b.radius && Math.abs(b.z - targetZ) <= b.radius;
    if (!free && (centerHit || (nearTarget && contains(footprint(b), target)))) {
      if (!subject || centerHit || (!subject.centerHit && b.height > subject.height)) {
        b.centerHit = centerHit;
        subject = b;
      }
    }
    if (b.kind !== 'wall' && !b.minHeight && b.distance <= b.radius && contains(footprint(b), camera)) {
      insideHeight = Math.max(insideHeight, b.y + b.height);
    }
    if (b.source === 'model') {
      landmarks ??= palaceModels(local, elevation);
      continue;
    }
    // Modelled eaves can overhang the footprint, e.g. a 21 m roof over a
    // 15 m footprint at 祈年殿. Keep those edges in the frustum test.
    if (b.source === 'reference') b.radius *= 1.5;
    if (!['height', 'reference'].includes(b.source)) estimated++;
    buildings.push(b);
  }
  // Near-to-far order allows foreground pixels to reject occluded buildings.
  buildings.sort((a, b) => a.distance - b.distance);
  for (let i = 0; i < Math.min(buildings.length, 4096); i++) buildings[i].cacheGeometry = true;
  if (subject) subject.cacheGeometry = true;
  if (region.id === 'tianjin') {
    landmarks = tianjinEyeModels(local, elevation);
    if (!free && measure(target, tianjinEye).distance < 0.012) subject = tianjinEye;
  }
  if (!free && target.bridge) {
    // A named overpass can share a footprint with a station or another road
    // at a different level. The selected OSM way determines its deck height.
    const road = streets.find((patch) => patch.road.id === target.streetId)?.road;
    const height = road?.height ?? target.height;
    subject = Number.isFinite(height)
      ? {
          bridge: true,
          streetId: target.streetId,
          height,
          source: road?.heightSource ?? target.heightSource ?? 'estimate',
        }
      : null;
  }
  return {
    buildings,
    landmarks,
    trees,
    streets,
    subject,
    ground,
    range: Math.hypot(targetX, targetZ),
    base,
    insideHeight,
    azimuth,
    terrain: terrain(camera, ground, azimuth, local, elevation, distance * 1000),
    estimated,
  };
}
