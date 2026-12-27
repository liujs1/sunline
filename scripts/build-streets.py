#!/usr/bin/env python3
"""Generate WGS84 road and bridge cells from an OSM city extract.

    uv run scripts/build-streets.py beijing /tmp/beijing-latest.osm.pbf

© OpenStreetMap contributors. ODbL 1.0. https://www.openstreetmap.org/copyright
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["osmium>=4", "shapely>=2.1"]
# ///
import argparse
from collections import Counter, defaultdict
import gzip
import json
from pathlib import Path
import re
import subprocess
import tempfile

import osmium
import shapely


ROOT = Path(__file__).resolve().parents[1]
FACTORY = osmium.geom.WKBFactory()
STEP = 50_000  # microdegrees, also used in src/streets.js
KINDS = ['express', 'primary', 'secondary', 'tertiary', 'local', 'service', 'link', 'walk', 'rail', 'footbridge']
SOURCES = ['ground', 'height', 'layer', 'estimate']
ROAD_TYPES = {
    'motorway': 'express', 'trunk': 'express', 'primary': 'primary', 'secondary': 'secondary',
    'tertiary': 'tertiary', 'residential': 'local', 'living_street': 'local', 'unclassified': 'local',
    'service': 'service', 'pedestrian': 'walk', 'footway': 'walk', 'path': 'walk',
    'cycleway': 'walk', 'steps': 'walk', 'track': 'service',
}
RAIL_TYPES = {'rail', 'light_rail', 'subway', 'tram', 'monorail'}
DEFAULT_WIDTH = {
    'express': 12, 'primary': 11, 'secondary': 9, 'tertiary': 7, 'local': 5.5,
    'service': 4, 'link': 5, 'walk': 2.8, 'rail': 3.6,
}


def metres(value):
    match = re.fullmatch(r'([0-9]+(?:\.\d+)?)\s*m?', (value or '').strip())
    return float(match[1]) if match else 0


def width(tags, kind):
    marked = metres(tags.get('width'))
    if .5 <= marked <= 60:
        return marked
    lanes = tags.get('lanes', '')
    if lanes.isdigit() and 1 <= int(lanes) <= 12 and kind not in ('walk', 'rail'):
        return int(lanes) * (3.5 if kind in ('express', 'link') else 3.2) + .8
    return DEFAULT_WIDTH[kind]


def deck(tags, kind, layer, elevated):
    if not elevated:
        return 0, 'ground'
    # A vehicle maxheight is an access restriction, not a deck elevation.
    marked = metres(tags.get('bridge:deck:height') or tags.get('height'))
    if 1 <= marked <= 80:
        return marked, 'height'
    # OSM layer is a stacking order. Use a nominal clearance per level,
    # including one level for a bridge with no layer tag.
    first = {'rail': 7, 'walk': 5.5}.get(kind, 6)
    if layer > 0:
        return first + (min(layer, 6) - 1) * 6, 'layer'
    return first, 'estimate'


def road_kind(tags, elevated):
    road = tags.get('highway', '')
    rail = tags.get('railway')
    if rail in RAIL_TYPES:
        if rail == 'subway' and not elevated and tags.get('location') != 'surface':
            return
        return 'rail'
    if road.endswith('_link'):
        return 'link'
    if not elevated:
        if road in ('path', 'steps', 'cycleway', 'track'):
            return
        if road == 'footway' and 'name' not in tags:
            return
        if road == 'service' and tags.get('service') in ('driveway', 'parking_aisle', 'drive-through'):
            return
    return ROAD_TYPES.get(road)


def encode(way, window):
    tags = way.tags
    if tags.get('tunnel') not in (None, 'no') or tags.get('area') == 'yes':
        return
    if tags.get('location') in ('underground', 'underwater') or tags.get('indoor') == 'yes':
        return
    try:
        layer = int(tags.get('layer', '0'))
    except ValueError:
        layer = 0
    if layer < 0:
        return
    elevated = tags.get('bridge') not in (None, 'no') or layer > 0
    kind = road_kind(tags, elevated)
    if not kind or len(way.nodes) < 2:
        return
    try:
        line = shapely.from_wkb(FACTORY.create_linestring(way))
    except (RuntimeError, osmium.InvalidLocationError):
        return
    if line.is_empty or not window.intersects(line):
        return
    name = tags.get('bridge:name:zh') or tags.get('bridge:name') or tags.get('name:zh') or tags.get('name', '')
    name = name.split(';')[0].strip()
    height, source = deck(tags, kind, layer, elevated)
    footbridge = (kind == 'walk' and elevated and tags.get('highway') in ('path', 'footway', 'pedestrian')
                  and (tags.get('bridge') not in (None, 'no') or '天桥' in name))
    row = [way.id, KINDS.index('footbridge' if footbridge else kind), name, round(width(tags, kind) * 10),
           round(height * 10), layer, SOURCES.index(source)]
    # Quantise to about 0.2 m for elevated roads and 0.5 m for ground streets.
    step = 2 if elevated else 5
    line = line.simplify(.000006 if elevated else .000017, preserve_topology=False)
    prev = None
    for lng, lat in line.coords:
        x = round(lng * 1e6 / step) * step
        y = round(lat * 1e6 / step) * step
        if prev == (x, y):
            continue
        row.extend((x - prev[0], y - prev[1]) if prev else (x, y))
        prev = (x, y)
    if len(row) < 11:
        return
    return row, line


def build(city, src):
    registry = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";console.log(JSON.stringify(regions))',
    ], cwd=ROOT))
    region = next(r for r in registry if r['id'] == city)
    (south, west), (north, east) = region['bounds']
    window = shapely.box(west, south, east, north)
    shapely.prepare(window)
    out = ROOT / 'public' / region['base'].lstrip('/') / 'streets'
    cells = defaultdict(list)
    counts = Counter()
    kinds = Counter()
    ways = (osmium.FileProcessor(str(src)).with_locations()
            .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
            .with_filter(osmium.filter.KeyFilter('highway', 'railway')))
    for way in ways:
        result = encode(way, window)
        if not result:
            continue
        row, line = result
        counts[SOURCES[row[6]]] += 1
        kinds[KINDS[row[1]]] += 1
        x0, y0, x1, y1 = line.bounds
        left, bottom = int(max(west, x0) * 1e6) // STEP, int(max(south, y0) * 1e6) // STEP
        right, top = int(min(east, x1) * 1e6) // STEP, int(min(north, y1) * 1e6) // STEP
        for i in range(left, right + 1):
            for j in range(bottom, top + 1):
                if (right - left + 1) * (top - bottom + 1) > 4:
                    cell = shapely.box(i * .05, j * .05, (i + 1) * .05, (j + 1) * .05)
                    if not line.intersects(cell):
                        continue
                cells[f'{i}-{j}'].append(row)
    if not cells:
        raise ValueError(f'No roads in {city} bounds')
    credits = [
        f"{region['name']}道路、桥梁及轨道中心线 · WGS84",
        '© OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright',
        f'https://download.geofabrik.de/asia/china/{city}/',
        '道路宽度优先采用 OSM width，缺失时由车道数或道路等级估计。中心线经简化。',
        f"ground  {counts['ground']} 段按地面计。",
        f"height  {counts['height']} 段采用 OSM 标注的高度近似桥面高。",
        f"layer  {counts['layer']} 段按 OSM 相对层序估计。",
        f"estimate  {counts['estimate']} 段缺少层序，按一层估计。",
        '高度为桥面相对当地地面的估算值。首层人行桥 5.5 米、轨道 7 米、其他 6 米，'
        '每增加一层加 6 米，最多按六层计。桥梁实际标高、坡度和净空需另行核对。',
    ]
    size = 0
    with tempfile.TemporaryDirectory(dir=ROOT, prefix='.street-') as work:
        stage = Path(work) / 'streets'
        stage.mkdir()
        for key, rows in sorted(cells.items()):
            raw = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
            payload = gzip.compress(raw, compresslevel=7, mtime=0)
            (stage / f'{key}.bin').write_bytes(payload)
            size += len(payload)
        (stage / 'index.json').write_text(json.dumps(sorted(cells), separators=(',', ':')))
        (stage / 'credits.txt').write_text('\n'.join(credits) + '\n', encoding='utf-8')
        previous = Path(work) / 'previous'
        if out.exists():
            out.rename(previous)
        try:
            stage.rename(out)
        except OSError:
            if previous.exists():
                previous.rename(out)
            raise
    print(city, len(cells), 'cells', size, 'bytes', dict(counts), dict(kinds))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    parser.add_argument('src', type=Path)
    args = parser.parse_args()
    build(args.city, args.src)
