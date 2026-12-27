import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { position } from '../src/astronomy.js';
import { loadSky, skyObjects } from '../src/night.js';
import { projectDirection } from '../src/optics.js';

// The M31 example, including the rounded angles displayed by the viewfinder.
const at = new Date('2026-10-16T15:20:00Z');
const camera = { lat: 39.8811302464, lng: 116.471196309 };
const width = 1800, height = 1200;

// Load the real HYG catalogue. Only the sky and lunar texture pixels are stubbed.
const fetchOriginal = globalThis.fetch;
before(async () => {
  globalThis.fetch = async url => new Response(await readFile(new URL('../public' + url, import.meta.url)));
  globalThis.Image = class { async decode() {} };
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
  const layer = {
    drawImage() {}, putImageData() {},
    getImageData: () => pixels(2, 1),
    createImageData: pixels,
  };
  globalThis.document = { createElement: () => ({ getContext: () => layer }) };
  await loadSky();
});
after(() => {
  globalThis.fetch = fetchOriginal;
  delete globalThis.Image;
  delete globalThis.document;
});

function render(focal, crop = 1, outline = true) {
  const settings = { camera, focal, crop, yaw: 344.5, pitch: 88.4, body: 'm31', outline };
  const target = projectDirection(position('m31', at, camera), settings, width, height);
  const stars = [], outlines = [], labels = [], profiles = [];
  const ctx = {
    canvas: { width, height },
    save() {}, restore() {}, drawImage() {}, fillRect() {}, beginPath() {}, fill() {}, stroke() {},
    translate() {}, rotate() {}, setLineDash() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    arc: (x, y) => stars.push([x, y]),
    ellipse: (x, y, a, b) => outlines.push([a, b]),
    scale: (a, b) => profiles.push([a, b]),
    fillText: text => labels.push(text),
  };
  const footprint = skyObjects(ctx, { at }, settings, null, target, 1, 1);
  return { stars, outlines, labels, profiles, footprint };
}

test('M31 guide and light profile share the same projected angular diameters at every lens scale', () => {
  for (const [focal, crop] of [[12, 1], [200, 1], [600, 1], [400, 1.5], [600, 1.5]]) {
    const { outlines, profiles, footprint } = render(focal, crop);
    assert.deepEqual(outlines, profiles, focal + ' mm × ' + crop);
    const [a, b] = outlines[0];
    const f = width * focal / (36 / crop);
    assert.ok(Math.abs(a - f * Math.tan(190 / 120 * Math.PI / 180)) < 0.001);
    assert.ok(Math.abs(b - f * Math.tan(60 / 120 * Math.PI / 180)) < 0.001);
    assert.equal(footprint.widthRatio, 2 * a / width);
  }
});

test('the M31 crop warning accounts for the tilt of the projected galaxy', () => {
  // A diagonal major axis can be longer than the width and still fit the sensor.
  const { footprint } = render(660);
  assert.ok(footprint.widthRatio > 1);
  assert.equal(footprint.clipped, false);
  assert.equal(render(600, 1.5).footprint.clipped, true);
  assert.deepEqual(render(400, 1.5).footprint, render(600).footprint);
});

test('hiding the M31 annotation keeps the galaxy and field stars in the photograph', () => {
  const marked = render(200);
  const clean = render(200, 1, false);
  assert.deepEqual(marked.labels, ['M31']);
  assert.deepEqual(clean.labels, []);
  assert.deepEqual(clean.outlines, []);
  assert.deepEqual(clean.profiles, marked.profiles);
  assert.deepEqual(clean.stars, marked.stars);
  assert.deepEqual(clean.footprint, marked.footprint);
});

test('the M31 field follows the apparent positions of two HYG stars from wide to telephoto', () => {
  // Astropy AltAz, pressure=0, ICRS coordinates in degrees from the catalogue.
  // ν And (12.453512, 41.078909) and the star at (9.360012, 40.332376).
  const reference = [[1545.741, 318.564], [257.673, 275.998]];
  for (const focal of [12, 200, 600]) {
    const { stars } = render(focal);
    for (const [x, y] of reference) {
      const sx = 900 + (x - 900) * focal / 600;
      const sy = 600 + (y - 600) * focal / 600;
      assert.ok(stars.some(([u, v]) => Math.hypot(u - sx, v - sy) < 0.15), focal + ' mm at ' + [sx, sy]);
    }
  }
});
