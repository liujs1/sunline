"""Build local WGS84 building tiles. Python 3.12 + osmium + shapely + Node.

Usage: python scripts/build-buildings.py beijing-latest.osm.pbf [tiles-cnbh.npz]
With the optional CNBH crop, also install numpy and pyproj.
Footprints: © OpenStreetMap contributors, ODbL.
https://download.geofabrik.de/asia/china/beijing.html
Building height raster: Wanben Wu (2023), CNBH-10m, CC BY 4.0.
https://doi.org/10.5281/zenodo.7923866
"""

from collections import Counter, defaultdict
import gzip
import json
import math
from pathlib import Path
import re
import subprocess
import sys

import osmium
import shapely


ROOT = Path(__file__).resolve().parents[1]
SOURCES = ['height', 'levels', 'reference', 'estimate', 'cnbh']
STEP = 50_000  # microdegrees, about 4.3 km east-west by 5.6 km north-south
GEOM = osmium.geom.WKBFactory()

# Above-ground metres, including spires where documented. Hills are terrain.
# Keep overrides keyed by OSM object: several unrelated buildings share names.
AXIS = 'https://bjaxiscloud.com.cn/mobile/news/details/1592809596708241410.html'
CBD = 'https://en.wikipedia.org/wiki/List_of_tallest_buildings_in_Beijing'
SOHO = 'https://www.zaha-hadid.com/architecture/wangjing-soho/'
REFERENCES = {
    # The Oriental Pearl antenna carries the full height in the OSM model.
    'way/40778038': (468, 'https://www.openstreetmap.org/way/524270641'),
    'way/267371087': (46.7, AXIS),  # 鼓楼
    'way/425993664': (47.9, AXIS),  # 钟楼
    'way/26390235': (15.38, AXIS),  # 万春亭
    'relation/8847697': (34.7, AXIS),  # 天安门，1970 年重修
    'way/25109960': (43.65, AXIS),  # 正阳门城楼，含城台
    'way/43921139': (38.2, 'http://www.rmhb.com.cn/kzg/202303/t20230315_800325743.html'),
    'way/561193504': (35.9, 'https://news.gmw.cn/2022-03/23/content_35605227.htm'),
    'way/43977851': (36.44, 'https://summerpalace.net.cn/longevity/detailqianshan/382.html'),
    'relation/563404': (68.5, 'https://structure.tongji.edu.cn/info/1357/4193.htm'),
    'relation/7820447': (234, 'https://www.arup.com/en-us/projects/china-central-television-headquarters/'),
    'way/962658730': (264.8, 'https://zh.wikipedia.org/wiki/北京奥林匹克塔'),  # 含五环
    'way/4974233': (46.285, 'https://zh.wikipedia.org/wiki/国家大剧院'),
    'way/29201257': (31, 'https://en.wikipedia.org/wiki/Water_Cube'),
    'way/916885302': (295.6, CBD),  # 国贸三期 B
    'way/764434360': (223.4, CBD),  # 泰康集团大厦
    'way/764434361': (188, CBD),  # 中国人寿金融中心
    'way/220881238': (239, 'https://en.wikipedia.org/wiki/Beijing_TV_Centre'),
    'way/116944495': (159, 'https://en.wikipedia.org/wiki/Beijing_Television_Cultural_Center'),
    'way/327007845': (118, SOHO),
    'way/327007846': (127, SOHO),
    'way/327007847': (200, SOHO),
}
NAMES = {
    'way/220881238': '北京电视中心',
    'way/962658731': '奥林匹克塔副塔',
    'way/962658732': '奥林匹克塔副塔',
    'way/962658733': '奥林匹克塔副塔',
    'way/962658734': '奥林匹克塔副塔',
}
EXCLUDE = {'no', 'demolished', 'construction', 'ruins', 'wall', 'roof', 'canopy', 'underground'}
OFFICE = {'office', 'commercial', 'hotel', 'retail'}
LOW_RISE = {'hut', 'cabin', 'garage', 'garages', 'shed', 'bungalow', 'greenhouse', 'kiosk'}
TOWER_NAME = re.compile(r'大厦|写字楼|办公楼|商务中心|大酒店|SOHO|Tower', re.I)


def number(value):
    try:
        return float((value or '').strip().removesuffix('m'))
    except ValueError:
        return 0


