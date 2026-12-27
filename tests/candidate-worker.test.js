import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { loadCandidates } from '../src/candidates-data.js';
import { createCandidateClient } from '../src/candidate-client.js';
import { prepareCandidates } from '../src/candidate-worker.js';
import { measure } from '../src/geo.js';
import { regions } from '../src/regions.js';

const region = regions.find(r => r.id === 'tianjin');
const target = region.landmarks[0];
const params = { regionId: region.id, target, kinds: ['footbridge'], shape: null, sort: 'distance' };

function offline(t) {
  t.mock.method(globalThis, 'fetch', async path =>
    new Response(await readFile(new URL('../public' + path, import.meta.url))));
}

test('on-demand whole-city pages agree with exhaustive WGS84 distance ranking', async t => {
  offline(t);
  const rows = await loadCandidates(region, 'footbridge');
  const sorted = rows.map(row => ({ ...row, ...measure(target, row) })).sort((a, b) => a.distance - b.distance);
  const query = await prepareCandidates(params);
  assert.equal(query.summary.total, sorted.length);
  assert.equal(query.summary.rows.length, 30);
  assert.deepEqual(query.summary.rows, query.page(0, 30));
  for (const [offset, limit] of [[30, 75], [209, 60], [6, 58], [sorted.length - 12, 50], [sorted.length, 30]]) {
    const page = query.page(offset, limit);
    const expected = sorted.slice(offset, offset + limit);
    assert.deepEqual(page.map(p => p.id), expected.map(p => p.id));
    assert.deepEqual(page.map(p => p.distance), expected.map(p => p.distance));
  }
  assert.ok(rows.every(p => !Object.hasOwn(p, 'distance')));
});

test('clusters conserve all selected points by kind, while overview returns real locations', async t => {
  offline(t);
  const kinds = ['roof', 'bridge', 'footbridge', 'mountain'];
  const query = await prepareCandidates({ ...params, kinds, minHeight: 80, sort: 'height' });
  const { counts, total, rows } = query.summary;
  assert.equal(counts.footbridge, (await loadCandidates(region, 'footbridge')).length);
  assert.equal(counts.roof, (await loadCandidates(region, 'roof')).filter(p => p.height >= 80).length);
  assert.ok(rows[0].height > 80);
  const opts = { bounds: region.bounds, zoom: 9, limit: 36 };
  const overview = query.viewport(opts);
  assert.ok(overview.length <= opts.limit && overview.length > 0);
  assert.ok(overview.every(p => p.id && !p.cluster));
  const markers = query.viewport({ ...opts, detailed: true });
  assert.ok(markers.length <= opts.limit);
  for (const kind of kinds) {
    const grouped = markers.filter(p => p.kind === kind);
    assert.equal(grouped.reduce((n, p) => n + (p.count ?? 1), 0), counts[kind]);
  }
  for (const p of markers.filter(p => p.cluster)) {
    const [[south, west], [north, east]] = p.bounds;
    assert.ok(south <= p.lat && p.lat <= north && west <= p.lng && p.lng <= east);
    assert.ok(Number.isFinite(p.height) && p.height >= 0);
    if (p.kind === 'roof') assert.ok(p.height >= 80);
  }
  const ungrouped = query.viewport({ ...opts, zoom: 19, detailed: true, limit: total });
  assert.equal(ungrouped.length, total);
  assert.ok(ungrouped.every(p => !p.cluster));
});

test('sector results are ranked by absolute offset and viewport reads honour the active shape', async t => {
  offline(t);
  const shape = { type: 'sector', near: 0.1, far: 20, bearing: 355, span: 150 };
  const query = await prepareCandidates({ ...params, shape, sort: 'bearing' });
  const all = query.page(0, query.summary.total);
  assert.ok(all.length > 30);
  for (const [i, p] of all.entries()) {
    assert.ok(Math.abs(p.angleDelta) <= 75 && p.distance >= 0.1 && p.distance <= 20);
    if (i) assert.ok(Math.abs(all[i - 1].angleDelta) <= Math.abs(p.angleDelta));
  }
  const bounds = [[target.lat, target.lng - 0.05], [target.lat + 0.07, target.lng]];
  const expected = all.filter(p => p.lat >= bounds[0][0] && p.lat <= bounds[1][0] &&
    p.lng >= bounds[0][1] && p.lng <= bounds[1][1]);
  const items = query.viewport({ bounds, zoom: 11, detailed: true, limit: 10 });
  assert.equal(items.reduce((n, p) => n + (p.count ?? 1), 0), expected.length);
  const empty = await prepareCandidates({ ...params, kinds: [] });
  assert.deepEqual(empty.page(0, 30), []);
  assert.deepEqual(empty.viewport({ bounds, zoom: 14 }), []);
});

