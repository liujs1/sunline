import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { footprint } from '../src/buildings.js';
import { regions } from '../src/regions.js';

for (const region of regions) {
  test(region.id + ' inferred geometry is local, compact, and explicitly estimated', async () => {
    const root = new URL('../public' + region.base + '/inferred-buildings/', import.meta.url);
    const index = JSON.parse(await readFile(new URL('index.json', root)));
    assert.ok(index.length);
    const centers = new Set();
    for (const [key, lon, lat, reach] of index) {
      const rows = JSON.parse(gunzipSync(await readFile(new URL(key + '.bin', root))));
      assert.ok(rows.length);
      for (const row of rows) {
        const [x, y, height, source, name, radius] = row;
        assert.equal(source, 5);
        assert.equal(name, '');
        assert.ok(height > 0 && height < 100);
        assert.ok(!centers.has(x + ',' + y));
        centers.add(x + ',' + y);
        const scale = Math.cos(lat * Math.PI / 180) * 111320;
        assert.ok(Math.hypot((x / 1e6 - lon) * scale, (y / 1e6 - lat) * 111100) + radius <= reach);
        const ring = footprint({ row });
        assert.ok(ring.length >= 3);
        let area = 0;
        for (let i = 0; i < ring.length; i++) {
          const [u, v] = ring[i];
          const [a, b] = ring[(i + 1) % ring.length];
          const dx = (u - x / 1e6) * scale, dy = (v - y / 1e6) * 111100;
          assert.ok(Math.hypot(dx, dy) <= radius);
          area += dx * (b - y / 1e6) * 111100 - dy * (a - x / 1e6) * scale;
        }
        assert.ok(area > 0 && area / 2 <= 10000);
      }
    }
  });
}
