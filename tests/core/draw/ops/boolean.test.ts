import { difference } from "polygon-clipping";
import { describe, expect, it } from "vitest";
import { DrawOpError } from "../../../../src/core/draw/errors";
import { closedArea } from "../../../../src/core/draw/geom/measure";
import { entitySegments, type Seg } from "../../../../src/core/draw/geom/segments";
import { addEntities, emptyDrawing, upsertLayer } from "../../../../src/core/draw/model";
import { booleanOp, snapRingsForRetry } from "../../../../src/core/draw/ops/boolean";
import type { DrawEntity, Drawing, NewEntity } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";

function circle(c: Vec2, r: number, layer = "0"): NewEntity {
  return { layer, style: BY_LAYER, type: "circle", c, r };
}

function rect(x0: number, y0: number, x1: number, y1: number, layer = "0"): NewEntity {
  const pts: Vec2[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  return {
    layer,
    style: BY_LAYER,
    type: "polyline",
    vertices: pts.map((p) => ({ p, bulge: 0 })),
    closed: true,
  };
}

function poly(pts: Vec2[]): NewEntity {
  return {
    layer: "0",
    style: BY_LAYER,
    type: "polyline",
    vertices: pts.map((p) => ({ p, bulge: 0 })),
    closed: true,
  };
}

function build(items: NewEntity[]): { drawing: Drawing; ids: string[] } {
  let d = emptyDrawing();
  for (const [name, locked] of [
    ["A", false],
    ["L", true],
  ] as const) {
    d = upsertLayer(d, {
      name,
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked,
    });
  }
  return addEntities(d, items);
}

function results(d: Drawing, ids: readonly string[]): DrawEntity[] {
  return ids.map((id) => {
    const e = d.entities.find((x) => x.id === id);
    if (!e) throw new Error(`missing ${id}`);
    return e;
  });
}

function area(e: DrawEntity): number {
  return Math.abs(closedArea(entitySegments(e)));
}

function expectError(fn: () => unknown, message: string): void {
  expect(fn).toThrow(DrawOpError);
  expect(fn).toThrow(message);
}

/** Area of the lens shared by two circles of radius r whose centres are d apart. */
function lens(r: number, d: number): number {
  return 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
}

describe("booleanOp", () => {
  it("unites two overlapping circles into one polyline of two arcs", () => {
    const { drawing, ids } = build([circle([0, 0], 5, "A"), circle([6, 0], 5)]);
    const [a = "", b = ""] = ids;
    const out = booleanOp(drawing, "union", [a], [b]);
    const [shape, ...rest] = results(out.drawing, out.ids);
    expect(rest).toHaveLength(0);
    if (shape?.type !== "polyline") throw new Error("expected a polyline");
    expect(shape.closed).toBe(true);
    expect(shape.layer).toBe("A");
    const segs = entitySegments(shape);
    expect(segs).toHaveLength(2);
    expect(segs.every((s) => s.kind === "arc")).toBe(true);
    expect(Math.abs(area(shape) - (50 * Math.PI - lens(5, 6)))).toBeLessThan(1e-9);
    expect(out.drawing.entities).toHaveLength(1);
  });

  it("subtracts a circle straddling a square's edge, leaving one arc of radius 2", () => {
    const { drawing, ids } = build([rect(-10, -10, 10, 10), circle([10, 0], 2)]);
    const [sq = "", c = ""] = ids;
    const out = booleanOp(drawing, "subtract", [sq], [c]);
    const [shape, ...rest] = results(out.drawing, out.ids);
    expect(rest).toHaveLength(0);
    if (!shape) throw new Error("no result");
    expect(Math.abs(area(shape) - (400 - 2 * Math.PI))).toBeLessThan(1e-9);
    const arcs = entitySegments(shape).filter((s) => s.kind === "arc");
    expect(arcs).toHaveLength(1);
    expect(Math.abs((arcs[0]?.r ?? 0) - 2)).toBeLessThan(1e-9);
  });

  it("subtracts at UTM coordinates to a micrometre", () => {
    const [ox, oy] = [372000, 142500];
    const { drawing, ids } = build([
      rect(ox - 10, oy - 10, ox + 10, oy + 10),
      circle([ox + 10, oy], 2),
    ]);
    const [sq = "", c = ""] = ids;
    const out = booleanOp(drawing, "subtract", [sq], [c]);
    const [shape, ...rest] = results(out.drawing, out.ids);
    expect(rest).toHaveLength(0);
    if (!shape) throw new Error("no result");
    expect(Math.abs(area(shape) - (400 - 2 * Math.PI))).toBeLessThan(1e-6);
    const arcs = entitySegments(shape).filter((s) => s.kind === "arc");
    expect(arcs).toHaveLength(1);
    const [only] = arcs;
    if (only?.kind !== "arc") throw new Error("expected an arc");
    expect(Math.abs(only.r - 2)).toBeLessThan(1e-6);
    expect(Math.hypot(only.c[0] - (ox + 10), only.c[1] - oy)).toBeLessThan(1e-6);
  });

  it("intersects two circles into their lens", () => {
    const { drawing, ids } = build([circle([0, 0], 5), circle([6, 0], 5)]);
    const [a = "", b = ""] = ids;
    const out = booleanOp(drawing, "intersect", [a], [b]);
    const [shape] = results(out.drawing, out.ids);
    if (!shape) throw new Error("no result");
    expect(entitySegments(shape)).toHaveLength(2);
    expect(Math.abs(area(shape) - lens(5, 6))).toBeLessThan(1e-9);
  });

  it("refuses an empty intersection and leaves the model unchanged", () => {
    const { drawing, ids } = build([rect(0, 0, 1, 1), rect(5, 5, 6, 6)]);
    const [a = "", b = ""] = ids;
    const before = structuredClone(drawing);
    expectError(() => booleanOp(drawing, "intersect", [a], [b]), "The result is empty.");
    expect(drawing).toEqual(before);
  });

  it("unites touching squares into one rectangle of four vertices", () => {
    const { drawing, ids } = build([rect(0, 0, 10, 10), rect(10, 0, 20, 10)]);
    const [a = "", b = ""] = ids;
    const out = booleanOp(drawing, "union", [a], [b]);
    const [shape, ...rest] = results(out.drawing, out.ids);
    expect(rest).toHaveLength(0);
    if (shape?.type !== "polyline") throw new Error("expected a polyline");
    expect(shape.vertices).toHaveLength(4);
    expect(shape.vertices.every((v) => v.bulge === 0)).toBe(true);
    expect(Math.abs(area(shape) - 200)).toBeLessThan(1e-9);
  });

  it("gives one closed polyline per ring for a result with a hole", () => {
    const { drawing, ids } = build([rect(-10, -10, 10, 10), circle([0, 0], 2)]);
    const [sq = "", c = ""] = ids;
    const out = booleanOp(drawing, "subtract", [sq], [c]);
    const shapes = results(out.drawing, out.ids);
    expect(shapes).toHaveLength(2);
    const areas = shapes.map(area).sort((x, y) => x - y);
    expect(Math.abs((areas[0] ?? 0) - 4 * Math.PI)).toBeLessThan(1e-9);
    expect(Math.abs((areas[1] ?? 0) - 400)).toBeLessThan(1e-9);
    const hole = shapes.find((s) => s.type === "polyline" && s.vertices.length === 2);
    expect(hole).toBeDefined();
  });

  it("gives one polyline per face for separate pieces", () => {
    const { drawing, ids } = build([rect(0, 0, 1, 1), rect(5, 5, 6, 6)]);
    const [a = "", b = ""] = ids;
    const out = booleanOp(drawing, "union", [a], [b]);
    expect(out.ids).toHaveLength(2);
    expect(out.drawing.entities).toHaveLength(2);
  });

  it("refuses open shapes", () => {
    const { drawing, ids } = build([
      rect(0, 0, 10, 10),
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [5, 5] },
    ]);
    const [a = "", b = ""] = ids;
    expectError(() => booleanOp(drawing, "union", [a], [b]), "Booleans need closed shapes.");
  });

  it("refuses shapes on a locked layer", () => {
    const { drawing, ids } = build([rect(0, 0, 10, 10), rect(5, 5, 15, 15, "L")]);
    const [a = "", b = ""] = ids;
    expectError(() => booleanOp(drawing, "union", [a], [b]), "The layer L is locked.");
  });
});

