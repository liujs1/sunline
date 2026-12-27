#!/usr/bin/env python3
"""Extract a city core from CNBH-10m (2020 estimates, in meters).

    uv run scripts/build-cnbh.py /tmp/tiles-cnbh.npz

Wanben Wu (2023), CNBH-10 m: A first Chinese building height at 10 m resolution.
https://doi.org/10.5281/zenodo.7923866 — CC BY 4.0.
The output is a UTM crop with missing pixels replaced by 0. Defaults to Beijing.
"""
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.26", "pillow>=10"]
# ///
import argparse
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
import struct
import subprocess
import tempfile

import numpy as np
from PIL import Image


# Sheet, UTM CRS, raster width and height, half-open 256-pixel tile ranges.
CROPS = {
    "beijing": ("X117Y39", 32650, 17560, 22243, range(9, 21), range(7)),
    "tianjin": ("X117Y39", 32650, 17560, 22243, range(37, 45), range(34, 42)),
    "shanghai": ("X121Y31", 32651, 19496, 22517, range(52, 60), range(30, 38)),
}
CACHE = Path(tempfile.gettempdir())


def read_range(url, path, offset, size):
    if path.exists() and path.stat().st_size == size:
        return path.read_bytes()
    payload = subprocess.check_output([
        "curl", "-fsSL", "--connect-timeout", "20", "--max-time", "120",
        "--retry", "3", "--range", f"{offset}-{offset + size - 1}", url,
    ])
    if len(payload) != size:
        raise ValueError(f"Unexpected byte count for {path.name}")
    path.write_bytes(payload)
    return payload


def decode_block(payload):
    # Each tile is independently LZW-compressed. Wrap it as a one-strip
    # Float32 TIFF for Pillow so the full 390-million-pixel image stays on disk.
    fields = {
        256: 256, 257: 256, 258: 32, 259: 5, 262: 1, 273: 0,
        277: 1, 278: 256, 279: len(payload), 339: 3,
    }
    fields[273] = 8 + 2 + 12 * len(fields) + 4
    header = b"II" + struct.pack("<HIH", 42, 8, len(fields))
    for tag, value in fields.items():
        field_type = 4 if tag in (273, 279) else 3
        header += struct.pack("<HHII", tag, field_type, 1, value)
    with Image.open(BytesIO(header + bytes(4) + payload)) as tile:
        values = np.asarray(tile)
        return np.where(np.isfinite(values) & (values > 0), values, 0)


def build(output, city="beijing"):
    sheet, epsg, width, height_px, cols, rows = CROPS[city]
    url = f"https://zenodo.org/records/7923866/files/CNBH10m_{sheet}.tif?download=1"
    prefix = f"tiles-cnbh-{sheet.split('Y')[1]}"
    # Read only the image directory and block offsets from the source GeoTIFF.
    header = read_range(url, CACHE / f"{prefix}-web.head", 0, 81920)
    Image.MAX_IMAGE_PIXELS = width * height_px
    with Image.open(BytesIO(header)) as src:
        tags = src.tag_v2
        if src.size != (width, height_px) or src.mode != "F" or epsg not in tags[34735]:
            raise ValueError("Unexpected CNBH image or coordinate system")
        if (tags[322], tags[323], tags[259], tags[317]) != (256, 256, 5, 1):
            raise ValueError("Unexpected TIFF tile layout")
        step = tags[33550][0]
        west, north = tags[33922][3:5]
        offsets, counts = tags[324], tags[325]
        stride = (src.width + 255) // 256

    def fetch_tile(pair):
        x, y = pair
        index = y * stride + x
        path = CACHE / f"{prefix}-{x}-{y}.lzw"
        return decode_block(read_range(url, path, offsets[index], counts[index]))

    height = np.empty((len(rows) * 256, len(cols) * 256), dtype=np.float32)
    cells = [(x, y) for y in rows for x in cols]
    with ThreadPoolExecutor(max_workers=6) as pool:
        for i, tile in enumerate(pool.map(fetch_tile, cells)):
            y, x = divmod(i, len(cols))
            height[y * 256:(y + 1) * 256, x * 256:(x + 1) * 256] = tile
    west += cols.start * 256 * step
    north -= rows.start * 256 * step
    np.savez(output, height=height, west=west, north=north, step=step, epsg=epsg)
    print(output, height.shape, "valid pixels:", np.count_nonzero(height))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    build(parser.parse_args().output)
