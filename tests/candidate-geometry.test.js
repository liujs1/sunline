import assert from 'node:assert/strict';
import test from 'node:test';
import { destination, measure } from '../src/geo.js';
import { filterCandidates, shapePolygon, usablePolygon } from '../src/candidate-geometry.js';

const target = { lat: 39.911501, lng: 116.460236 };
const sector = { type: 'sector', bearing: 359, span: 6, near: 0.1, far: 80 };
const polar = (id, angle, km) => ({ id, ...destination(target, angle, km) });
const point = (x, y) => ({ lat: target.lat + y * 0.01, lng: target.lng + x * 0.01 });

test('WGS84 sector crosses north and includes both arcs and sides beyond 30 km', () => {
  const input = [
    polar('left', 356, 0.1),
    polar('north', 0, 42),
    polar('right', 2, 80),
    polar('outside', 2.001, 70),
    polar('near', 359, 0.09999),
    polar('far', 358, 80.001),
    polar('opposite', 179, 20),
  ].map(Object.freeze);
  const matches = filterCandidates(Object.freeze(input), sector, target);
  assert.deepEqual(
    matches.map((row) => row.id),
    ['left', 'north', 'right'],
  );
  for (const [i, expected] of [-3, 1, 3].entries()) {
    assert.ok(Math.abs(matches[i].angleDelta - expected) < 1e-6);
    assert.ok(Math.abs(matches[i].distance - [0.1, 42, 80][i]) < 1e-6);
    assert.ok(Math.abs(matches[i].bearing - [356, 0, 2][i]) < 1e-6);
    assert.equal(input[i].distance, undefined);
  }
});

test('a tenth-degree slice, full disk and full annulus have distinct boundaries', () => {
  const rows = [target, polar('a', 0.05, 1), polar('b', 359.95, 1), polar('c', 0.051, 1), polar('d', 180, 1)];
  const wedge = { ...sector, bearing: 0, span: 0.1, near: 0, far: 1 };
  assert.equal(filterCandidates(rows, wedge, target).length, 3);
  assert.equal(filterCandidates(rows, { ...wedge, span: 360 }, target).length, 5);
  assert.equal(filterCandidates(rows, { ...wedge, span: 360, near: 0.2 }, target).length, 4);
  const ring = shapePolygon({ ...sector, span: 360 }, target);
  const radii = ring.map((p) => measure(target, p).distance);
  assert.ok(Math.abs(Math.min(...radii) - 0.1) < 1e-6);
  assert.ok(Math.abs(Math.max(...radii) - 80) < 1e-6);
  for (const bearing of [356, 2]) {
    for (const km of [0.1, 80]) {
      const corner = destination(target, bearing, km);
      assert.ok(shapePolygon(sector, target).some((p) => measure(corner, p).distance < 1e-7));
    }
  }
});

test('sectors extending across a pole still include local points inside both angle and distance limits', () => {
  const rows = [polar('north', 0, 5), polar('south', 180, 5), polar('near', 0, 0.5)];
  const disk = { type: 'sector', bearing: 0, span: 360, near: 0, far: 12000 };
  assert.deepEqual(filterCandidates(rows, disk, target).map(p => p.id), ['north', 'south', 'near']);
  const wedge = { ...disk, near: 1, span: 350 };
  assert.deepEqual(filterCandidates(rows, wedge, target).map(p => p.id), ['north']);
});

test('rectangle accepts either diagonal order, edges, and height threshold only for roofs', () => {
  const box = { type: 'box', points: [point(3, 3), point(0, 0)] };
  const rows = [
    { ...point(1, 3), kind: 'roof', height: 80, id: 1 },
    { ...point(3, 0), kind: 'footbridge', height: 5, id: 2 },
    { ...point(1, 2), kind: 'roof', height: 79.99, id: 3 },
    { ...point(1, 1), kind: 'bridge', id: 4 },
    { ...point(2, 3.000001), kind: 'bridge', id: 5 },
  ];
  const found = filterCandidates(rows, box, target, 80);
  assert.deepEqual(
    found.map((row) => row.id),
    [1, 2, 4],
  );
  assert.ok(found.every((row) => row.angleDelta === 0));
  assert.deepEqual(found, filterCandidates(rows, { ...box, points: box.points.toReversed() }, target, 80));
  assert.equal(shapePolygon(box, target).length, 4);
});

test('concavity is preserved, with vertices, horizontal and sloping edges included', () => {
  const points = [point(0, 0), point(4, 0), point(4, 4), point(2, 2), point(0, 4)];
  const rows = [point(2, 3), point(2, 2), point(1, 3), point(1, 0), point(1, 1), point(-1, 0)];
  for (const ring of [points, points.toReversed(), [...points, points[0]]]) {
    const shape = { type: 'polygon', points: ring };
    assert.ok(usablePolygon(ring));
    assert.equal(shapePolygon(shape, target).length, 5);
    const result = filterCandidates(rows, shape, target);
    assert.deepEqual(
      result.map(({ lat, lng }) => ({ lat, lng })),
      rows.slice(1, 5),
    );
  }
});

test('drafts, self-crossings, overlapping edges and non-finite inputs have no matches', () => {
  const invalid = [
    [],
    [point(0, 0), point(1, 0)],
    [point(0, 0), point(1, 1), point(2, 2)],
    [point(0, 0), point(3, 3), point(0, 3), point(4, 0)],
    [point(0, 0), point(3, 0), point(1, 0), point(0, 1)],
    [point(0, 0), point(3, 0), point(3, 3), point(1, 0), point(0, 3)],
    [point(0, 0), point(3, 0), point(3, 3), point(3, 3), point(0, 3)],
    [point(0, 0), point(1, 3), point(2, NaN)],
  ];
  for (const points of invalid) {
    assert.equal(usablePolygon(points), false);
    assert.deepEqual(filterCandidates([target], { type: 'polygon', points }, target), []);
  }
  for (const shape of [
    { ...sector, near: 81 },
    { ...sector, span: 0 },
    { ...sector, bearing: NaN },
    { type: 'box', points: [] },
  ]) {
    assert.deepEqual(filterCandidates([target], shape, target), []);
    assert.deepEqual(shapePolygon(shape, target), []);
  }
});

test('full-index filtering preserves all matches and original fields without a result limit', () => {
  const rows = Array.from({ length: 12000 }, (_, id) => ({
    ...point(0.2, 0.4),
    id,
    kind: 'roof',
    height: 32,
    name: '楼' + id,
  }));
  const result = filterCandidates(rows, { ...sector, span: 360 }, target);
  assert.equal(result.length, rows.length);
  assert.equal(result.at(-1).name, rows.at(-1).name);
  assert.equal(Object.hasOwn(rows[0], 'bearing'), false);
});
