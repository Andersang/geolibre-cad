import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import { measureDimension } from "../../src/core/draw/dim/dimension";
import { addEntities, emptyDrawing, upsertLayer } from "../../src/core/draw/model";
import type { DimensionDef, EntityStyle, NewEntity, Drawing } from "../../src/core/draw/types";
import { writeDxf } from "../../src/core/dxf/write-dxf";
import { buildScene } from "../../src/core/scene/build-scene";
import { defaultSettings } from "../../src/core/settings";
import type { Vec2 } from "../../src/core/types";
import { runDxfCheck } from "./run-python";

const UTM48N = EPSG_CATALOG.find((d) => d.code === 32648);
if (!UTM48N) throw new Error("missing EPSG:32648");
const BASE: Vec2 = [372000, 142500];
const FRAME = createLocalFrame(UTM48N, "mm", {
  kind: "point",
  easting: BASE[0],
  northing: BASE[1],
  rotationDeg: 15,
  crsKey: "EPSG:32648",
});
const BY_LAYER: EntityStyle = { color: null, linetype: null, lineweight: null };
const DEG = 180 / Math.PI;

function p(x: number, y: number): Vec2 {
  return [BASE[0] + x, BASE[1] + y];
}

/** A point at a distance and angle (degrees) from a point. */
function polar(from: Vec2, r: number, deg: number): Vec2 {
  return [from[0] + r * Math.cos(deg / DEG), from[1] + r * Math.sin(deg / DEG)];
}

const REFLEX_VERTEX = p(40, 0);
const OBTUSE_VERTEX = p(50, 0);

const DIMS: DimensionDef[] = [
  { kind: "linear", p1: p(1, 1), p2: p(13.345, 3), at: p(5, -2), rotation: 0, text: null },
  { kind: "aligned", p1: p(0, 0), p2: p(3, 4), at: p(0, 2), text: "x {y} \\P\nz" },
  { kind: "angular", vertex: p(0, 0), p1: p(5, 0), p2: p(0, 5), at: p(3, 3), text: null },
  { kind: "radius", c: p(10, 5), r: 7.5, angle: 0.7, text: null },
  { kind: "diameter", c: p(30, 10), r: 3, angle: 1.2, text: null },
  // A reflex angle: 270° counter-clockwise from the first leg to the second.
  {
    kind: "angular",
    vertex: REFLEX_VERTEX,
    p1: p(45, 0),
    p2: p(40, -5),
    at: p(37, 3),
    text: null,
  },
  // Legs at 11° and 158° with the location below the vertex, outside the sweep.
  {
    kind: "angular",
    vertex: OBTUSE_VERTEX,
    p1: polar(OBTUSE_VERTEX, 5, 11),
    p2: polar(OBTUSE_VERTEX, 5, 158),
    at: p(50, -4),
    text: null,
  },
];

