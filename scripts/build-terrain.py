#!/usr/bin/env python3
"""Rebuild the local, north-up EPSG:3857 relief layers. Run via uv run scripts/build-terrain.py.

The inputs are public Mapzen Terrain Tiles, not rendered basemap images.
See public/terrain/credits.txt for licenses and the processing summary.
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.26", "pillow>=10"]
# ///
from concurrent.futures import ThreadPoolExecutor
from math import atan, degrees, pi, sinh
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from PIL import Image

DEST = Path(__file__).resolve().parents[1] / "public" / "terrain"
CACHE = Path(tempfile.gettempdir()) / "geo-map-terrain-cache"
TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium"
# Half-open XYZ tile ranges. One pixel represents about 59 m / 29 m in Beijing.
AREAS = {
    "beijing": (11, 1680, 1694, 766, 782),
    "urban": (12, 3368, 3376, 1549, 1555),
}


def fetch(address):
    z, x, y = address
    path = CACHE / f"{z}-{x}-{y}.png"
    if not path.exists():
        part = path.with_suffix(".partial")
        subprocess.run([
            "curl", "-fsS", "--connect-timeout", "15", "--max-time", "40",
            "--retry", "3", "-o", str(part), f"{TILES}/{z}/{x}/{y}.png",
        ], check=True)
        with Image.open(part) as im:
            if im.size != (256, 256) or im.mode != "RGB":
                raise ValueError(f"Unexpected Terrarium tile {address}")
            im.verify()
        part.replace(path)
    with Image.open(path) as im:
        r, g, b = np.asarray(im, dtype=np.float32).transpose(2, 0, 1)
        return r * 256 + g + b / 256 - 32768


def smooth(dem, scale):
    """Low-pass the full mosaic, never individual tiles, to avoid shaded seams."""
    h, w = dem.shape
    reduced = Image.fromarray(dem).resize((w // scale, h // scale), Image.Resampling.BILINEAR)
    return np.asarray(reduced.resize((w, h), Image.Resampling.BICUBIC))


def relief(dem, meters):
    # Keep terrain features at similar physical scales in the two layers.
    factor = 2 if meters < 40 else 1
    local = smooth(dem, factor * 2)
    broad = smooth(dem, factor * 8)
    elev = local * .7 + broad * .3
    # Overhead light from the northwest. Soft saturation keeps dark flanks legible.
    def illumination(h):
        dy, dx = np.gradient(h)
        return np.tanh((dx * .78 + dy * .63) * 3.7 / meters)

    light = .48 * illumination(dem) + .34 * illumination(local) + .18 * illumination(broad)
    # Suppress SRTM surface noise in the urban plain, keep subtler valley shading.
    hills = np.clip((broad - 65) / 130, 0, 1)
    shade = (20 + hills * 21) * light + np.clip((local - broad) * .09, -10, 10)
    # Sparse, soft contours only on hillsides, not on buildings or floodplains.
    grad = np.hypot(*np.gradient(local))
    dist = np.abs((local + 100) % 200 - 100)
    shade -= 9 * hills * np.clip(1 - dist / (2 + .9 * grad), 0, 1)

    heights = [0, 40, 80, 140, 280, 520, 880, 1300, 1750, 2300]
    colors = [
        (240, 238, 227), (232, 235, 223), (225, 232, 217), (207, 223, 199),
        (186, 213, 183), (165, 198, 171), (159, 185, 155), (175, 188, 151),
        (202, 198, 164), (226, 215, 190),
    ]
    out = np.empty((*dem.shape, 3), dtype=np.uint8)
    for i, channel in enumerate(zip(*colors)):
        tone = np.interp(elev, heights, channel)
        out[..., i] = np.clip(tone + shade * (1.05, 1, .9)[i], 0, 255)
    return out


def render(name, z, left, right, top, bottom, dest=DEST):
    nx, ny = right - left, bottom - top
    addresses = [(z, x, y) for y in range(top, bottom) for x in range(left, right)]
    dem = np.empty((ny * 256, nx * 256), dtype=np.float32)
    with ThreadPoolExecutor(max_workers=6) as pool:
        for i, tile in enumerate(pool.map(fetch, addresses)):
            row, col = divmod(i, nx)
            dem[row * 256:(row + 1) * 256, col * 256:(col + 1) * 256] = tile

    # Pad each strip so low-pass filtering sees the same neighbors at its edges.
    h, w = dem.shape
    img = Image.new("RGB", (w, h))
    for start in range(0, h, 512):
        end = min(start + 512, h)
        a, b = max(start - 64, 0), min(end + 64, h)
        lat = pi * (1 - 2 * (top + (start + end) / 512) / 2**z)
        meters = 40075016.686 / (256 * 2**z * np.cosh(lat))
        pixels = relief(dem[a:b], meters)
        img.paste(Image.fromarray(pixels[start - a:end - a]), (0, start))

    if name == "urban":
        # Fade into the regional layer rather than showing the rectangular edge.
        y, x = np.ogrid[:h, :w]
        edge = np.minimum(np.minimum(y, h - y - 1), np.minimum(x, w - x - 1))
        t = np.clip(edge / 128, 0, 1)
        img.putalpha(Image.fromarray((255 * t * t * (3 - 2 * t)).astype(np.uint8)))

    path = dest / f"{name}.webp"
    img.save(path, quality=93 if name == "urban" else 86, method=6)

    def corner(x, y):
        return [degrees(atan(sinh(pi * (1 - 2 * y / 2**z)))), x * 360 / 2**z - 180]

    print(name, img.size, path.stat().st_size, [corner(left, bottom), corner(right, top)])


if __name__ == "__main__":
    DEST.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    for name, area in AREAS.items():
        render(name, *area)