test('a mixed marker selection pages exact visible members in the original query order after panning', async t => {
  offline(t);
  const shape = { type: 'sector', near: 0.15, far: 22, bearing: 355, span: 210 };
  const kinds = ['roof', 'bridge', 'footbridge', 'mountain'];
  const bounds = [[target.lat - 0.04, target.lng - 0.1], [target.lat + 0.1, target.lng + 0.1]];
  const view = { bounds, zoom: 10, detailed: true, limit: 180 };
  const query = await prepareCandidates({ ...params, shape, kinds, minHeight: 80, sort: 'bearing' });
  const markers = structuredClone(query.viewport(view));
  const cluster = markers.find(p => p.count > 60);
  const single = markers.find(p => !p.cluster && p.kind !== cluster.kind);
  assert.ok(cluster && single);
  assert.ok(markers.every(p => p.groupRef));
  const groups = [single, cluster];
  const [[south, west], [north, east]] = cluster.bounds;
  const all = query.page(0, query.summary.total);
  const expected = all.filter(p => p.id === single.id || (p.kind === cluster.kind &&
    p.lat >= south && p.lat <= north && p.lng >= west && p.lng <= east));
  assert.equal(expected.length, 1 + cluster.count);
  assert.deepEqual(query.members(groups), { total: expected.length, rows: expected.slice(0, 30) });
  const moved = query.viewport({ ...view, bounds: region.bounds, zoom: 11 });
  assert.deepEqual(query.members(structuredClone(groups), 30, 40),
    { total: expected.length, rows: expected.slice(30, 70) });
  assert.deepEqual(query.members([cluster, single, cluster], expected.length), { total: expected.length, rows: [] });
  assert.throws(() => query.members([cluster, moved[0]]), /视域/);
  assert.throws(() => query.members(groups, -1), /分页/);
  const other = await prepareCandidates({ ...params, shape, kinds });
  assert.throws(() => other.members(groups), /已更新/);
});

test('member pages match the entire clipped viewport, including ungrouped markers and height ties', async t => {
  offline(t);
  const bounds = [[target.lat - 0.04, target.lng - 0.08], [target.lat + 0.07, target.lng + 0.05]];
  const [[south, west], [north, east]] = bounds;
  for (const sort of ['distance', 'height']) {
    const query = await prepareCandidates({ ...params, sort });
    const expected = query.page(0, query.summary.total).filter(p =>
      p.lat >= south && p.lat <= north && p.lng >= west && p.lng <= east);
    for (const zoom of [8, 19]) {
      const view = { bounds: structuredClone(bounds), zoom, detailed: true };
      const markers = query.viewport(view);
      assert.ok(markers.length && markers.every(p => Boolean(p.cluster) === (zoom === 8)));
      view.bounds[0][0] = north;
      query.viewport(view);
      const result = query.members(structuredClone(markers.reverse()), 0, query.summary.total);
      assert.equal(result.total, expected.length);
      assert.deepEqual(result, { total: expected.length, rows: expected });
    }
    assert.deepEqual(query.members([]), { total: 0, rows: [] });
  }
});

test('superseded queries and viewport reads cannot overwrite the latest selection', async t => {
  const sent = [];
  let worker;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage(data) { sent.push(data); }
    terminate() { this.stopped = true; }
  };
  t.after(() => { delete globalThis.Worker; });
  const client = createCandidateClient();
  const aborted = request => assert.rejects(request, { name: 'AbortError' });
  const first = aborted(client.query({ ...params, regionId: 'beijing' }));
  const previousPage = aborted(client.page(30, 10));
  const latest = client.query(params);
  const reply = (message, result) => worker.onmessage({ data: { id: message.id, result } });
  reply(sent[0], { total: 100 });
  reply(sent[2], { total: 7 });
  await Promise.all([first, previousPage]);
  assert.deepEqual(await latest, { total: 7 });

  const panning = aborted(client.viewport({ zoom: 12 }));
  const middle = aborted(client.viewport({ zoom: 13 }));
  const final = client.viewport({ zoom: 14 });
  assert.equal(sent.length, 4);
  reply(sent[3], ['obsolete']);
  assert.equal(sent[4].params.zoom, 14);
  reply(sent[4], ['latest']);
  await Promise.all([panning, middle]);
  assert.deepEqual(await final, ['latest']);
  const members = client.members([{ groupRef: 'group' }]);
  assert.equal(sent[5].action, 'members');
  assert.equal(sent[5].params.offset, 0);
  assert.equal(sent[5].params.limit, 30);
  reply(sent[5], { total: 1, rows: [{ id: 'selected' }] });
  assert.deepEqual(await members, { total: 1, rows: [{ id: 'selected' }] });
  const oldGroup = aborted(client.members([{ groupRef: 'old' }], 30, 15));
  const updated = client.query(params);
  reply(sent[6], { total: 100, rows: [] });
  reply(sent[7], { total: 0 });
  await oldGroup;
  assert.deepEqual(await updated, { total: 0 });
  const pending = aborted(client.page(0, 3));
  await client.destroy();
  await pending;
  assert.equal(worker.stopped, true);
  await aborted(client.query(params));
});
