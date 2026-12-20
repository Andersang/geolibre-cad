import { describe, expect, it } from "vitest";
import { EPSG_CATALOG } from "../../../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../../../src/core/crs/local-frame";
import { displayGeoJson, toOrdinaryGeoJson } from "../../../../src/core/draw/convert/to-geojson";
import { DrawOpError } from "../../../../src/core/draw/errors";
import { areaPerimeter } from "../../../../src/core/draw/inquiry";
import {
  rotationAbout,
  scaleAbout,
  mirrorAcross,
  translation,
  applyToEntity,
} from "../../../../src/core/draw/geom/transform";
import {
  addEntities,
  DEFAULT_DIM_STYLE,
  emptyDrawing,
  upsertLayer,
} from "../../../../src/core/draw/model";
import { buildHatchLoops, setHatchProps } from "../../../../src/core/draw/ops/hatch";
import {
  parseDrawing,
  parseDrawingLenient,
  serializeDrawing,
} from "../../../../src/core/draw/serialize";
import type { DrawEntity, Drawing, NewEntity } from "../../../../src/core/draw/types";
import { drawingToScene } from "../../../../src/core/scene/cad-entities";
import type { LocalMultiPolygon, Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";

const SVY21 = EPSG_CATALOG.find((c) => c.code === 3414);
if (!SVY21) throw new Error("missing EPSG:3414");
const FRAME = createLocalFrame(SVY21, "m", { kind: "none" });

function rect(x0: number, y0: number, x1: number, y1: number, layer = "0"): NewEntity {
  return {
    layer,
    style: BY_LAYER,
    type: "polyline",
    closed: true,
    vertices: [
      { p: [x0, y0], bulge: 0 },
      { p: [x1, y0], bulge: 0 },
      { p: [x1, y1], bulge: 0 },
      { p: [x0, y1], bulge: 0 },
    ],
  };
}

function withDrawing(items: NewEntity[]): { d: Drawing; ids: string[] } {
  const base: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
  const res = addEntities(base, items);
  return { d: res.drawing, ids: res.ids };
}

describe("buildHatchLoops", () => {
  it("converts a circle into an exact 2-vertex bulge:1 closed loop", () => {
    const { d, ids } = withDrawing([
      { layer: "0", style: BY_LAYER, type: "circle", c: [10, 20], r: 5 },
    ]);
    const groups = buildHatchLoops(d, ids);
    expect(groups).toHaveLength(1);
    const loop = groups[0]?.loops[0] ?? [];
    expect(loop).toHaveLength(2);
    expect(loop[0]?.bulge).toBeCloseTo(1, 12);
    expect(loop[1]?.bulge).toBeCloseTo(1, 12);
  });

  it("assembles 4 separate lines into a single closed loop", () => {
    const { d, ids } = withDrawing([
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [10, 0] },
      { layer: "0", style: BY_LAYER, type: "line", a: [10, 0], b: [10, 6] },
      { layer: "0", style: BY_LAYER, type: "line", a: [10, 6], b: [0, 6] },
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 6], b: [0, 0] },
    ]);
    const groups = buildHatchLoops(d, ids);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.loops).toHaveLength(1);
    expect(groups[0]?.loops[0]).toHaveLength(4);
  });

  it("detects nested island holes and double-nested islands", () => {
    const { d, ids } = withDrawing([
      rect(0, 0, 20, 20), // outer (depth 0)
      rect(3, 3, 17, 17), // hole (depth 1)
      rect(7, 7, 13, 13), // inner island (depth 2)
      rect(30, 0, 40, 10), // disjoint outer (depth 0)
    ]);
    const groups = buildHatchLoops(d, ids);
    expect(groups).toHaveLength(3);
    expect(groups[0]?.loops).toHaveLength(2); // outer + hole
    expect(groups[1]?.loops).toHaveLength(1); // disjoint outer
    expect(groups[2]?.loops).toHaveLength(1); // inner island
  });

  it("rejects open lines and self-crossing boundaries", () => {
    const open = withDrawing([{ layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [5, 0] }]);
    expect(() => buildHatchLoops(open.d, open.ids)).toThrow(DrawOpError);

    const bowtie = withDrawing([
      {
        layer: "0",
        style: BY_LAYER,
        type: "polyline",
        closed: true,
        vertices: [
          { p: [0, 0], bulge: 0 },
          { p: [10, 10], bulge: 0 },
          { p: [10, 0], bulge: 0 },
          { p: [0, 10], bulge: 0 },
        ],
      },
    ]);
    expect(() => buildHatchLoops(bowtie.d, bowtie.ids)).toThrow(DrawOpError);
  });
});

