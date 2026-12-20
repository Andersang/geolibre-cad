import { describe, expect, it } from "vitest";
import { EPSG_CATALOG, type CrsDef } from "../../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../../src/core/crs/local-frame";
import { createProjector } from "../../../src/core/crs/projector";
import { addEntities, emptyDrawing, upsertLayer } from "../../../src/core/draw/model";
import type { Drawing, DrawLayer, EntityStyle, NewEntity } from "../../../src/core/draw/types";
import { drawingToScene, referenceToScene } from "../../../src/core/scene/cad-entities";
import { buildScene } from "../../../src/core/scene/build-scene";
import { writeDxf } from "../../../src/core/dxf/write-dxf";
import { defaultSettings } from "../../../src/core/settings";
import type { CadEntity, SiteBoundary, Vec2 } from "../../../src/core/types";

function crs(code: number): CrsDef {
  const def = EPSG_CATALOG.find((d) => d.code === code);
  if (!def) throw new Error(`missing EPSG:${String(code)}`);
  return def;
}

const UTM48N = crs(32648);
const BASE_E = 372000;
const BASE_N = 142500;
const ROT = (15 * Math.PI) / 180;
const FRAME = createLocalFrame(UTM48N, "mm", {
  kind: "point",
  easting: BASE_E,
  northing: BASE_N,
  rotationDeg: 15,
  crsKey: "EPSG:32648",
});
const NO_BOUNDARY: SiteBoundary = {
  kind: "none",
  area: null,
  drawingScale: 500,
  frameRotationDeg: null,
};
const BY_LAYER: EntityStyle = { color: null, linetype: null, lineweight: null };

const LAYER_A: DrawLayer = {
  name: "Kerbs",
  color: { aci: 3, trueColor: null },
  linetype: "Dashed",
  lineweight: 35,
  on: true,
  locked: true,
};
const LAYER_OFF: DrawLayer = { ...LAYER_A, name: "Hidden", linetype: "Hidden", on: false };

/** R(15°)·(p − base)·1000, the expected local position of a projected point. */
function local(p: Vec2): Vec2 {
  const dx = p[0] - BASE_E;
  const dy = p[1] - BASE_N;
  const c = Math.cos(ROT);
  const s = Math.sin(ROT);
  return [(dx * c - dy * s) * 1000, (dx * s + dy * c) * 1000];
}

function expectNear(actual: Vec2, want: Vec2, tol = 1e-6): void {
  expect(Math.abs(actual[0] - want[0])).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual[1] - want[1])).toBeLessThanOrEqual(tol);
}

function at(x: number, y: number): Vec2 {
  return [BASE_E + x, BASE_N + y];
}

/** A drawing in UTM 48N: line 12.345 m, arc r 7.5, bulged polyline, circle, text, 5 dimensions. */
function sample(crsCode = 32648, origin: Vec2 = [BASE_E, BASE_N]): Drawing {
  const p = (x: number, y: number): Vec2 => [origin[0] + x, origin[1] + y];
  let d = upsertLayer(emptyDrawing(), LAYER_A);
  d = upsertLayer(d, LAYER_OFF);
  const base = { layer: "Kerbs", style: BY_LAYER };
  const items: NewEntity[] = [
    { ...base, type: "line", a: p(1, 1), b: p(13.345, 1) },
    { ...base, type: "arc", c: p(10, 5), r: 7.5, start: 0.1, end: 2 },
    {
      ...base,
      type: "polyline",
      vertices: [
        { p: p(20, 0), bulge: 0 },
        { p: p(24, 0), bulge: 0.5 },
        { p: p(24, 4), bulge: 0 },
      ],
      closed: true,
    },
    {
      layer: "Kerbs",
      style: { color: { aci: 1, trueColor: 0xff0000 }, linetype: "Center", lineweight: 50 },
      type: "circle",
      c: p(30, 10),
      r: 3,
    },
    { ...base, type: "text", at: p(5, 15), height: 2.5, rotation: 0.2, text: "Lot 1" },
    {
      ...base,
      type: "dimension",
      dim: { kind: "linear", p1: p(1, 1), p2: p(13.345, 1), at: p(5, -2), rotation: 0, text: null },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "aligned", p1: p(0, 0), p2: p(3, 4), at: p(0, 2), text: "5 m" },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "angular", vertex: p(0, 0), p1: p(5, 0), p2: p(0, 5), at: p(3, 3), text: null },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "radius", c: p(10, 5), r: 7.5, angle: 0.7, text: null },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "diameter", c: p(30, 10), r: 3, angle: 1.2, text: null },
    },
    { layer: "Hidden", style: BY_LAYER, type: "line", a: p(0, 0), b: p(1, 0) },
  ];
  d = addEntities(d, items).drawing;
  return { ...d, crs: { kind: "epsg", code: crsCode } };
}

