import assert from 'node:assert/strict';
import test from 'node:test';
import { extraTargets } from '../src/extra-targets.js';
import { localFrame } from '../src/optics.js';
import { palaceModels, palacePalette, palaceReplacement, palaceWaterLevel } from '../src/palace-models.js';

const gate = { name: '神武门', lng: 116.390582, lat: 39.920924 };
const camera = { lng: 116.387196, lat: 39.921703 };

test('the gatehouse replaces the mapped footprint and its flanking halls only at the palace', () => {
  assert.equal(palaceReplacement(gate), 31);
  assert.equal(extraTargets.beijing.find(item => item.name === gate.name).height, palaceReplacement(gate));
  assert.equal(palaceReplacement({ ...gate, lng: 116.4 }), undefined);
  assert.equal(palaceReplacement({ lng: 116.391387, lat: 39.921196 }), 6);
  assert.equal(palaceReplacement({ lng: 116.391896, lat: 39.920956 }), 6);
  assert.equal(palaceReplacement({ lng: 116.392509, lat: 39.920977 }), 6);
  assert.equal(palaceReplacement({ lng: 116.3914, lat: 39.921196 }), undefined);
  assert.deepEqual(palaceModels(localFrame(camera, 52, 0), () => null), []);
});

test('the two rows of bridge trees stay on the mapped approaches with open ground between trunks', () => {
  const local = localFrame(gate, 52, 0);
  const trees = palaceModels(local, () => 52).filter(patch => patch.name === '神武门桥行道树');
  for (const sign of [-1, 1]) {
    const row = trees.filter(tree => Math.sign(tree.x) === sign);
    assert.ok(row.length > 1);
    for (const tree of row) {
      assert.ok(Math.abs(tree.x) > 14 && Math.abs(tree.x) < 24);
      assert.ok(tree.z > 34 && tree.z < 79);
      assert.ok(tree.height >= 6 && tree.height < 10);
      assert.ok(tree.faces.some(face => face.material === 'bark'));
      const canopy = tree.faces.filter(face => face.material !== 'bark');
      assert.ok(canopy.length > 0);
      assert.ok(canopy.every(face => face.points.every(([, y]) => y > 1.6)));
    }
  }
});

test('both arms of the north moat stop at the bridge and match the terrain cut', () => {
  assert.equal(palaceWaterLevel(39.9214, 116.387196), 49);
  assert.equal(palaceWaterLevel(39.9215, 116.392), 49);
  assert.equal(palaceWaterLevel(39.9215, 116.39055), null);
  assert.equal(palaceWaterLevel(39.92157, 116.387196), null);
  assert.equal(palaceWaterLevel(39.92157, 116.387196, 1), 49);
  assert.equal(palaceWaterLevel(39.92166, 116.387196, 4), null);
  assert.equal(palaceWaterLevel(39.92166, 116.387196, 18), 49);
  assert.equal(palaceWaterLevel(39.9215, 116.39055, 18), null);
  assert.equal(palaceWaterLevel(39.92156, 116.387196), 49);
  assert.equal(palaceWaterLevel(gate.lat, gate.lng), null);
  const patches = palaceModels((lat, lng, h) => [lng, h, lat], () => 53);
  const water = patches.flatMap(patch => patch.faces).filter(face => face.material === 'water');
  assert.ok(water.length > 0);
  for (const { points } of water) {
    assert.ok(points.every(([, y]) => y === 49));
    const lat = points.reduce((sum, p) => sum + p[2], 0) / points.length;
    const lng = points.reduce((sum, p) => sum + p[0], 0) / points.length;
    assert.equal(palaceWaterLevel(lat, lng), 49);
  }
});

test('the north gate, walls and embankments use bounded, non-degenerate world-space faces', () => {
  const patches = palaceModels(localFrame(camera, 52, 106.635), () => 52);
  const tower = patches.find(patch => patch.name === gate.name);
  assert.ok(Math.abs(tower.distance - 302) < 2);
  assert.ok(Math.abs(tower.y + tower.height - 31) < 0.1);
  assert.ok(patches.some(patch => patch.y < -3.5));
  for (const patch of patches) {
    for (const { material, points } of patch.faces) {
      assert.ok(palacePalette[material], material);
      assert.ok(points.length === 3 || points.length === 4);
      for (const [x, y, z] of points) {
        assert.ok(Math.hypot(x - patch.x, z - patch.z) <= patch.radius + 1e-6);
        assert.ok(y >= patch.y && y <= patch.y + patch.height + 1e-6);
      }
      const [a, b, c] = points;
      const [x, y, z] = b.map((value, i) => value - a[i]);
      const [u, v, w] = c.map((value, i) => value - a[i]);
      assert.ok(Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) > 1e-6, material);
    }
  }
});

test('the three portals are open through the plinth and the eaves turn up at the corners', () => {
  // Align the local frame with the mapped north façade, then slice its faces.
  const local = localFrame({ lat: 39.920924, lng: 116.39058 }, 52, -2.18);
  const tower = palaceModels(local, () => 52).find(patch => patch.name === gate.name);
  const piers = tower.faces.filter(({ points }) =>
    points.every(([, , z]) => z > 12) && Math.min(...points.map(p => p[1])) < 2 &&
    Math.max(...points.map(p => p[1])) > 2);
  const blocked = x => piers.some(({ points }) =>
    Math.min(...points.map(p => p[0])) < x && Math.max(...points.map(p => p[0])) > x);
  for (const x of [-9, 0, 9]) assert.equal(blocked(x), false);
  for (const x of [-14, -4, 4, 14]) assert.equal(blocked(x), true);
  const roof = tower.faces.filter(face => face.material === 'tile').flatMap(face => face.points);
  const eave = roof.filter(([, , z]) => z > 11);
  const heightsAt = minX => eave.filter(([x]) => x >= minX).map(p => p[1]);
  assert.ok(Math.min(...heightsAt(21)) - Math.min(...heightsAt(0)) > 0.6);
});
