#!/usr/bin/env python3
"""Remove CMAB false positives in OSM water polygons, retaining banks and islands.

After build-cmab.py and before building the roof, vegetation and overview layers:
    uv run scripts/filter-cmab-water.py tianjin /tmp/georeg-tianjin.osm.pbf
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["osmium>=4", "shapely>=2.1"]
# ///
import argparse
import gzip
import json
import math
from pathlib import Path
import shutil
import tempfile

import osmium
import shapely


ROOT = Path(__file__).resolve().parents[1]
# A footprint may overhang a bank or differ from the other survey by several
# metres. Only discard features for which water covers a clear majority.
MIN_FRACTION = 0.65


def water_polygons(src):
    factory = osmium.geom.WKBFactory()
    areas = (osmium.FileProcessor(str(src)).with_locations().with_areas()
             .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
             .with_filter(osmium.filter.TagFilter(('natural', 'water'), ('waterway', 'riverbank'),
                                                  ('landuse', 'reservoir'))))
    for area in areas:
        if area.tags.get('intermittent') == 'yes' or area.tags.get('location') == 'underground':
            continue
        try:
            shape = shapely.from_wkb(factory.create_multipolygon(area))
        except (RuntimeError, osmium.InvalidLocationError):
            continue
        if not shape.is_valid:
            shape = shapely.make_valid(shape)
        for part in shapely.get_parts(shape):
            if part.area > 0:
                yield part


def filter_tile(rows, envelope, water):
    nearby = water.query(envelope, predicate='intersects')
    if not len(nearby):
        return rows
    # Union pieces to avoid counting a relation's tagged outer way twice.
    mask = shapely.union_all(shapely.intersection(water.geometries[nearby], envelope))
    shapely.prepare(mask)
    shapes = [shapely.Polygon([((x + u) / 1e6, (y + v) / 1e6)
                               for u, v in zip(ring[::2], ring[1::2])])
              for x, y, height, source, name, radius, *ring in rows]
    remove = shapely.contains(mask, shapes)
    edge = shapely.intersects(mask, shapes) & ~remove
    if edge.any():
        partial = [shape for shape, within in zip(shapes, edge) if within]
        overlap = shapely.area(shapely.intersection(partial, mask))
        remove[edge] = overlap >= MIN_FRACTION * shapely.area(partial)
    return [row for row, drop in zip(rows, remove) if not drop]


def build(city, src):
    base = ROOT / 'public'
    if city != 'beijing':
        base = base / 'regions' / city
    target = base / 'cmab'
    water = shapely.STRtree(list(water_polygons(src)))
    if not len(water):
        raise ValueError('No mapped water bodies found')
    removed, retained = 0, 0
    with tempfile.TemporaryDirectory(dir=base) as work:
        out = Path(work) / 'cmab'
        out.mkdir()
        index = []
        for item in json.loads((target / 'index.json').read_text()):
            key, lng, lat, radius = item
            dx = radius / (110000 * math.cos(math.radians(lat)))
            dy = radius / 110000
            path = target / (key + '.bin')
            rows = json.loads(gzip.decompress(path.read_bytes()))
            keep = filter_tile(rows, shapely.box(lng - dx, lat - dy, lng + dx, lat + dy), water)
            removed += len(rows) - len(keep)
            retained += len(keep)
            if not keep:
                continue
            index.append(item)
            if len(rows) == len(keep):
                shutil.copyfile(path, out / path.name)
            else:
                raw = json.dumps(keep, separators=(',', ':'), allow_nan=False).encode()
                (out / path.name).write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))
        print(city, 'water objects', len(water), 'removed', removed, 'retained', retained)
        if not retained:
            raise ValueError('Empty CMAB package after filtering')
        credits = (target / 'credits.txt').read_text()
        if not removed and '水域复核' in credits:
            return
        with osmium.io.Reader(str(src)) as reader:
            timestamp = reader.header().get('osmosis_replication_timestamp')
        info = (f'水域复核采用 Geofabrik {timestamp} 的 OSM 水面，保留岛屿和内环。'
                f'剔除水面覆盖至少 {MIN_FRACTION:.0%} 的 {removed} 个体块，最终 {retained} 个，'
                f'共 {len(index)} 个瓦片。')
        (out / 'credits.txt').write_text(credits.replace('\n\n', '\n' + info + '\n\n', 1))
        (out / 'index.json').write_text(json.dumps(index, separators=(',', ':')))
        backup = Path(work) / 'previous'
        target.rename(backup)
        try:
            out.rename(target)
        except OSError:
            backup.rename(target)
            raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('city', choices=['beijing', 'shanghai', 'tianjin'])
    parser.add_argument('src', type=Path)
    args = parser.parse_args()
    build(args.city, args.src)
