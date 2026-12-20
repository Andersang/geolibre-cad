"""Build the DXF import fixtures for tests/core/import/*.test.ts.

Run: ../.tools/pyenv/bin/python tests/fixtures/import/make_import_fixtures.py
Needs ezdxf 1.4.5 and pyproj. Writes into this folder:

* survey-r12.dxf, survey-r2000.dxf, survey-r2018.dxf: the same small survey in EPSG:3414
  (three lines, an arc, a polyline with a bulge, a TEXT and an MTEXT; R12 has no MTEXT, so it
  carries the same words as TEXT).
* nested-blocks.dxf: block references (3 deep, rotated and scaled; non-uniform; mirrored; a
  2 x 3 array; attributes; 17 deep; ByBlock colour), a true-colour line, a SPLINE, an ELLIPSE
  and a HATCH. Each case sits on its own layer.
* no-insunits.dxf: a line and no $INSUNITS header variable.
* binary.dxf: the R2018 survey saved as binary DXF.
* fake.dwg.dxf: a file starting with the DWG version string AC1032.
* expected.json: what the tests compare against, computed by ezdxf (block explode) and pyproj
  (EPSG:3414 to EPSG:32648).
"""

import json
import math
import pathlib

import ezdxf
from ezdxf import path as ezpath
from ezdxf.math import Vec3
from pyproj import Transformer

HERE = pathlib.Path(__file__).parent

LINES = [
    ((30000.0, 30000.0), (30040.0, 30000.0)),
    ((30040.0, 30000.0), (30040.0, 30030.0)),
    ((30040.0, 30030.0), (30000.0, 30030.0)),
]
ARC_CENTER = (30020.0, 30015.0)
ARC_RADIUS = 7.5
ARC_START, ARC_END = 30.0, 120.0
POLY = [(30000.0, 29990.0, 0.5), (30010.0, 29990.0, 0.0), (30020.0, 29995.0, 0.0)]
ROAD_AT = (30005.0, 30005.0)
ROAD_ROTATION = 15.0
LOT_AT = (30025.0, 30020.0)


def survey(version: str) -> ezdxf.document.Drawing:
    """Build the survey drawing for one DXF version."""
    doc = ezdxf.new(version)
    if version != "R12":
        doc.header["$INSUNITS"] = 6
    doc.layers.add("SURVEY", color=1)
    doc.layers.add("TEXT", color=3)
    msp = doc.modelspace()
    for a, b in LINES:
        msp.add_line(a, b, dxfattribs={"layer": "SURVEY"})
    msp.add_arc(ARC_CENTER, ARC_RADIUS, ARC_START, ARC_END, dxfattribs={"layer": "SURVEY"})
    if version == "R12":
        msp.add_polyline2d(POLY, format="xyb", dxfattribs={"layer": "SURVEY"})
    else:
        msp.add_lwpolyline(POLY, format="xyb", dxfattribs={"layer": "SURVEY"})
    msp.add_text(
        "道路", dxfattribs={"layer": "TEXT", "height": 2.5, "rotation": ROAD_ROTATION}
    ).set_placement(ROAD_AT)
    if version == "R12":
        msp.add_text("Lot 12", dxfattribs={"layer": "TEXT", "height": 2.0}).set_placement(LOT_AT)
    else:
        msp.add_mtext(
            "\\fArial;Lot 12", dxfattribs={"layer": "TEXT", "char_height": 2.0, "insert": LOT_AT}
        )
    return doc


def explode(entity, out: list) -> None:
    """Explode an INSERT recursively with ezdxf, collecting the primitives."""
    for child in entity.virtual_entities():
        if child.dxftype() == "INSERT":
            explode(child, out)
        else:
            out.append(child)


def xy(v) -> list:
    """A WCS vector as [x, y]."""
    return [float(v.x), float(v.y)]


def describe(e) -> dict:
    """Describe an exploded primitive by its end points (and arc geometry)."""
    kind = e.dxftype()
    if kind == "LINE":
        return {"type": "line", "a": xy(e.dxf.start), "b": xy(e.dxf.end)}
    if kind == "ARC":
        ocs = e.ocs()
        return {
            "type": "arc",
            "c": xy(ocs.to_wcs(e.dxf.center)),
            "r": float(e.dxf.radius),
            "startPoint": xy(e.start_point),
            "endPoint": xy(e.end_point),
        }
    if kind == "ELLIPSE":
        return {"type": "ellipse", "startPoint": xy(e.start_point), "endPoint": xy(e.end_point)}
    if kind == "TEXT":
        return {"type": "text", "text": e.dxf.text}
    raise ValueError(kind)


