import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { groupMarkers } from '../src/site-overlay.js';
import { loadCandidates } from '../src/candidates-data.js';

test('overlapping types share a clickable marker without losing sites or zoom bounds', () => {
  const roof = {
    kind: 'roof',
    cluster: true,
    count: 12,
    lat: 39.9,
    lng: 116.4,
    height: 231,
    bounds: [
      [39.89, 116.39],
      [39.92, 116.41],
    ],
  };
  const bridge = { kind: 'footbridge', lat: 39.91, lng: 116.42 };
  const peak = { kind: 'mountain', lat: 40.2, lng: 116.6 };
  const markers = [
    { x: 99, y: 47, p: roof },
    { x: 101, y: 45, p: bridge },
    { x: 200, y: 30, p: peak },
  ];
  const grouped = groupMarkers(markers, 36);
  assert.equal(grouped.length, 2);
  const cluster = grouped.find(({ p }) => p.cluster).p;
  assert.equal(cluster.count, 13);
  assert.equal(cluster.lat, roof.lat);
  assert.equal(cluster.lng, roof.lng);
  assert.equal(cluster.height, roof.height);
  assert.deepEqual(cluster.groups, [roof, bridge]);
  assert.deepEqual(cluster.kinds, ['roof', 'footbridge']);
  assert.deepEqual(cluster.bounds, [
    [39.89, 116.39],
    [39.92, 116.42],
  ]);
  assert.equal(roof.count, 12);
  assert.equal(roof.bounds[1][1], 116.41);
  assert.equal(groupMarkers(markers, 1).length, 3);
});

test('screen clustering keeps all original worker references, including coincident points', () => {
  const points = [0, 1, 2].map((id) => ({
    lat: 39.9,
    lng: 116.4,
    kind: 'roof',
    groupRef: { key: 'roof-' + id },
  }));
  const [{ p }] = groupMarkers(
    points.map((point) => ({ x: 15, y: 21, p: point })),
    24,
  );
  assert.equal(p.count, 3);
  assert.deepEqual(p.groups, points);
  assert.equal(points[0].groups, undefined);
});

test('a roof sample inside a concave footprint retains the tile center for 3D lookup', async (t) => {
  const data = {
    city: 'test',
    version: 1,
    names: [['', 'unnamed']],
    roof: [[116460000, 39911000, 40, 18, 3, 0, -350, 480]],
    footbridge: [],
    bridge: [],
    mountain: [],
  };
  t.mock.method(globalThis, 'fetch', async () => new Response(gzipSync(JSON.stringify(data))));
  const [site] = await loadCandidates({ id: 'test', base: '/fixture' }, 'roof');
  assert.deepEqual(site.center, { lat: 39.911, lng: 116.46 });
  assert.equal(site.lat, 39.911048);
  assert.equal(site.lng, 116.459965);
});
