#!/usr/bin/env python3
"""Build the OSM geometry absent from the installed building tiles.

    uv run scripts/build-structure-supplement.py beijing /tmp/beijing-latest.osm.pbf

Each gzip tile has parallel rows (the buildings protocol) and metadata
([kind, bottom in metres, OSM ID]). Positive IDs are ways, negative IDs
are relations. The input building tiles are read-only.
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["osmium>=4", "shapely>=2.1"]
# ///
import argparse
from collections import Counter, defaultdict
import gzip
import json
import math
from pathlib import Path
import runpy
import subprocess
import tempfile

import osmium
import shapely


BUILDINGS = runpy.run_path(str(Path(__file__).with_name('build-buildings.py')))
ROOT = BUILDINGS['ROOT']
FACTORY = BUILDINGS['GEOM']
SOURCES = BUILDINGS['SOURCES']
STEP = BUILDINGS['STEP']
number = BUILDINGS['number']
INACTIVE = {'no', 'demolished', 'construction', 'ruins', 'underground', 'proposed', 'razed'}
TOWERS = {'tower', 'water_tower', 'storage_tank', 'silo', 'gasometer', 'chimney',
          'lighthouse', 'cooling_tower', 'observatory'}
# The north rampart and its three towers have dedicated geometry in
# palace-models.js. The tower's mapped parts exceed the old CNBH height.
NORTH_RAMPART = {156148328, 156148390, 638252480}
NORTH_TOWERS = {(116390582, 39920924), (116386373, 39920749), (116394813, 39921060)}


def installed(folder, landmarks):
    """Use the quantised, rendered footprints, including any filled courtyards."""
    centres, shapes, heights = set(), [], []
    modelled = {item['name'] for item in landmarks}
    for key, *_ in json.loads((folder / 'index.json').read_text()):
        rows = json.loads(gzip.decompress((folder / (key + '.bin')).read_bytes()))
        for x, y, height, _, name, radius, *ring in rows:
            centres.add((x, y))
            shape = shapely.Polygon([((x + a) / 1e6, (y + b) / 1e6)
                                     for a, b in zip(ring[::2], ring[1::2])])
            shapes.append(shape if shape.is_valid else shapely.make_valid(shape))
            heights.append(math.inf if name in modelled or (x, y) in NORTH_TOWERS else height)
    return centres, shapely.STRtree(shapes), heights


def kind_of(tags):
    building = tags.get('building') or tags.get('building:part')
    if building in INACTIVE or tags.get('location') in ('underground', 'underwater'):
        return
    if building in ('roof', 'canopy'):
        return 'roof'
    if building == 'wall':
        return 'wall'
    if tags.get('building') or tags.get('historic') == 'city_gate':
        return 'building'
    if tags.get('building:part'):
        return 'part'
    if tags.get('man_made') in TOWERS:
        return 'tower'


def elevation(key, tags, kind, name, polygon, limit):
    """Top and bottom both refer to ground. In particular a roof is a thin slab."""
    tags['building'] = tags.get('building', tags.get('building:part', 'yes'))
    top, source = BUILDINGS['height_for'](key, tags, name, polygon, None, limit)
    bottom = number(tags.get('min_height')) or number(tags.get('building:min_level')) * 3.1
    bottom = max(0, bottom)
    if source == 'estimate':
        if kind == 'wall':
            top = 4 if tags.get('barrier') == 'city_wall' or tags['building'] == 'wall' else 2
        elif kind == 'roof':
            top = bottom + 0.4 if bottom else 4.5
        elif kind == 'tower':
            top = 12 if tags['man_made'] in ('tower', 'water_tower', 'chimney') else 7
        elif bottom:
            top = bottom + 3.1
    if kind == 'roof' and not bottom:
        bottom = max(0.1, top - 0.4)
    return round(top, 2), round(bottom, 2), SOURCES.index(source)


def polygons(shape):
    """The row protocol has one exterior. Never turn a hole into an obstruction."""
    if shape.is_empty:
        return
    if shape.geom_type == 'Polygon':
        if shape.interiors:
            yield from shapely.constrained_delaunay_triangles(shape).geoms
        else:
            yield shape
    elif shape.geom_type in ('MultiPolygon', 'GeometryCollection'):
        for part in shape.geoms:
            yield from polygons(part)


def exposed(shape, tree, heights, top, kind, source):
    # A higher, explicitly tagged tower or penthouse can legitimately be
    # wholly inside an older building outline. An estimated part cannot
    # justify extending the existing surface upwards.
    measured_part = kind == 'part' and source != SOURCES.index('estimate')
    covered = []
    for i in tree.query(shape, predicate='intersects'):
        base = tree.geometries[i]
        if heights[i] == math.inf and kind == 'part' and base.covers(shape.representative_point()):
            return shapely.Polygon()
        if not measured_part or heights[i] >= top - 0.3:
            covered.append(base)
    if not covered:
        return shape
    # Match the base generator's 0.6 m simplification to avoid hairline
    # fragments on otherwise identical outer ways and relations.
    mask = shapely.union_all(covered).buffer(0.000005, join_style='mitre')
    return shape.difference(mask)


def wall_sections(line, width, scale):
    # Keep thin linear barriers hollow even for a closed perimeter. Short
    # sections follow the DEM on long walls such as the Great Wall.
    metric = shapely.transform(line, lambda p: p * scale)
    points = list(metric.simplify(0.12).segmentize(60).coords)
    start, length = 0, 0
    for i in range(1, len(points)):
        length += math.dist(points[i - 1], points[i])
        if length >= 60 or i == len(points) - 1:
            section = shapely.LineString(points[start:i + 1])
            band = section.buffer(width / 2, cap_style='square', join_style='mitre', mitre_limit=2)
            yield shapely.transform(band, lambda p: p / scale)
            start, length = i, 0


def structures(src, window, scale, centres):
    objects = (osmium.FileProcessor(str(src)).with_locations().with_areas()
               .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA | osmium.osm.WAY))
               .with_filter(osmium.filter.KeyFilter('building', 'building:part', 'barrier',
                                                    'historic', 'man_made')))
    lines, wall_areas = [], []
    for obj in objects:
        tags = obj.tags
        if isinstance(obj, osmium.osm.Way):
            if (tags.get('barrier') not in ('wall', 'city_wall') or tags.get('building')
                    or obj.id in NORTH_RAMPART or tags.get('location') == 'underground'):
                continue
            try:
                line = shapely.from_wkb(FACTORY.create_linestring(obj))
            except (RuntimeError, osmium.InvalidLocationError):
                continue
            if window.intersects(line):
                lines.append((obj.id, dict(tags), line))
            continue
        kind = kind_of(tags)
        if not kind:
            continue
        ident = obj.orig_id() if obj.from_way() else -obj.orig_id()
        try:
            geometry = shapely.from_wkb(FACTORY.create_multipolygon(obj))
        except (RuntimeError, osmium.InvalidLocationError):
            continue
        for polygon in geometry.geoms:
            if kind == 'wall':
                wall_areas.append(polygon)
            if ident in NORTH_RAMPART or not window.intersects(polygon):
                continue
            if kind == 'building':
                x, y = polygon.centroid.coords[0]
                if (round(x * 1e6), round(y * 1e6)) in centres:
                    continue
            yield ident, dict(tags), kind, polygon

    # A tagged wall polygon is more precise than a second centreline on
    # its edge. Give it precedence, including the custom north rampart.
    walls = shapely.STRtree(wall_areas)
    for ident, tags, line in lines:
        width = number(tags.get('width'))
        if not 0.2 <= width <= 20:
            width = 2 if tags['barrier'] == 'city_wall' else 0.36
        for section in wall_sections(line, width, scale):
            nearby = walls.query(section, predicate='intersects')
            if len(nearby):
                mask = shapely.union_all(walls.geometries[nearby]).buffer(width / scale[0])
                section = section.difference(mask)
            if not section.is_empty:
                yield ident, tags.copy(), 'wall', section


def encode(polygon, top, source, name, east):
    cx, cy = polygon.centroid.coords[0]
    x, y = round(cx * 1e6), round(cy * 1e6)
    ring = list(polygon.exterior.coords)[:-1]
    if not polygon.exterior.is_ccw:
        ring.reverse()
    offsets, radius = [], 0
    for lng, lat in ring:
        u, v = round(lng * 1e6) - x, round(lat * 1e6) - y
        offsets.extend((u, v))
        radius = max(radius, math.hypot(u * east, v * 0.112))
    return [x, y, top, source, name, math.ceil(radius), *offsets]


def build(city, src):
    registry = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";console.log(JSON.stringify(regions))',
    ], cwd=ROOT))
    region = next(r for r in registry if r['id'] == city)
    base = ROOT / 'public' / region['base'].lstrip('/')
    # Buildings just beyond the selectable map can still form the skyline.
    (south, west), (north, east) = region['terrainBounds'][0]
    window = shapely.box(west, south, east, north)
    shapely.prepare(window)
    scale = [111320 * math.cos(math.radians((south + north) / 2)), 111035]
    x_scale = 0.11132 * math.cos(math.radians(south))
    limit = {'beijing': 528, 'shanghai': 632, 'tianjin': 597}[city]
    centres, tree, heights = installed(base / 'buildings', region['landmarks'])
    cells, accepted, seen = defaultdict(list), defaultdict(set), set()
    for ident, tags, kind, shape in structures(src, window, scale, centres):
        name = tags.get('name:zh') or tags.get('name') or ''
        key = ('way/' if ident > 0 else 'relation/') + str(abs(ident))
        top, bottom, source = elevation(key, tags, kind, name, shape, limit)
        if not 0 <= bottom < top <= limit:
            continue
        if not shape.is_valid:
            shape = shapely.make_valid(shape)
        if not window.contains(shape):
            shape = shape.intersection(window)
        shape = exposed(shape, tree, heights, top, kind, source)
        if shape.is_empty:
            continue
        simple = shapely.set_precision(shape.simplify(0.0000015), 1e-6)
        for polygon in polygons(simple):
            if polygon.area < 1e-11:
                continue
            fingerprint = (polygon.normalize().wkb, top, bottom)
            if fingerprint in seen:
                continue
            seen.add(fingerprint)
            row = encode(polygon, top, source, name, x_scale)
            accepted[kind].add(ident)
            cells[row[0] // STEP, row[1] // STEP].append((row, [kind, bottom, ident]))
    if not cells:
        raise ValueError(f'No supplemental data for {city}')
    with osmium.io.Reader(str(src)) as reader:
        timestamp = reader.header().get('osmosis_replication_timestamp')
    target = base / 'structures'
    with tempfile.TemporaryDirectory(dir=base) as temporary:
        out = Path(temporary) / 'structures'
        out.mkdir()
        index, counts = [], Counter()
        for (i, j), items in sorted(cells.items()):
            rows, metadata = zip(*items)
            counts.update(SOURCES[row[3]] for row in rows)
            key = f'{i}-{j}'
            x, y = (i + 0.5) * STEP, (j + 0.5) * STEP
            radius = max(math.hypot((x - r[0]) * x_scale, (y - r[1]) * 0.112) + r[5] for r in rows)
            index.append([key, x / 1e6, y / 1e6, math.ceil(radius)])
            data = json.dumps(dict(rows=rows, metadata=metadata), ensure_ascii=False, separators=(',', ':'))
            (out / (key + '.bin')).write_bytes(gzip.compress(data.encode(), mtime=0))
        (out / 'index.json').write_text(json.dumps(index, separators=(',', ':')))
        credits = [
            f"{region['name']} 补充地上结构 · WGS84",
            '© OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright',
            f'Geofabrik {timestamp}  https://download.geofabrik.de/asia/china/{city}/',
            '覆盖现有地形范围内的地上结构。以原建筑包为底，去除已覆盖面，保留有标高依据的突出部件。',
            'rows 与 buildings 的编码一致。metadata 按行记录类型、底部离地米数、OSM ID（正数 way，负数 relation）。',
            '高度优先使用标注和楼层。缺省墙高 2 米、城墙 4 米、顶棚 4.5 米，顶棚厚度约 0.4 米。',
            '未标注的独立塔状设施按类型估高 7 或 12 米，其他建筑沿用原建筑包的用途与面积估算。',
            '各类 OSM 对象数（同一对象可拆为多个体块）',
            *(f'{kind}  {len(ids)}' for kind, ids in sorted(accepted.items())),
            '按高度来源统计体块数',
            *(f'{source}  {count}' for source, count in sorted(counts.items())),
        ]
        (out / 'credits.txt').write_text('\n'.join(credits) + '\n')
        backup = Path(temporary) / 'previous'
        if target.exists():
            target.rename(backup)
        try:
            out.rename(target)
        except OSError:
            if backup.exists():
                backup.rename(target)
            raise
    print(city, len(index), 'tiles', sum(counts.values()), 'rows', {k: len(v) for k, v in accepted.items()})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    parser.add_argument('src', type=Path)
    args = parser.parse_args()
    build(args.city, args.src)
