#!/usr/bin/env python3
"""Build a local city package from a Geofabrik extract, CNBH and Mapzen terrain.

    uv run scripts/new-regions.py shanghai /tmp/shanghai-latest.osm.pbf
    uv run scripts/new-regions.py tianjin /tmp/tianjin-latest.osm.pbf

Node.js reads the map bounds, terrain tile ranges and landmark identifiers
directly from src/regions.js. Terrain tiles are cached in the temporary folder.
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.26", "pillow>=10", "osmium>=4", "shapely>=2.1", "pyproj>=3"]
# ///
import argparse
import json
from pathlib import Path
import runpy
import subprocess
import tempfile
from types import SimpleNamespace

import osmium


ROOT = Path(__file__).resolve().parents[1]


def xy_bounds(corners):
    (south, west), (north, east) = corners
    return west, south, east, north


def generator(name):
    script = Path(__file__).with_name(f'build-{name}.py')
    return runpy.run_path(str(script))['build']


def build(city, src):
    registry = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";console.log(JSON.stringify(regions))',
    ], cwd=ROOT))
    region = SimpleNamespace(**next(r for r in registry if r['id'] == city))
    corners = region.bounds
    region.bounds = xy_bounds(corners)
    region.urban = xy_bounds(region.terrainBounds[1])
    region.max_height = 632 if city == 'shanghai' else 597
    region.source = f'https://download.geofabrik.de/asia/china/{city}/'
    with osmium.io.Reader(str(src)) as reader:
        timestamp = reader.header().get('osmosis_replication_timestamp')

    # Publish the package together so a failed rebuild cannot mix tile sets.
    target = ROOT / 'public' / 'regions' / city
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT, prefix='.region-') as work:
        region.out = Path(work) / city
        crop = Path(work) / 'cnbh.npz'
        generator('cnbh')(crop, city)
        generator('map')(str(src), region=region)
        generator('buildings')(str(src), crop, region=region)
        generator('places')(str(src), region=region)
        generator('dem')(region=region)
        credits = [
            f'{region.name}中心城区及周边 · WGS84',
            f'西南角、东北角（纬度，经度）  {corners}',
            '道路、水域、绿地、地标、检索索引、建筑轮廓与楼层数据',
            '© OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright',
            f'Geofabrik {timestamp}  {region.source}',
            '各类楼高的来源与估算方式见 buildings/credits.txt。',
        ]
        (region.out / 'credits.txt').write_text('\n'.join(credits) + '\n', encoding='utf-8')
        terrain = [
            f'{region.name}地形晕渲与高程网格',
            'Mapzen Terrain Tiles. https://registry.opendata.aws/terrain-tiles/',
            'Global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey.',
            'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
            '公园与林地轮廓 © OpenStreetMap contributors, ODbL 1.0.',
            '解码并拼接 Terrarium 瓦片，制作地形晕渲图，利用城区低分位数过滤地表建筑干扰。',
            '下列瓦片起点包含，终点不含，顺序为缩放级别、左、右、上、下。',
            f'{city}.webp  {region.terrainTiles[0]}',
            f'urban.webp  {region.terrainTiles[1]}',
        ]
        (region.out / 'terrain' / 'credits.txt').write_text('\n'.join(terrain) + '\n', encoding='utf-8')
        backup = Path(work) / 'previous'
        if target.exists():
            target.rename(backup)
        try:
            region.out.rename(target)
        except OSError:
            if backup.exists():
                backup.rename(target)
            raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['shanghai', 'tianjin'])
    parser.add_argument('src', type=Path)
    args = parser.parse_args()
    build(args.city, args.src)
