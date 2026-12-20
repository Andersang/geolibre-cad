"""Validate a DXF file against an expected-content JSON description.

Usage: ``python check_dxf.py <file.dxf> <expected.json>``

The expected JSON has this shape::

    {
      "insunits": 6,
      "layers": {"ROADS": {"true_color": 16711680, "aci": 1, "lineweight": 25}},
      "entities": [
        {"type": "LINE", "layer": "ROADS", "points": [[0, 0], [1, 1]],
         "text": "label", "block": "PIN", "attribs": {"NAME": "A"},
         "invisible_attribs": ["NAME"], "closed": false,
         "seqend_count": 1, "path_flags": [3, 2],
         "image": {"path": "a.png", "width": 10.0, "height": 5.0}}
      ],
      "blocks": {
        "PIN": {"attdefs": {"NAME": true}, "entities": [{"type": "POINT", "layer": "0"}]}
      },
      "tolerance": 0.001
    }

Optional top-level ``extents`` (``{"min": [x, y], "max": [x, y]}``) checks ``$EXTMIN`` and
``$EXTMAX``; ``view`` (``{"center": [x, y], "size": s}``) checks that the ``*Active`` VPORT is
centred within ``s`` of the point and no taller than ``2 * s``. A HATCH entity may carry
``transparency`` (0 opaque to 1 clear), an IMAGE ``image_flags`` (the display flags) and the
top-level ``images_first`` (true) requires every IMAGE to precede every other model-space entity.

Drawing entities may carry ``radius`` (ARC, CIRCLE), ``angles`` (ARC start and end in degrees,
compared modulo 360), ``length`` (LINE), ``bulges`` (LWPOLYLINE), ``measurement`` (DIMENSION
``get_measurement()``: drawing units, degrees for angular), ``dimtype`` (DIMENSION type 0-6),
``dimstyle`` (DIMENSION style name), ``defpoints`` (DIMENSION definition points by ezdxf name,
``defpoint`` to ``defpoint5``), ``dimtext`` (raw group 1), ``block_text`` (raw MTEXT text of the
geometry block), ``block_byblock`` (true: every geometry block entity is BYBLOCK colour,
linetype and lineweight), ``user_text`` (true: dimension type bit 128 set), ``linetype``,
``color`` (ACI), ``true_color`` (group 420, ``null`` for none) and ``lineweight`` (the entity's
own values). A layer may carry ``linetype``. A polyface POLYLINE may carry ``mesh``
(``vertices`` and ``faces`` counts, ``hidden_edges``: the number of negative face indices,
``bbox``: ``{"min": [x, y, z], "max": [x, y, z]}`` within the tolerance, ``volume``: the signed
volume of the closed surface within the tolerance relative to the volume, at least 1). Top-level ``linetypes`` lists LTYPE
table entries that must exist, and ``dimstyles`` maps a DIMSTYLE name to attribute values
(``dimtxt``, ``dimasz``, ``dimexo``, ``dimexe``, ``dimdec``, ``dimadec``, ``dimscale``).

Only ``type`` and ``layer`` are required per entity. ``attdefs`` maps a tag to
whether the ATTDEF is invisible. ``path_flags`` lists a HATCH's boundary path
type flags; ``seqend_count`` is 1 when the INSERT's SEQEND is on its layer. ``image`` checks the IMAGEDEF file path and
the image size in drawing units. Exit status is 0 when the
file loads, audits clean (no errors and nothing to fix) and every expected item is
present; otherwise 1 with a
report on stdout.
"""

from __future__ import annotations

import json
import sys
from typing import Any

import ezdxf
from ezdxf.render import MeshBuilder


LAYER_FIELDS = (
    ("true_color", "true_color"),
    ("aci", "color"),
    ("lineweight", "lineweight"),
    ("linetype", "linetype"),
)

ENTITY_ATTRIBS = (
    ("linetype", "linetype"),
    ("color", "color"),
    ("true_color", "true_color"),
    ("lineweight", "lineweight"),
)