describe("hatch entity operations", () => {
  const sampleHatch: DrawEntity = {
    id: "e1",
    layer: "0",
    style: BY_LAYER,
    type: "hatch",
    pattern: "ANSI31",
    scale: 2,
    angle: Math.PI / 4,
    loops: [
      [
        { p: [0, 0], bulge: 0 },
        { p: [10, 0], bulge: 0 },
        { p: [10, 10], bulge: 0 },
        { p: [0, 10], bulge: 0 },
      ],
      [
        { p: [5, 3], bulge: -1 },
        { p: [5, 7], bulge: -1 },
      ],
    ],
  };

  it("transforms loops, scale and angle under similarity transforms", () => {
    const moved = applyToEntity(sampleHatch, translation(5, -2));
    expect(moved.type).toBe("hatch");
    if (moved.type === "hatch") {
      expect(moved.loops[0]?.[0]?.p).toEqual([5, -2]);
    }
    const scaled = applyToEntity(sampleHatch, scaleAbout([0, 0], 3));
    if (scaled.type === "hatch") {
      expect(scaled.scale).toBeCloseTo(6, 9);
    }
    const rotated = applyToEntity(sampleHatch, rotationAbout([0, 0], Math.PI / 2));
    if (rotated.type === "hatch") {
      expect(rotated.angle).toBeCloseTo((3 * Math.PI) / 4, 9);
    }
    const mirrored = applyToEntity(sampleHatch, mirrorAcross([0, 0], [0, 1]));
    if (mirrored.type === "hatch") {
      expect(mirrored.loops[1]?.[0]?.bulge).toBe(1);
    }
  });

  it("round-trips through serializeDrawing and parseDrawing", () => {
    const d = addEntities({ ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } }, [
      {
        layer: "0",
        style: BY_LAYER,
        type: "hatch",
        pattern: "ANSI37",
        scale: 1.5,
        angle: 0.5,
        loops: sampleHatch.loops,
      },
    ]).drawing;
    const raw = serializeDrawing(d);
    expect(parseDrawing(raw)).toEqual(d);
    expect(parseDrawingLenient(raw)).toEqual({ drawing: d, dropped: 0 });
  });

  it("converts to display GeoJSON and ordinary GeoJSON with holes", () => {
    const d = {
      ...emptyDrawing(),
      crs: { kind: "epsg", code: 3414 } as const,
      entities: [sampleHatch],
    };
    const id = (p: Vec2): Vec2 => p;
    const disp = displayGeoJson(d, "0", id, 0.01, 500);
    expect(disp.features).toHaveLength(1);
    expect(disp.features[0]?.geometry.type).toBe("Polygon");
    expect(disp.features[0]?.properties).toMatchObject({ kind: "hatch", pattern: "ANSI31" });
    if (disp.features[0]?.geometry.type === "Polygon") {
      expect(disp.features[0].geometry.coordinates).toHaveLength(2);
    }
    const ordinary = toOrdinaryGeoJson([sampleHatch], id, DEFAULT_DIM_STYLE, 500);
    expect(ordinary.skipped).toBe(0);
    expect(ordinary.data.features[0]?.properties).toMatchObject({
      cadType: "hatch",
      pattern: "ANSI31",
    });
    expect(areaPerimeter(sampleHatch).area).toBeCloseTo(100 - Math.PI * 4, 6);
  });

  it("updates hatch properties and refuses locked layers or invalid scale", () => {
    let d = withDrawing([
      {
        layer: "0",
        style: BY_LAYER,
        type: "hatch",
        pattern: "SOLID",
        scale: 1,
        angle: 0,
        loops: sampleHatch.loops,
      },
    ]).d;
    const updated = setHatchProps(d, ["e1"], { pattern: "NET", scale: 2, angle: Math.PI / 2 });
    const h = updated.entities[0];
    expect(h?.type).toBe("hatch");
    if (h?.type === "hatch") {
      expect(h.pattern).toBe("NET");
      expect(h.scale).toBe(2);
      expect(h.angle).toBeCloseTo(Math.PI / 2, 9);
    }
    expect(() => setHatchProps(d, ["e1"], { scale: 0 })).toThrow(DrawOpError);
    d = upsertLayer(d, {
      name: "Locked",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: true,
    });
    d = { ...d, entities: d.entities.map((e) => ({ ...e, layer: "Locked" })) };
    expect(() => setHatchProps(d, ["e1"], { pattern: "DOTS" })).toThrow(DrawOpError);
  });

  it("exports exact bulged loops when unclipped and clips rings when bounded", () => {
    const d = {
      ...emptyDrawing(),
      crs: { kind: "epsg", code: 3414 } as const,
      entities: [sampleHatch],
    };
    const unclipped = drawingToScene(d, FRAME, true, null, "exact", 500);
    const uh = unclipped.entities.find((e) => e.kind === "hatch");
    expect(uh?.loops).toHaveLength(2);
    expect(uh?.pattern?.pattern).toBe("ANSI31");

    const area: LocalMultiPolygon = [
      [
        [
          [0, 0],
          [6, 0],
          [6, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    ];
    const clipped = drawingToScene(
      d,
      FRAME,
      true,
      { kind: "shape", area, drawingScale: 500, frameRotationDeg: null },
      "exact",
      500,
    );
    const ch = clipped.entities.find((e) => e.kind === "hatch");
    expect(ch?.rings.length).toBeGreaterThanOrEqual(1);
    expect(ch?.loops).toBeUndefined();
  });
});