function only<K extends CadEntity["kind"]>(
  entities: readonly CadEntity[],
  kind: K,
): Extract<CadEntity, { kind: K }>[] {
  return entities.filter((e): e is Extract<CadEntity, { kind: K }> => e.kind === kind);
}

describe("drawingToScene with a matching CRS", () => {
  const out = drawingToScene(sample(), FRAME, true, NO_BOUNDARY, "exact", 500);

  it("exports only layers that are on, with their colour, linetype and lineweight", () => {
    // The drawing's layer "0" stays DXF layer "0", with its own properties.
    expect(out.layers).toEqual([
      { name: "0", color: { aci: 7, trueColor: null }, linetype: "Continuous", lineweight: -3 },
      {
        name: "Layer 1",
        color: { aci: 7, trueColor: null },
        linetype: "Continuous",
        lineweight: -3,
      },
      { name: "Kerbs", color: { aci: 3, trueColor: null }, linetype: "Dashed", lineweight: 35 },
    ]);
    expect(out.entities.every((e) => e.layer === "Kerbs")).toBe(true);
    expect(out.warnings).toEqual([]);
  });

  it("keeps a true arc: r 7500, centre R(15°)·(c − base)·1000, angles + 15°", () => {
    const [arc] = only(out.entities, "arc");
    if (!arc) throw new Error("no arc");
    expect(Math.abs(arc.r - 7500)).toBeLessThanOrEqual(1e-6);
    expectNear(arc.c, local(at(10, 5)));
    expectNear(arc.c, FRAME.projectedToLocal(at(10, 5)));
    expect(arc.startDeg).toBeCloseTo((0.1 * 180) / Math.PI + 15, 9);
    expect(arc.endDeg).toBeCloseTo((2 * 180) / Math.PI + 15, 9);
  });

  it("writes the line 12.345 m as 12345 mm", () => {
    const [line] = only(out.entities, "line");
    if (!line) throw new Error("no line");
    expectNear(line.a, local(at(1, 1)));
    const len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]);
    expect(Math.abs(len - 12345)).toBeLessThanOrEqual(1e-6);
    expect(line.style).toEqual({
      color: { aci: 256, trueColor: null },
      linetype: "ByLayer",
      lineweight: -1,
    });
  });

  it("keeps polyline bulges and the circle, with the entity's own style", () => {
    const [poly] = only(out.entities, "lwpolyline");
    expect(poly?.closed).toBe(true);
    expect(poly?.vertices.map((v) => v.bulge)).toEqual([0, 0.5, 0]);
    expectNear(poly?.vertices[1]?.p ?? [NaN, NaN], local(at(24, 0)));
    const [circle] = only(out.entities, "circle");
    expect(Math.abs((circle?.r ?? 0) - 3000)).toBeLessThanOrEqual(1e-6);
    expect(circle?.style).toEqual({
      color: { aci: 1, trueColor: 0xff0000 },
      linetype: "Center",
      lineweight: 50,
    });
  });

  it("turns text with the frame and scales its height", () => {
    const [text] = only(out.entities, "text");
    expect(text?.text).toBe("Lot 1");
    expect(Math.abs((text?.height ?? 0) - 2500)).toBeLessThanOrEqual(1e-9);
    expect(text?.rotationDeg).toBeCloseTo((0.2 * 180) / Math.PI + 15, 9);
  });

  it("exports five dimensions with their measurement in drawing units", () => {
    const dims = only(out.entities, "dimension");
    expect(dims.map((d) => d.dim.kind)).toEqual([
      "linear",
      "aligned",
      "angular",
      "radius",
      "diameter",
    ]);
    const [linear, aligned, angular, radius, diameter] = dims;
    expect(Math.abs((linear?.measurement ?? 0) - 12345)).toBeLessThanOrEqual(1e-6);
    if (linear?.dim.kind !== "linear") throw new Error("not linear");
    expect(linear.dim.rotation).toBeCloseTo(ROT, 12);
    expect(linear.text).toBeNull();
    expect(Math.abs((aligned?.measurement ?? 0) - 5000)).toBeLessThanOrEqual(1e-6);
    expect(aligned?.text).toBe("5 m");
    expect(angular?.measurement).toBeCloseTo(Math.PI / 2, 12);
    expect(Math.abs((radius?.measurement ?? 0) - 7500)).toBeLessThanOrEqual(1e-6);
    expect(Math.abs((diameter?.measurement ?? 0) - 6000)).toBeLessThanOrEqual(1e-6);
  });
});