def entity_points(entity: Any) -> list[tuple[float, ...]]:
    """Return the defining points of a DXF entity as tuples.

    Args:
        entity: An ezdxf DXF entity.

    Returns:
        The entity's vertices (or the insertion point / centre for point-like ones).
    """
    kind = entity.dxftype()
    if kind == "LINE":
        return [tuple(entity.dxf.start), tuple(entity.dxf.end)]
    if kind == "LWPOLYLINE":
        return [tuple(p[:2]) for p in entity.get_points()]
    if kind == "POLYLINE":
        return [tuple(v.dxf.location) for v in entity.vertices]
    if kind == "POINT":
        return [tuple(entity.dxf.location)]
    if kind in ("CIRCLE", "ARC"):
        return [tuple(entity.dxf.center)]
    if kind in ("TEXT", "MTEXT", "INSERT", "IMAGE"):
        return [tuple(entity.dxf.insert)]
    if kind == "HATCH":
        return [
            tuple(v[:2])
            for path in entity.paths
            if hasattr(path, "vertices")
            for v in path.vertices
        ]
    return []


def points_match(
    actual: list[tuple[float, ...]], wanted: list[list[float]], tol: float
) -> bool:
    """Check that every wanted point has a distinct match within tolerance.

    Args:
        actual: Points found on the entity.
        wanted: Expected points (2 or 3 components each).
        tol: Maximum per-axis difference.

    Returns:
        True when the point sets agree, order-insensitively.
    """
    if len(actual) != len(wanted):
        return False
    remaining = list(actual)
    for want in wanted:
        for cand in remaining:
            if all(abs(cand[i] - want[i]) <= tol for i in range(min(len(want), len(cand)))):
                remaining.remove(cand)
                break
        else:
            return False
    return True


def entity_matches(entity: Any, spec: dict[str, Any], tol: float) -> bool:
    """Check whether one DXF entity satisfies one expected-entity spec.

    Args:
        entity: An ezdxf DXF entity.
        spec: One item of the expected ``entities`` list.
        tol: Coordinate tolerance.

    Returns:
        True when type, layer and every optional field match.
    """
    if entity.dxftype() != spec["type"] or entity.dxf.layer != spec["layer"]:
        return False
    if "points" in spec and not points_match(entity_points(entity), spec["points"], tol):
        return False
    if "text" in spec:
        text = entity.dxf.text if entity.dxftype() == "TEXT" else entity.text
        if text != spec["text"]:
            return False
    if "block" in spec and entity.dxf.name != spec["block"]:
        return False
    if "attribs" in spec:
        found = {a.dxf.tag: a.dxf.text for a in entity.attribs}
        if any(found.get(k) != v for k, v in spec["attribs"].items()):
            return False
    if "invisible_attribs" in spec:
        hidden = {a.dxf.tag for a in entity.attribs if a.is_invisible}
        if hidden != set(spec["invisible_attribs"]):
            return False
    if "path_flags" in spec and hatch_path_flags(entity) != spec["path_flags"]:
        return False
    if "pattern" in spec and entity.dxf.pattern_name != spec["pattern"]:
        return False
    if "solid_fill" in spec and bool(entity.dxf.solid_fill) != spec["solid_fill"]:
        return False
    if "pattern_scale" in spec and abs(entity.dxf.pattern_scale - spec["pattern_scale"]) > tol:
        return False
    if "pattern_angle" in spec and angle_diff(entity.dxf.pattern_angle, spec["pattern_angle"]) > tol:
        return False
    if "hatch_bulges" in spec:
        bulges = [
            float(v[2])
            for path in entity.paths
            if hasattr(path, "vertices")
            for v in path.vertices
        ]
        want_bulges = spec["hatch_bulges"]
        if len(bulges) != len(want_bulges) or any(
            abs(b - w) > tol for b, w in zip(bulges, want_bulges)
        ):
            return False
    if "seqend_count" in spec and seqend_count(entity) != spec["seqend_count"]:
        return False
    if "closed" in spec and polyline_closed(entity) != spec["closed"]:
        return False
    if "image" in spec and not image_matches(entity, spec["image"], tol):
        return False
    if "image_flags" in spec and entity.dxf.flags != spec["image_flags"]:
        return False
    if "transparency" in spec and abs(entity.transparency - spec["transparency"]) > 0.005:
        return False
    if "mesh" in spec and not mesh_matches(entity, spec["mesh"], tol):
        return False
    return drawing_fields_match(entity, spec, tol)