function drawing(): Drawing {
  let d = upsertLayer(emptyDrawing(), {
    name: "0",
    color: { aci: 2, trueColor: null },
    linetype: "Hidden",
    lineweight: 13,
    on: true,
    locked: false,
  });
  d = upsertLayer(d, {
    name: "Kerbs",
    color: { aci: 3, trueColor: null },
    linetype: "Dashed",
    lineweight: 35,
    on: true,
    locked: false,
  });
  d = upsertLayer(d, {
    name: "Centre",
    color: { aci: 1, trueColor: 0xff0000 },
    linetype: "Center",
    lineweight: 18,
    on: true,
    locked: false,
  });
  const base = { layer: "Kerbs", style: BY_LAYER };
  const items: NewEntity[] = [
    { ...base, type: "line", a: p(1, 1), b: p(13.345, 1) },
    { ...base, type: "arc", c: p(10, 5), r: 7.5, start: 0.1, end: 2 },
    { ...base, type: "arc", c: p(60, 0), r: 2, start: 5.9, end: 6.2 },
    { layer: "0", style: BY_LAYER, type: "line", a: p(0, 30), b: p(1, 30) },
    {
      ...base,
      type: "polyline",
      vertices: [
        { p: p(20, 0), bulge: 0 },
        { p: p(24, 0), bulge: 0.5 },
        { p: p(24, 4), bulge: -0.25 },
      ],
      closed: true,
    },
    {
      layer: "Centre",
      style: { color: { aci: 5, trueColor: null }, linetype: "Phantom", lineweight: 50 },
      type: "circle",
      c: p(30, 10),
      r: 3,
    },
    { ...base, type: "text", at: p(5, 15), height: 2.5, rotation: 0.2, text: "Lot 1" },
    {
      ...base,
      type: "hatch",
      pattern: "SOLID",
      scale: 1,
      angle: 0,
      loops: [
        [
          { p: p(70, 0), bulge: 0 },
          { p: p(75, 0), bulge: 0 },
          { p: p(75, 5), bulge: 0 },
          { p: p(70, 5), bulge: 0 },
        ],
      ],
    },
    {
      ...base,
      type: "hatch",
      pattern: "ANSI31",
      scale: 2,
      angle: (30 / 180) * Math.PI,
      loops: [
        [
          { p: p(80, 0), bulge: 0 },
          { p: p(90, 0), bulge: 0 },
          { p: p(90, 10), bulge: 0 },
          { p: p(80, 10), bulge: 0 },
        ],
        [
          { p: p(87, 5), bulge: -1 },
          { p: p(83, 5), bulge: -1 },
        ],
      ],
    },
    {
      ...base,
      type: "hatch",
      pattern: "ANSI37",
      scale: 1.5,
      angle: 0,
      loops: [
        [
          { p: p(95, 0), bulge: 0 },
          { p: p(100, 0), bulge: 0 },
          { p: p(100, 5), bulge: 0 },
          { p: p(95, 5), bulge: 0 },
        ],
      ],
    },
    {
      ...base,
      type: "hatch",
      pattern: "NET",
      scale: 1,
      angle: 0,
      loops: [
        [
          { p: p(105, 0), bulge: 0 },
          { p: p(110, 0), bulge: 0 },
          { p: p(110, 5), bulge: 0 },
          { p: p(105, 5), bulge: 0 },
        ],
      ],
    },
    {
      ...base,
      type: "hatch",
      pattern: "LINE",
      scale: 1,
      angle: 0,
      loops: [
        [
          { p: p(115, 0), bulge: 0 },
          { p: p(120, 0), bulge: 0 },
          { p: p(120, 5), bulge: 0 },
          { p: p(115, 5), bulge: 0 },
        ],
      ],
    },
    {
      ...base,
      type: "hatch",
      pattern: "DOTS",
      scale: 1,
      angle: 0,
      loops: [
        [
          { p: p(125, 0), bulge: 0 },
          { p: p(130, 0), bulge: 0 },
          { p: p(130, 5), bulge: 0 },
          { p: p(125, 5), bulge: 0 },
        ],
      ],
    },
    ...DIMS.map((dim): NewEntity => ({ ...base, type: "dimension", dim })),
  ];
  return { ...addEntities(d, items).drawing, crs: { kind: "epsg", code: 32648 } };
}

/** A projected point in local drawing units. */
function local(q: Vec2): Vec2 {
  return FRAME.projectedToLocal(q);
}

/**
 * The expected DIMENSION: its type (5 for an angle over 180°), its measurement in DXF terms
 * (mm, or degrees), BYBLOCK picture and user text position; angular ones also their points.
 */
function dimensionSpec(dim: DimensionDef): Record<string, unknown> {
  const types = { linear: 0, aligned: 1, angular: 2, diameter: 3, radius: 4 } as const;
  const value = measureDimension(dim);
  const spec: Record<string, unknown> = {
    type: "DIMENSION",
    layer: "Kerbs",
    dimtype: dim.kind === "angular" && value > Math.PI ? 5 : types[dim.kind],
    dimstyle: "GCAD",
    measurement: dim.kind === "angular" ? value * DEG : value * 1000,
    block_byblock: true,
    user_text: true,
  };
  if (dim.kind !== "angular") return spec;
  const v = dim.vertex;
  const a1 = Math.atan2(dim.p1[1] - v[1], dim.p1[0] - v[0]) * DEG;
  const arc = polar(v, Math.hypot(dim.at[0] - v[0], dim.at[1] - v[1]), a1 + (value * DEG) / 2);
  spec.defpoints =
    value > Math.PI
      ? {
          defpoint: local(arc),
          defpoint2: local(dim.p1),
          defpoint3: local(dim.p2),
          defpoint4: local(v),
        }
      : {
          defpoint: local(dim.p2),
          defpoint2: local(v),
          defpoint3: local(dim.p1),
          defpoint4: local(v),
          defpoint5: local(arc),
        };
  return spec;
}

