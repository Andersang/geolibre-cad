"""Build the QA fixtures for docs/qa.md.

Run: pip install numpy tifffile, then ../.tools/pyenv/bin/python tests/fixtures/qa/make_qa_fixtures.py
Needs numpy and tifffile. Writes into this folder:

* qa-aerial.tif: 64x64 RGB GeoTIFF in EPSG:4326 covering the Singapore fixture area
  (103.849-103.861 E, 1.289-1.301 N), with a gradient and a bright marker in the
  north-west corner so a mirrored or rotated placement is obvious.
* qa-labels.geojson: points with a ``name`` property, to check labels arrive as TEXT.

The vector layers (parcels, roads, trees) are reused from tests/fixtures/layers/.
"""

import json
import pathlib

import numpy as np
import tifffile

HERE = pathlib.Path(__file__).parent
WEST, SOUTH, EAST, NORTH = 103.849, 1.289, 103.861, 1.301
SIZE = 64


def write_geotiff() -> None:
    """Write the georeferenced RGB GeoTIFF (north-up, EPSG:4326)."""
    rows, cols = np.mgrid[0:SIZE, 0:SIZE]
    image = np.stack([cols * 4, rows * 4, (cols + rows) * 2], axis=-1).astype(np.uint8)
    image[0:8, 0:8] = (255, 255, 0)  # north-west marker
    pixel_x = (EAST - WEST) / SIZE
    pixel_y = (NORTH - SOUTH) / SIZE
    extratags = [
        (33550, "d", 3, (pixel_x, pixel_y, 0.0), True),  # ModelPixelScale
        (33922, "d", 6, (0.0, 0.0, 0.0, WEST, NORTH, 0.0), True),  # ModelTiepoint
        (34735, "H", 16, (1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326), True),
    ]
    tifffile.imwrite(HERE / "qa-aerial.tif", image, photometric="rgb", extratags=extratags)


def write_labels() -> None:
    """Write a small labelled point layer."""
    names = [
        ("Gate A", 103.8505, 1.2895),
        ("Pump house", 103.8555, 1.2955),
        ("Café", 103.8595, 1.2995),
    ]
    features = [
        {
            "type": "Feature",
            "properties": {"name": name, "id": index},
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
        }
        for index, (name, lon, lat) in enumerate(names)
    ]
    collection = {"type": "FeatureCollection", "features": features}
    text = json.dumps(collection, ensure_ascii=False, indent=2) + "\n"
    (HERE / "qa-labels.geojson").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    write_geotiff()
    write_labels()
    print("ok")