def mesh_matches(entity: Any, spec: dict[str, Any], tol: float) -> bool:
    """Check a polyface mesh: its counts, hidden edges, bounding box and closed volume.

    Args:
        entity: An ezdxf POLYLINE entity.
        spec: The expected ``mesh`` fields.
        tol: Coordinate tolerance; the volume is compared relative to its size.

    Returns:
        True when the entity is a polyface mesh with a closed surface and every field matches.
    """
    if entity.dxftype() != "POLYLINE" or not entity.is_poly_face_mesh:
        return False
    vertices, faces = entity.indexed_faces()
    faces = list(faces)
    if "vertices" in spec and len(vertices) != spec["vertices"]:
        return False
    if "faces" in spec and len(faces) != spec["faces"]:
        return False
    if "hidden_edges" in spec:
        records = [v for v in entity.vertices if v.is_face_record]
        hidden = sum(
            1
            for v in records
            for name in ("vtx0", "vtx1", "vtx2", "vtx3")
            if v.dxf.get(name, 0) < 0
        )
        if hidden != spec["hidden_edges"]:
            return False
    diagnose = MeshBuilder.from_polyface(entity).optimize_vertices().diagnose()
    if not diagnose.is_closed_surface or diagnose.is_edge_balance_broken:
        return False
    if "bbox" in spec:
        box = diagnose.bbox
        for corner, want in ((box.extmin, spec["bbox"]["min"]), (box.extmax, spec["bbox"]["max"])):
            if any(abs(corner[i] - want[i]) > tol for i in range(3)):
                return False
    if "volume" in spec:
        want = spec["volume"]
        if abs(diagnose.volume() - want) > tol * max(1.0, abs(want)):
            return False
    return True


def angle_diff(a: float, b: float) -> float:
    """Return the distance between two angles in degrees, modulo 360.

    Args:
        a: An angle in degrees.
        b: Another angle in degrees.

    Returns:
        The smallest absolute difference, in ``[0, 180]``.
    """
    d = (a - b) % 360.0
    return min(d, 360.0 - d)


def drawing_fields_match(entity: Any, spec: dict[str, Any], tol: float) -> bool:
    """Check the optional fields of drawing entities: sizes, bulges, measurements and style.

    Args:
        entity: An ezdxf DXF entity of the spec's type.
        spec: One item of the expected ``entities`` list.
        tol: Size, angle and measurement tolerance.

    Returns:
        True when every optional drawing field present in the spec matches.
    """
    if "radius" in spec and abs(entity.dxf.radius - spec["radius"]) > tol:
        return False
    if "angles" in spec and (
        angle_diff(entity.dxf.start_angle, spec["angles"][0]) > tol
        or angle_diff(entity.dxf.end_angle, spec["angles"][1]) > tol
    ):
        return False
    if "length" in spec:
        length = (entity.dxf.end - entity.dxf.start).magnitude
        if abs(length - spec["length"]) > tol:
            return False
    if "bulges" in spec:
        bulges = [p[4] for p in entity.get_points()]
        if len(bulges) != len(spec["bulges"]) or any(
            abs(b - w) > tol for b, w in zip(bulges, spec["bulges"])
        ):
            return False
    if "measurement" in spec and abs(entity.get_measurement() - spec["measurement"]) > tol:
        return False
    if "dimtype" in spec and entity.dimtype != spec["dimtype"]:
        return False
    if "dimstyle" in spec and entity.dxf.dimstyle != spec["dimstyle"]:
        return False
    if not dimension_fields_match(entity, spec, tol):
        return False
    for key, attr in ENTITY_ATTRIBS:
        if key in spec and entity.dxf.get(attr) != spec[key]:
            return False
    return True


def dimension_fields_match(entity: Any, spec: dict[str, Any], tol: float) -> bool:
    """Check a DIMENSION's raw groups and its geometry block.

    Args:
        entity: An ezdxf entity.
        spec: One item of the expected ``entities`` list.
        tol: Coordinate tolerance.

    Returns:
        True when every optional DIMENSION field present in the spec matches.
    """
    for name, want in spec.get("defpoints", {}).items():
        found = entity.dxf.get(name)
        if found is None or any(abs(found[i] - want[i]) > tol for i in range(2)):
            return False
    if "dimtext" in spec and entity.dxf.get("text") != spec["dimtext"]:
        return False
    if "user_text" in spec and bool(entity.dxf.dimtype & 128) != spec["user_text"]:
        return False
    if "block_text" in spec or "block_byblock" in spec:
        block = entity.get_geometry_block()
        if block is None:
            return False
        items = list(block)
        texts = [e.dxf.text for e in items if e.dxftype() == "MTEXT"]
        if "block_text" in spec and texts != [spec["block_text"]]:
            return False
        byblock = all(
            e.dxf.get("color") == 0
            and e.dxf.get("linetype", "").upper() == "BYBLOCK"
            and e.dxf.get("lineweight") == -2
            for e in items
        )
        if "block_byblock" in spec and byblock != spec["block_byblock"]:
            return False
    return True


