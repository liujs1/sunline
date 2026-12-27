#!/usr/bin/env python3
"""Build new rooftop candidates from the installed structures/ and cmab/ tiles.

    uv run scripts/build-roof-supplement.py beijing

Output is a gzip JSON array. Each row is [x, y, radius, height, source,
dx=0, dy=0, name='']. Centres are microdegrees, offsets are 1e-7 degrees.
Height and radius are metres. Keep the original tile centre for selecting
the correct building even when the shooting point is off-centre.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["shapely>=2.1"]
# ///
import argparse
from collections import Counter
import gzip
import json
from pathlib import Path
import subprocess
import tempfile

import shapely


ROOT = Path(__file__).resolve().parents[1]


def tiles(folder):
    for key, *_ in json.loads((folder / 'index.json').read_text()):
        yield json.loads(gzip.decompress((folder / (key + '.bin')).read_bytes()))


def footprint(row):
    x, y = row[:2]
    return shapely.Polygon([(x + dx, y + dy) for dx, dy in zip(row[6::2], row[7::2])])


def roof(row, shape, bounds):
    x, y, height, source, name, radius = row[:6]
    dx = dy = 0
    if not shapely.contains_xy(shape, x, y):
        shape = shape.intersection(bounds)
        if shape.is_empty or not shape.area:
            return
        spot = shapely.maximum_inscribed_circle(shape, tolerance=1).coords[0]
        dx, dy = round((spot[0] - x) * 10), round((spot[1] - y) * 10)
        if not shapely.contains_xy(shape, x + dx / 10, y + dy / 10):
            return
    item = [x, y, radius, round(height, 1), source]
    if dx or dy or name:
        item.extend([dx, dy])
    if name:
        item.append(name)
    return item


def structures(base, bounds):
    # A freestanding building or a ground-connected building part can have
    # a roof. Skip spans, thin canopy slabs, tanks, chimneys and walls.
    old = shapely.STRtree([footprint(row) for tile in tiles(base / 'buildings') for row in tile])
    largest = {}
    for tile in tiles(base / 'structures'):
        for row, (kind, bottom, osm_id) in zip(tile['rows'], tile['metadata']):
            if kind not in ('building', 'part') or bottom > 0 or not shapely.contains_xy(bounds, *row[:2]):
                continue
            shape = footprint(row)
            item = roof(row, shape, bounds)
            if not item:
                continue
            dx, dy = item[5:7] or [0, 0]
            point = shapely.Point(row[0] + dx / 10, row[1] + dy / 10)
            if len(old.query(point, predicate='within')):
                continue
            # A relation can have many pieces after clipping or preserving its holes.
            if osm_id not in largest or largest[osm_id][0] < shape.area:
                largest[osm_id] = shape.area, item
    return [item for area, item in largest.values()]


def cmab(base, bounds):
    # build-cmab.py cuts courtyards along vertical chords. Join those seams
    # before picking one rooftop, including cuts across neighbouring tiles.
    # Match the unrounded source height as well as the full seam coordinates.
    seams, parents, areas, candidates = {}, [], [], []

    def root(index):
        while index != parents[index]:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    for tile in tiles(base / 'cmab'):
        for row in tile:
            x, y, height = row[:3]
            if not shapely.contains_xy(bounds, x, y):
                continue
            shape = footprint(row)
            item = roof(row, shape, bounds)
            if not item:
                continue
            index = len(candidates)
            candidates.append(item)
            parents.append(index)
            areas.append(shape.area)
            ring = row[6:]
            for i in range(0, len(ring), 2):
                if ring[i] != ring[i - 2]:
                    continue
                a, b = ring[i - 1], ring[i + 1]
                key = height, x + ring[i], y + min(a, b), y + max(a, b)
                match = seams.pop(key, None)
                if match is None:
                    seams[key] = index
                    continue
                first, second = root(index), root(match)
                if areas[first] < areas[second]:
                    first, second = second, first
                parents[second] = first
    return [row for i, row in enumerate(candidates) if parents[i] == i]


def build(city):
    registry = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";console.log(JSON.stringify(regions))',
    ], cwd=ROOT))
    region = next(r for r in registry if r['id'] == city)
    base = ROOT / 'public' / region['base'].lstrip('/')
    (south, west), (north, east) = region['bounds']
    bounds = shapely.box(west * 1e6, south * 1e6, east * 1e6, north * 1e6)
    shapely.prepare(bounds)
    old = json.loads(gzip.decompress((base / 'candidates.bin').read_bytes()))['roof']
    keys = {tuple(row[:3]) for row in old}
    points = set()
    for row in old:
        dx, dy = row[6:8] or [0, 0]
        points.add((row[0] * 10 + dx, row[1] * 10 + dy))
    result = []
    for row in structures(base, bounds) + cmab(base, bounds):
        key = tuple(row[:3])
        dx, dy = row[5:7] or [0, 0]
        point = row[0] * 10 + dx, row[1] * 10 + dy
        if key not in keys and point not in points:
            keys.add(key)
            points.add(point)
            result.append(row)
    # Spatial ordering lets gzip share the coordinate prefixes of neighbours.
    result.sort(key=lambda r: (r[0] // 5000, r[1] // 5000, r[0], r[1]))
    payload = json.dumps(result, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
    data = gzip.compress(payload, compresslevel=7, mtime=0)
    with tempfile.NamedTemporaryFile(dir=base, delete=False) as file:
        file.write(data)
        stage = Path(file.name)
    stage.chmod(0o644)
    stage.replace(base / 'roof-supplement.bin')
    print(city, len(result), 'roofs', Counter(row[4] for row in result), len(data), 'bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    build(parser.parse_args().city)