describe("drawingToScene with a mismatched CRS", () => {
  const svy21 = crs(3414);
  const project = createProjector(svy21);
  const origin = project.forward(FRAME.toLngLat([0, 0]));
  const out = drawingToScene(sample(3414, origin), FRAME, false, NO_BOUNDARY, "exact", 500);

  it("converts arcs to short segments and warns", () => {
    expect(only(out.entities, "arc")).toEqual([]);
    expect(only(out.entities, "circle")).toEqual([]);
    for (const poly of only(out.entities, "lwpolyline")) {
      expect(poly.vertices.every((v) => v.bulge === 0)).toBe(true);
    }
    expect(out.warnings).toEqual([
      "Drawing CRS EPSG:3414 differs from export CRS EPSG:32648: " +
        "arcs were converted to short segments.",
    ]);
  });

  it("carries points through WGS 84 into the frame", () => {
    const [line] = only(out.entities, "line");
    const a: Vec2 = [origin[0] + 1, origin[1] + 1];
    expectNear(line?.a ?? [NaN, NaN], FRAME.toLocal(project.inverse(a)), 1e-6);
  });
});

describe("drawingToScene with a boundary", () => {
  const frame = createLocalFrame(UTM48N, "m", { kind: "none" });
  const area: Vec2[] = [
    [BASE_E + 11, BASE_N - 100],
    [BASE_E + 100, BASE_N - 100],
    [BASE_E + 100, BASE_N + 100],
    [BASE_E + 11, BASE_N + 100],
    [BASE_E + 11, BASE_N - 100],
  ];
  const boundary: SiteBoundary = { ...NO_BOUNDARY, kind: "shape", area: [[area]] };
  const out = drawingToScene(sample(), frame, true, boundary, "exact", 500);

  it("cuts curves at the boundary, keeps inside text and whole inside dimensions", () => {
    const [line] = only(out.entities, "line");
    expectNear(line?.a ?? [NaN, NaN], at(11, 1));
    expect(only(out.entities, "arc")).toHaveLength(1);
    expect(only(out.entities, "lwpolyline")).toHaveLength(1);
    expect(only(out.entities, "text")).toEqual([]);
    expect(only(out.entities, "dimension").map((d) => d.dim.kind)).toEqual(["diameter"]);
    expect(only(out.entities, "circle")).toHaveLength(1);
    expect(out.warnings).toEqual(["4 dimensions outside the boundary were left out."]);
  });
});

