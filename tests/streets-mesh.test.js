import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { bridgeTargets } from '../src/extra-targets.js';
import { destination } from '../src/geo.js';
import { regions } from '../src/regions.js';
import { loadScene } from '../src/scene.js';
import { rasterize } from '../src/raster.js';

test('three cities use the mapped bridge deck for both upward and downward sight lines', async t => {
  t.mock.method(globalThis, 'fetch', async url => new Response(
    await readFile(new URL('../public' + url, import.meta.url)),
  ));
  globalThis.ImageData = class {
    constructor(w, h) { this.data = new Uint8ClampedArray(w * h * 4); }
  };
  globalThis.document = { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) };
  t.after(() => {
    delete globalThis.ImageData;
    delete globalThis.document;
  });
  for (const region of regions) {
    const camera = bridgeTargets[region.id][0];
    const target = destination(camera, 0, 0.2);
    const scene = await loadScene({ region, target, shot: { camera, bearing: 0 } });
    const deck = scene.streets.filter(item => item.road.id === camera.streetId);
    assert.ok(deck.length > 0, camera.name);
    assert.equal(deck[0].road.footbridge, true);
    assert.equal(deck[0].road.height, camera.height);
    assert.ok(deck.some(item => item.faces.some(face => face.material === 'handrail')));
    assert.ok(scene.streets.some(item => item.faces.some(face => face.material === 'pier')));
    assert.ok(scene.streets.some(item => !item.road.bridge));
    const render = (eye, pitch) => rasterize(scene, { eye, pitch, yaw: 0, focal: 35, crop: 1 }, 303, 202);
    const center = 101 * 303 + 151;
    const down = render(camera.height + 1.6, -85);
    const up = render(1.6, 89);
    const below = 1 / up.depth[center];
    assert.ok(Math.abs(1 / down.depth[center] - 1.6) < 0.15, camera.name);
    assert.ok(below > camera.height - 2.5 && below < camera.height - 1.6, camera.name + ': ' + below);
    assert.equal(up.windows[center], 0);
    assert.equal(down.windows[center], 0);
    const lookingBack = await loadScene({
      region,
      target: camera,
      shot: { camera: target, bearing: 180 },
    });
    assert.equal(lookingBack.subject?.bridge, true);
    assert.equal(lookingBack.subject.streetId, camera.streetId);
    assert.equal(lookingBack.subject.height, camera.height);
  }
});
