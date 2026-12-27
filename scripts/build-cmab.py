#!/usr/bin/env python3
"""Add CMAB footprints outside the installed building and structure masks.

    uv run scripts/build-cmab.py beijing /tmp/gm-cmab/beijing --manifest /tmp/gm-cmab-beijing.json

With --allow-partial, build from complete shapefile sets as they arrive.
Re-running with the complete manifest replaces only the generated cmab/ directory.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy>=1.26", "pyproj>=3", "pyshp>=3", "scipy==1.16.3", "shapely>=2.1"]
# ///
import argparse
from collections import Counter
import gzip
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile

import numpy as np
from pyproj import Transformer
from scipy.spatial import cKDTree
import shapefile
import shapely


ROOT = Path(__file__).resolve().parents[1]
STEP = 25_000  # WGS84 microdegrees
SOURCE = 6


def sources(folder, manifest, partial):
    if manifest:
        files = {Path(row['path']).name: row['size'] for row in json.loads(manifest.read_text())}
        names = [name for name in files if name.endswith('.shp')]
    else:
        files = {}
        names = [p.name for p in folder.glob('*.shp')]
    ready = []
    for name in names:
        path = folder / name
        bundle = [path.with_suffix(ext) for ext in ['.shp', '.shx', '.dbf', '.prj', '.cpg']]
        if all(p.is_file() and p.stat().st_size == files.get(p.name, p.stat().st_size) for p in bundle):
            ready.append(path)
        elif not partial:
            raise ValueError(f'Incomplete CMAB shapefile: {path}')
    if not ready:
        raise ValueError(f'No complete CMAB files in {folder}')
    # Prefer the more recent survey where two CMAB shards overlap.
    def date(path):
        return re.search(r'(\d{8})_all$', path.stem)[1], path.name
    return sorted(ready, key=date, reverse=True), len(names)


def installed(base, origin, scale):
    polygons = []
    for name in ('buildings', 'structures'):
        folder = base / name
        for key, *_ in json.loads((folder / 'index.json').read_text()):
            data = json.loads(gzip.decompress((folder / (key + '.bin')).read_bytes()))
            for x, y, _, _, _, _, *ring in data if name == 'buildings' else data['rows']:
                points = [((x + dx) * 1e-6, (y + dy) * 1e-6) for dx, dy in zip(ring[::2], ring[1::2])]
                polygons.append(shapely.Polygon(points))
    shapes = shapely.transform(polygons, lambda p: (p - origin) * scale)
    bad = ~shapely.is_valid(shapes)
    shapes[bad] = shapely.make_valid(shapes[bad])
    return shapes


def read_shard(path, origin, scale, extent, max_height, counts):
    to_wgs = Transformer.from_crs(path.with_suffix('.prj').read_text(), 4326, always_xy=True)
    polygons, heights = [], []
    with shapefile.Reader(path) as reader:
        fields = {field.name.lower(): field.name for field in reader.fields}
        field = fields.get('pred_h_r') or fields['height']
        counts['records'] += len(reader)
        bounds = to_wgs.transform_bounds(*reader.bbox)
        if not shapely.box(*bounds).intersects(shapely.box(*origin, *(origin + extent / scale))):
            return None, None, field
        for record in reader.iterShapeRecords(fields=[field]):
            height = record.record[0]
            shape = record.shape
            if not height or not 1 <= height <= max_height or not shape.points:
                counts['invalid'] += 1
                continue
            # Honour multipart records and the original courtyard topology.
            if len(shape.parts) == 1:
                polygon = shapely.Polygon(shape.points)
            else:
                polygon = shapely.geometry.shape(shape.__geo_interface__)
            polygons.append(polygon)
            heights.append(height)
    if not polygons:
        return None, None, field
    # CMAB Web Mercator rings contain many sub-decimetre samples. Simplify
    # before reprojecting the remaining vertices into local metric axes.
    shapes = shapely.simplify(polygons, 0.65, preserve_topology=False)
    shapes = shapely.transform(shapes, to_wgs.transform, interleaved=False)
    shapes = shapely.transform(shapes, lambda p: (p - origin) * scale)
    shapes, parents = shapely.get_parts(shapes, return_index=True)
    nonempty = ~shapely.is_empty(shapes)
    counts['collapsed'] += int((~nonempty).sum())
    shapes, parents = shapes[nonempty], parents[nonempty]
    centres = shapely.centroid(shapes)
    x, y = shapely.get_x(centres), shapely.get_y(centres)
    inside = (x >= 0) & (x < extent[0]) & (y >= 0) & (y < extent[1])
    counts['inside'] += int(inside.sum())
    area = shapely.area(shapes)
    # Reject tiny detached speckles and long narrow segmentation artefacts.
    keep = inside & (area >= 10) & (area > 0.8 * shapely.length(shapes)) & shapely.is_valid(shapes)
    counts['noise'] += int((inside & ~keep).sum())
    return shapes[keep], np.asarray(heights)[parents[keep]], field


def groups(keys):
    order = np.argsort(keys, kind='stable')
    return np.split(order, np.flatnonzero(np.diff(keys[order])) + 1)


def register(shapes, existing, counts):
    """Find local offsets from well-supported matches of similar-sized roofs."""
    area = shapely.area(existing)
    masks = (area >= 50) & (area <= 6000)
    anchors = shapely.get_coordinates(shapely.centroid(existing[masks]))
    centres = shapely.get_coordinates(shapely.centroid(shapes))
    distance, match = cKDTree(anchors).query(centres)
    offsets = anchors[match] - centres
    ratio = shapely.area(shapes) / area[masks][match]
    near = (distance < 20) & (ratio > 0.6) & (ratio < 1.65)
    shifts = np.zeros_like(centres)
    for block in groups((centres[:, 0] // 3000) * 10000 + centres[:, 1] // 3000):
        sample = offsets[block[near[block]]]
        if len(sample) < 16:
            continue
        median = np.median(sample, axis=0)
        inliers = sample[np.linalg.norm(sample - median, axis=1) < 5]
        if len(inliers) < max(12, len(sample) * 0.35):
            continue
        shift = np.median(inliers, axis=0)
        if 0.7 <= np.linalg.norm(shift) < 15:
            shifts[block] = shift
    counts['aligned'] = int(np.count_nonzero(np.any(shifts, axis=1)))
    residual = np.linalg.norm(offsets[near] - shifts[near], axis=1)
    counts['anchors'] = int(near.sum())
    if len(residual):
        counts['before'] = round(float(np.median(distance[near])), 2)
        counts['after'] = round(float(np.median(residual)), 2)
    points, indices = shapely.get_coordinates(shapes, return_index=True)
    return shapely.set_coordinates(shapes, points + shifts[indices])


def remove_covered(shapes, heights, existing, counts):
    """Retain a single surface where mapping sources describe the same roof."""
    area = shapely.area(shapes)
    base_area = shapely.area(existing)
    i, j = shapely.STRtree(existing).query(shapes, predicate='intersects')
    overlap = shapely.area(shapely.intersection(shapes[i], existing[j]))
    covered = np.bincount(i, weights=overlap, minlength=len(shapes)) > area * 0.12
    covered[i[(base_area[j] > 30) & (overlap > base_area[j] * 0.4)]] = True
    counts['osm'] = int(covered.sum())
    # Trim small residual intersections too, preserving the mapped outline.
    for a, b in zip(i, j):
        if not covered[a]:
            shapes[a] = shapes[a].difference(existing[b])
    keep = ~covered & (shapely.area(shapes) >= 10)
    shapes, heights = shapes[keep], heights[keep]
    if not len(shapes):
        return shapes, heights
    area = shapely.area(shapes)
    i, j = shapely.STRtree(shapes).query(shapely.point_on_surface(shapes), predicate='within')
    pair = i != j
    i, j = i[pair], j[pair]
    overlap = shapely.area(shapely.intersection(shapes[i], shapes[j]))
    repeated = overlap > np.minimum(area[i], area[j]) * 0.45
    keep = np.ones(len(shapes), dtype=bool)
    keep[np.maximum(i[repeated], j[repeated])] = False
    counts['repeated'] = int((~keep).sum())
    return shapes[keep], heights[keep]


def split_courtyards(shapes, heights):
    # The tile format stores one exterior. Split through each interior ring
    # instead of filling courtyards or introducing hundreds of triangles.
    plain, values = [], []
    while len(shapes):
        shapes, parent = shapely.get_parts(shapes, return_index=True)
        heights = heights[parent]
        keep = (shapely.get_type_id(shapes) == 3) & ~shapely.is_empty(shapes)
        shapes, heights = shapes[keep], heights[keep]
        holes = shapely.get_num_interior_rings(shapes) > 0
        plain.append(shapes[~holes])
        values.append(heights[~holes])
        if not holes.any():
            break
        shapes, heights = shapes[holes], heights[holes]
        left, bottom, right, top = shapely.bounds(shapes).T
        first = shapely.get_interior_ring(shapes, 0)
        x0, _, x1, _ = shapely.bounds(first).T
        mid = (x0 + x1) / 2
        halves = np.concatenate([shapely.box(left, bottom, mid, top), shapely.box(mid, bottom, right, top)])
        shapes = shapely.intersection(np.tile(shapes, 2), halves, grid_size=1)
        heights = np.tile(heights, 2)
    return np.concatenate(plain), np.concatenate(values)


def write_tiles(out, shapes, heights, origin, scale, extent, counts):
    shapes = shapely.transform(shapes, lambda p: (p / scale + origin) * 1e6)
    shapes = shapely.set_precision(shapes, 1)
    shapes, heights = split_courtyards(shapes, heights)
    shapes = shapely.orient_polygons(shapes)
    centres = np.rint(shapely.get_coordinates(shapely.centroid(shapes))).astype(np.int64)
    lower = np.rint(origin * 1e6).astype(np.int64)
    upper = np.rint((origin + extent / scale) * 1e6).astype(np.int64)
    inside = ((centres >= lower) & (centres < upper)).all(axis=1)
    shapes, heights, centres = shapes[inside], heights[inside], centres[inside]
    east = 0.11132 * math.cos(math.radians(origin[1]))
    index = []
    for batch in groups((centres[:, 0] // STEP) * 10000 + centres[:, 1] // STEP):
        xy = centres[batch]
        i, j = xy[0] // STEP
        key = f'{i}-{j}'
        x, y = (int(i) + 0.5) * STEP, (int(j) + 0.5) * STEP
        vertices, ids = shapely.get_coordinates(shapes[batch], return_index=True)
        offsets = vertices.astype(np.int32) - xy[ids]
        edges = np.cumsum(np.bincount(ids))
        starts = np.r_[0, edges[:-1]]
        distances = np.hypot(offsets[:, 0] * east, offsets[:, 1] * 0.112)
        radii = np.ceil(np.maximum.reduceat(distances, starts)).astype(np.int32)
        radius = np.max(np.hypot((x - xy[:, 0]) * east, (y - xy[:, 1]) * 0.112) + radii)
        index.append([key, x * 1e-6, y * 1e-6, math.ceil(radius)])
        rows = [[int(a), int(b), float(h), SOURCE, '', int(r), *offsets[start:end-1].ravel().tolist()]
                for (a, b), h, r, start, end in zip(xy, heights[batch], radii, starts, edges)]
        raw = json.dumps(rows, separators=(',', ':'), allow_nan=False).encode()
        data = gzip.compress(raw, compresslevel=6, mtime=0)
        (out / (key + '.bin')).write_bytes(data)
        counts['bytes'] += len(data)
        counts['rows'] += len(rows)
    (out / 'index.json').write_text(json.dumps(index, separators=(',', ':')))
    counts['tiles'] = len(index)


def build(city, folder, manifest, partial):
    registry = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";console.log(JSON.stringify(regions))',
    ], cwd=ROOT))
    region = next(item for item in registry if item['id'] == city)
    (south, west), (north, east) = region['bounds']
    origin = np.array([west, south])
    scale = np.array([111320 * math.cos(math.radians((south + north) / 2)), 111035])
    extent = (np.array([east, north]) - origin) * scale
    limit = {'beijing': 528, 'shanghai': 632, 'tianjin': 597}[city]
    base = ROOT / 'public' / region['base'].lstrip('/')
    files, total = sources(folder, manifest, partial)
    counts, fields = Counter(), set()
    polygons, levels = [], []
    for path in files:
        shapes, values, field = read_shard(path, origin, scale, extent, limit, counts)
        fields.add(field)
        if shapes is not None and len(shapes):
            polygons.append(shapes)
            levels.append(values)
    if not polygons:
        raise ValueError('No valid CMAB geometry within the region bounds')
    shapes, heights = np.concatenate(polygons), np.concatenate(levels)
    print(city, 'read', len(shapes), 'footprints', flush=True)
    existing = installed(base, origin, scale)
    shapes = register(shapes, existing, counts)
    shapes, heights = remove_covered(shapes, heights, existing, counts)
    if not len(shapes):
        raise ValueError('No distinct CMAB geometry remains')
    counts['accepted'] = len(shapes)
    print(city, 'matched', dict(counts), flush=True)
    with tempfile.TemporaryDirectory(dir=base) as temp:
        out = Path(temp) / 'cmab'
        out.mkdir()
        write_tiles(out, shapes, heights, origin, scale, extent, counts)
        eligible = counts['inside'] - counts['noise']
        credits = [
            f"{region['name']} CMAB 补充建筑 · WGS84 · 地图边界 {region['bounds']}",
            'CMAB，张晔成等（2025）。https://doi.org/10.6084/m9.figshare.27992417',
            'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
            'https://huggingface.co/datasets/DannHiroaki/China-Building-Footprints-CMAB-Mirror',
            '对照 © OpenStreetMap contributors，ODbL 1.0 https://www.openstreetmap.org/copyright',
            f"文件组 {len(files)}/{total}，源记录 {counts['records']}，图幅内有效高度轮廓 {counts['inside']}。",
            f"简化空面 {counts['collapsed']}，图内噪点或狭长面 {counts['noise']}，已有建筑覆盖 {counts['osm']}，同源重复 {counts['repeated']}。",
            f"图内清洗后 {eligible} 个轮廓中，已有结构重叠剔除 {counts['osm'] / eligible:.2%}，增量保留 {counts['accepted'] / eligible:.2%}。",
            f"匹配锚点 {counts['anchors']}，局部平移 {counts['aligned']}，匹配中心距离中位数由 {counts['before']} 米降至 {counts['after']} 米。",
            f"保留轮廓 {counts['accepted']}，量化并拆分内院后 {counts['rows']} 个体块，{counts['tiles']} 个瓦片。",
            f"保留原字段 {', '.join(sorted(fields))} 的米值，属于模型估高。来源编号 6。按原投影反算 WGS84，简化并去重。",
            '', *(path.name for path in files),
        ]
        (out / 'credits.txt').write_text('\n'.join(credits) + '\n')
        target, backup = base / 'cmab', Path(temp) / 'previous'
        if target.exists():
            target.rename(backup)
        try:
            out.rename(target)
        except OSError:
            if backup.exists():
                backup.rename(target)
            raise
    print(city, dict(counts))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    parser.add_argument('folder', type=Path)
    parser.add_argument('--manifest', type=Path)
    parser.add_argument('--allow-partial', action='store_true')
    args = parser.parse_args()
    build(args.city, args.folder, args.manifest, args.allow_partial)
