"""Build the offline search list: python scripts/build-places.py beijing-latest.osm.pbf

Requires Python 3.12, osmium, shapely and Node.js. Source: OpenStreetMap
contributors, ODbL, https://download.geofabrik.de/asia/china/beijing.html.
"""
import json
from pathlib import Path
import re
import subprocess
import sys

import osmium
import shapely


ROOT = Path(__file__).resolve().parents[1]
GEOM = osmium.geom.WKBFactory()

# Search for familiar names as well as the full name recorded on the map.
LABELS = {
    '中国国际贸易中心三期A座': '国贸三期A座（中国国际贸易中心三期A座）',
    '国贸三期B': '国贸三期B座',
    '故宫': '故宫（紫禁城）',
}
SPECIFIC = {
    'way/425993664': '北京钟楼',
    'relation/12731810': '北京大兴国际机场航站楼',
    'way/671269855': '北京电视台（北京电视中心）',
}
NOISE = re.compile(
    r'敌台|烽火台|界碑|文保碑|普查登记|保护标志|登记牌|停车场|出入口|售票处|卫生间|'
    r'配电|变电|水泵|泵站|锅炉房|宿舍|食堂|垃圾|施工|在建|^未命名|断崖|'
    r'^[A-Za-z\d东西南北甲乙丙丁]+[栋座区楼排]$|'
    r'([零一二三四五六七八九十百d]+号[楼院]|[东西南北]?[一二三四五六七八九十d]+楼)$'
)
BUILDING = re.compile(
    r'大厦|大楼|广场|中心|商场|百货|大酒店|大饭店|写字楼|产业园|科技园|商务园|'
    r'博物馆|美术馆|图书馆|音乐厅|纪念馆|体育馆|展览馆|剧院|SOHO|SKP|'
    r'(殿|阁|亭|塔|寺|庙|宫|堂|城楼|箭楼|牌楼|会馆|故居|王府|教堂|大桥|跳台)$',
    re.I,
)
GENERIC = set('白塔 钟塔 钟楼 观景台 观景亭 观景塔 观鸟台 观鸟塔 假山 牌楼 山门 北门 南门 '
              '东门 西门 大门 入口 出口 正门 山顶 亭子 图书馆 体育馆 大礼堂 会议中心 '
              '艺术中心 会展中心 公园 正殿 后殿 前殿 东殿 西殿 大殿 景观 过山车 航站楼 '
              '展览馆 博物馆 游客中心 游客服务中心 活动中心 购物中心 综合楼 办公楼 '
              '大雄宝殿 天王殿 观音殿 玉皇殿 中心花园 纪念碑 纪念馆 纪念塔'.split())


def classify(t, name):
    """Return a relevance tier and an unambiguous display name."""
    if t.get('railway') == 'station':
        if t.get('station') in ('subway', 'light_rail', 'monorail') or t.get('subway') == 'yes':
            return 70, name if name.endswith('地铁站') else name + '地铁站'
        return 75, name if name.endswith('站') else name + '站'
    if name in LABELS or (t.get('wikidata') and (
            t.get('tourism') or t.get('building') or t.get('historic')
            or t.get('landuse') in ('retail', 'commercial'))):
        return 95, name
    if t.get('tourism') in ('museum', 'gallery', 'theme_park', 'zoo', 'aquarium'):
        return 85, name
    if (t.get('amenity') in ('university', 'college', 'theatre', 'arts_centre', 'library')
            or t.get('shop') in ('mall', 'department_store')
            or t.get('leisure') in ('stadium', 'park', 'nature_reserve', 'sports_centre')
            or t.get('aeroway') in ('aerodrome', 'terminal')
            or t.get('building') == 'train_station'
            or t.get('landuse') == 'winter_sports'):
        return 80, name
    if (t.get('building') or t.get('landuse') in ('retail', 'commercial')) and BUILDING.search(name):
        return 77, name
    if (t.get('historic') in ('palace', 'castle', 'city_gate', 'temple', 'monument', 'bridge')
            or t.get('place') == 'square' or t.get('amenity') == 'place_of_worship'
            or t.get('tourism') in ('attraction', 'viewpoint')):
        return 65, name
    if (t.get('natural') == 'peak' or t.get('water') in ('lake', 'reservoir')
            or (t.get('natural') == 'water' and name.endswith(('湖', '水库', '海')))
            or t.get('leisure') in ('garden', 'resort', 'water_park')
            or t.get('man_made') in ('bridge', 'observatory', 'ceremonial_gate')):
        return 60, name
    if (t.get('building') in ('commercial', 'office', 'retail', 'hotel')
            or t.get('place') in ('neighbourhood', 'quarter') and not name.endswith(('村', '小区', '社区'))):
        return 50, name
    return 0, name


