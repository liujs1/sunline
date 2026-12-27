# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pillow", "openexr>=3.3"]
# ///
"""Build the offline sky. See public/stars/credits.txt for sources and licences."""

import csv
import gzip
import struct
import sys
from pathlib import Path

import numpy as np
import OpenEXR
from PIL import Image


def catalogue(path):
    stars = []
    with gzip.open(path, "rt", encoding="utf-8") as source:
        for row in csv.DictReader(source):
            if row["id"] == "0" or float(row["mag"]) > 8:
                continue
            # J2000 radians, visual magnitude in tenths, B-V in fortieths.
            stars.append((
                float(row["rarad"]), float(row["decrad"]),
                round(float(row["mag"]) * 10),
                min(127, max(-128, round(float(row["ci"] or 0.5) * 40))),
            ))
    if len(stars) < 30000:
        raise ValueError("Unexpectedly short HYG catalogue")
    stars.sort(key=lambda star: star[2])
    return b"".join(struct.pack("<ffbb", *star) for star in stars)


def build(hyg, milky_way, moon):
    output = Path(__file__).resolve().parents[1] / "public" / "stars"
    output.mkdir(exist_ok=True)
    data = catalogue(hyg)
    (output / "hyg.bin").write_bytes(gzip.compress(data, mtime=0))
    print(f"{len(data) // 10:,} stars")

    # Preserve the plate carrée projection and the central meridian of both maps.
    sky = OpenEXR.File(milky_way).channels()["RGB"].pixels.astype(np.float32)
    rgb = 255 * np.clip((sky - 0.004) * 2.0, 0, 1) ** 0.65
    Image.fromarray(rgb.astype(np.uint8)).resize((2048, 1024), Image.Resampling.LANCZOS).save(
        output / "galaxy.webp", quality=89
    )
    with Image.open(moon) as source:
        source.convert("L").save(output / "moon.webp", quality=90)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("uv run scripts/build-stars.py hygdata_v40.csv.gz milkyway_2020_4k_gal.exr lroc_color_2k.jpg")
    build(*sys.argv[1:])
