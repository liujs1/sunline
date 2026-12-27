import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { planShot } from '../src/geo.js';
import { rasterize } from '../src/raster.js';
import { regions } from '../src/regions.js';
import { loadScene } from '../src/scene.js';

// Only the final canvas upload needs a browser. The rasterizer still clips,
// projects, paints and depth-tests every pixel of the calibration target.
before(() => {
  globalThis.ImageData = class {
    constructor(w, h) {
      this.data = new Uint8ClampedArray(w * h * 4);
    }
  };
  globalThis.document = { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) };
});
after(() => {
  delete globalThis.ImageData;
  delete globalThis.document;
});

const emptyTerrain = { step: 90, radii: [0], column: () => ({ count: 0 }) };

// A 20 m deep rectangular building with the front face normal to the
// optical axis. All dimensions are in metres in camera-local coordinates.
function block(width, height, distance, offset = 0) {
  const left = offset - width / 2;
  const right = offset + width / 2;
  const ring = y => [
    [left, y, distance], [right, y, distance],
    [right, y, distance + 20], [left, y, distance + 20],
  ];
  return {
    x: offset, y: 0, z: distance + 10, lat: 0, lng: 0, height,
    distance: Math.hypot(offset, distance + 10),
    radius: Math.hypot(width / 2, 10),
    parts: [{
      bottom: ring(0), top: ring(height), y0: 0, y1: height,
      material: 'wall', roof: [0, 1, 2, 0, 2, 3], base: [],
    }],
  };
}

function bounds(frame, include = () => true) {
  const { width, height } = frame.surface;
  let left = width, right = -1, top = height, bottom = -1;
  for (let i = 0; i < frame.depth.length; i++) {
    if (!frame.rgba[4 * i + 3] || !include(i)) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  assert.ok(right >= left, 'no projected building pixels');
  return { width: right - left + 1, height: bottom - top + 1, centerX: (left + right + 1) / 2 };
}

function withinPixel(actual, expected) {
  // Two edges sampled at pixel centres can each shift by half a pixel.
  assert.ok(Math.abs(actual - expected) <= 1.000001, `measured ${actual} px, expected ${expected} px`);
}

for (const [sensor, crop, sensorWidth, sensorHeight] of [
  ['full frame', 1, 36, 24],
  ['APS-C', 1.5, 24, 16],
]) {
  for (const focal of [12, 50, 105, 200, 600]) {
    test(`${sensor} ${focal} mm projects a 120 × 90 m façade at 4500 m to scale`, () => {
      const scene = { azimuth: 0, buildings: [block(120, 90, 4500)], terrain: emptyTerrain };
      const frame = rasterize(scene, { focal, crop, pitch: 0, yaw: 0, eye: 45 }, 1800, 1200);
      const measured = bounds(frame);
      // Similar triangles on each physical sensor axis, independent of optics.js.
      withinPixel(measured.width, 1800 * (120 / 4500) * (focal / sensorWidth));
      withinPixel(measured.height, 1200 * (90 / 4500) * (focal / sensorHeight));
      withinPixel(measured.centerX, 900);
    });
  }
}

test('a parallel façade near the edge of a 12 mm rectilinear frame keeps its scale', () => {
  const scene = { azimuth: 0, buildings: [block(120, 90, 4500, 5400)], terrain: emptyTerrain };
  const frame = rasterize(scene, { focal: 12, crop: 1, yaw: 0, pitch: 0, eye: 45 }, 1800, 1200);
  // Exclude the exposed side wall, which recedes from the front plane.
  const front = bounds(frame, i => Math.abs(1 / frame.depth[i] - 4500) < 0.01);
  withinPixel(front.width, 16);
  withinPixel(front.height, 12);
  withinPixel(front.centerX, 900 + 1800 * (5400 / 4500) * (12 / 36));
});

test('CCTV Headquarters at 11.147 km and 105 mm uses the photograph extent', async t => {
  // Reference screenshot is 2510 × 1390. The actual sensor image occupies
  // x = 251…1627, y = 187…1104. The controls and surrounding margins are excluded.
  const w = 1377, h = 918;
  const expected = h * (234 / 11147) * (105 / 24);
  const calibration = { azimuth: 0, buildings: [block(150, 234, 11147)], terrain: emptyTerrain };
  const settings = { focal: 105, crop: 1, yaw: 0, pitch: 0, eye: 117 };
  withinPixel(bounds(rasterize(calibration, settings, w, h)).height, expected);

  t.mock.method(globalThis, 'fetch', async url =>
    new Response(await readFile(new URL('../public' + url, import.meta.url))));
  const region = regions.find(item => item.id === 'beijing');
  const target = region.landmarks.find(item => item.name === '央视总部大楼');
  const shot = planShot(target, '2026-12-27', 11.147);
  const scene = await loadScene({ target, shot, region });
  assert.equal(scene.subject.height, 234);
  const view = { ...settings, yaw: scene.azimuth, pitch: 0.2, eye: 60 };
  const isolated = rasterize({ azimuth: scene.azimuth, buildings: [scene.subject], terrain: emptyTerrain }, view, w, h);
  const full = rasterize(scene, view, w, h);
  const model = bounds(isolated);
  const visible = bounds(isolated, i => full.depth[i] === isolated.depth[i]);
  // The actual roof and base occupy multiple depths. Report the model and
  // foreground occlusion separately from the planar calibration assertion.
  t.diagnostic(`CCTV 234 m: planar ${expected.toFixed(2)} px, model ${model.height} px, visible ${visible.height} px`);
});
