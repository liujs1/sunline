#!/usr/bin/env python3
"""Build light city-scale LOD from the configured regional building layers.

Run after building maps, buildings and streets: python scripts/build-city-overview.py
Each retained building uses its original footprint and height source.
"""
import gzip
import json
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile


ROOT = Path(__file__).resolve().parents[1]


def read_rows(path, pattern):
    for cell in sorted(path.glob(pattern)):
        with gzip.open(cell, 'rt', encoding='utf-8') as stream:
            yield from json.load(stream)


def building_rows(root, layers):
    for layer in layers:
        folder = root / layer
        for key, *_ in json.loads((folder / 'index.json').read_text()):
            with gzip.open(folder / (key + '.bin'), 'rt', encoding='utf-8') as stream:
                tile = json.load(stream)
            if isinstance(tile, dict):
                for row, details in zip(tile['rows'], tile['metadata'], strict=True):
                    yield row, details[:2]  # kind and minimum height
            else:
                for row in tile:
                    yield row, None


def buildings(root, targets, layers):
    # Preserve every tall building and one lower landmark per neighbourhood.
    # At wide zooms the client thins this list further in screen space.
    preset = {(round(p['lng'] * 1e6), round(p['lat'] * 1e6)) for p in targets}
    local = {}
    towers = []
    for row, details in building_rows(root, layers):
        x, y, height = row[:3]
        if height >= 30 or (x, y) in preset:
            towers.append((row, details))
        elif height >= 10:
            key = (x // 1750, y // 1450)
            if key not in local or height > local[key][0][2]:
                local[key] = (row, details)
    selected = sorted(towers + list(local.values()), key=lambda item: -item[0][2])
    metadata = {i: details for i, (_, details) in enumerate(selected) if details}
    return [row for row, _ in selected], metadata


def build(region):
    root = ROOT / 'public' / region['base'].lstrip('/')
    land, labels, streets = {}, {}, {}
    for row in read_rows(root / 'map', 'wide-*.bin'):
        if row[1] in ('water', 'wood', 'river', 'park'):
            land[row[0]] = row
        if row[1] in ('city', 'town', 'suburb', 'station') and row[2]:
            labels[row[0]] = row
    for row in read_rows(root / 'streets', '*.bin'):
        # Expressways, primary and secondary roads, railways. Street-level
        # service roads, walkways and ramps stay in their normal local tiles.
        if row[1] in (0, 1, 2, 8):
            streets[row[0]] = row
    blocks, metadata = buildings(root, region['targets'], region['buildingLayers'])
    bundle = {
        'buildings': blocks,
        'metadata': metadata,
        'streets': list(streets.values()),
        'land': list(land.values()),
        'labels': list(labels.values()),
    }
    payload = json.dumps(bundle, ensure_ascii=False, separators=(',', ':')).encode()
    with NamedTemporaryFile(dir=root, delete=False) as stream:
        stream.write(gzip.compress(payload, compresslevel=8, mtime=0))
    staging = Path(stream.name)
    staging.chmod(0o644)
    staging.replace(root / 'overview.bin')
    print(region['id'], {key: len(rows) for key, rows in bundle.items()}, (root / 'overview.bin').stat().st_size)


if __name__ == '__main__':
    registry = subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import {regions} from "./src/regions.js";import {extraTargets} from "./src/extra-targets.js";'
        'console.log(JSON.stringify(regions.map(({id,base,landmarks,buildingLayers})=>'
        '({id,base,buildingLayers,targets:landmarks.concat(extraTargets[id])}))))',
    ], cwd=ROOT)
    for city in json.loads(registry):
        build(city)
