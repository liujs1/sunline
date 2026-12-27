#!/usr/bin/env python3
"""Infer compact, unnamed building masses from the city's CNBH-10m crop.

Run after build-buildings, build-structure-supplement, build-map and build-streets:
    uv run scripts/build-inferred-buildings.py beijing --raster /tmp/tiles-cnbh.npz
    uv run scripts/build-inferred-buildings.py shanghai
    uv run scripts/build-inferred-buildings.py tianjin
    uv run scripts/build-inferred-buildings.py all --deduplicate

Without --raster, build-cnbh.py reads the original cached tiles or downloads them.
Height and geometry are estimates. A single component can represent several roofs.
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy>=1.26", "scipy>=1.11", "rasterio>=1.3", "shapely>=2.1", "pyproj>=3", "pillow>=10"]
# ///
import argparse
from collections import defaultdict
import gzip
import json
import math
from pathlib import Path
import runpy
import tempfile

import numpy as np
from pyproj import Transformer
from rasterio.features import rasterize, shapes
from rasterio.transform import from_origin
from scipy import ndimage
import shapely
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[1]
STEP = 50_000  # same WGS84 microdegree partition as build-buildings.py
INFERRED = 5
WORLD = 2 ** 26  # Web Mercator pixel coordinates at z18
CITIES = {'beijing': '北京', 'shanghai': '上海', 'tianjin': '天津'}


def cell(folder, key):
    with gzip.open(folder / (key + '.bin'), 'rt', encoding='utf-8') as stream:
        return json.load(stream)


def nearby(folder, bounds):
    west, south, east, north = bounds
    for item in json.loads((folder / 'index.json').read_text()):
        key = item if isinstance(item, str) else item[0]
        i, j = map(int, key.split('-'))
        # Include the neighbouring cells to cover features crossing a seam.
        if west * 20 - 2 < i < east * 20 + 1 and south * 20 - 2 < j < north * 20 + 1:
            yield cell(folder, key)


def footprints(root, bounds, project):
    for folder in ('buildings', 'structures'):
        for tile in nearby(root / folder, bounds):
            for row in tile['rows'] if isinstance(tile, dict) else tile:
                lon = [(row[0] + dx) / 1e6 for dx in row[6::2]]
                lat = [(row[1] + dy) / 1e6 for dy in row[7::2]]
                points = list(zip(*project(lon, lat)))
                yield {'type': 'Polygon', 'coordinates': [points + [points[0]]]}


def streets(root, bounds, project):
    seen = set()
    for tile in nearby(root / 'streets', bounds):
        for row in tile:
            if row[0] in seen:
                continue
            seen.add(row[0])
            lon, lat = np.cumsum(np.reshape(row[7:], (-1, 2)), axis=0).T / 1e6
            line = shapely.LineString(np.column_stack(project(lon, lat)))
            yield line.buffer(row[3] / 20 + 1, quad_segs=2)


def land_masks(root, bounds, epsg):
    west, south, east, north = bounds
    tile_y = lambda lat: (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) * 2048
    project = Transformer.from_crs(3857, epsg, always_xy=True)
    scale = 2 * math.pi * 6378137 / WORLD
    seen = set()
    blocked, urban = [], []
    folder = root / 'map'
    for key in json.loads((folder / 'index.json').read_text()):
        if not key.startswith('city-'):
            continue
        _, x, y = key.split('-')
        if not ((west + 180) / 360 * 4096 - 1 < int(x) <= (east + 180) / 360 * 4096
                and tile_y(north) - 1 < int(y) <= tile_y(south)):
            continue
        for feature, kind, _, *rings in cell(folder, key):
            if kind not in ('block', 'park', 'wood', 'water', 'river') or feature in seen:
                continue
            seen.add(feature)
            coordinates = []
            for ring in rings:
                px, py = np.cumsum(np.reshape(ring, (-1, 2)), axis=0).T
                lon, lat = project.transform((px - WORLD / 2) * scale, (WORLD / 2 - py) * scale)
                coordinates.append(list(zip(lon, lat)))
            if kind == 'river':
                blocked.append(shapely.LineString(coordinates[0]).buffer(6, quad_segs=2))
            else:
                target = urban if kind == 'block' else blocked
                target.append({'type': 'Polygon', 'coordinates': coordinates})
    return blocked, urban


def masks(root, heights, transform, epsg):
    project = Transformer.from_crs(4326, epsg, always_xy=True)
    west, north = transform * (0, 0)
    east, south = transform * heights.shape[::-1]
    bounds = project.transform_bounds(west, south, east, north, direction='INVERSE')
    forbidden, blocks = land_masks(root, bounds, epsg)
    urban = rasterize(blocks, out_shape=heights.shape, transform=transform, dtype='uint8')
    blocked = np.zeros(heights.shape, dtype='uint8')
    # Exclude the whole 10 m cell even if only one edge touches a mapped feature.
    for geometries in (forbidden, footprints(root, bounds, project.transform), streets(root, bounds, project.transform)):
        rasterize(geometries, out=blocked, transform=transform, all_touched=True)
    return blocked.astype(bool), urban.astype(bool)


def masses(heights, blocked, urban):
    # CNBH includes smooth neighbourhood-scale estimates. Look for elevated
    # cores relative to other valid returns in a 170 m neighbourhood.
    valid = np.isfinite(heights) & (heights > 0) & (heights <= 100)
    data = np.where(valid, heights, 0).astype(np.float32)
    support = ndimage.uniform_filter(valid.astype(np.float32), size=17)
    mean = ndimage.uniform_filter(data, size=17) / np.maximum(support, 0.05)
    eligible = valid & ~blocked & (data >= np.where(urban, 11, 17))
    prominent = (data >= mean + np.maximum(1.3, mean * 0.08)) & (support > 0.15)
    # A two-by-two core rejects isolated pixels and narrow roadside strips.
    core = ndimage.binary_opening(eligible & prominent, structure=np.ones((2, 2), dtype=bool))
    peaks = data == ndimage.maximum_filter(data, size=5)
    labels, count = ndimage.label(core)
    sizes = np.bincount(labels.ravel())
    keep = (sizes >= 6) & (sizes <= 95)
    keep[0] = False
    peak_ids = np.unique(labels[peaks & core])
    confirmed = np.zeros(count + 1, dtype=bool)
    confirmed[peak_ids] = True
    return np.where((keep & confirmed)[labels], labels, 0).astype('int32')


def polygons(labels, heights, transform):
    # Keep only compact components. Do not divide entire blocks into
    # synthetic lots, fill courtyards, or extend into excluded pixels.
    indices = labels > 0
    ids = np.unique(labels[indices])
    medians = dict(zip(ids, ndimage.median(heights, labels=labels, index=ids)))
    for geometry, index in shapes(labels, mask=indices, transform=transform):
        polygon = shape(geometry)
        if not polygon.is_valid or polygon.interiors:
            continue
        rect = polygon.minimum_rotated_rectangle
        if polygon.area < rect.area * 0.48:
            continue
        edges = np.diff(np.asarray(rect.exterior.coords), axis=0)
        lengths = np.linalg.norm(edges, axis=1)
        if max(lengths) > 150 or max(lengths) > 5 * min(lengths):
            continue
        # Inset before simplifying so quantisation cannot cross a mask edge.
        polygon = polygon.buffer(-1.5, join_style='mitre').simplify(1)
        if polygon.geom_type == 'Polygon' and polygon.area >= 400:
            yield shapely.orient_polygons(polygon), round(float(medians[index]), 1)


def encode(polygon, height, inverse):
    center = polygon.centroid
    if not polygon.contains(center):
        center = polygon.representative_point()
    lon, lat = inverse(center.x, center.y)
    x, y = round(lon * 1e6), round(lat * 1e6)
    offsets = []
    radius = 0
    for u, v in list(polygon.exterior.coords)[:-1]:
        lon, lat = inverse(u, v)
        dx, dy = round(lon * 1e6) - x, round(lat * 1e6) - y
        offsets.extend([dx, dy])
        radius = max(radius, math.hypot(dx * .096, dy * .112))
    return [x, y, height, INFERRED, '', math.ceil(radius), *offsets]


def exclude_cmab(root, rows):
    """Prefer a measured outline to any overlapping inferred mass, including at tile edges."""
    if not rows:
        return rows

    def polygon(row):
        return shapely.Polygon(np.reshape(row[6:], (-1, 2)) + row[:2])

    folder = root / 'cmab'
    candidates = shapely.STRtree([polygon(row) for row in rows])
    keep = np.ones(len(rows), dtype=bool)
    for key, lon, lat, radius in json.loads((folder / 'index.json').read_text()):
        # The CMAB tile grid differs from the OSM grid. Query its bounding
        # circle conservatively in microdegrees before decoding a tile.
        x, y = lon * 1e6, lat * 1e6
        margin = radius / .08
        if not candidates.query(shapely.box(x - margin, y - margin, x + margin, y + margin)).size:
            continue
        source = [polygon(row) for row in cell(folder, key)]
        _, hits = candidates.query(source, predicate='intersects')
        keep[hits] = False
    print(root, 'CMAB overlaps removed:', int((~keep).sum()))
    return [row for row, retain in zip(rows, keep) if retain]


def publish(city, root, rows):
    grouped = defaultdict(list)
    for row in rows:
        grouped[row[0] // STEP, row[1] // STEP].append(row)
    with tempfile.TemporaryDirectory(dir=ROOT) as work:
        output = Path(work) / 'inferred-buildings'
        output.mkdir()
        index = []
        for (i, j), items in sorted(grouped.items()):
            key = f'{i}-{j}'
            x, y = (i + .5) * STEP, (j + .5) * STEP
            radius = max(math.hypot((x - r[0]) * .096, (y - r[1]) * .112) + r[5] for r in items)
            index.append([key, x / 1e6, y / 1e6, math.ceil(radius)])
            data = json.dumps(items, separators=(',', ':')).encode()
            (output / (key + '.bin')).write_bytes(gzip.compress(data, compresslevel=8, mtime=0))
        (output / 'index.json').write_text(json.dumps(index, separators=(',', ':')))
        (output / 'credits.txt').write_text(
            f'{CITIES[city]}城区 · {len(rows)} 个推断建筑体块。轮廓和离地高度均为估算，连片楼宇可能合并。\n'
            'Wanben Wu (2023), CNBH-10 m, 2020. https://doi.org/10.5281/zenodo.7923866\n'
            'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/ · 提取局部高值区并按连通域取楼高中位数。\n'
            '建筑、道路及绿地水系掩膜 © OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright\n',
            encoding='utf-8')
        dest = root / output.name
        backup = Path(work) / 'old'
        if dest.exists():
            dest.rename(backup)
        try:
            output.rename(dest)
        except OSError:
            if backup.exists():
                backup.rename(dest)
            raise
    print(city, len(rows), 'masses in', len(index), 'tiles')


def infer(root, city, raster):
    with np.load(raster) as data:
        heights = data['height']
        west, north, step = (float(data[k]) for k in ('west', 'north', 'step'))
        epsg = int(data.get('epsg', 32650))
    if step != 10 or epsg != (32651 if city == 'shanghai' else 32650):
        raise ValueError('Unexpected CNBH grid or projection')
    transform = from_origin(west, north, step, step)
    blocked, urban = masks(root, heights, transform, epsg)
    labels = masses(heights, blocked, urban)
    inverse = Transformer.from_crs(epsg, 4326, always_xy=True).transform
    return [encode(p, h, inverse) for p, h in polygons(labels, heights, transform)]


def build(city, raster, deduplicate):
    root = ROOT / 'public'
    if city != 'beijing':
        root = root / 'regions' / city
    if deduplicate:
        folder = root / 'inferred-buildings'
        index = json.loads((folder / 'index.json').read_text())
        rows = [row for key, *_ in index for row in cell(folder, key)]
    else:
        with tempfile.TemporaryDirectory() as work:
            if raster is None:
                raster = Path(work) / 'height.npz'
                runpy.run_path(str(ROOT / 'scripts/build-cnbh.py'))['build'](raster, city)
            rows = infer(root, city, raster)
        if not rows:
            raise ValueError('No supported building cores in this crop')
    if deduplicate or (root / 'cmab/index.json').exists():
        rows = exclude_cmab(root, rows)
    publish(city, root, rows)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=[*CITIES, 'all'])
    parser.add_argument('--raster', type=Path, help='existing city crop from build-cnbh.py')
    parser.add_argument('--deduplicate', action='store_true', help='filter existing estimates against CMAB')
    args = parser.parse_args()
    if args.raster and (args.city == 'all' or args.deduplicate):
        parser.error('--raster requires a single city and a full build')
    for city in CITIES if args.city == 'all' else [args.city]:
        build(city, args.raster, args.deduplicate)