def table_problems(doc: Any, expected: dict[str, Any], tol: float) -> list[str]:
    """Check the LTYPE and DIMSTYLE table entries.

    Args:
        doc: The loaded ezdxf document.
        expected: Parsed expected-content JSON (``linetypes`` and ``dimstyles``).
        tol: Tolerance for DIMSTYLE sizes.

    Returns:
        Human-readable problems; empty when every expected entry is present and matches.
    """
    problems: list[str] = []
    for name in expected.get("linetypes", []):
        if name not in doc.linetypes:
            problems.append(f"missing LTYPE {name!r}")
    for name, attribs in expected.get("dimstyles", {}).items():
        if name not in doc.dimstyles:
            problems.append(f"missing DIMSTYLE {name!r}")
            continue
        style = doc.dimstyles.get(name)
        for attr, want in attribs.items():
            found = style.dxf.get(attr)
            if found is None or abs(found - want) > tol:
                problems.append(f"DIMSTYLE {name!r} {attr} is {found}, want {want}")
    return problems


def hatch_path_flags(entity: Any) -> list[int]:
    """Return the boundary path type flags of a HATCH entity.

    Args:
        entity: An ezdxf HATCH entity.

    Returns:
        The path type flags in path order.
    """
    return [int(path.path_type_flags) for path in entity.paths]


def seqend_count(entity: Any) -> int:
    """Count the INSERT's SEQEND markers that sit on the INSERT's own layer.

    Args:
        entity: An ezdxf INSERT entity.

    Returns:
        1 when the INSERT has a SEQEND on its layer, else 0.
    """
    seqend = entity.seqend
    return 1 if seqend is not None and seqend.dxf.layer == entity.dxf.layer else 0


def polyline_closed(entity: Any) -> bool:
    """Tell whether a polyline entity is closed.

    Args:
        entity: An ezdxf LWPOLYLINE or POLYLINE.

    Returns:
        True when the closed flag is set.
    """
    return bool(entity.closed if entity.dxftype() == "LWPOLYLINE" else entity.is_closed)


def image_matches(entity: Any, spec: dict[str, Any], tol: float) -> bool:
    """Check an IMAGE entity's file path and size in drawing units.

    Args:
        entity: An ezdxf IMAGE entity.
        spec: The ``image`` object of an expected entity.
        tol: Size tolerance.

    Returns:
        True when the IMAGEDEF path and the width and height agree.
    """
    image_def = entity.image_def
    if image_def is None or image_def.dxf.filename != spec["path"]:
        return False
    width = entity.dxf.image_size[0] * entity.dxf.u_pixel.magnitude
    height = entity.dxf.image_size[1] * entity.dxf.v_pixel.magnitude
    return abs(width - spec["width"]) <= tol and abs(height - spec["height"]) <= tol


def block_problems(doc: Any, name: str, spec: dict[str, Any], tol: float) -> list[str]:
    """Check one block definition: its ATTDEFs and its entities.

    Args:
        doc: The loaded ezdxf document.
        name: Block name.
        spec: The expected block description.
        tol: Coordinate tolerance.

    Returns:
        Human-readable problems; empty when the block matches.
    """
    if name not in doc.blocks:
        return [f"missing block {name!r}"]
    block = doc.blocks.get(name)
    problems: list[str] = []
    found = {a.dxf.tag: a.is_invisible for a in block.attdefs()}
    for tag, invisible in spec.get("attdefs", {}).items():
        if found.get(tag) != invisible:
            problems.append(f"block {name!r} ATTDEF {tag!r} invisible is {found.get(tag)}")
    entities = list(block)
    for want in spec.get("entities", []):
        if not any(entity_matches(e, want, tol) for e in entities):
            problems.append(f"block {name!r} missing entity {json.dumps(want)}")
    return problems


def extents_problems(doc: Any, spec: dict[str, Any], tol: float) -> list[str]:
    """Check ``$EXTMIN`` and ``$EXTMAX`` of the header.

    Args:
        doc: The loaded ezdxf document.
        spec: The expected ``min`` and ``max`` corners.
        tol: Coordinate tolerance.

    Returns:
        Human-readable problems; empty when both corners match.
    """
    problems: list[str] = []
    for key, var in (("min", "$EXTMIN"), ("max", "$EXTMAX")):
        found = doc.header.get(var)
        if found is None:
            problems.append(f"{var} is missing")
        elif any(abs(found[i] - spec[key][i]) > tol for i in range(2)):
            problems.append(f"{var} is {tuple(found)}, want {spec[key]}")
    return problems