def cnbh_sampler(path):
    """Median valid model prediction under the actual footprint in local UTM."""
    import numpy as np
    from pyproj import Transformer

    with np.load(path) as data:
        values = data['height']
        epsg = int(data.get('epsg', 32650))  # Existing Beijing crops use UTM 50N.
        west, north, step = (float(data[k]) for k in ('west', 'north', 'step'))
    rows, cols = values.shape
    projection = Transformer.from_crs(4326, epsg, always_xy=True)
    bounds = projection.transform_bounds(
        west, north - rows * step, west + cols * step, north, direction='INVERSE'
    )
    extent = shapely.box(*bounds)
    shapely.prepare(extent)

    def sample(footprint):
        if not extent.intersects(footprint):
            return None
        shape = shapely.transform(footprint, projection.transform, interleaved=False)
        x0, y0, x1, y1 = shape.bounds
        start = max(0, math.floor((x0 - west) / step))
        end = min(cols, math.ceil((x1 - west) / step))
        top = max(0, math.floor((north - y1) / step))
        bottom = min(rows, math.ceil((north - y0) / step))
        if start >= end or top >= bottom:
            return None
        x = west + (np.arange(start, end) + .5) * step
        y = north - (np.arange(top, bottom) + .5) * step
        mask = shapely.contains_xy(shape, x, y[:, None])
        pixels = values[top:bottom, start:end][mask]
        valid = pixels[(pixels > 0) & (pixels <= 528)]
        if valid.size:
            return round(float(np.median(valid)), 1)

    return sample


def height_for(key, tags, name, footprint, sample, max_height):
    if key in REFERENCES:
        return REFERENCES[key][0], 'reference'
    height = number(tags.get('height'))
    # Apply the local skyline limit. Several residential buildings in western
    # Beijing erroneously carry identical 633 m height tags.
    if 1 <= height <= max_height:
        return height, 'height'
    kind = tags['building']
    office = kind in OFFICE or TOWER_NAME.search(name)
    levels = number(tags.get('building:levels'))
    if 1 <= levels <= 110:
        floor = 3.8 if office else 3.1
        return round(levels * floor, 1), 'levels'
    if sample:
        prediction = sample(footprint)
        if prediction:
            return prediction, 'cnbh'
    area = footprint.area * 9.5e9  # square metres at 40° N
    if kind in LOW_RISE or area < 65:
        return 3.5, 'estimate'
    if kind in ('house', 'detached', 'terrace', 'semidetached_house'):
        return 6, 'estimate'
    if kind in ('industrial', 'warehouse', 'hangar', 'factory'):
        return 9, 'estimate'
    if kind in ('school', 'college', 'university', 'hospital', 'dormitory'):
        return 16, 'estimate'
    if kind in ('apartments', 'residential'):
        return (18 if area >= 250 else 9), 'estimate'
    if office:
        return (38 if area >= 800 else 16), 'estimate'
    return (12 if area >= 350 else 6), 'estimate'


def encode(polygon, key, tags, sample, preset, bounds, max_height, x_scale):
    if polygon.area < 1.2e-9:
        return None  # below ~11 m²
    name = NAMES.get(key) or tags.get('name:zh') or tags.get('name') or ''
    if preset:
        name = preset['name']
        lng, lat = preset['lng'], preset['lat']
    else:
        lng, lat = polygon.centroid.coords[0]
    west, south, east, north = bounds
    if not (west <= lng <= east and south <= lat <= north):
        return None
    height, source = height_for(key, tags, name, polygon, sample, max_height)
    # Preserve sub-metre detail without serializing full precision coordinates.
    simple = shapely.set_precision(polygon.simplify(.000006), 1e-6)
    if simple.is_empty:
        return None
    if simple.geom_type == 'MultiPolygon':
        simple = max(simple.geoms, key=lambda part: part.area)
    ring = list(simple.exterior.coords)[:-1]
    if not simple.exterior.is_ccw:
        ring.reverse()
    x, y = round(lng * 1e6), round(lat * 1e6)
    offsets = []
    # The Tianjin TV tower's observation deck projects beyond its narrow base.
    radius = 22 if key == 'way/868658339' else 0
    for lon, latitude in ring:
        dx, dy = round(lon * 1e6) - x, round(latitude * 1e6) - y
        offsets.extend((dx, dy))
        radius = max(radius, math.hypot(dx * x_scale, dy * .112))
    return [x, y, height, SOURCES.index(source), name, math.ceil(radius), *offsets]


def deduplicate(rows):
    # An outer way and its relation can differ at individual vertices by 0.1 m.
    # Use their shared centre and radius, keeping the best height source.
    order = {'reference': 4, 'height': 3, 'levels': 2, 'cnbh': 1, 'estimate': 0}
    unique = {}
    for row in sorted(rows, key=lambda r: (order[SOURCES[r[3]]], bool(r[4]))):
        unique[row[0], row[1], row[5]] = row
    return list(unique.values())


