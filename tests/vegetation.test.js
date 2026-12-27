import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { measure } from '../src/geo.js';
import { regions } from '../src/regions.js';
import { loadVegetation } from '../src/vegetation.js';

test('three regional indexes retain mapped trees, their dimensions and source precision', async (t) => {
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    reads.push(url);
    return new Response(await readFile(new URL('../public' + url, import.meta.url)));
  });
  const examples = [
    [13267247605, 40.0013743, 116.3231393, 18],
    [3787344808, 31.2284019, 121.3997918, 3],
    [14518470806, 39.2614146, 117.2194747, 2],
  ];
  for (const [i, [osmId, lat, lng, height]] of examples.entries()) {
    const camera = { lat, lng };
    const load = () => loadVegetation(camera, regions[i], 0);
    const [a, b] = await Promise.all([load(), load()]);
    assert.deepEqual(a, b);
    assert.equal(a.length, 1);
    const tree = a[0];
    assert.equal(tree.osmId, osmId);
    assert.equal(tree.source, 'tree');
    assert.equal(tree.height, height);
    assert.equal(tree.heightSource, 'osm');
    if (i === 0) {
      assert.equal(tree.crown, 15);
      assert.equal(tree.crownSource, 'osm');
    } else assert.equal(tree.crownSource, 'estimate');
  }
  assert.equal(reads.length, 6);
  assert.deepEqual(await loadVegetation({ lat: NaN, lng: 116 }, regions[0]), []);
});

test('woodland samples stay in range and keep the same position across overlapping views', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    new Response(await readFile(new URL('../public' + url, import.meta.url))),
  );
  const camera = { lat: 39.981501, lng: 116.190236 };
  const trees = await loadVegetation(camera, regions[0], 600);
  assert.ok(trees.length > 1000);
  assert.ok(trees.every((tree) => measure(camera, tree).distance <= 0.6));
  const wood = trees.find((tree) => tree.source === 'wood');
  assert.ok(['canopy', 'estimate'].includes(wood.heightSource));
  assert.equal(wood.crownSource, 'estimate');
  assert.deepEqual(await loadVegetation(wood, regions[0], 1), [wood]);

  const palace = { lat: 39.921576, lng: 116.387366 };
  const nearPalace = await loadVegetation(palace, regions[0], 600);
  assert.ok(nearPalace.some((tree) => tree.source === 'tree_row'));
  assert.ok(!nearPalace.some((tree) => [638741714, 638741715].includes(tree.osmId)));
});

test('WorldCover fills urban gaps and keeps its geometry distinct from mapped tree nodes', async t => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    new Response(await readFile(new URL('../public' + url, import.meta.url))),
  );
  for (const region of regions) {
    const camera = region.landmarks[0];
    const points = await loadVegetation(camera, region, 600);
    const sampled = points.filter((tree) => tree.source === 'worldcover');
    assert.ok(sampled.length > 0, region.id);
    const remotelySensed = sampled.filter((tree) => tree.heightSource === 'canopy');
    assert.ok(remotelySensed.length > 0, region.id);
    assert.ok(remotelySensed.every((tree) => tree.height >= 3 && tree.height <= 35));
    assert.ok(sampled.every((tree) => tree.crownSource === 'estimate'));
    assert.equal(new Set(points.map(({ lat, lng }) => lat + ',' + lng)).size, points.length);
  }
});