def flatten(entity, out: list, texts: list) -> None:
    """Flatten an entity (exploding INSERTs and DIMENSIONs) to 0.05 mm paths and text records."""
    kind = entity.dxftype()
    if kind in ("INSERT", "DIMENSION"):
        for child in entity.virtual_entities():
            flatten(child, out, texts)
        return
    if kind == "TEXT":
        ocs = entity.ocs()
        at = ocs.to_wcs(entity.dxf.insert)
        direction = ocs.to_wcs(Vec3.from_deg_angle(entity.dxf.rotation))
        texts.append({"text": entity.dxf.text, "at": xy(at), "rotation": direction.angle})
        return
    if kind == "MTEXT":
        texts.append({"text": entity.plain_text(), "at": xy(entity.dxf.insert)})
        return
    if kind == "POINT":
        out.append([xy(entity.dxf.location)])
        return
    out.append([xy(v) for v in ezpath.make_path(entity).flattening(0.00005)])


def nested() -> tuple:
    """Build nested-blocks.dxf and the expected explode results."""
    doc = ezdxf.new("R2018")
    doc.header["$INSUNITS"] = 6
    for name in ("NEST", "NONUNI", "MIRROR", "ARRAY", "ATTR", "DEEP", "BYBLOCK", "CURVES"):
        doc.layers.add(name, color=2)
    msp = doc.modelspace()
    expected = {}

    c = doc.blocks.new("C", base_point=(0.5, 0.5))
    c.add_line((0, 0), (3, 0))
    c.add_arc((1, 1), 2, 0, 90)
    b = doc.blocks.new("B")
    b.add_blockref("C", (1, 2), dxfattribs={"rotation": 30, "xscale": 2, "yscale": 2})
    a = doc.blocks.new("A")
    a.add_blockref("B", (5, 0), dxfattribs={"rotation": 30, "xscale": 2, "yscale": 2})
    ref = msp.add_blockref(
        "A", (100, 200), dxfattribs={"layer": "NEST", "rotation": 30, "xscale": 2, "yscale": 2}
    )
    out: list = []
    explode(ref, out)
    expected["nest"] = [describe(e) for e in out]

    nu = doc.blocks.new("NU")
    nu.add_arc((0, 0), 1, 0, 90)
    ref = msp.add_blockref("NU", (0, -100), dxfattribs={"layer": "NONUNI", "xscale": 2})
    out = []
    explode(ref, out)
    expected["nonUniform"] = [describe(e) for e in out]

    mi = doc.blocks.new("MI")
    mi.add_arc((1, 0), 1, 0, 90)
    mi.add_lwpolyline([(0, 0, 0.5), (2, 0, 0)], format="xyb")
    ref = msp.add_blockref("MI", (0, -200), dxfattribs={"layer": "MIRROR", "xscale": -1})
    out = []
    explode(ref, out)
    expected["mirror"] = [describe(e) for e in out if e.dxftype() == "ARC"]
    poly = [e for e in out if e.dxftype() == "LWPOLYLINE"][0]
    ocs = poly.ocs()
    flip = float(poly.dxf.extrusion.z)  # a bulge in an OCS with extrusion −Z turns the other way
    expected["mirrorPolyline"] = {
        "points": [xy(ocs.to_wcs(Vec3(x, y, 0))) for x, y in poly.get_points("xy")],
        "bulges": [float(b[0]) * flip for b in poly.get_points("b")],
    }

    m = doc.blocks.new("M")
    m.add_line((0, 0), (1, 0))
    ref = msp.add_blockref("M", (0, -300), dxfattribs={"layer": "ARRAY", "rotation": 90})
    ref.dxf.row_count = 2
    ref.dxf.column_count = 3
    ref.dxf.row_spacing = 5
    ref.dxf.column_spacing = 10
    out = []
    for single in ref.multi_insert():
        explode(single, out)
    expected["array"] = [describe(e) for e in out]

    at = doc.blocks.new("AT")
    at.add_line((0, 0), (1, 1))
    at.add_attdef("LOT", (0, 0), dxfattribs={"height": 1})
    ref = msp.add_blockref("AT", (0, -400), dxfattribs={"layer": "ATTR"})
    ref.add_auto_attribs({"LOT": "12A"})

    for k in range(1, 18):
        d = doc.blocks.new(f"D{k}")
        d.add_line((0, 0), (1, 0))
        if k < 17:
            d.add_blockref(f"D{k + 1}", (0, 1))
    msp.add_blockref("D1", (0, -500), dxfattribs={"layer": "DEEP"})

    bb = doc.blocks.new("BB")
    bb.add_line((0, 0), (1, 0), dxfattribs={"color": 0})
    msp.add_blockref("BB", (0, -600), dxfattribs={"layer": "BYBLOCK", "color": 5})

    true_line = msp.add_line((0, -700), (1, -700), dxfattribs={"layer": "CURVES"})
    true_line.rgb = (10, 200, 30)
    sp = msp.add_open_spline([(0, -800), (2, -798), (4, -802), (6, -800)], degree=3)
    sp.dxf.layer = "CURVES"
    el = msp.add_ellipse((0, -900), major_axis=(4, 1), ratio=0.5, start_param=0.3, end_param=2.0)
    el.dxf.layer = "CURVES"
    expected["spline"] = {
        "startPoint": xy(Vec3(sp.control_points[0])),
        "endPoint": xy(Vec3(sp.control_points[-1])),
        "dense": [xy(Vec3(p)) for p in sp.construction_tool().flattening(0.0001)],
    }
    expected["ellipse"] = {
        "startPoint": xy(el.start_point),
        "endPoint": xy(el.end_point),
        "dense": [xy(p) for p in el.construction_tool().vertices(
            [0.3 + (2.0 - 0.3) * i / 400 for i in range(401)]
        )],
    }
    # Cases compared by flattened paths: OCS −Z, closed bulged polylines, an arc over 0°, a
    # circle. The DIMENSION's block is rendered so it can be exploded.
    for name in ("OCS", "OCSINS", "PL", "DIM"):
        doc.layers.add(name)
    ex = (0, 0, -1)
    ocs_attribs = {"layer": "OCS", "extrusion": ex}
    msp.add_arc((5, -1100), 2, 10, 100, dxfattribs=ocs_attribs)
    msp.add_circle((10, -1100), 1, dxfattribs=ocs_attribs)
    msp.add_lwpolyline([(0, -1100, 0.4), (3, -1100, 0), (3, -1097, 0)], format="xyb",
                       dxfattribs=ocs_attribs)
    msp.add_text("OCS", dxfattribs={**ocs_attribs, "height": 1, "rotation": 20}).set_placement(
        (2, -1105)
    )
    ob = doc.blocks.new("OB", base_point=(1, 2))
    ob.add_arc((3, 2), 1.5, 20, 160)
    ob.add_lwpolyline([(0, 0, 0.5), (2, 0, -0.3), (3, 1, 0)], format="xyb", close=True)
    ob.add_circle((5, 5), 0.7)
    msp.add_blockref("OB", (30, -1120), dxfattribs={"layer": "OCSINS", "rotation": 25,
                                                     "extrusion": ex})
    msp.add_lwpolyline([(0, -1150, 0.3), (5, -1150, 0), (5, -1145, -0.5)], format="xyb",
                       close=True, dxfattribs={"layer": "PL"})
    msp.add_arc((20, -1150), 2, 300, 30, dxfattribs={"layer": "PL"})
    msp.add_circle((25, -1150), 1.5, dxfattribs={"layer": "PL"})
    dim = msp.add_linear_dim(base=(0, -1195), p1=(0, -1200), p2=(10, -1200),
                             dxfattribs={"layer": "DIM"})
    dim.render()
    paths = {}
    for name in ("OCS", "OCSINS", "PL"):
        out, texts = [], []
        for e in msp.query(f'*[layer=="{name}"]'):
            flatten(e, out, texts)
        paths[name] = {"paths": out, "texts": texts}
    expected["paths"] = paths

    # Nested ByBlock: colours resolve through two INSERT levels and the INSERT layer's colour.
    doc.layers.add("BBX", color=1)
    doc.layers.add("BBY", color=2)
    doc.layers.add("BBOUT", color=4)
    inner = doc.blocks.new("IN")
    inner.add_line((0, 0), (1, 0), dxfattribs={"color": 0})
    inner.add_line((0, 1), (1, 1), dxfattribs={"color": 0, "layer": "BBX"})
    mid = doc.blocks.new("MID")
    mid.add_blockref("IN", (0, 0), dxfattribs={"color": 0})
    mid.add_blockref("IN", (0, 5), dxfattribs={"color": 6})
    msp.add_blockref("MID", (0, -1300), dxfattribs={"color": 3, "layer": "BBOUT"})
    msp.add_blockref("IN", (0, -1320), dxfattribs={"layer": "BBY"})

    # Layer names match case-insensitively; the table's spelling wins.
    doc.layers.add("Mixed", color=6)
    msp.add_line((0, -1400), (1, -1400), dxfattribs={"layer": "MIXED"})

    msp.add_text("N 45%%d30'15\"E", dxfattribs={"layer": "BEARING", "height": 1})

    hatch = msp.add_hatch(color=1)
    hatch.paths.add_polyline_path([(0, -1000), (1, -1000), (1, -999)])
    doc.saveas(HERE / "nested-blocks.dxf")
    return expected


