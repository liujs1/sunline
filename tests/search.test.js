import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { locationLookup, queryLocations } from '../src/search.js';
import { regions } from '../src/regions.js';

const [beijing, shanghai] = regions;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const type = (input, isComposing = false) =>
  input.dispatchEvent(Object.assign(new Event('input'), { isComposing }));

test('all three pickers retain the latest Enter across IME commits and discard cancelled searches', async (t) => {
  const loads = new Map();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, 'fetch', async (url) => {
    loads.set(url, (loads.get(url) ?? 0) + 1);
    await gate;
    return new Response(await readFile(new URL('../public' + url, import.meta.url)));
  });
  const input = new EventTarget();
  let term = '天坛东门',
    kind = 'all';
  const events = [];
  const controller = locationLookup(input, {
    parameters: () => ({ text: term, region: beijing, kind, limit: 10 }),
    pending: () => events.push('pending'),
    display: (rows) => events.push(rows[0]?.point.name),
    submit: () => events.push('submit'),
    fail: assert.fail,
  });
  input.dispatchEvent(new Event('compositionstart'));
  type(input, true);
  assert.deepEqual(events, []);
  input.dispatchEvent(new Event('compositionend'));
  assert.deepEqual(events, ['pending']);
  controller.enter();
  type(input);
  assert.deepEqual(events, ['pending']);
  // The next query has a different city and filter and completes first.
  term = '上海市人行天桥';
  kind = 'footbridge';
  controller.refresh();
  await flush();
  const before = events.slice();
  assert.equal(before.length, 3);
  assert.ok(before[2].includes('天桥'));
  release();
  await queryLocations('天坛东门', beijing, 'all', 10);
  await flush();
  assert.deepEqual(events, before);
  term = '天坛东门';
  kind = 'all';
  input.dispatchEvent(new Event('compositionstart'));
  input.dispatchEvent(new Event('compositionend'));
  controller.enter();
  type(input);
  await flush();
  assert.deepEqual(events.slice(-3), ['pending', '天坛东门地铁站', 'submit']);
  const result = await queryLocations('人民广场', shanghai, 'all', 3);
  assert.equal(result.length, 3);
  assert.equal(result[0].region, shanghai);
  assert.equal(result[0].point.name, '人民广场');
  assert.equal(loads.size, 6);
  assert.ok([...loads.values()].every((n) => n === 1));
  controller.cancel();
});

test('cancelling an unfinished IME session lets ordinary input search again', () => {
  const input = new EventTarget();
  let pending = 0;
  const lookup = locationLookup(input, {
    parameters: () => ({ text: '天坛', region: beijing }),
    pending: () => pending++,
    display: assert.fail,
    submit: assert.fail,
    fail: assert.fail,
  });
  input.dispatchEvent(new Event('compositionstart'));
  lookup.cancel();
  type(input);
  assert.equal(pending, 1);
  lookup.cancel();
});

test('Enter runs the latest live text immediately, even without an input event', async () => {
  let text = '上海市人行天桥',
    selected,
    submissions = 0;
  const controller = locationLookup(new EventTarget(), {
    parameters: () => ({ text, region: beijing, kind: 'footbridge' }),
    pending: () => {},
    display: (rows) => {
      selected = rows[0];
    },
    submit: () => {
      submissions++;
    },
    fail: assert.fail,
  });
  controller.refresh();
  text = '39.911501° N, 116.460236° E';
  controller.enter();
  await flush();
  assert.equal(selected.point.kind, '坐标');
  assert.equal(selected.region, beijing);
  assert.equal(submissions, 1);
  controller.refresh(false);
  controller.cancel();
  await flush();
  assert.equal(submissions, 1);
});