describe("drawingToScene details", () => {
  const frame = createLocalFrame(UTM48N, "m", { kind: "none" });
  const square = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
    at(x0, y0),
    at(x1, y0),
    at(x1, y1),
    at(x0, y1),
    at(x0, y0),
  ];
  const site = (ring: Vec2[]): SiteBoundary => ({ ...NO_BOUNDARY, kind: "shape", area: [[ring]] });
  const drawingOf = (items: NewEntity[]): Drawing => ({
    ...addEntities(upsertLayer(emptyDrawing(), LAYER_A), items).drawing,
    crs: { kind: "epsg", code: 32648 },
  });
  const base = { layer: "Kerbs", style: BY_LAYER };

  it("keeps an inscribed circle a CIRCLE and a touched closed polyline closed", () => {
    const d = drawingOf([
      { ...base, type: "circle", c: at(0, 0), r: 10 },
      {
        ...base,
        type: "polyline",
        vertices: [
          { p: at(-10, -10), bulge: 0 },
          { p: at(0, -10), bulge: 0 },
          { p: at(0, 0), bulge: 0 },
        ],
        closed: true,
      },
    ]);
    const out = drawingToScene(d, frame, true, site(square(-10, -10, 10, 10)), "exact", 500);
    expect(only(out.entities, "circle")).toHaveLength(1);
    expect(only(out.entities, "arc")).toEqual([]);
    expect(only(out.entities, "lwpolyline").map((p) => p.closed)).toEqual([true]);
  });

  it("keeps a radius or diameter dimension only when its rim points are inside too", () => {
    const dims: NewEntity[] = [
      {
        ...base,
        type: "dimension",
        dim: { kind: "radius", c: at(5, 0), r: 4, angle: 0, text: null },
      },
      {
        ...base,
        type: "dimension",
        dim: { kind: "radius", c: at(5, 0), r: 4, angle: Math.PI, text: null },
      },
      {
        ...base,
        type: "dimension",
        dim: { kind: "diameter", c: at(5, 0), r: 4, angle: 0, text: null },
      },
    ];
    const out = drawingToScene(
      drawingOf(dims),
      frame,
      true,
      site(square(2, -10, 20, 10)),
      "exact",
      500,
    );
    const kept = only(out.entities, "dimension");
    expect(kept).toHaveLength(1);
    expect(kept[0]?.dim).toMatchObject({ kind: "radius", angle: 0 });
    expect(out.warnings).toEqual(["2 dimensions outside the boundary were left out."]);
  });

  it("writes arc angles that cross 0° after the frame's rotation", () => {
    const d = drawingOf([{ ...base, type: "arc", c: at(0, 0), r: 2, start: 5.9, end: 6.2 }]);
    const [arc] = only(drawingToScene(d, FRAME, true, NO_BOUNDARY, "exact", 500).entities, "arc");
    expect(arc?.startDeg).toBeCloseTo((5.9 * 180) / Math.PI + 15, 9);
    expect(arc?.endDeg).toBeCloseTo((6.2 * 180) / Math.PI + 15 - 360, 9);
  });

  it("shows the app value in the picture, fills <> and ignores an empty override", () => {
    const dims: NewEntity[] = [
      {
        ...base,
        type: "dimension",
        dim: { kind: "aligned", p1: at(0, 0), p2: at(3, 4), at: at(0, 2), text: null },
      },
      {
        ...base,
        type: "dimension",
        dim: { kind: "aligned", p1: at(0, 0), p2: at(3, 4), at: at(0, 2), text: "L=<> m" },
      },
      {
        ...base,
        type: "dimension",
        dim: { kind: "aligned", p1: at(0, 0), p2: at(3, 4), at: at(0, 2), text: "" },
      },
    ];
    const out = drawingToScene(drawingOf(dims), FRAME, true, NO_BOUNDARY, "exact", 500);
    const shown = only(out.entities, "dimension").map((e) => [e.text, e.graphics.text.value]);
    expect(shown).toEqual([
      [null, "5.000"],
      ["L=<> m", "L=5.000 m"],
      [null, "5.000"],
    ]);
  });
});

