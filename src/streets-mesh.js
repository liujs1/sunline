import { loadStreets } from './streets.js';
import { RAD } from './optics.js';

const CAMERA_RADIUS = 1350;
const TARGET_RADIUS = 550;

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function raise([x, y, z], height) {
  return [x, y + height, z];
}

// Shared cross-sections at bends keep the inside and outside deck edges
// continuous. Clamp the mitre at switchbacks instead of creating long spikes.
function joinNormal(a, b) {
  const x = a.x + b.x;
  const z = a.z + b.z;
  const scale = 1 + a.x * b.x + a.z * b.z;
  if (scale < 0.05) return b;
  const divisor = Math.max(scale, Math.hypot(x, z) / 1.6);
  return { x: x / divisor, z: z / divisor };
}

function verticalFace(material, a, b, bottom, top) {
  return { material, points: [raise(a, bottom), raise(b, bottom), raise(b, top), raise(a, top)] };
}

function addDeck(faces, road, points, length, detailed) {
  const [a, b, c, d] = points;
  const thickness = Math.min(road.height * 0.4, road.footbridge ? 0.42 : 1.1);
  faces.push({ material: 'underside', points: points.map(point => raise(point, -thickness)) });
  for (const [start, end] of [[a, d], [b, c]]) {
    faces.push(verticalFace('beam', start, end, -thickness, 0));
    if (road.kind !== 'walk') {
      faces.push(verticalFace('concrete', start, end, 0, 0.75));
      continue;
    }
    if (road.footbridge) faces.push(verticalFace('concrete', start, end, 0, 0.09));
    faces.push(verticalFace('handrail', start, end, 1.04, 1.12));
    if (detailed) {
      faces.push(verticalFace('handrail', start, end, 0.47, 0.52));
      const columns = Math.ceil(length / 1.8);
      for (let i = 0; i < columns; i++) {
        const t = i / columns;
        const p = mix(start, end, t);
        const q = mix(start, end, Math.min(1, t + 0.058 / length));
        faces.push(verticalFace('handrail', p, q, 0, 1.08));
      }
    }
  }
  return thickness;
}

function patchFor(road, start, end) {
  const points = [start.left, start.right, end.right, end.left];
  const middle = mix(start.center, end.center, 0.5);
  const [x, , z] = middle;
  const length = end.along - start.along;
  const radius = length / 2 + road.width;
  const distance = Math.hypot(x, z);
  const faces = [{ material: road.kind === 'walk' ? 'walk' : 'asphalt', points }];
  const thickness = road.bridge ? addDeck(faces, road, points, length, distance < 350) : 0;
  const low = Math.min(...points.map(p => p[1])) - road.height - 0.3;
  const high = Math.max(...points.map(p => p[1])) + (road.bridge ? 1.2 : 0.1);
  return { x, y: low, z, radius, height: high - low, distance, start, end, road, faces, thickness };
}

// Pick a support location clear of lower mapped carriageways. OSM supplies
// the centreline and deck level, while spans and piers are approximations.
function crossesLowerRoad(point, patch, streets, clearance) {
  for (const other of streets) {
    if (other.road.height >= patch.road.height) continue;
    if (Math.abs(other.x - point[0]) > other.radius + clearance ||
        Math.abs(other.z - point[2]) > other.radius + clearance) continue;
    const [x, , z] = other.start.center;
    const dx = other.end.center[0] - x;
    const dz = other.end.center[2] - z;
    const t = Math.max(0, Math.min(1, ((point[0] - x) * dx + (point[2] - z) * dz) / (dx * dx + dz * dz)));
    if (Math.hypot(point[0] - x - t * dx, point[2] - z - t * dz) < other.road.width / 2 + clearance)
      return true;
  }
  return false;
}

function support(patch, t, streets) {
  const { start, end, faces, road, thickness } = patch;
  const half = road.kind === 'walk' ? 0.24 : Math.min(1.2, road.width * 0.13);
  const center = mix(start.center, end.center, t);
  if (crossesLowerRoad(center, patch, streets, half)) return;
  const [x, y, z] = center;
  const corners = [[x - half, y, z - half], [x - half, y, z + half],
    [x + half, y, z + half], [x + half, y, z - half]];
  for (let i = 0; i < 4; i++) {
    faces.push(verticalFace(i % 2 ? 'pier' : 'shade', corners[i], corners[(i + 1) % 4],
      -road.height - 0.2, -thickness));
  }
}

