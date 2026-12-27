import test from 'node:test';
import assert from 'node:assert/strict';
import { rasterize } from '../src/raster.js';

test('a projected tree occludes only its own depth, elevation and direction', (t) => {
  globalThis.ImageData = class {
    constructor(w, h) {
      this.data = new Uint8ClampedArray(w * h * 4);
    }
  };
  globalThis.document = { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) };
  t.after(() => {
    delete globalThis.ImageData;
    delete globalThis.document;
  });
  const tree = { x: 0, y: 0, z: 24, height: 10, radius: 3, distance: 24, seed: 42 };
  const scene = {
    azimuth: 0,
    trees: [tree],
    buildings: [],
    terrain: { step: 1, radii: [], column: () => ({ count: 0 }), minHeight: 0, maxHeight: 0 },
  };
  const render = (opts) =>
    rasterize(scene, { yaw: 0, pitch: 0, eye: 7, focal: 85, crop: 1, ...opts }, 303, 202);
  const canopy = render({});
  const middle = canopy.depth[101 * 303 + 151];
  assert.ok(middle > 1 / 27 && middle < 1 / 20);
  assert.ok(canopy.depth.filter((d) => d > 0).length > 7000);
  assert.ok(render({ trees: false }).depth.every((d) => d === 0));
  assert.ok(render({ yaw: 180 }).depth.every((d) => d === 0));
  assert.ok(render({ eye: 24 }).depth.every((d) => d === 0));
  assert.ok(render({ eye: 1.6, pitch: 13 }).depth[101 * 303 + 151] > 0);
});
