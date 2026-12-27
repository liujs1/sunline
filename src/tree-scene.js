import { loadVegetation } from './vegetation.js';
import { destination } from './geo.js';

export const TREE_RADIUS = 1200;

// A full circle lets the photographer pan. For a distant subject also
// sample the sight line, including the far bank of a river or a nearby hill.
export async function loadTreeScene(camera, region, local, elevation, bearing, distance) {
  if (!region.vegetation) return [];
  const trees = [];
  function add(point) {
    const ground = elevation(point.lat, point.lng);
    if (ground === null) return;
    const [x, y, z] = local(point.lat, point.lng, ground);
    const seed = Math.imul(Math.round(point.lat * 1e7), 31) ^ Math.round(point.lng * 1e7);
    trees.push({
      x,
      y,
      z,
      seed: seed >>> 0,
      distance: Math.hypot(x, z),
      height: point.height,
      radius: point.crown / 2,
      leafType: point.leafType,
      source: point.source,
      heightSource: point.heightSource,
    });
  }
  const nearby = await loadVegetation(camera, region, TREE_RADIUS);
  for (const point of nearby) add(point);
  const end = distance * 1000 + 150;
  // Disjoint slabs avoid double-counting in overlapping circular requests.
  const samples = [];
  for (let from = TREE_RADIUS; from < end; from += 600) samples.push(from);
  for (let i = 0; i < samples.length; i += 4) {
    const batch = samples.slice(i, i + 4);
    const strips = await Promise.all(
      batch.map((from) => loadVegetation(destination(camera, bearing, (from + 300) / 1000), region, 350)),
    );
    for (const [j, strip] of strips.entries()) {
      const from = batch[j];
      for (const point of strip) {
        const [x, , z] = local(point.lat, point.lng, 0);
        if (z >= from && z < Math.min(end, from + 600) && Math.abs(x) < 150) add(point);
      }
    }
  }
  return trees.sort((a, b) => a.distance - b.distance);
}
