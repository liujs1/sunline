import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { loadElevation } from '../src/elevation.js';
import { destination, measure } from '../src/geo.js';
import { rasterize } from '../src/raster.js';
import { loadScene } from '../src/scene.js';

const camera = { lat: 39.91, lng: 116.4 };
const target = destination(camera, 0, 0.3);
const region = { base: '/regions/test' };

test('the 127 mm palace shot renders local gate geometry instead of estimated building boxes', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (url) => new Response(await readFile(new URL('../public' + url, import.meta.url))),
  );
  const shot = { camera: { lat: 39.921703, lng: 116.387196 }, bearing: 100.258 };
  const scene = await loadScene({ target: { lat: 39.911501, lng: 116.460236 }, shot, region: { base: '' } });
  assert.ok(scene.landmarks?.some((p) => p.name === '神武门' && p.height >= 30));
  assert.ok(scene.landmarks.some((p) => p.name === '筒子河'));
  assert.ok(!scene.buildings.some((b) => b.name === '神武门'));
  assert.ok(!scene.streets.some((p) => p.road.id === 42501520 && p.road.height > 1));
  assert.equal(scene.subject.height, 528);
});

function building(point, height, name) {
  const x = Math.round(point.lng * 1e6);
  const y = Math.round(point.lat * 1e6);
  return [x, y, height, 0, name, 35, -250, -200, 250, -200, 250, 200, -250, 200];
}

test('the camera turns through both seams, independently of the celestial bearing', async (t) => {
  const requests = [];
  const dem = await readFile(new URL('../public/terrain/dem.bin', import.meta.url));
  const rows = [building(target, 100, 'north'), building(destination(camera, 180, 0.3), 80, 'south')];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    if (url.endsWith('/terrain/dem.bin')) return new Response(dem);
    if (url.endsWith('/streets/index.json')) return Response.json([]);
    if (url.endsWith('/buildings/index.json')) return Response.json([['cell', camera.lng, camera.lat, 500]]);
    if (url === '/regions/near/buildings/cell.bin') {
      const near = building(destination(camera, 180, 0.04), 60, 'near');
      return new Response(gzipSync(JSON.stringify([...rows, near])));
    }
    if (url.endsWith('/buildings/cell.bin')) return new Response(gzipSync(JSON.stringify(rows)));
    throw new Error(url);
  });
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
  const shot = { camera, bearing: 0, azimuth: 92 };
  const scene = await loadScene({ target, shot, region });
  assert.equal(scene.azimuth, 0);
  assert.equal(scene.subject?.name, 'north');
  assert.equal(scene.buildings.length, 2);
  assert.ok(Math.abs(scene.range - 300) < 0.1);
  assert.ok(requests.includes('/regions/test/buildings/cell.bin'));
  assert.equal(await loadElevation(region), await loadElevation(region));
  assert.notEqual(await loadElevation(), await loadElevation(region));
  assert.equal(requests.filter((url) => url === '/regions/test/terrain/dem.bin').length, 1);

  const render = (yaw, pitch = 5, eye = 2) =>
    rasterize(scene, { yaw, pitch, eye, focal: 50, crop: 1 }, 240, 160);
  for (const yaw of [0, 360, -360, 180, -180, 540]) {
    const frame = render(yaw);
    const distance = 1 / frame.depth[80 * 240 + 120];
    assert.ok(distance > 270 && distance < 285, `heading ${yaw}, depth ${distance}`);
    assert.equal(frame.rgba.length, 240 * 160 * 4);
    assert.ok(frame.windows.some((light) => light > 0));
  }
  assert.deepEqual(render(-179).depth, render(181).depth);
  assert.deepEqual(render(-1).depth, render(359).depth);
  assert.ok(render(180, 89).depth.every((value) => value === 0));
  for (const eye of [0.1, 1.6, 600]) {
    const down = render(180, -85, eye);
    assert.ok(
      down.depth.every((value) => value > 0),
      `gap in the ground at ${eye} m`,
    );
    assert.ok(down.windows.every((value) => value === 0));
  }

  const nearby = await loadScene({ target, shot, region: { base: '/regions/near' } });
  for (const yaw of [179.9, -179.9]) {
    const frame = rasterize(nearby, { yaw, pitch: 0, eye: 2, focal: 50, crop: 1 }, 240, 160);
    const distance = 1 / frame.depth[80 * 240 + 120];
    assert.ok(distance > 17 && distance < 19, `close wall at ${yaw}°: ${distance}`);
  }

  const farCamera = destination(target, 270, 80);
  const farShot = { camera: farCamera, bearing: measure(farCamera, target).bearing, azimuth: 25 };
  const distant = await loadScene({ target, shot: farShot, region });
  assert.equal(distant.subject?.name, 'north');
  assert.ok(distant.range > 79_990 && distant.range < 80_010);
  const ray = distant.terrain.column(0, distant.terrain.radii.length);
  assert.ok(ray.xyz[ray.count * 3 - 1] > 83_000, 'terrain extends beyond the 80 km landmark');

  // A camera 0.8 m outside the south façade sees the original wall when
  // looking inward, while the outward view is free of its own building.
  const window = { lat: rows[0][1] / 1e6 - 0.0002 - 0.8 / 111100, lng: target.lng };
  const byWindow = await loadScene({ target, shot: { camera: window, bearing: 0 }, region });
  assert.equal(byWindow.insideHeight, 0);
  const distanceAtWindow = (yaw) => {
    const view = rasterize(byWindow, { yaw, pitch: 0, eye: 30, focal: 35, crop: 1 }, 240, 160);
    return 1 / view.depth[80 * 240 + 120];
  };
  assert.ok(Math.abs(distanceAtWindow(0) - 0.8) < 0.05);
  assert.ok(distanceAtWindow(180) > 100);
});
