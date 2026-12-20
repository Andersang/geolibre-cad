"""Reference forward projections from PROJ (via pyproj), used as literals in tests/core/crs.test.ts.

Run: ../.tools/pyenv/bin/python tests/fixtures/crs/reference_points.py
"""

import pyproj
from pyproj import Transformer
from pyproj.transformer import TransformerGroup

POINTS = {
    3414: (103.85, 1.30),
    27700: (-0.1276, 51.5072),
    2056: (7.438632, 46.951082),
    28992: (5.3872036, 52.1551723),
    25832: (11.5755, 48.1374),
    25833: (13.405, 52.52),
}

print(f"# pyproj {pyproj.__version__}, PROJ {pyproj.proj_version_str}")
for code, (lon, lat) in POINTS.items():
    group = TransformerGroup(4326, code, always_xy=True)
    t = Transformer.from_crs(4326, code, always_xy=True)
    x, y = t.transform(lon, lat)
    print(code, (lon, lat), f"{x:.4f} {y:.4f}", "|", t.description, "| unavailable:", len(group.unavailable_operations))