describe("booleanOp robustness", () => {
  const COMBINE = "The shapes could not be combined. Try simplifying them.";
  const CROSSING = "Booleans need shapes whose edges do not cross themselves.";
  const NO_AREA = "A shape has no area.";

  it("combines near-coincident shapes from imported drawings on a retry", () => {
    const first: Vec2[] = [
      [2.000002, 0],
      [3, 0],
      [3, 3.000002],
      [2.000002, 3.000002],
    ];
    const second: Vec2[] = [
      [2.0000005, 2.00001],
      [4.0000005, 2.00001],
      [4.0000004, 4.0000095],
      [2.0000025, 4.00001],
    ];
    const { drawing, ids } = build([poly(first), poly(second)]);
    const [a = "", b = ""] = ids;
    const out = booleanOp(drawing, "subtract", [a], [b]);
    const got = results(out.drawing, out.ids).reduce((sum, e) => sum + area(e), 0);
    // The shapes are straight, so polygon-clipping on their vertices is an exact reference.
    const ring = (pts: Vec2[]): [number, number][][] => [
      [...pts, pts[0] ?? [0, 0]].map(([x, y]): [number, number] => [x, y]),
    ];
    let want = 0;
    for (const piece of difference(ring(first), ring(second))) {
      piece.forEach((r, k) => {
        let twice = 0;
        for (let i = 0; i + 1 < r.length; i++) {
          const [px = 0, py = 0] = r[i] ?? [];
          const [qx = 0, qy = 0] = r[i + 1] ?? [];
          twice += px * qy - qx * py;
        }
        want += (k === 0 ? 1 : -1) * Math.abs(twice / 2);
      });
    }
    expect(Math.abs(got - want)).toBeLessThan(1e-4);
  });

  it("refuses coordinates that are not numbers, model unchanged", () => {
    const { drawing, ids } = build([rect(0, 0, NaN, 2), rect(0, 0, 1, 1)]);
    const [a = "", b = ""] = ids;
    const before = structuredClone(drawing);
    expectError(() => booleanOp(drawing, "union", [a], [b]), COMBINE);
    expect(drawing).toEqual(before);
  });

  it("refuses a bowtie, whose edges cross themselves, for union and intersect", () => {
    const bowtie = poly([
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
    ]);
    const u = build([bowtie, rect(2, 2, 8, 8)]);
    expectError(() => booleanOp(u.drawing, "union", [u.ids[0] ?? ""], [u.ids[1] ?? ""]), CROSSING);
    const i = build([rect(-1, -1, 11, 11), bowtie]);
    expectError(
      () => booleanOp(i.drawing, "intersect", [i.ids[0] ?? ""], [i.ids[1] ?? ""]),
      CROSSING,
    );
  });

  it("refuses a polyline that doubles back on itself", () => {
    const spike = poly([
      [0, 0],
      [10, 0],
      [10, 10],
      [10, 15],
      [10, 10],
      [0, 10],
    ]);
    const { drawing, ids } = build([spike, rect(5, 5, 15, 8)]);
    expectError(() => booleanOp(drawing, "union", [ids[0] ?? ""], [ids[1] ?? ""]), CROSSING);
  });

  it("checks a 10 000-vertex ring for crossings quickly", () => {
    const n = 10000;
    const pts: Vec2[] = [];
    for (let k = 0; k < n; k++) {
      const t = (2 * Math.PI * k) / n;
      pts.push([100 * Math.cos(t), 100 * Math.sin(t)]);
    }
    // Swapping two neighbouring vertices makes the edges either side of them cross.
    const [p, q] = [pts[n / 2], pts[n / 2 + 1]];
    if (p && q) [pts[n / 2], pts[n / 2 + 1]] = [q, p];
    const { drawing, ids } = build([poly(pts), rect(-1, -1, 1, 1)]);
    const t0 = performance.now();
    expectError(() => booleanOp(drawing, "union", [ids[0] ?? ""], [ids[1] ?? ""]), CROSSING);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it("refuses shapes without area", () => {
    const flat = build([
      poly([
        [0, 0],
        [10, 0],
        [5, 0],
      ]),
      rect(0, 0, 1, 1),
    ]);
    expectError(
      () => booleanOp(flat.drawing, "union", [flat.ids[0] ?? ""], [flat.ids[1] ?? ""]),
      NO_AREA,
    );
    for (const r of [0, 1e-8]) {
      const dot = build([rect(0, 0, 2, 2), circle([1, 1], r)]);
      expectError(
        () => booleanOp(dot.drawing, "subtract", [dot.ids[0] ?? ""], [dot.ids[1] ?? ""]),
        NO_AREA,
      );
    }
  });

  it("orients outer rings counter-clockwise and holes clockwise", () => {
    const { drawing, ids } = build([rect(-10, -10, 10, 10), circle([0, 0], 2)]);
    const out = booleanOp(drawing, "subtract", [ids[0] ?? ""], [ids[1] ?? ""]);
    const signed = results(out.drawing, out.ids)
      .map((e) => closedArea(entitySegments(e)))
      .sort((x, y) => x - y);
    expect(Math.abs((signed[0] ?? 0) + 4 * Math.PI)).toBeLessThan(1e-9);
    expect(Math.abs((signed[1] ?? 0) - 400)).toBeLessThan(1e-9);
  });

  it("handles partly coincident edges", () => {
    for (const [op, want] of [
      ["union", 125],
      ["subtract", 75],
      ["intersect", 25],
    ] as const) {
      const { drawing, ids } = build([rect(0, 0, 10, 10), rect(5, 0, 15, 5)]);
      const out = booleanOp(drawing, op, [ids[0] ?? ""], [ids[1] ?? ""]);
      const shapes = results(out.drawing, out.ids);
      const [only, ...rest] = shapes;
      expect(rest).toHaveLength(0);
      if (!only) throw new Error("no result");
      expect(Math.abs(area(only) - want)).toBeLessThan(1e-9);
    }
  });

  it("unites each set first when both hold several shapes", () => {
    const { drawing, ids } = build([
      rect(0, 0, 10, 10),
      rect(20, 0, 30, 10),
      rect(5, -5, 8, 15),
      rect(22, -5, 25, 15),
    ]);
    const [a = "", b = "", c = "", e = ""] = ids;
    const out = booleanOp(drawing, "subtract", [a, b], [c, e]);
    const shapes = results(out.drawing, out.ids);
    expect(shapes).toHaveLength(4);
    const areas = shapes.map(area).sort((x, y) => x - y);
    [20, 20, 50, 50].forEach((want, k) => {
      expect(Math.abs((areas[k] ?? 0) - want)).toBeLessThan(1e-9);
    });
    expect(out.drawing.entities).toHaveLength(4);
  });
});

describe("snapRingsForRetry", () => {
  /** A closed ring of straight segments through points. */
  function ring(pts: Vec2[]): Seg[] {
    return pts.map((a, i) => ({ kind: "line", a, b: pts[(i + 1) % pts.length] ?? a }));
  }

  /** Two lobes meeting near (5, 5): their tips are 2 µm apart, one grid step at 10 µm. */
  const PINCHED = ring([
    [0, 0],
    [10, 0],
    [5, 5],
    [10, 10],
    [0, 10],
    [5, 5.000002],
  ]);

  it("keeps a ring that snapping leaves valid", () => {
    const out = snapRingsForRetry([PINCHED], 1e-6);
    expect(out).toHaveLength(1);
  });

  it("refuses a ring that snapping makes touch itself", () => {
    expect(() => snapRingsForRetry([PINCHED], 1e-5)).toThrow(
      new DrawOpError("Booleans need shapes whose edges do not cross themselves."),
    );
  });

  it("refuses a ring that snapping collapses or flattens", () => {
    const sliver = ring([
      [0, 0],
      [10, 0],
      [10, 0.000004],
    ]);
    expect(() => snapRingsForRetry([sliver], 1e-5)).toThrow(
      new DrawOpError("A shape has no area."),
    );
  });
});
