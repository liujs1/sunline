#!/usr/bin/env python3
"""Build the offline 3D terrain. Run with uv run scripts/build-dem.py.

Uses the same public Mapzen/USGS inputs as build-terrain.py and local
OpenStreetMap park/wood footprints (© OSM contributors, ODbL) as a mask.
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.26", "pillow>=10"]
# ///
import gzip
import json
from pathlib import Path
import runpy
import struct

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

terrain = runpy.run_path(str(Path(__file__).with_name("build-terrain.py")))
terrain["CACHE"].mkdir(parents=True, exist_ok=True)
smooth = terrain["smooth"]
destination = terrain["DEST"] / "dem.bin"


def mosaic(area):
    z, left, right, top, bottom = terrain["AREAS"][area]
    return np.block([
        [terrain["fetch"]((z, x, y)) for x in range(left, right)]
        for y in range(top, bottom)
    ])


def regional_ground(dem):
    # Reduce the regional mosaic to ~180 m cells. Average out surface clutter
    # in the lowlands, retaining the original profile of mountain ridges.
    h, w = dem.shape
    size = (w // 256 * 84, h // 256 * 84)
    reduced = np.asarray(Image.fromarray(dem).resize(size, Image.Resampling.BILINEAR))
    broad = smooth(reduced, 3)
    slope_weight = np.clip((broad - 60) / 55, 0, 1)
    return broad + (reduced - broad) * slope_weight


def green_space_mask(shape):
    # Large park perimeters include small buildings on natural hills, such as
    # the pavilions on Jingshan. Ignore holes and strips narrower than ~175 m.
    z, left, right, top, bottom = terrain["AREAS"]["urban"]
    mask = Image.new("L", shape[::-1])
    brush = ImageDraw.Draw(mask)
    seen = set()
    for x in range(left, right):
        for y in range(top, bottom):
            path = destination.parent.parent / "map" / f"city-{x}-{y}.bin"
            if not path.exists():  # Terrain can extend past the edge of the map.
                continue
            with gzip.open(path, "rt", encoding="utf8") as stream:
                features = json.load(stream)
            for fid, kind, _, ring, *_ in features:
                if kind not in ("wood", "park") or fid in seen:
                    continue
                seen.add(fid)
                # Map cells use delta-coded zoom-18 pixels.
                points = np.reshape(ring, (-1, 2)).cumsum(axis=0) / 2**(18 - z)
                points -= [left * 256, top * 256]
                if np.min(np.ptp(points, axis=0)) >= 6:
                    brush.polygon(points.ravel().tolist(), fill=255)
    return np.asarray(mask.filter(ImageFilter.GaussianBlur(1.4)), dtype=np.float32) / 255


def urban_ground(dem):
    # SRTM includes trees and roofs. Estimate street level from the lower
    # quartile in ~470 m blocks and limit individual spikes on the plain.
    h, w = dem.shape
    blocks = dem.reshape(h // 16, 16, w // 16, 16)
    quartile = np.quantile(blocks, .25, axis=(1, 3)).astype(np.float32)
    low = Image.fromarray(smooth(quartile, 2))
    baseline = np.asarray(low.resize((w, h), Image.Resampling.BICUBIC))
    streets = smooth(np.clip(dem, baseline - 5, baseline + 3), 4)

    park_hills = green_space_mask(dem.shape) * np.clip((smooth(dem, 3) - baseline - 3) / 7, 0, 1)
    weight = np.maximum(park_hills, np.clip((baseline - 75) / 55, 0, 1))
    natural = smooth(dem, 2) * .4 + dem * .6
    return streets * (1 - weight) + natural * weight


def encode(area, heights, unit):
    z, left, right, top, _ = terrain["AREAS"][area]
    h, w = heights.shape
    header = struct.pack("<7H", z, left, top, w, h, w // (right - left), unit)
    samples = np.rint(heights / unit).astype("<i2")
    samples[:, 1:] = np.diff(samples, axis=1)
    return header + samples.tobytes()


def build(region=None):
    global destination
    name = region.id if region else "beijing"
    if region:
        destination = region.out / "terrain" / "dem.bin"
        destination.parent.mkdir(parents=True, exist_ok=True)
        terrain["AREAS"] = dict(zip((name, "urban"), region.terrainTiles))
        for layer, area in terrain["AREAS"].items():
            terrain["render"](layer, *area, dest=destination.parent)
    regional = encode(name, regional_ground(mosaic(name)), 2)
    urban = encode("urban", urban_ground(mosaic("urban")), 1)
    data = gzip.compress(regional + urban, compresslevel=9, mtime=0)
    destination.write_bytes(data)
    print(destination, len(data), "bytes")


if __name__ == "__main__":
    build()