def beijing_boundary(src):
    # Geofabrik clips a distant exclave of Xicheng. Assemble the closed
    # rings present in this extract, even when the full relation is incomplete.
    ids = {m.ref for rel in osmium.FileProcessor(src, osmium.osm.RELATION)
           if rel.id == 912940 for m in rel.members if m.type == 'w'}
    ways = (osmium.FileProcessor(src).with_locations()
            .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
            .with_filter(osmium.filter.IdFilter(ids)))
    lines = [shapely.from_wkb(GEOM.create_linestring(w)) for w in ways]
    city = shapely.build_area(shapely.MultiLineString(lines))
    if not shapely.contains_xy(city, 116.39, 39.91):
        raise ValueError('Missing Beijing city boundary in the provided PBF.')
    shapely.prepare(city)
    return city


def build(src, region=None):
    presets = region.landmarks if region else json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import { landmarks } from "./src/landmarks.js";console.log(JSON.stringify(landmarks))',
    ], cwd=ROOT))
    reserved = {s for p in presets for s in [p['name'], *p['aliases']]}
    reserved_ids = {p['source'].split('.org/')[-1] for p in presets}
    candidates = []
    city = shapely.box(*region.bounds) if region else beijing_boundary(src)
    center = (presets[0]['lng'], presets[0]['lat']) if region else (116.39, 39.91)
    objects = (osmium.FileProcessor(src).with_locations().with_areas()
               .with_filter(osmium.filter.KeyFilter('name', 'name:zh')))
    for obj in objects:
        if obj.is_relation() or (obj.is_way() and obj.is_closed()):
            continue  # Closed ways and multipolygon relations are processed as areas.
        t = obj.tags
        raw = (t.get('name:zh') or t.get('name')).split(';')[0].strip()
        if not 2 <= len(raw) <= 28 or not re.search(r'[\u3400-\u9fff]', raw) or NOISE.search(raw):
            continue
        key = (('way/' if obj.from_way() else 'relation/') + str(obj.orig_id())
               if obj.is_area() else f'{obj.type_str()}/{obj.id}')
        tier, name = (100, SPECIFIC[key]) if key in SPECIFIC else classify(t, raw)
        if not tier or name in reserved or name in GENERIC or key in reserved_ids:
            continue
        try:
            if obj.is_area():
                geom = shapely.from_wkb(GEOM.create_multipolygon(obj))
            elif obj.is_node():
                geom = shapely.Point(obj.location.lon, obj.location.lat)
            else:
                geom = shapely.from_wkb(GEOM.create_linestring(obj))
        except (RuntimeError, osmium.InvalidLocationError):
            continue
        if geom.is_empty:
            continue
        p = geom.centroid
        if geom.area > .00001 and not geom.contains(p):
            p = geom.representative_point()
        # Prefer a named footprint over a duplicate POI or a transit platform.
        # The main Daxing terminal straddles the Beijing–Hebei airport site.
        if key != 'relation/12731810' and not shapely.contains_xy(city, p.x, p.y):
            continue
        distance = (p.y - center[1]) ** 2 + ((p.x - center[0]) * .77) ** 2
        candidates.append((tier, geom.area, -distance, name, p.y, p.x))

    places = {}
    for _, _, _, name, lat, lng in sorted(candidates, reverse=True):
        label = LABELS.get(name, name)
        if label not in places:
            places[label] = [label, round(lat, 5), round(lng, 5)]
    result = json.dumps(list(places.values()), ensure_ascii=False, separators=(',', ':'))
    out = (region.out if region else ROOT / 'public') / 'places.json'
    out.parent.mkdir(exist_ok=True)
    out.write_text(result, encoding='utf-8')
    print(len(places), 'places,', out.stat().st_size, 'bytes')


if __name__ == '__main__':
    build(sys.argv[1])