let dir = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gcad-drawing-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("drawing DXF round trip through ezdxf", () => {
  it("reads back exact lines, arcs, circles, bulges, text and true dimensions", async () => {
    const scene = buildScene({
      layers: [],
      settings: { ...defaultSettings(), units: "mm" },
      frame: FRAME,
      boundary: { kind: "none", area: null, drawingScale: 500, frameRotationDeg: null },
      images: [],
      drawing: drawing(),
      includeReference: false,
    });
    const expected = {
      insunits: 4,
      tolerance: 1e-6,
      layers: {
        Kerbs: { aci: 3, lineweight: 35, linetype: "DASHED" },
        Centre: { aci: 1, true_color: 0xff0000, lineweight: 18, linetype: "CENTER" },
        "0": { aci: 2, lineweight: 13, linetype: "HIDDEN" },
      },
      linetypes: ["DASHED", "CENTER", "PHANTOM", "HIDDEN"],
      dimstyles: {
        GCAD: {
          dimtxt: 1250,
          dimasz: 1250,
          dimexo: 625,
          dimexe: 625,
          dimdec: 3,
          dimadec: 3,
          dimscale: 1,
          dimlfac: 0.001,
        },
      },
      entities: [
        {
          type: "LINE",
          layer: "Kerbs",
          length: 12345,
          points: [FRAME.projectedToLocal(p(1, 1)), FRAME.projectedToLocal(p(13.345, 1))],
          color: 256,
          linetype: "BYLAYER",
          lineweight: -1,
        },
        {
          type: "ARC",
          layer: "Kerbs",
          radius: 7500,
          angles: [0.1 * DEG + 15, 2 * DEG + 15],
          points: [FRAME.projectedToLocal(p(10, 5))],
        },
        {
          type: "CIRCLE",
          layer: "Centre",
          radius: 3000,
          points: [FRAME.projectedToLocal(p(30, 10))],
          color: 5,
          linetype: "PHANTOM",
          lineweight: 50,
        },
        {
          type: "LWPOLYLINE",
          layer: "Kerbs",
          closed: true,
          bulges: [0, 0.5, -0.25],
          points: [p(20, 0), p(24, 0), p(24, 4)].map((q) => FRAME.projectedToLocal(q)),
        },
        {
          type: "ARC",
          layer: "Kerbs",
          radius: 2000,
          angles: [5.9 * DEG + 15, 6.2 * DEG + 15],
        },
        { type: "LINE", layer: "0", length: 1000 },
        { type: "TEXT", layer: "Kerbs", text: "Lot 1" },
        { type: "HATCH", layer: "Kerbs", pattern: "SOLID", solid_fill: true, path_flags: [3] },
        {
          type: "HATCH",
          layer: "Kerbs",
          pattern: "ANSI31",
          solid_fill: false,
          pattern_scale: 2000,
          pattern_angle: 45,
          path_flags: [3, 2],
          hatch_bulges: [0, 0, 0, 0, -1, -1],
        },
        { type: "HATCH", layer: "Kerbs", pattern: "ANSI37", solid_fill: false, path_flags: [3] },
        { type: "HATCH", layer: "Kerbs", pattern: "NET", solid_fill: false, path_flags: [3] },
        { type: "HATCH", layer: "Kerbs", pattern: "LINE", solid_fill: false, path_flags: [3] },
        { type: "HATCH", layer: "Kerbs", pattern: "DOTS", solid_fill: false, path_flags: [3] },
        ...DIMS.map(dimensionSpec),
        { type: "DIMENSION", layer: "Kerbs", dimtype: 0, block_text: "12.345" },
        { type: "DIMENSION", layer: "Kerbs", dimtype: 4, block_text: "R7.500" },
        {
          type: "DIMENSION",
          layer: "Kerbs",
          dimtype: 1,
          dimtext: "x \\{y\\} \\\\P\\Pz",
          block_text: "x \\{y\\} \\\\P\\Pz",
        },
      ],
    };
    const dxfPath = join(dir, "drawing.dxf");
    const expectedPath = join(dir, "drawing.expected.json");
    await writeFile(dxfPath, writeDxf(scene), "utf8");
    await writeFile(expectedPath, JSON.stringify(expected), "utf8");
    const result = await runDxfCheck(dxfPath, expectedPath);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });
});
