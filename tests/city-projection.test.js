import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createCityRenderer } from '../src/city-renderer.js';
import { loadElevation } from '../src/elevation.js';
import { regions } from '../src/regions.js';

test('drag positions on steep terrain project back to the cursor after tilting and rotating', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    new Response(await readFile(new URL('../public' + url, import.meta.url))));
  // Exercise the public projection pair without painting or loading city tiles.
  const canvas = Object.assign(new EventTarget(), {
    style: {}, clientWidth: 0, clientHeight: 0, getContext() {},
  });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const region = regions[0];
  const center = { lat: 39.99852, lng: 116.27004 };
  const renderer = createCityRenderer(canvas, { region, center });
  t.after(() => {
    renderer.destroy();
    delete globalThis.ResizeObserver;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  renderer.setView({ terrain: true, offsetX: 110, offsetY: -40 });
  await loadElevation(region);
  canvas.clientWidth = 1400;
  canvas.clientHeight = 820;
  for (const [pitch, bearing, zoom] of [[58, 0, 18], [70, 0, 16], [75, 160, 17], [75, 330, 18]]) {
    renderer.setView({ pitch, bearing, zoom }, true);
    const origin = renderer.screenPoint(center);
    for (const dx of [-150, -55, -10, 100, 150]) {
      for (let dy = -150; dy <= 150; dy += 3) {
        const x = origin.x + dx, y = origin.y + dy;
        const projected = renderer.screenPoint(renderer.geoPoint(x, y));
        assert.ok(Math.hypot(projected.x - x, projected.y - y) < 0.02);
      }
    }
  }
});
