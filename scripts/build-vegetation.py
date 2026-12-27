#!/usr/bin/env python3
"""Build local vegetation tiles from a city OSM extract and ESA WorldCover.

    uv run scripts/build-vegetation.py beijing /tmp/geo-bj.osm.pbf

Run after generating the city's buildings, structures, cmab and inferred-buildings
to also exclude the footprints used by the renderer. Use --worldcover-cache
DIR and --canopy-cache DIR to reuse downloaded blocks, or --osm-only to
skip the satellite layers. ESA WorldCover 2021 v200 and ETH Global Canopy
Height 2020, CC BY 4.0.
© OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["osmium>=4", "shapely>=2.1", "numpy>=1.26", "rasterio>=1.4"]
# ///
import argparse
from collections import Counter, defaultdict
import gzip
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile
import zlib

import numpy as np
import osmium
import shapely
from shapely.affinity import scale

ROOT = Path(__file__).resolve().parents[1]
FACTORY = osmium.geom.WKBFactory()
TILES = 20  # 0.05 degrees per tile, like the street index.
COLS, ROWS = 400, 500
X_SCALE, Y_SCALE = TILES * COLS, TILES * ROWS
PALACE_ROWS = {638741714, 638741715}  # Modelled individually in palace-models.js.
WORLD_COVER = 255  # Other non-zero values are OSM woodland profile indices.
HEIGHT_CELLS = 200  # 0.00025 degrees, about 21–28 m in the three cities.


def range_request(url, start, stop):
    """Resume a slow block at its last received byte, with a deadline per request."""
    data = bytearray()
    for _ in range(5):
        offset = start + len(data)
        result = subprocess.run([
            'curl', '-fsSL', '--max-time', '23', '--connect-timeout', '7',
            '--range', f'{offset}-{stop - 1}', '--max-filesize', str(stop - offset), url,
        ], capture_output=True, timeout=26)
        if result.returncode in (0, 28):
            data.extend(result.stdout)
        if len(data) == stop - start:
            return data
    raise ValueError(f'Incomplete range {start}..{stop} from {url}')


def save_cache(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
    Path(temp.name).replace(path)


def cover_blocks(bounds, cache, heights=False):
    """Request only COG blocks touching the map extent, including edge tiles."""
    import rasterio
    from concurrent.futures import ThreadPoolExecutor

    west, south, east, north = bounds
    cache.mkdir(parents=True, exist_ok=True)
    groups = []
    blocks = []
    for lat in range(int(south // 3) * 3, math.ceil(north), 3):
        for lng in range(int(west // 3) * 3, math.ceil(east), 3):
            name = f'N{lat:02d}E{lng:03d}'
            if heights:
                url = ('https://libdrive.ethz.ch/public.php/dav/files/cO8or7iOe5dT2Rt/3deg_cogs/'
                       f'ETH_GlobalCanopyHeight_10m_2020_{name}_Map.tif')
                extension, scale = 'lzw', 6000
            else:
                url = ('https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/'
                       f'ESA_WorldCover_10m_2021_v200_{name}_Map.tif')
                extension, scale = 'deflate', 12000
            header = cache / f'{name}.tif'
            if not header.exists():
                save_cache(header, range_request(url, 0, 65536))
            options = {'overview_level': 0} if heights else {}
            with rasterio.open(header, **options) as ds:
                if (ds.block_shapes != [(1024, 1024)] or ds.width != scale * 3
                        or ds.bounds.left != lng or ds.bounds.bottom != lat):
                    raise ValueError(f'Unexpected raster layout: {name}')
                r0, c0 = ds.index(max(west, lng), min(north, lat + 3))
                r1, c1 = ds.index(min(east, lng + 3) - 1e-9, max(south, lat) + 1e-9)
                for r in range(r0 // 1024, r1 // 1024 + 1):
                    group = []
                    for c in range(c0 // 1024, c1 // 1024 + 1):
                        path = cache / f'{name}-{c}-{r}.{extension}'
                        x, y = lng * scale + c * 1024, (lat + 3) * scale - r * 1024
                        start = int(ds.get_tag_item(f'BLOCK_OFFSET_{c}_{r}', 'TIFF', bidx=1))
                        end = start + int(ds.get_tag_item(f'BLOCK_SIZE_{c}_{r}', 'TIFF', bidx=1))
                        blocks.append((path, x, y, start))
                        if path.exists() and path.stat().st_size == end - start:
                            continue
                        if not group or end - group[0][0] > 150000:
                            group = []
                            groups.append((url, group))
                        group.append((start, end, path))

    def fetch_group(item):
        url, group = item
        first = group[0][0]
        raw = range_request(url, first, group[-1][1])
        for start, end, path in group:
            data = raw[start - first:end - first]
            if not heights and len(zlib.decompress(data)) != 1024 * 1024:
                raise ValueError(f'Invalid WorldCover block {path.name}')
            save_cache(path, data)

    print('ETH' if heights else 'WorldCover', len(blocks), 'blocks,', len(groups), 'uncached ranges', flush=True)
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(fetch_group, groups))
    return blocks


def canopy_heights(bounds, cache):
    """Aggregate the first (2×) ETH overview on the app's 0.05° tile grid.

    Each output cell spans 1.5 source pixels on each axis. A 2× repeat before
    grouping in threes gives the area weights, omitting low and invalid pixels.
    """
    import rasterio
    from rasterio.windows import Window

    west, south, east, north = bounds
    left, bottom = math.floor(west * TILES), math.floor(south * TILES)
    right, top = math.ceil(east * TILES), math.ceil(north * TILES)
    extent = (left / TILES, bottom / TILES, right / TILES, top / TILES)
    groups = defaultdict(list)
    for path, _, _, offset in cover_blocks(extent, cache, heights=True):
        groups[path.name.split('-')[0]].append((path, offset))
    cells = {}
    for name, blocks in groups.items():
        # A sparse file lets GDAL decode LZW and the horizontal predictor
        # using the original TIFF directory, without fetching entire rasters.
        with tempfile.NamedTemporaryFile() as tif:
            tif.write((cache / f'{name}.tif').read_bytes())
            for path, offset in blocks:
                tif.seek(offset)
                tif.write(path.read_bytes())
            tif.flush()
            with rasterio.open(tif.name, overview_level=0) as ds:
                x0, y0 = int(ds.bounds.left * TILES), int(ds.bounds.top * TILES)
                for i in range(max(x0, left), min(x0 + 60, right)):
                    for j in range(max(y0 - 60, bottom), min(y0, top)):
                        window = Window((i - x0) * 300, (y0 - j - 1) * 300, 300, 300)
                        heights = np.flipud(ds.read(1, window=window))
                        heights[(heights < 3) | (heights > 35)] = 0
                        pixels = heights.repeat(2, axis=0).repeat(2, axis=1)
                        samples = pixels.reshape(HEIGHT_CELLS, 3, HEIGHT_CELLS, 3)
                        total = samples.sum(axis=(1, 3), dtype=np.uint16)
                        count = np.count_nonzero(samples, axis=(1, 3))
                        cells[i, j] = np.rint(total / np.maximum(count, 1)).astype(np.uint8)
    return cells


def metres(text):
    match = re.fullmatch(r'(\d+(?:\.\d+)?)\s*(m|cm)?', (text or '').strip())
    if match:
        number = float(match[1]) / (100 if match[2] == 'cm' else 1)
        if 0 < number <= 120:
            return number


def profile(tags):
    height = metres(tags.get('height') or tags.get('tree:height'))
    crown = metres(tags.get('diameter_crown') or tags.get('crown_diameter'))
    leaf = tags.get('leaf_type')
    return height, crown, leaf if leaf in ('broadleaved', 'needleleaved', 'mixed') else 'unknown'


def samples(left, bottom, right, top):
    """Stable jitter inside each global cell. Keep in sync with vegetation.js."""
    i = np.arange(left, right, dtype=np.uint32)
    j = np.arange(bottom, top, dtype=np.uint32)[:, None]
    seed = (i * 0x1f123bb5) ^ (j * 0x5f356495)
    seed = (seed ^ (seed >> 16)) * 0x45d9f3b
    seed ^= seed >> 16
    x = (i + .2 + (seed & 255) * (.6 / 255)) / X_SCALE
    y = (j + .2 + ((seed >> 8) & 255) * (.6 / 255)) / Y_SCALE
    return x, y


class Canopy:
    """One byte per possible tree. Dense woodland costs little after gzip."""

    def __init__(self, bounds):
        west, south, east, north = bounds
        self.bounds = (round(west * X_SCALE), round(south * Y_SCALE),
                       round(east * X_SCALE), round(north * Y_SCALE))
        self.masks = {}

    def satellite(self, blocks):
        """Fill a jittered point only when its native ESA pixel has tree cover
        and a neighbouring tree pixel. Avoid isolated classifications; keep
        narrow tree strips. OSM woods and explicit trees take priority later.
        """
        west, south, east, north = self.bounds
        for path, x0, y0, _ in blocks:
            raw = zlib.decompress(path.read_bytes())
            trees = np.frombuffer(raw, dtype=np.uint8).reshape((1024, 1024)) == 10
            neighbors = np.zeros_like(trees)
            neighbors[1:] |= trees[:-1]
            neighbors[:-1] |= trees[1:]
            neighbors[:, 1:] |= trees[:, :-1]
            neighbors[:, :-1] |= trees[:, 1:]
            trees &= neighbors
            if not trees.any():
                continue
            left = max(west, x0 * X_SCALE // 12000)
            right = min(east, math.ceil((x0 + 1024) * X_SCALE / 12000))
            bottom = max(south, (y0 - 1024) * Y_SCALE // 12000)
            top = min(north, math.ceil(y0 * Y_SCALE / 12000))
            x, y = samples(left, bottom, right, top)
            u = np.floor(x * 12000 - x0).astype(np.int32)
            v = np.floor(y0 - y * 12000).astype(np.int32)
            valid = (u >= 0) & (u < 1024) & (v >= 0) & (v < 1024)
            valid[valid] = trees[v[valid], u[valid]]
            for i in range(left // COLS, (right - 1) // COLS + 1):
                for j in range(bottom // ROWS, (top - 1) // ROWS + 1):
                    x1, y1 = i * COLS, j * ROWS
                    a, b = max(left, x1), max(bottom, y1)
                    c, d = min(right, x1 + COLS), min(top, y1 + ROWS)
                    covered = valid[b-bottom:d-bottom, a-left:c-left]
                    if not covered.any():
                        continue
                    if (i, j) not in self.masks:
                        self.masks[i, j] = np.zeros((ROWS, COLS), dtype=np.uint8)
                    block = self.masks[i, j][b-y1:d-y1, a-x1:c-x1]
                    block[covered] = WORLD_COVER

    def paint(self, shape, value, margin=0):
        if shape.is_empty:
            return
        west, south, east, north = self.bounds
        x0, y0, x1, y1 = shape.bounds
        left = max(west, math.floor((x0 - margin) * X_SCALE))
        bottom = max(south, math.floor((y0 - margin) * Y_SCALE))
        right = min(east, math.ceil((x1 + margin) * X_SCALE))
        top = min(north, math.ceil((y1 + margin) * Y_SCALE))
        if left >= right or bottom >= top:
            return
        polygon = None
        for i in range(left // COLS, (right - 1) // COLS + 1):
            for j in range(bottom // ROWS, (top - 1) // ROWS + 1):
                key = (i, j)
                if key not in self.masks:
                    if not value:
                        continue
                    self.masks[key] = np.zeros((ROWS, COLS), dtype=np.uint8)
                x0, y0 = i * COLS, j * ROWS
                a, b = max(left, x0), max(bottom, y0)
                c, d = min(right, x0 + COLS), min(top, y0 + ROWS)
                block = self.masks[key][b-y0:d-y0, a-x0:c-x0]
                if not value and not block.any():
                    continue
                if polygon is None:
                    polygon = shape.buffer(margin, quad_segs=2) if margin else shape
                    shapely.prepare(polygon)
                if block.size > 4096:
                    box = shapely.box(a / X_SCALE, b / Y_SCALE, c / X_SCALE, d / Y_SCALE)
                    if not polygon.intersects(box):
                        continue
                    if polygon.covers(box):
                        block.fill(value)
                        continue
                x, y = samples(a, b, c, d)
                block[shapely.contains_xy(polygon, x, y)] = value


def geometry(obj):
    try:
        raw = FACTORY.create_multipolygon(obj) if obj.is_area() else FACTORY.create_linestring(obj)
        return shapely.from_wkb(raw)
    except (RuntimeError, osmium.InvalidLocationError):
        return None


def explicit_trees(src, bounds, canopy, profiles, counts):
    west, south, east, north = bounds
    window = shapely.box(*bounds)
    points = defaultdict(list)
    metres_x = 111320 * math.cos(math.radians((south + north) / 2))
    occupied = defaultdict(list)

    def add(x, y, data, source, osm_id):
        if not (west <= x < east and south <= y < north):
            return
        # Explicit OSM nodes precede ways. Don't double a node on a tree row
        # or the common endpoint of two touching ways.
        u, v = x * metres_x, y * 111100
        i, j = int(u / 3), int(v / 3)
        if source == 'tree_row':
            for m in range(i - 1, i + 2):
                for n in range(j - 1, j + 2):
                    if any(math.hypot(u - a, v - b) < 3 for a, b in occupied.get((m, n), ())):
                        return
        occupied[i, j].append((u, v))
        tile = math.floor(x * TILES), math.floor(y * TILES)
        points[tile].append([round(x * 1e7), round(y * 1e7), data, source, osm_id])
        counts[source] += 1
        counts['tagged_height'] += int(data[0] is not None)
        counts['tagged_crown'] += int(data[1] is not None)

    objects = (osmium.FileProcessor(str(src)).with_locations().with_areas()
               .with_filter(osmium.filter.EntityFilter(osmium.osm.NODE | osmium.osm.WAY | osmium.osm.AREA))
               .with_filter(osmium.filter.TagFilter(('natural', 'tree'), ('natural', 'tree_row'),
                            ('natural', 'wood'), ('landuse', 'forest'), ('landcover', 'trees'))))
    for obj in objects:
        tags = obj.tags
        if obj.is_node() and tags.get('natural') == 'tree' and obj.location.valid():
            add(obj.location.lon, obj.location.lat, profile(tags), 'tree', obj.id)
        elif obj.is_way() and tags.get('natural') == 'tree_row' and obj.id not in PALACE_ROWS:
            line = geometry(obj)
            if line is None or not line.intersects(window):
                continue
            path = scale(line, xfact=metres_x, yfact=111100, origin=(0, 0))
            spacing = metres(tags.get('spacing')) or 8
            intervals = max(1, round(path.length / max(3, spacing)))
            data = profile(tags)
            counts['rows'] += 1
            for p in shapely.line_interpolate_point(path, np.linspace(0, path.length, intervals + 1)):
                add(p.x / metres_x, p.y / 111100, data, 'tree_row', obj.id)
        elif obj.is_area() and (tags.get('natural') == 'wood' or tags.get('landuse') == 'forest'
                                or tags.get('landcover') == 'trees'):
            area = geometry(obj)
            if area is None or not area.intersects(window):
                continue
            if not area.is_valid:
                area = shapely.make_valid(area)
            data = profile(tags)
            if data not in profiles:
                if len(profiles) == WORLD_COVER:
                    raise ValueError('Too many woodland profiles')
                profiles.append(data)
            canopy.paint(area, profiles.index(data))
            counts['woodlands'] += 1
    for tile in points.values():
        for x, y, *_ in tile:
            canopy.paint(shapely.Point(x / 1e7, y / 1e7), 0, 4 / metres_x)
    return points


def clear_open_ground(src, canopy):
    """Remove conflicting features from area samples, never from mapped trees."""
    objects = (osmium.FileProcessor(str(src)).with_locations().with_areas()
               .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY | osmium.osm.AREA))
               .with_filter(osmium.filter.KeyFilter('building', 'building:part', 'natural', 'landuse',
                                                     'leisure', 'highway', 'railway', 'waterway', 'amenity')))
    for obj in objects:
        tags = obj.tags
        if obj.is_area():
            if not ('building' in tags or 'building:part' in tags or tags.get('amenity') == 'parking'
                    or tags.get('natural') in ('water', 'grassland', 'bare_rock', 'sand', 'beach')
                    or tags.get('landuse') in ('grass', 'meadow', 'reservoir', 'basin', 'farmland')
                    or tags.get('leisure') in ('pitch', 'track', 'swimming_pool', 'playground')
                    or tags.get('waterway') == 'riverbank'):
                continue
            margin = 1.5 / 85000 if 'building' in tags or 'building:part' in tags else 0
        elif obj.id in PALACE_ROWS:
            margin = 4 / 85000
        else:
            highway = tags.get('highway')
            if not (highway or tags.get('railway') in ('rail', 'tram') or tags.get('waterway')):
                continue
            if tags.get('tunnel') not in (None, 'no') or tags.get('location') == 'underground':
                continue
            width = metres(tags.get('width'))
            if not width:
                if highway in ('motorway', 'trunk', 'primary', 'secondary'):
                    width = 11
                elif highway in ('path', 'footway', 'steps', 'cycleway'):
                    width = 2
                else:
                    width = 5
            margin = width / 2 / 85000
        shape = geometry(obj)
        if shape is not None:
            canopy.paint(shape, 0, margin)


def clear_rendered_footprints(root, canopy):
    # The renderer extrudes exterior rings, sometimes covering a courtyard
    # left open in the source PBF. Also respect inferred building masses.
    used = []
    for folder in ('buildings', 'structures', 'inferred-buildings', 'cmab'):
        index = root / folder / 'index.json'
        if not index.exists():
            continue
        used.append(folder)
        for key, *_ in json.loads(index.read_text()):
            raw = (index.parent / f'{key}.bin').read_bytes()
            tile = json.loads(gzip.decompress(raw))
            for row in tile['rows'] if isinstance(tile, dict) else tile:
                ring = [((row[0] + dx) / 1e6, (row[1] + dy) / 1e6)
                        for dx, dy in zip(row[6::2], row[7::2])]
                canopy.paint(shapely.Polygon(ring), 0)
    return used


def build(city, src, cache, height_cache):
    registry = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";console.log(JSON.stringify(regions))',
    ], cwd=ROOT))
    region = next(r for r in registry if r['id'] == city)
    (south, west), (north, east) = region['bounds']
    bounds = (west, south, east, north)
    canopy = Canopy(bounds)
    heights = canopy_heights(bounds, height_cache) if height_cache else {}
    if cache:
        canopy.satellite(cover_blocks(bounds, cache))
    profiles = [None]
    counts = Counter()
    points = explicit_trees(src, bounds, canopy, profiles, counts)
    print(city, 'mapped', dict(counts), flush=True)
    clear_open_ground(src, canopy)
    out = ROOT / 'public' / region['base'].lstrip('/') / 'vegetation'
    used = clear_rendered_footprints(out.parent, canopy)
    inventory = {'cells': [], 'profiles': profiles}
    with osmium.io.Reader(str(src)) as reader:
        timestamp = reader.header().get('osmosis_replication_timestamp')
    with tempfile.TemporaryDirectory(dir=ROOT, prefix='.vegetation-') as work:
        stage = Path(work) / 'vegetation'
        stage.mkdir()
        for key in sorted(points.keys() | canopy.masks.keys()):
            mask = canopy.masks.get(key)
            wooded = mask is not None and mask.any()
            if key not in points and not wooded:
                continue
            # One UTF-8 line of explicit nodes and tree rows, followed by an
            # optional row-major byte grid. No object per estimated woodland tree.
            raw = json.dumps(points.get(key, []), separators=(',', ':')).encode() + b'\n'
            if wooded:
                satellite = int(np.count_nonzero(mask == WORLD_COVER))
                counts['worldcover'] += satellite
                counts['samples'] += int(np.count_nonzero(mask)) - satellite
                raw += mask.tobytes()
            if key in heights:
                if not wooded:
                    raw += bytes(ROWS * COLS)
                raw += heights[key].tobytes()
            name = f'{key[0]}-{key[1]}'
            inventory['cells'].append(name)
            (stage / f'{name}.bin').write_bytes(gzip.compress(raw, compresslevel=7, mtime=0))
        if not inventory['cells']:
            raise ValueError(f'No vegetation in {city} bounds')
        (stage / 'index.json').write_text(json.dumps(inventory, separators=(',', ':')))
        credits = [
            f"{region['name']}树木 · WGS84 · 范围 {region['bounds']}",
            '© OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright',
            f'Geofabrik {timestamp} https://download.geofabrik.de/asia/china/{city}/',
            f"tree  单株坐标 {counts['tree']} 株。tree_row  按 {counts['rows']} 条树列估算 {counts['tree_row']} 株，默认间距 8 米。",
            f"以上树木中有高度标注 {counts['tagged_height']} 株，冠幅标注 {counts['tagged_crown']} 株。",
            f"wood  在 {counts['woodlands']} 片 OSM 林地内估算 {counts['samples']} 个树冠代表点。间距约 11 米，按坐标稳定扰动。",
            '林地只取 natural=wood、landuse=forest、landcover=trees，保留内环并避开已标注的楼体、道路、水面和草地。',
            '树列和林地的树位及无标注的尺寸供遮挡预览。林地采样数不代表实际株数。',
        ]
        if city == 'beijing':
            credits.append('神武门桥两排树另由宫墙模型绘制。')
        if used:
            credits.append('另排除渲染外轮廓，来源见 ' + '、'.join(used) + ' 下的 credits.txt。')
        if cache:
            credits.extend([
                f"worldcover  ESA WorldCover 2021 v200 全球 10 米树木覆盖分类补充 {counts['worldcover']} 个估算点。",
                '只取类别 10 且有相邻树木像元，优先保留 OSM 林地和树木。树位、高度和冠幅为估算值。',
                'ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium',
                'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/  https://esa-worldcover.org',
            ])
        if heights:
            credits.extend([
                'canopy  树高优先采用 OSM 标注，其次采用 ETH 树冠遥感估高。其余树高和未标注的冠幅按树型估算。',
                'ETH Global Canopy Height 2020 v1，10 米产品的 2 倍概览。取 3–35 米的有效像元，面积加权至 0.00025° 网格。',
                'Lang, N., Jetz, W., Schindler, K. & Wegner, J. D. (2023). A high-resolution canopy height model of the Earth.',
                'Nature Ecology & Evolution. https://doi.org/10.1038/s41559-023-02206-6',
                '数据 https://doi.org/10.3929/ethz-b-000609802  CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
            ])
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
    print(city, len(inventory['cells']), 'cells', dict(counts), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    parser.add_argument('src', type=Path)
    parser.add_argument('--osm-only', action='store_true')
    parser.add_argument('--worldcover-cache', type=Path,
                        default=Path(tempfile.gettempdir()) / 'geo-map-worldcover-v200')
    parser.add_argument('--canopy-cache', type=Path,
                        default=Path(tempfile.gettempdir()) / 'geo-map-eth-canopy-2020')
    args = parser.parse_args()
    build(args.city, args.src, None if args.osm_only else args.worldcover_cache,
          None if args.osm_only else args.canopy_cache)