def reprojected() -> dict:
    """EPSG:3414 survey points carried to EPSG:32648 by pyproj."""
    t = Transformer.from_crs(3414, 32648, always_xy=True)

    def tr(p) -> list:
        x, y = t.transform(p[0], p[1])
        return [x, y]

    points = [tr(p) for line in LINES for p in line]
    for deg in (ARC_START, ARC_END):
        a = math.radians(deg)
        points.append(
            tr((ARC_CENTER[0] + ARC_RADIUS * math.cos(a), ARC_CENTER[1] + ARC_RADIUS * math.sin(a)))
        )
    points += [tr(v[:2]) for v in POLY]
    dense_arc = []
    for i in range(721):
        a = math.radians(ARC_START + (ARC_END - ARC_START) * i / 720)
        dense_arc.append(
            tr((ARC_CENTER[0] + ARC_RADIUS * math.cos(a), ARC_CENTER[1] + ARC_RADIUS * math.sin(a)))
        )
    # The bulge 0.5 segment from POLY[0] to POLY[1]: θ = 4·atan(0.5), counter-clockwise.
    (x1, y1, bulge), (x2, y2, _) = POLY[0], POLY[1]
    chord = math.hypot(x2 - x1, y2 - y1)
    off = (1 - bulge * bulge) / (4 * bulge)
    cx = (x1 + x2) / 2 - (y2 - y1) * off
    cy = (y1 + y2) / 2 + (x2 - x1) * off
    r = chord * (1 + bulge * bulge) / (4 * bulge)
    a0 = math.atan2(y1 - cy, x1 - cx)
    theta = 4 * math.atan(bulge)
    dense_bulge = [
        tr((cx + r * math.cos(a0 + theta * i / 720), cy + r * math.sin(a0 + theta * i / 720)))
        for i in range(721)
    ]
    text = [tr(ROAD_AT), tr(LOT_AT)]
    a = math.radians(ROAD_ROTATION)
    q0 = tr(ROAD_AT)
    q1 = tr((ROAD_AT[0] + math.cos(a), ROAD_AT[1] + math.sin(a)))
    road_rotation = math.atan2(q1[1] - q0[1], q1[0] - q0[0])
    return {
        "points": points,
        "dense": [dense_arc, dense_bulge],
        "text": text,
        "roadRotation": road_rotation,
    }


def main() -> None:
    """Write every fixture and expected.json."""
    for version, name in (("R12", "r12"), ("R2000", "r2000"), ("R2018", "r2018")):
        survey(version).saveas(HERE / f"survey-{name}.dxf")
    survey("R2018").saveas(HERE / "binary.dxf", fmt="bin")
    plain = ezdxf.new("R2000")
    if "$INSUNITS" in plain.header:
        del plain.header["$INSUNITS"]
    plain.modelspace().add_line((0, 0), (1, 0))
    plain.saveas(HERE / "no-insunits.dxf")
    (HERE / "fake.dwg.dxf").write_bytes(b"AC1032\x00\x00\x00\x00\x06\x1b\x01\x00\x00\x00")
    expected = {"blocks": nested(), "reprojected": reprojected()}
    text = json.dumps(expected, ensure_ascii=False, indent=2) + "\n"
    (HERE / "expected.json").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
    print("ok")
