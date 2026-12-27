#!/usr/bin/env python3
"""Build the complete local candidate index for one map region.

Usage: uv run scripts/build-candidates.py beijing /tmp/geo-bj.osm.pbf
Run after the city's buildings, streets and terrain have been generated.
OSM © OpenStreetMap contributors, ODbL 1.0. Height sources and DEM credits
are retained in the corresponding buildings, streets and terrain directories.
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["osmium>=4", "shapely>=2.1"]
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

import osmium
import shapely
from shapely.affinity import scale

ROOT = Path(__file__).resolve().parents[1]
GEOMETRY = osmium.geom.WKBFactory()
STEP = 1_000_000
FEATURES = ('peak', 'hill', 'saddle', 'viewpoint', 'trailhead', 'trail')
RESTRICTED = {'private', 'no', 'customers', 'permit', 'military', 'residents', 'destination', 'use_sidepath'}
TRAILS = {'path', 'footway', 'steps', 'track', 'bridleway'}
POOR_TRAIL = re.compile(r'非成熟|危险|断头路|不通|禁行|禁止|封闭|未开放|巡线|防火隔离带|废弃')


def node(code, data):
    result = subprocess.run(['node', '--input-type=module', '-e', code], cwd=ROOT,
                            input=json.dumps(data, separators=(',', ':')), capture_output=True,
                            text=True, check=True)
    return json.loads(result.stdout)


def registry(city):
    return node("""
        import { readFileSync } from 'node:fs';
        import { regions } from './src/regions.js';
        import { bridgeTargets, extraTargets } from './src/extra-targets.js';
        const city = JSON.parse(readFileSync(0, 'utf8'));
        const region = regions.find(r => r.id === city);
        console.log(JSON.stringify({ ...region, bridges: bridgeTargets[city], extras: extraTargets[city] }));
    """, city)


def elevations(region, points):
    # Reuse the app's bilinear interpolation and seam blending exactly. The
    # four surrounding samples measure local relief; none become candidates.
    return node("""
        import { readFileSync } from 'node:fs';
        import { loadElevation } from './src/elevation.js';
        const [base, points] = JSON.parse(readFileSync(0, 'utf8'));
        globalThis.fetch = async url => new Response(readFileSync('public' + url));
        const elevation = await loadElevation({ base });
        console.log(JSON.stringify(points.map(([x, y]) => {
          const lat = y / 1e7, lng = x / 1e7;
          const h = elevation(lat, lng);
          if (h === null) return null;
          const dy = 450 / 111100;
          const dx = 450 / (111320 * Math.cos(lat * Math.PI / 180));
          const heights = [h, elevation(lat - dy, lng), elevation(lat + dy, lng),
                           elevation(lat, lng - dx), elevation(lat, lng + dx)].filter(Number.isFinite);
          return [Math.round(h * 10), Math.round(Math.max(...heights) - Math.min(...heights))];
        })));
    """, [region['base'], points])


class Labels:
    """Intern the label and its provenance once, including repeated road names."""
    def __init__(self):
        self.values = [('', 'unnamed')]
        self.ids = {}

    def add(self, text, source='osm'):
        text = text.strip()
        if not text:
            return 0
        key = (text, source)
        if key not in self.ids:
            self.ids[key] = len(self.values)
            self.values.append(key)
        return self.ids[key]


def osm_features(src, region):
    (south, west), (north, east) = region['bounds']
    presets = {p['source'].split('.org/')[-1]: p for p in region['landmarks']}
    courtyards, addresses, sites, trail_nodes = {}, {}, [], {}
    objects = (osmium.FileProcessor(str(src)).with_locations().with_areas()
               .with_filter(osmium.filter.EntityFilter(osmium.osm.NODE | osmium.osm.WAY | osmium.osm.AREA))
               .with_filter(osmium.filter.KeyFilter('natural', 'tourism', 'highway', 'mountain_pass', 'building')))
    for obj in objects:
        tags = obj.tags
        if obj.is_area():
            if not tags.get('building'):
                continue
            number, street = tags.get('addr:housenumber'), tags.get('addr:street')
            if not obj.num_rings()[1] and not (number and street):
                continue
            try:
                polygons = shapely.from_wkb(GEOMETRY.create_multipolygon(obj))
            except (RuntimeError, osmium.InvalidLocationError):
                continue
            tag = ('way/' if obj.from_way() else 'relation/') + str(obj.orig_id())
            for polygon in polygons.geoms:
                if tag in presets:
                    p = presets[tag]
                    center = round(p['lng'] * STEP), round(p['lat'] * STEP)
                else:
                    center = tuple(round(v * STEP) for v in polygon.centroid.coords[0])
                if polygon.interiors:
                    courtyards[center] = scale(polygon, STEP, STEP, origin=(0, 0))
                if number and street:
                    addresses[center] = street + number + ('号' if number.isdigit() else '')
            continue

        natural = tags.get('natural')
        highway = tags.get('highway')
        if tags.get('tourism') == 'viewpoint':
            feature = 'viewpoint'
        elif natural in ('peak', 'hill', 'saddle'):
            feature = natural
        elif tags.get('mountain_pass') == 'yes':
            feature = 'saddle'
        elif highway == 'trailhead':
            feature = 'trailhead'
        elif obj.is_way() and highway in TRAILS:
            feature = 'trail'
        else:
            continue
        if (tags.get('foot', tags.get('access')) in RESTRICTED or tags.get('indoor') == 'yes'
                or tags.get('tunnel') not in (None, 'no') or tags.get('location') == 'underground'):
            continue
        name = tags.get('name:zh') or tags.get('name') or ''
        if feature == 'trail':
            if (tags.get('bridge') not in (None, 'no') or tags.get('area') == 'yes'
                    or tags.get('trail_visibility') in ('bad', 'horrible', 'no')
                    or tags.get('informal') == 'yes' or POOR_TRAIL.search(name)):
                continue
            if highway in ('track', 'bridleway') and tags.get('foot') not in ('yes', 'designated', 'permissive'):
                continue
            # Keep actual mapped nodes. A junction shared by multiple ways
            # gets one position, preferring a named path.
            for ref in obj.nodes:
                if not ref.location.valid():
                    continue
                x, y = ref.lon, ref.lat
                if west <= x <= east and south <= y <= north:
                    if ref.ref not in trail_nodes or (name and not trail_nodes[ref.ref][3]):
                        trail_nodes[ref.ref] = (round(x * 1e7), round(y * 1e7), ref.ref, name, obj.id)
            continue
        if obj.is_node():
            x, y = obj.location.lon, obj.location.lat
        else:
            try:
                path = shapely.from_wkb(GEOMETRY.create_linestring(obj))
            except (RuntimeError, osmium.InvalidLocationError):
                continue
            spot = shapely.Polygon(path).representative_point() if path.is_ring else path.interpolate(0.5, normalized=True)
            x, y = spot.coords[0]
        if west <= x <= east and south <= y <= north:
            tagged = tags.get('ele', '').strip().removesuffix('m')
            ele = float(tagged) if re.fullmatch(r'-?\d{1,4}(?:\.\d+)?', tagged) else None
            sites.append((round(x * 1e7), round(y * 1e7), obj.id, name, feature, int(obj.is_way()), ele))
    return courtyards, addresses, sites, trail_nodes


def mountains(region, sites, trail_nodes, labels):
    points = sites + [(*pt[:4], 'trail', 0, None) for pt in trail_nodes.values()]
    elevation = elevations(region, [(p[0], p[1]) for p in points])
    peaks = [(s[0], s[1]) for s in sites if s[4] in ('peak', 'hill')]
    result, highest = [], {}
    occupied = set()
    for (x, y, osm_id, name, feature, way, ele), heights in zip(points, elevation):
        if heights is None:
            continue
        altitude, relief = heights
        # Mapped peaks and viewpoints are independent of their elevation.
        # Sample additional trail nodes only in hilly terrain. A ~130 m cell
        # keeps one high trail point and gives mapped features precedence.
        cell = x // 15000, y // 12000
        if feature == 'trail':
            if cell in occupied:
                continue
            if region['id'] == 'beijing':
                if altitude < 900 or relief < 18:
                    continue
            # Near sea level, taller buildings can contribute to the DEM.
            # Require an OSM hill or peak within approximately 500 metres.
            elif (altitude < 100 or relief < 8 or not any(
                    (x - px)**2 + (y - py)**2 < 50000**2 for px, py in peaks)):
                continue
            candidate = (altitude, bool(name), -osm_id, x, y, name)
            if cell not in highest or candidate > highest[cell]:
                highest[cell] = candidate
        else:
            occupied.add(cell)
            result.append([x, y, osm_id, FEATURES.index(feature), altitude, labels.add(name), way, ele])
    for altitude, _, negative_id, x, y, name in highest.values():
        way_id = trail_nodes[-negative_id][4]
        result.append([x, y, -negative_id, FEATURES.index('trail'), altitude, labels.add(name), 0, None, way_id])
    return result


def tile_rows(folder):
    for entry in json.loads((folder / 'index.json').read_text()):
        key = entry if isinstance(entry, str) else entry[0]
        with gzip.open(folder / (key + '.bin'), 'rt') as handle:
            yield from json.load(handle)


def roofs(folder, region, labels, courtyards, addresses):
    (south, west), (north, east) = region['bounds']
    bounds = shapely.box(west * STEP, south * STEP, east * STEP, north * STEP)
    names = {(round(p['lng'] * STEP), round(p['lat'] * STEP)): p['name']
             for p in region['landmarks'] + region['extras']}
    result = []
    for row in tile_rows(folder):
        x, y, height, source, name, radius = row[:6]
        coords = [(x + row[i], y + row[i + 1]) for i in range(6, len(row), 2)]
        outer = shapely.Polygon(coords)
        polygon = outer
        if (x, y) in courtyards:
            polygon = outer.intersection(courtyards[x, y])
        center = (x, y)
        if center in names:
            label = labels.add(names[center], 'preset')
        elif name:
            label = labels.add(name)
        else:
            label = labels.add(addresses.get(center, ''), 'address')
        # Stable ID components are the original tile deduplication key.
        # Store an extra tenth-microdegree offset only for off-centre roofs.
        item = [x, y, radius, height, source, label]
        if not shapely.contains_xy(polygon, x, y) or not shapely.contains_xy(bounds, x, y):
            polygon = polygon.intersection(bounds)
            if polygon.geom_type != 'Polygon':
                polygon = max((g for g in shapely.get_parts(polygon) if g.area > 0), key=lambda g: g.area)
            p = shapely.maximum_inscribed_circle(polygon, tolerance=1).coords[0]
            dx, dy = round((p[0] - x) * 10), round((p[1] - y) * 10)
            if not shapely.contains_xy(polygon, x + dx / 10, y + dy / 10):
                raise ValueError(f'Invalid rooftop point {x}, {y}')
            item.extend([dx, dy])
        result.append(item)
    return result


def centerline(row):
    x = y = 0
    points = []
    for dx, dy in zip(row[7::2], row[8::2]):
        x += dx
        y += dy
        points.append((x / STEP, y / STEP))
    return shapely.LineString(points)


def bridges(folder, region, labels):
    (south, west), (north, east) = region['bounds']
    bounds = shapely.box(west, south, east, north)
    metres_x = 111320 * math.cos(math.radians((south + north) / 2))
    metres_y = 111100
    presets = {b['streetId']: b['name'] for b in region['bridges']}
    roads, names, seen, decks = [], [], set(), []
    for row in tile_rows(folder):
        osm_id, kind, name, _, height = row[:5]
        if osm_id in seen:
            continue
        seen.add(osm_id)
        if height > 0:
            decks.append(row)
        elif name and kind <= 3:
            roads.append(centerline(row))
            names.append(name)
    streets = shapely.STRtree(roads)
    result = {'bridge': [], 'footbridge': []}
    for row in decks:
        osm_id, kind, name, width, height, layer, source = row[:7]
        path = centerline(row).intersection(bounds)
        if osm_id in presets:
            label = labels.add(presets[osm_id], 'preset')
        elif not name and kind == 9:
            crossings = streets.query(path, predicate='crosses')
            road = names[min(crossings)] if len(crossings) else ''
            label = labels.add(road + '上方天桥' if road else '', 'crossing')
        else:
            label = labels.add(name)
        category = 'footbridge' if kind == 9 else 'bridge'
        spacing = 50 if kind == 9 else 90
        sample = 0
        for line in shapely.get_parts(path):
            if line.geom_type != 'LineString' or line.is_empty:
                continue
            metric = scale(line, metres_x, metres_y, origin=(0, 0))
            count = max(1, math.ceil(metric.length / spacing))
            for i in range(count):
                p = metric.interpolate((i + 0.5) / count, normalized=True)
                x, y = round(p.x / metres_x * 1e7), round(p.y / metres_y * 1e7)
                result[category].append([x, y, osm_id, sample, kind, width, height, layer, source, label])
                sample += 1
    return result


def build(city, src):
    region = registry(city)
    root = ROOT / 'public' / region['base'].lstrip('/')
    labels = Labels()
    courtyards, addresses, sites, paths = osm_features(src, region)
    print(city, 'OSM courtyards / addresses / features / trail nodes:',
          len(courtyards), len(addresses), len(sites), len(paths), flush=True)
    mountain = mountains(region, sites, paths, labels)
    del paths
    data = {
        'version': 1, 'city': city, 'names': labels.values,
        'credits': ['© OpenStreetMap contributors (ODbL 1.0)', 'Mapzen / USGS DEM',
                    'Building and street heights: see buildings/credits.txt and streets/credits.txt'],
        'coverage': [
            '仅含城市底图范围内的本地 OSM 楼宇、架空道路、山峰、观景点等。位置与高度不代表通行权限。',
            '每个楼宇分片轮廓取一个内部点；按原始 OSM 内院修正。楼高含资料、楼层、遥感或用途估计。',
            '人行天桥按不超过 50 米、其余架空道路及轨道按不超过 90 米的间距取中心线点。同一街道可有多个点。',
            '未命名天桥可依相交道路标注。山地步道选取有地形起伏的 OSM 路径节点，约 130 米网格内保留高点。',
            '山地 elevation 为本地 DEM 地面海拔，osmElevation 保留可解析的 OSM 海拔标注。单位均为米。',
        ],
        'mountain': mountain,
        'roof': roofs(root / 'buildings', region, labels, courtyards, addresses),
        **bridges(root / 'streets', region, labels),
    }
    print(city, 'features', dict(Counter(FEATURES[p[3]] for p in mountain)), flush=True)
    for kind in ('roof', 'footbridge', 'bridge', 'mountain'):
        rows = data[kind]
        print(city, kind, len(rows), 'labelled', sum(bool(row[5 if kind in ('roof', 'mountain') else 9])
                                                    for row in rows), flush=True)
    raw = json.dumps(data, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
    payload = gzip.compress(raw, compresslevel=7, mtime=0)
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as file:
        file.write(payload)
    stage = Path(file.name)
    stage.chmod(0o644)
    stage.replace(root / 'candidates.bin')
    print(city, len(payload), 'compressed bytes', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    parser.add_argument('src', type=Path)
    args = parser.parse_args()
    build(args.city, args.src)