function addSupports(streets) {
  for (const patch of streets) {
    const { road, start, end } = patch;
    if (!road.bridge) continue;
    const interval = road.kind === 'walk' ? 26 : 32;
    // Keep spacing along the original OSM way, independent of tessellation.
    const first = Math.ceil((start.along - 1) / interval) * interval + 1;
    for (let at = first; at < end.along; at += interval) {
      support(patch, (at - start.along) / (end.along - start.along), streets);
    }
  }
}

function tessellate(road, local, elevation, target, patches) {
  const { path, width, height } = road;
  const east = 111320 * Math.cos(path[0][1] * RAD);
  const north = 111100;
  const directions = [];
  for (let i = 1; i < path.length; i++) {
    const dx = (path[i][0] - path[i - 1][0]) * east;
    const dz = (path[i][1] - path[i - 1][1]) * north;
    const length = Math.hypot(dx, dz);
    directions.push({ x: dz / length, z: -dx / length, length });
  }

  function section(lng, lat, normal, along) {
    const ground = elevation(lat, lng);
    if (ground === null) return null;
    const center = local(lat, lng, ground + height);
    if (Math.hypot(center[0], center[2]) > CAMERA_RADIUS + 40 + width &&
        Math.hypot(center[0] - target[0], center[2] - target[2]) > TARGET_RADIUS + 40 + width)
      return null;
    const edge = side => {
      const lon = lng + normal.x * side / east;
      const latitude = lat + normal.z * side / north;
      // Ground streets follow the transverse DEM slope with a small depth
      // bias. Elevated decks stay level across their width.
      const h = road.bridge ? ground + height : (elevation(latitude, lon) ?? ground) + 0.055;
      return local(latitude, lon, h);
    };
    return { center, along, left: edge(-width / 2), right: edge(width / 2) };
  }

  let along = 0;
  let last = section(path[0][0], path[0][1], directions[0], 0);
  for (let i = 0; i < directions.length; i++) {
    const normal = directions[i];
    const [lng, lat] = path[i];
    const [endLng, endLat] = path[i + 1];
    // Shorter segments in the foreground follow changes in DEM slope.
    // Long straight roads otherwise dip under a crest between endpoints.
    const [x, , z] = local(lat, lng, 0);
    const near = Math.hypot(x, z) - normal.length < 300;
    const spacing = near ? 6 : 24;
    const count = Math.ceil(normal.length / spacing);
    for (let j = 1; j <= count; j++) {
      const t = j / count;
      const edge = j === count && directions[i + 1] ? joinNormal(normal, directions[i + 1]) : normal;
      const next = section(lng + t * (endLng - lng), lat + t * (endLat - lat), edge, along + t * normal.length);
      if (last && next) patches.push(patchFor(road, last, next));
      last = next;
    }
    along += normal.length;
  }
}

export async function loadStreetMesh(camera, target, region, local, elevation) {
  const goal = local(target.lat, target.lng, elevation(target.lat, target.lng));
  const separate = Math.hypot(goal[0], goal[2]) + TARGET_RADIUS > CAMERA_RADIUS;
  const [nearby, distant] = await Promise.all([
    loadStreets(camera, region, CAMERA_RADIUS),
    separate ? loadStreets(target, region, TARGET_RADIUS) : [],
  ]);
  const patches = [];
  const seen = new Set();
  for (const road of [...nearby, ...distant]) {
    if (seen.has(road.id)) continue;
    seen.add(road.id);
    // The wide stone crossing at Shenwumen meets the embankment at grade.
    // The generic 6 m viaduct estimate would add an elevated deck over it.
    if (road.id === 42501520) {
      road.bridge = false;
      road.height = 0;
      road.heightSource = 'ground';
    }
    // This footway follows the top of the modelled north wall.
    if (road.id === 650019094) continue;
    tessellate(road, local, elevation, goal, patches);
  }
  addSupports(patches);
  return patches;
}
