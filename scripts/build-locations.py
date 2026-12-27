#!/usr/bin/env python3
"""Build a supplemental WGS84 index from the same Geofabrik PBF as the map.

    uv run scripts/build-locations.py shanghai /tmp/shanghai-latest.osm.pbf

Run after building the city's places.json. Each gzip JSON row contains
[name, latitude, longitude, kind, optional district]. Origin: © OpenStreetMap
contributors, ODbL 1.0, https://www.openstreetmap.org/copyright
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["osmium>=4", "shapely>=2.1", "numpy>=1.26"]
# ///
import argparse
from collections import Counter, defaultdict
import gzip
from itertools import combinations
import json
from pathlib import Path
import re
import subprocess
import tempfile

import numpy as np
import osmium
import shapely
from shapely.ops import nearest_points


ROOT = Path(__file__).resolve().parents[1]
GEOM = osmium.geom.WKBFactory()
STREETS = {
    'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified',
    'living_street', 'pedestrian',
}
NAMED_WAYS = STREETS | {'motorway', 'service', 'footway'}
# Common names spanning two separately named streets. Always derive their
# representative points from the actual carriageways in the supplied PBF.
STREET_ALIASES = {
    'beijing': ('长安街', {'东长安街', '西长安街'}),
    'shanghai': ('南京路', {'南京东路', '南京西路'}),
}
PLACE_TYPES = {
    'city': '区县', 'county': '区县', 'district': '区县', 'town': '乡镇',
    'suburb': '街道', 'village': '村庄', 'hamlet': '村庄', 'locality': '地名',
    'neighbourhood': '社区', 'quarter': '街区', 'city_block': '街区',
    'square': '广场', 'island': '岛屿', 'islet': '岛屿',
}
AMENITIES = {
    'school': '学校', 'college': '学校', 'university': '大学', 'library': '图书馆',
    'hospital': '医院', 'theatre': '剧院', 'townhall': '政府', 'bus_station': '汽车站',
}
SKIP = re.compile(
    r'^(未命名|无名路|内部道路|停车场|售票处|广场$|入口$|出口$|公园$|图书馆$|\d+号楼$)'
    r'|施工中|建设中|在建|断崖|敌台|界碑|水头长城第|保护标志|普查登记'
)


def label(value):
    name = value.split(';')[0].strip()
    if 2 <= len(name) <= 36 and re.search(r'[\u3400-\u9fff]', name) and not SKIP.search(name):
        return name


def classify(t, name):
    if name.endswith(('商圈', '商业街', '步行街')):
        return '商圈'
    if name.endswith('街道'):
        return '街道'
    if name.endswith(('社区', '居委会')):
        return '社区'
    if name.endswith('小区') or t.get('landuse') == 'residential':
        return '小区'
    if t.get('place') == 'city' and name.endswith('市'):
        return '城市'
    if t.get('place') in PLACE_TYPES:
        return PLACE_TYPES[t['place']]
    if t.get('boundary') == 'administrative':
        return {'6': '区县', '8': '乡镇', '10': '社区'}.get(t.get('admin_level'))
    if t.get('railway') == 'station':
        return '地铁站' if t.get('station') == 'subway' or t.get('subway') == 'yes' else '火车站'
    if t.get('highway') == 'bus_stop':
        return '公交站'
    if t.get('highway') == 'traffic_signals' or t.get('junction') == 'yes':
        return '路口'
    if t.get('shop') in ('mall', 'department_store') or t.get('landuse') in ('commercial', 'retail'):
        return '商业区'
    if t.get('leisure') in ('park', 'garden', 'nature_reserve'):
        return '公园'
    if t.get('tourism') in ('attraction', 'museum', 'viewpoint', 'gallery', 'zoo', 'theme_park') or t.get('historic'):
        return '景点'
    if t.get('amenity') in AMENITIES:
        return AMENITIES[t['amenity']]
    if t.get('man_made') == 'bridge':
        return '桥梁'
    if t.get('waterway') in ('river', 'canal') or t.get('natural') == 'water':
        return '水域'
    if t.get('natural') == 'peak':
        return '山峰'
    if name.endswith(('风景区', '旅游区', '风情区', '文化街', '历史街区')):
        return '景点'


def address(tags):
    street = label(tags.get('addr:street', ''))
    number = tags.get('addr:housenumber', '').strip()
    if not street or re.match(r'^[A-Za-z]|^\d+弄$', street):
        return
    if re.fullmatch(r'[甲乙丙丁]?\d{1,5}(?:[-之弄]\d{1,4})?(?:号|号院|号楼|弄)?', number):
        return street + number + ('号' if number[-1].isdigit() else '')


def geometry(obj):
    if obj.is_node():
        return shapely.Point(obj.location.lon, obj.location.lat)
    if obj.is_area():
        return shapely.from_wkb(GEOM.create_multipolygon(obj))
    return shapely.from_wkb(GEOM.create_linestring(obj))


def district_boundaries(src):
    # Some districts have distant exclaves in other provinces. Assemble only
    # closed rings present in the extract so their main areas remain usable.
    members = {}
    for rel in osmium.FileProcessor(str(src), osmium.osm.RELATION):
        tags = rel.tags
        if tags.get('boundary') == 'administrative' and tags.get('admin_level') == '6':
            name = tags.get('name:zh') or tags.get('name')
            members[name] = [m.ref for m in rel.members if m.type == 'w']
    ids = {ref for refs in members.values() for ref in refs}
    ways = (osmium.FileProcessor(str(src)).with_locations()
            .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
            .with_filter(osmium.filter.IdFilter(ids)))
    segments = {way.id: geometry(way) for way in ways}
    districts = {}
    for name, refs in members.items():
        lines = [segments[ref] for ref in refs if ref in segments]
        if lines and name:
            districts[name] = shapely.build_area(shapely.MultiLineString(lines))
    return districts


def district_names(points, districts):
    # Leave the district blank unless an actual polygon contains the point.
    if not points:
        return []
    xy = np.asarray(points)
    names = np.full(len(points), '', dtype=object)
    for name, polygon in districts.items():
        shapely.prepare(polygon)
        names[shapely.contains_xy(polygon, xy[:, 0], xy[:, 1])] = name
    return names


def extract(src, window, city):
    districts = district_boundaries(src)
    points = []
    roads = []
    first_road = {}
    degree = Counter()
    junctions = {}
    objects = (osmium.FileProcessor(str(src)).with_locations().with_areas()
               .with_filter(osmium.filter.KeyFilter('name', 'name:zh', 'addr:housenumber')))
    for obj in objects:
        if obj.is_relation():
            continue
        tags = obj.tags
        highway = tags.get('highway')
        if obj.is_way() and not highway and (obj.is_closed() or 'boundary' in tags):
            continue
        name = label(tags.get('name:zh') or tags.get('name', ''))
        street = name and obj.is_way() and highway in NAMED_WAYS
        number = address(tags) if 'addr:housenumber' in tags else None
        kind = classify(tags, name) if name else None
        if not (street or number or kind):
            continue
        try:
            shape = geometry(obj)
        except (RuntimeError, osmium.InvalidLocationError):
            continue
        if shape.is_empty or not window.intersects(shape):
            continue
        if street:
            if highway in STREETS:
                # Shared OSM node IDs exclude grade-separated crossings. A
                # straight two-way name change alone is not an intersection.
                last = len(obj.nodes) - 1
                for i, node in enumerate(obj.nodes):
                    key = node.ref
                    degree[key] += 1 if i in (0, last) else 2
                    prior = first_road.setdefault(key, name)
                    if prior != name:
                        entry = junctions.setdefault(key, (node.lon, node.lat, {prior}))
                        entry[2].add(name)
            if highway in STREETS or name.endswith(('路', '街', '巷', '道', '桥', '胡同', '高速')):
                roads.append((name, '道路', shape))
        elif kind == '水域' and obj.is_way():
            roads.append((name, kind, shape))
        if not (number or (kind and not street)):
            continue
        point = shape if obj.is_node() else shape.representative_point()
        if not window.covers(point):
            continue
        if number:
            points.append((number, '门牌', point.x, point.y))
        if not kind or street or (kind == '水域' and obj.is_way()):
            continue
        if kind in ('地铁站', '公交站') and not name.endswith(kind):
            name += kind
        if kind == '火车站' and not name.endswith('站'):
            name += '站'
        points.append((name, kind, point.x, point.y))

    for node_id, (lng, lat, names) in junctions.items():
        if degree[node_id] < 3 or not shapely.contains_xy(window, lng, lat):
            continue
        for a, b in combinations(sorted(names), 2):
            if a.removesuffix('辅路') == b.removesuffix('辅路'):
                continue
            points.append((f'{a}与{b}交叉口', '路口', lng, lat))

    # Group split ways before choosing a point. Project the length-weighted
    # centre back onto the line so even a curved street has a point on it.
    grouped = defaultdict(list)
    centres = [line.centroid.coords[0] for _, _, line in roads]
    for (name, kind, line), district in zip(roads, district_names(centres, districts)):
        grouped[name, kind, district].append(line)
    if city in STREET_ALIASES:
        name, parts = STREET_ALIASES[city]
        lines = [line for road, kind, line in roads if kind == '道路' and road in parts]
        if lines:
            grouped[name, '道路', 'combined'] = lines
    for (name, kind, _), lines in grouped.items():
        shape = shapely.MultiLineString(lines)
        point = nearest_points(shape, shape.centroid)[0]
        if window.covers(point):
            points.append((name, kind, point.x, point.y))
    return points, districts


def build(city, src):
    registry = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";console.log(JSON.stringify(regions))',
    ], cwd=ROOT))
    region = next(item for item in registry if item['id'] == city)
    (south, west), (north, east) = region['bounds']
    out = ROOT / 'public' / region['base'].lstrip('/')
    reserved = {row[0] for row in json.loads((out / 'places.json').read_text())}
    reserved.update(item['name'] for item in region['landmarks'])
    window = shapely.box(west, south, east, north)
    shapely.prepare(window)
    points, districts = extract(src, window, city)
    if not points:
        raise ValueError(f'No locations found in {city} bounds for {src}')
    areas = district_names([(x, y) for _, _, x, y in points], districts)
    rows = []
    seen = defaultdict(list)
    for (name, kind, lng, lat), district in zip(points, areas):
        if name in reserved:
            continue
        if kind in ('城市', '区县'):
            district = ''
        previous = seen[name, kind]
        if kind in ('城市', '区县', '街道', '乡镇') and previous:
            continue  # Prefer the OSM place node to a second polygon label.
        if any((x - lng)**2 + (y - lat)**2 < .003**2 for x, y in previous):
            continue
        previous.append((lng, lat))
        row = [name, round(lat, 5), round(lng, 5), kind]
        if district:
            row.append(district)
        rows.append(row)
    center = region['landmarks'][0]
    rows.sort(key=lambda row: (row[3], row[0], (row[1] - center['lat'])**2 + (row[2] - center['lng'])**2))
    raw = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
    data = gzip.compress(raw, compresslevel=9, mtime=0)
    with tempfile.NamedTemporaryFile(dir=out, delete=False) as tmp:
        tmp.write(data)
    path = Path(tmp.name)
    path.chmod(0o644)
    path.replace(out / 'locations.bin')
    print(city, len(rows), len(data), 'bytes', Counter(row[3] for row in rows))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    parser.add_argument('src', type=Path)
    args = parser.parse_args()
    build(args.city, args.src)