def view_problems(doc: Any, spec: dict[str, Any]) -> list[str]:
    """Check that the opening view is framed on the site.

    Args:
        doc: The loaded ezdxf document.
        spec: The site ``center`` and ``size``.

    Returns:
        Human-readable problems; empty when the *Active VPORT frames the site.
    """
    vport = doc.viewports.get("*Active")[0]
    cx, cy = vport.dxf.center.x, vport.dxf.center.y
    size = spec["size"]
    problems: list[str] = []
    if abs(cx - spec["center"][0]) > size or abs(cy - spec["center"][1]) > size:
        problems.append(f"VPORT centre {(cx, cy)} is not on the site {spec['center']}")
    if not size * 0.5 <= vport.dxf.height <= size * 2:
        problems.append(f"VPORT height {vport.dxf.height} is not within 2x of site size {size}")
    for var in ("$VIEWCTR", "$VIEWSIZE"):
        if doc.header.get(var) is None:
            problems.append(f"{var} is missing")
    return problems


def images_first_problems(doc: Any) -> list[str]:
    """Check that every IMAGE precedes every other model-space entity.

    Args:
        doc: The loaded ezdxf document.

    Returns:
        A problem when an IMAGE comes after another entity; otherwise empty.
    """
    kinds = [e.dxftype() for e in doc.modelspace()]
    last_image = max((i for i, k in enumerate(kinds) if k == "IMAGE"), default=-1)
    if any(k != "IMAGE" for k in kinds[: last_image + 1]):
        return [f"IMAGE is not drawn before the vectors: {kinds}"]
    return []


def check(dxf_path: str, expected: dict[str, Any]) -> list[str]:
    """Run all checks and collect failure messages.

    Args:
        dxf_path: Path of the DXF file to read.
        expected: Parsed expected-content JSON.

    Returns:
        A list of human-readable problems; empty when everything passes.
    """
    problems: list[str] = []
    try:
        doc = ezdxf.readfile(dxf_path)
    except (OSError, ezdxf.DXFError) as exc:
        return [f"cannot read DXF: {exc}"]

    auditor = doc.audit()
    for err in auditor.errors:
        problems.append(f"audit error: {err.code} {err.message}")
    for fix in auditor.fixes:
        problems.append(f"audit fix: {fix.code} {fix.message}")

    if "insunits" in expected and doc.header.get("$INSUNITS") != expected["insunits"]:
        problems.append(f"INSUNITS is {doc.header.get('$INSUNITS')}, want {expected['insunits']}")

    for name, props in expected.get("layers", {}).items():
        if name not in doc.layers:
            problems.append(f"missing layer {name!r}")
            continue
        layer = doc.layers.get(name)
        for key, attr in LAYER_FIELDS:
            want = props.get(key)
            if want is not None and layer.dxf.get(attr) != want:
                problems.append(f"layer {name!r} {key} is {layer.dxf.get(attr)}, want {want}")

    tol = float(expected.get("tolerance", 0.001))
    entities = list(doc.modelspace())
    for spec in expected.get("entities", []):
        if not any(entity_matches(e, spec, tol) for e in entities):
            problems.append(f"missing entity {json.dumps(spec)}")
    for name, block_spec in expected.get("blocks", {}).items():
        problems.extend(block_problems(doc, name, block_spec, tol))
    if "extents" in expected:
        problems.extend(extents_problems(doc, expected["extents"], tol))
    if "view" in expected:
        problems.extend(view_problems(doc, expected["view"]))
    if expected.get("images_first"):
        problems.extend(images_first_problems(doc))
    problems.extend(table_problems(doc, expected, tol))
    return problems


def main(argv: list[str]) -> int:
    """Command-line entry point.

    Args:
        argv: ``[dxf_path, expected_json_path]``.

    Returns:
        Process exit status: 0 on success, 1 on failed checks, 2 on bad usage.
    """
    if len(argv) != 2:
        print("usage: check_dxf.py <file.dxf> <expected.json>")
        return 2
    with open(argv[1], encoding="utf-8") as handle:
        expected = json.load(handle)
    problems = check(argv[0], expected)
    if problems:
        print("\n".join(problems))
        return 1
    print("OK")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