def credits(sourced, counts, out, region):
    name = region.name if region else '北京'
    source = region.source if region else 'https://download.geofabrik.de/asia/china/beijing.html'
    lines = [
        f'{name}建筑轮廓与楼高',
        '© OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright',
        source,
        '建筑按主体外轮廓简化。坐标为 WGS84，高度单位为米，地形高程另计。',
        f"height  {counts['height']} 栋使用 OpenStreetMap 标注的高度。",
        f"reference  {counts['reference']} 栋使用下列公开资料。",
        f"levels  {counts['levels']} 栋由 OpenStreetMap 地上楼层数推算，办公及商业每层 3.8 米，其他每层 3.1 米。",
        f"estimate  {counts['estimate']} 栋根据用途和占地面积估算。",
    ]
    if counts['cnbh']:
        lines.extend([
            f"cnbh  {counts['cnbh']} 栋取轮廓内有效像元的高度中位数，属于模型估计。",
            'Wanben Wu (2023). CNBH-10 m, 2020. https://doi.org/10.5281/zenodo.7923866',
            f'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/ · 截取{name}城区并按建筑聚合。',
        ])
    lines.append('')
    for key, (name, metres, url) in sorted(sourced.items()):
        lines.append(f'{name}  {metres} m  https://www.openstreetmap.org/{key}  {url}')
    (out / 'credits.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8')


def build(src, cnbh_path=None, region=None):
    out = (region.out if region else ROOT / 'public') / 'buildings'
    bounds = region.bounds if region else (115.35, 39.35, 117.6, 41.1)
    max_height = region.max_height if region else 528
    x_scale = .11132 * math.cos(math.radians(bounds[1])) if region else .087
    landmarks = region.landmarks if region else json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {landmarks} from "./src/landmarks.js";console.log(JSON.stringify(landmarks))',
    ], cwd=ROOT))
    expected = {p['source'].split('.org/')[-1]: p for p in landmarks}
    if not region:
        # The stadium building relation uses the same outer way as the named venue.
        expected['relation/563404'] = expected.pop('way/152301551')
    sample = cnbh_sampler(cnbh_path) if cnbh_path else None
    tiles = defaultdict(list)
    counts = Counter()
    presets = Counter()
    sourced = {}
    objects = (osmium.FileProcessor(src).with_locations().with_areas()
               .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
               .with_filter(osmium.filter.KeyFilter('building')))
    for obj in objects:
        tags = obj.tags
        if tags['building'] in EXCLUDE or tags.get('location') == 'underground':
            continue
        key = ('way/' if obj.from_way() else 'relation/') + str(obj.orig_id())
        try:
            geometry = shapely.from_wkb(GEOM.create_multipolygon(obj))
        except (RuntimeError, osmium.InvalidLocationError):
            continue
        for polygon in geometry.geoms:
            row = encode(polygon, key, tags, sample, expected.get(key), bounds, max_height, x_scale)
            if row:
                tiles[row[0] // STEP, row[1] // STEP].append(row)
                if key in REFERENCES or key in expected:
                    if key in REFERENCES:
                        url = REFERENCES[key][1]
                    elif SOURCES[row[3]] == 'cnbh':
                        url = 'CNBH-10 m (2020)'
                    else:
                        url = 'OSM ' + SOURCES[row[3]]
                    sourced[key] = (row[4], row[2], url)
                if key in expected:
                    presets[key] += 1

    if presets != Counter(expected.keys()):
        raise ValueError(f'Expected one footprint for each preset, got {presets}')
    out.mkdir(parents=True, exist_ok=True)
    index = []
    total_bytes = 0
    for (i, j), rows in sorted(tiles.items()):
        rows = deduplicate(rows)
        counts.update(SOURCES[r[3]] for r in rows)
        key = f'{i}-{j}'
        x, y = (i + .5) * STEP, (j + .5) * STEP
        radius = max(math.hypot((x - r[0]) * x_scale, (y - r[1]) * .112) + r[5] for r in rows)
        index.append([key, x / 1e6, y / 1e6, math.ceil(radius)])
        raw = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
        data = gzip.compress(raw, compresslevel=8, mtime=0)
        (out / (key + '.bin')).write_bytes(data)
        total_bytes += len(data)
    (out / 'index.json').write_text(json.dumps(index, separators=(',', ':')))
    credits(sourced, counts, out, region)
    print(sum(counts.values()), 'buildings in', len(index), 'tiles,', total_bytes, 'bytes', dict(counts))


if __name__ == '__main__':
    build(*sys.argv[1:])
