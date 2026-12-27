import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { measure } from '../src/geo.js';
import { referencePhotos } from '../src/reference-photos.js';
import { regions } from '../src/regions.js';
import { estimateCamera } from '../src/photo-geometry.js';

const target = { lat: 39.911501, lng: 116.460236 };
const sample = { target, heading: 90, focal: 50, height: 240, portion: 50, aspect: 1.5 };

test('a level full-frame 50 mm image of a 240 m building filling half the height gives 1 km', () => {
  const camera = estimateCamera(sample);
  const shot = measure(camera, target);
  assert.ok(Math.abs(shot.distance - 1) < 1e-7);
  assert.ok(Math.abs(shot.bearing - 90) < 1e-7);
  const portrait = estimateCamera({ ...sample, aspect: 2 / 3 });
  assert.ok(Math.abs(measure(portrait, target).distance - 2 / 3) < 1e-7);
});

test('off-centre marks correct distance and bearing across north, even past 30 km', () => {
  const camera = estimateCamera({ ...sample, focal: 200, portion: 5, heading: 359, center: 0.75 });
  const shot = measure(camera, target);
  assert.ok(Math.abs(shot.distance - 40 * Math.hypot(1, 9 / 200)) < 1e-6);
  assert.ok(Math.abs(shot.bearing - ((Math.atan(9 / 200) * 180) / Math.PI - 1)) < 1e-6);
});

test('invalid or missing EXIF and screen measurements do not generate a position', () => {
  for (const change of [
    { aspect: 0 },
    { heading: NaN },
    { heading: 361 },
    { height: 0 },
    { focal: null },
    { portion: 0 },
    { portion: 101 },
    { center: -1 },
  ]) {
    assert.equal(estimateCamera({ ...sample, ...change }), null);
  }
});

test('reference images have distinct camera locations, matching licence notices and real local files', async () => {
  const credits = await readFile(new URL('../public/photos/credits.txt', import.meta.url), 'utf8');
  for (const photo of referencePhotos) {
    const file = await readFile(new URL('../public' + photo.src, import.meta.url));
    assert.equal(file.readUInt16BE(), 0xffd8);
    assert.ok(
      credits.includes(photo.url) && credits.includes(photo.author) && credits.includes(photo.license),
    );
    assert.ok(measure(photo.camera, photo.target).distance > 0.01);
    const {
      bounds: [[south, west], [north, east]],
    } = regions.find((region) => region.id === photo.regionId);
    for (const { lat, lng } of [photo.camera, photo.target]) {
      assert.ok(lat > south && lat < north && lng > west && lng < east);
    }
  }
});