describe("referenceToScene", () => {
  it("prefixes reference layers with XREF- and skips layers that are off", () => {
    const reference = {
      fileName: "survey.dxf",
      crs: { kind: "epsg" as const, code: 32648 },
      units: "m" as const,
      placement: { kind: "as-is" as const },
      layers: [
        { name: "Walls", color: { aci: 5, trueColor: null }, on: true },
        { name: "Trees", color: { aci: 3, trueColor: null }, on: false },
      ],
      entities: [
        {
          id: "r1",
          layer: "Walls",
          style: BY_LAYER,
          type: "line" as const,
          a: at(0, 0),
          b: at(1, 0),
        },
        {
          id: "r2",
          layer: "Trees",
          style: BY_LAYER,
          type: "line" as const,
          a: at(0, 0),
          b: at(0, 1),
        },
      ],
      approximate: false,
      skipped: {},
    };
    const used = new Set<string>();
    const out = referenceToScene(reference, FRAME, true, NO_BOUNDARY, "exact", 500, used);
    expect(out.layers.map((l) => l.name)).toEqual(["XREF-Walls"]);
    expect(out.entities).toHaveLength(1);
    expect(out.entities[0]?.layer).toBe("XREF-Walls");
    expect(used.has("xref-walls")).toBe(true);
  });
});

describe("buildScene with a drawing", () => {
  it("adds the drawing's layers and entities and the GCAD dimension style", () => {
    const scene = buildScene({
      layers: [],
      settings: { ...defaultSettings(), units: "mm" },
      frame: FRAME,
      boundary: NO_BOUNDARY,
      images: [],
      drawing: sample(),
      includeReference: false,
    });
    expect(scene.layers.map((l) => l.name)).toContain("Kerbs");
    expect(only(scene.entities, "arc")).toHaveLength(1);
    expect(scene.dimStyle).toEqual({
      textHeight: 1250,
      arrowSize: 1250,
      extOffset: 625,
      extBeyond: 625,
      decimals: 3,
      linearFactor: 0.001,
    });
    expect(scene.paperUnit).toBe(500);
  });

  it("reports a CRS mismatch once in the skipped lines", () => {
    const svy = createLocalFrame(crs(3414), "m", { kind: "none" });
    const scene = buildScene({
      layers: [],
      settings: defaultSettings(),
      frame: svy,
      boundary: NO_BOUNDARY,
      images: [],
      drawing: sample(),
      includeReference: false,
    });
    expect(scene.skipped).toEqual([
      "Drawing CRS EPSG:32648 differs from export CRS EPSG:3414: " +
        "arcs were converted to short segments.",
    ]);
  });
});

/** The names of the LAYER table records of a DXF text. */
function dxfLayerNames(dxf: string): string[] {
  const lines = dxf.split("\n").map((l) => l.trim());
  const names: string[] = [];
  let inLayer = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const [code, value] = [lines[i], lines[i + 1] ?? ""];
    if (code === "0") inLayer = value === "LAYER";
    else if (inLayer && code === "2") names.push(value);
  }
  return names;
}

describe("layer 0 and Layer 1 in the DXF", () => {
  /** A new drawing with one line on its current layer, written as DXF. */
  const write = (d: Drawing): string => {
    const line: NewEntity = {
      layer: d.currentLayer,
      style: BY_LAYER,
      type: "line",
      a: at(0, 0),
      b: at(5, 0),
    };
    const drawn = {
      ...addEntities(d, [line]).drawing,
      crs: { kind: "epsg" as const, code: 32648 },
    };
    const out = drawingToScene(drawn, FRAME, true, NO_BOUNDARY, "exact", 500);
    return writeDxf({
      units: "mm",
      layers: out.layers,
      blocks: [],
      entities: out.entities,
      skipped: [],
    });
  };

  it("writes layer 0 for a drawing with objects only on Layer 1", () => {
    const dxf = write(emptyDrawing());
    expect(dxfLayerNames(dxf)).toContain("0");
    expect(dxfLayerNames(dxf)).toContain("Layer 1");
  });

  it("exports Layer 1 under the name the user gave it", () => {
    const d = emptyDrawing();
    const first = d.layers.find((l) => l.name === "Layer 1");
    if (!first) throw new Error("no Layer 1");
    const dxf = write(upsertLayer(d, { ...first, name: "A-WALL" }, "Layer 1"));
    expect(dxfLayerNames(dxf)).toContain("A-WALL");
    expect(dxfLayerNames(dxf)).toContain("0");
    expect(dxfLayerNames(dxf)).not.toContain("Layer 1");
    expect(dxf).toMatch(/\n\s*8\nA-WALL\n/);
  });
});
