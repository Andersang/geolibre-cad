import { describe, expect, it } from "vitest";
import { DrawOpError } from "../../../../src/core/draw/errors";
import { closedArea } from "../../../../src/core/draw/geom/measure";
import { offsetOutward } from "../../../../src/core/draw/geom/offset-chain";
import { entitySegments, pointAt } from "../../../../src/core/draw/geom/segments";
import { addEntities, emptyDrawing, upsertLayer } from "../../../../src/core/draw/model";
import { offsetEntity, offsetThrough } from "../../../../src/core/draw/ops/offset";
import type {
  DrawEntity,
  Drawing,
  EntityStyle,
  NewEntity,
  PolyVertex,
} from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { near9 } from "../../../helpers/geom-assert";
import {
  allParallel,
  maxDeviation,
  minDistance,
  ngonArea,
  perimeter,
  regularPolygon,
  selfIntersections,
  wrongSide,
} from "../../../helpers/offset-assert";

const RED: EntityStyle = { color: { aci: 1, trueColor: null }, linetype: "Dashed", lineweight: 25 };

function poly(vertices: PolyVertex[], closed: boolean, layer = "0"): NewEntity {
  return { layer, style: BY_LAYER, type: "polyline", vertices, closed };
}

function pts(points: Vec2[]): PolyVertex[] {
  return points.map((p) => ({ p, bulge: 0 }));
}

function single(item: NewEntity): { drawing: Drawing; id: string } {
  const { drawing, ids } = addEntities(emptyDrawing(), [item]);
  return { drawing, id: ids[0] ?? "" };
}

function byId(d: Drawing, id: string | undefined): DrawEntity {
  const e = d.entities.find((x) => x.id === id);
  if (!e) throw new Error(`missing ${String(id)}`);
  return e;
}

/** 10×10 square, CCW, whose top edge is a bulge-1 semicircle (r 5, centre [5, 10]). */
const DOME = poly(
  [
    { p: [0, 0], bulge: 0 },
    { p: [10, 0], bulge: 0 },
    { p: [10, 10], bulge: 1 },
    { p: [0, 10], bulge: 0 },
  ],
  true,
);

/** An L shape, CCW, arms 4 wide: its corner at [4, 4] is concave. */
const L_SHAPE = poly(
  pts([
    [0, 0],
    [10, 0],
    [10, 4],
    [4, 4],
    [4, 10],
    [0, 10],
  ]),
  true,
);

describe("offsetEntity: lines, arcs and circles", () => {
  it("offsets a line by 2 toward [5, 1]", () => {
    const { drawing, id } = single({
      layer: "0",
      style: RED,
      type: "line",
      a: [0, 0],
      b: [10, 0],
    });
    const out = offsetEntity(drawing, id, 2, [5, 1]);
    expect(out.ids).toHaveLength(1);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "line") throw new Error("expected a line");
    expect(near9(e.a, [0, 2])).toBe(true);
    expect(near9(e.b, [10, 2])).toBe(true);
    expect(e.style).toEqual(RED);
    expect(byId(out.drawing, id)).toMatchObject({ a: [0, 0], b: [10, 0] });
  });

  it("offsets a line to the right side too", () => {
    const { drawing, id } = single({
      layer: "0",
      style: BY_LAYER,
      type: "line",
      a: [0, 0],
      b: [10, 0],
    });
    const e = byId(offsetEntity(drawing, id, 2, [5, -7]).drawing, "e2");
    expect(e).toMatchObject({ type: "line" });
    if (e.type !== "line") return;
    expect(near9(e.a, [0, -2])).toBe(true);
    expect(near9(e.b, [10, -2])).toBe(true);
  });

  it("offsets a circle of r 5 outward by 2 to r 7", () => {
    const { drawing, id } = single({ layer: "0", style: RED, type: "circle", c: [1, 2], r: 5 });
    const out = offsetEntity(drawing, id, 2, [20, 2]);
    const e = byId(out.drawing, out.ids[0]);
    expect(e).toMatchObject({ type: "circle", c: [1, 2], style: RED });
    if (e.type === "circle") expect(e.r).toBeCloseTo(7, 12);
  });

  it("refuses to offset a circle of r 5 inward by 6", () => {
    const { drawing, id } = single({
      layer: "0",
      style: BY_LAYER,
      type: "circle",
      c: [0, 0],
      r: 5,
    });
    expect(() => offsetEntity(drawing, id, 6, [1, 0])).toThrow(DrawOpError);
    expect(() => offsetEntity(drawing, id, 6, [1, 0])).toThrow(
      "The offset is larger than the radius.",
    );
  });

  it("offsets an arc inward, keeping its angles", () => {
    const { drawing, id } = single({
      layer: "0",
      style: BY_LAYER,
      type: "arc",
      c: [0, 0],
      r: 5,
      start: 0.25,
      end: 2,
    });
    const e = byId(offsetEntity(drawing, id, 1.5, [0.5, 0.5]).drawing, "e2");
    expect(e).toMatchObject({ type: "arc", c: [0, 0], start: 0.25, end: 2 });
    if (e.type === "arc") expect(e.r).toBeCloseTo(3.5, 12);
  });

  it("refuses a zero distance, text and locked layers", () => {
    const { drawing, id } = single({
      layer: "0",
      style: BY_LAYER,
      type: "line",
      a: [0, 0],
      b: [1, 0],
    });
    expect(() => offsetEntity(drawing, id, 0, [0, 1])).toThrow(
      "The offset distance must be greater than zero.",
    );
    expect(() => offsetEntity(drawing, id, 1, [0.5, 0])).toThrow(
      "Pick a point to one side of the object.",
    );
    const text = single({
      layer: "0",
      style: BY_LAYER,
      type: "text",
      at: [0, 0],
      height: 1,
      rotation: 0,
      text: "x",
    });
    expect(() => offsetEntity(text.drawing, text.id, 1, [0, 1])).toThrow(
      "Only lines, arcs, circles and polylines can be offset.",
    );
    const locked = upsertLayer(emptyDrawing(), {
      name: "L",
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: true,
    });
    const l = addEntities(locked, [
      { layer: "L", style: BY_LAYER, type: "line", a: [0, 0], b: [1, 0] },
    ]);
    expect(() => offsetEntity(l.drawing, l.ids[0] ?? "", 1, [0, 1])).toThrow(
      "The layer L is locked.",
    );
  });
});

describe("offsetEntity: polylines", () => {
  it("offsets the dome outward by 1 with square miters at the bottom corners", () => {
    const { drawing, id } = single(DOME);
    const out = offsetEntity(drawing, id, 1, [5, -5]);
    expect(out.ids).toHaveLength(1);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.closed).toBe(true);
    const expected: [Vec2, number][] = [
      [[-1, -1], 0],
      [[11, -1], 0],
      [[11, 10], 1],
      [[-1, 10], 0],
    ];
    expect(e.vertices).toHaveLength(4);
    e.vertices.forEach((v, i) => {
      const [p, bulge] = expected[i] ?? [[NaN, NaN], NaN];
      expect(near9(v.p, p)).toBe(true);
      expect(v.bulge).toBeCloseTo(bulge, 12);
    });
    const original = entitySegments(byId(drawing, id));
    const result = entitySegments(e);
    const arc = result.find((s) => s.kind === "arc");
    if (arc?.kind !== "arc") throw new Error("expected an arc");
    expect(near9(arc.c, [5, 10])).toBe(true);
    expect(arc.r).toBeCloseTo(6, 12);
    expect(allParallel(result, original, 1, 1e-9)).toBe(true);
    // Each straight side grows by its length, each square miter by 1², and the semicircle by
    // its length plus π/2 (half the annulus 6² − 5²): 132 + 18π − (100 + 12.5π) = 32 + 5.5π.
    const grown = closedArea(result) - closedArea(original);
    expect(Math.abs(grown - (perimeter(original) + 2 + Math.PI / 2))).toBeLessThan(1e-9);
    expect(Math.abs(grown - (32 + 5.5 * Math.PI))).toBeLessThan(1e-9);
  });

  it("offsets the dome inward by 1: arc r 4 and distance exactly 1", () => {
    const { drawing, id } = single(DOME);
    const out = offsetEntity(drawing, id, 1, [5, 5]);
    const e = byId(out.drawing, out.ids[0]);
    const result = entitySegments(e);
    expect(result.some((s) => s.kind === "arc" && Math.abs(s.r - 4) < 1e-9)).toBe(true);
    expect(maxDeviation(result, entitySegments(byId(drawing, id)), 1)).toBeLessThan(1e-9);
    expect(selfIntersections(result)).toEqual([]);
  });

  it("offsets an L shape inward by 1 with square corners and no self-intersection", () => {
    const { drawing, id } = single(L_SHAPE);
    const out = offsetEntity(drawing, id, 1, [2, 2]);
    expect(out.ids).toHaveLength(1);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.closed).toBe(true);
    const result = entitySegments(e);
    expect(selfIntersections(result)).toEqual([]);
    expect(allParallel(result, entitySegments(byId(drawing, id)), 1, 1e-9)).toBe(true);
    const corners: Vec2[] = [
      [1, 1],
      [9, 1],
      [9, 3],
      [3, 3],
      [3, 9],
      [1, 9],
    ];
    expect(e.vertices).toHaveLength(6);
    e.vertices.forEach((v, i) => {
      expect(near9(v.p, corners[i] ?? [NaN, NaN])).toBe(true);
      expect(v.bulge).toBe(0);
    });
  });
  it("closes a narrow slot when offsetting outward, removing the loop", () => {
    // A U: a 10×10 block with a slot 1 wide and 8 deep cut down from the top.
    const u = poly(
      pts([
        [0, 0],
        [10, 0],
        [10, 10],
        [5.5, 10],
        [5.5, 2],
        [4.5, 2],
        [4.5, 10],
        [0, 10],
      ]),
      true,
    );
    const { drawing, id } = single(u);
    const out = offsetEntity(drawing, id, 1, [-3, 5]);
    expect(out.ids).toHaveLength(1);
    const result = entitySegments(byId(out.drawing, out.ids[0]));
    expect(selfIntersections(result)).toEqual([]);
    expect(result.every((seg) => seg.kind === "line")).toBe(true);
    expect(allParallel(result, entitySegments({ ...u, id: "x" }), 1, 1e-9)).toBe(true);
    expect(minDistance(result, entitySegments({ ...u, id: "x" }))).toBeGreaterThan(1 - 1e-9);
    // The slot is filled: the result is the 12×12 square about the block.
    expect(Math.abs(closedArea(result) - 144)).toBeLessThan(1e-9);
  });
  it("splits a dumbbell into two loops when offsetting inward", () => {
    // Two 6×6 squares joined by a bar 1 high: offsetting inward by 1 pinches the bar out and
    // leaves a 4×4 square in each.
    const bell = poly(
      pts([
        [0, 0],
        [6, 0],
        [6, 2.5],
        [10, 2.5],
        [10, 0],
        [16, 0],
        [16, 6],
        [10, 6],
        [10, 3.5],
        [6, 3.5],
        [6, 6],
        [0, 6],
      ]),
      true,
    );
    const { drawing, id } = single(bell);
    const out = offsetEntity(drawing, id, 1, [3, 3]);
    expect(out.ids).toHaveLength(2);
    for (const rid of out.ids) {
      const e = byId(out.drawing, rid);
      if (e.type !== "polyline") throw new Error("expected a polyline");
      expect(e.closed).toBe(true);
      const segs = entitySegments(e);
      expect(Math.abs(closedArea(segs) - 16)).toBeLessThan(1e-9);
      expect(allParallel(segs, entitySegments({ ...bell, id: "x" }), 1, 1e-9)).toBe(true);
      expect(selfIntersections(segs)).toEqual([]);
    }
  });

  it("refuses an inward offset that leaves nothing", () => {
    const { drawing, id } = single(L_SHAPE);
    expect(() => offsetEntity(drawing, id, 3, [2, 2])).toThrow(
      "The offset is larger than the shape.",
    );
  });

  it("offsets an open polyline with a bulge, keeping it open", () => {
    const open = poly(
      [
        { p: [0, 0], bulge: 0 },
        { p: [10, 0], bulge: -0.5 },
        { p: [15, 5], bulge: 0 },
        { p: [15, 12], bulge: 0 },
      ],
      false,
    );
    const { drawing, id } = single(open);
    const out = offsetEntity(drawing, id, 0.75, [5, 1]);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.closed).toBe(false);
    expect(near9(e.vertices[0]?.p ?? [0, 0], [0, 0.75])).toBe(true);
    const result = entitySegments(e);
    expect(result.some((s) => s.kind === "arc")).toBe(true);
    expect(maxDeviation(result, entitySegments(open as DrawEntity), 0.75)).toBeLessThan(1e-9);
  });

  it("offsets a 64-gon outward: miters for offsetEntity, rounds for offsetOutward", () => {
    const ring = poly(regularPolygon(64, 50), true);
    const { drawing, id } = single(ring);
    const original = entitySegments({ ...ring, id: "x" });
    const out = offsetEntity(drawing, id, 2, [100, 100]);
    const mitred = entitySegments(byId(out.drawing, out.ids[0]));
    expect(mitred).toHaveLength(64);
    expect(allParallel(mitred, original, 2, 1e-9)).toBe(true);
    const apothem = 50 * Math.cos(Math.PI / 64);
    expect(Math.abs(closedArea(mitred) - ngonArea(64, apothem + 2))).toBeLessThan(1e-9);
    const rounded = offsetOutward(original, 2)[0]?.segs ?? [];
    const grown = closedArea(rounded) - closedArea(original);
    expect(Math.abs(grown - (perimeter(original) * 2 + Math.PI * 4))).toBeLessThan(1e-9);
    expect(selfIntersections(rounded)).toEqual([]);
    expect(maxDeviation(rounded, original, 2)).toBeLessThan(1e-9);
  });
  it("offsets a 10 000-gon outward quickly", () => {
    const ring = poly(regularPolygon(10000, 100, [372000, 142500]), true);
    const { drawing, id } = single(ring);
    const started = performance.now();
    const out = offsetEntity(drawing, id, 5, [372300, 142500]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(out.ids).toHaveLength(1);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.closed).toBe(true);
    const original = entitySegments(ring as DrawEntity);
    const expected = perimeter(original) * 5 + Math.PI * 25;
    // The kernel's rings are exact.
    const rings = offsetOutward(original, 5);
    expect(rings).toHaveLength(1);
    const exact = closedArea(rings[0]?.segs ?? []) - closedArea(original);
    expect(Math.abs(exact - expected)).toBeLessThan(1e-6);
    // offsetEntity mitres: a regular 10 000-gon with its apothem 5 longer.
    const apothem = 100 * Math.cos(Math.PI / 10000);
    const mitred = closedArea(entitySegments(e));
    expect(Math.abs(mitred - ngonArea(10000, apothem + 5))).toBeLessThan(1e-6);
  });

  it("offsets a polyline at UTM coordinates exactly", () => {
    const o: Vec2 = [372845.123, 142671.456];
    const at = (x: number, y: number): Vec2 => [o[0] + x, o[1] + y];
    const plot = poly(
      [
        { p: at(0, 0), bulge: 0 },
        { p: at(30, 0), bulge: 0.3 },
        { p: at(30, 20), bulge: 0 },
        { p: at(0, 20), bulge: 0 },
      ],
      true,
    );
    const { drawing, id } = single(plot);
    const out = offsetEntity(drawing, id, 1.5, at(-10, -10));
    const result = entitySegments(byId(out.drawing, out.ids[0]));
    const original = entitySegments(plot as DrawEntity);
    expect(allParallel(result, original, 1.5, 1e-6)).toBe(true);
    expect(minDistance(result, original)).toBeGreaterThan(1.5 - 1e-6);
    expect(selfIntersections(result)).toEqual([]);
    const rounded = offsetOutward(original, 1.5)[0]?.segs ?? [];
    expect(maxDeviation(rounded, original, 1.5)).toBeLessThan(1e-6);
    const grown = closedArea(rounded) - closedArea(original);
    expect(Math.abs(grown - (perimeter(original) * 1.5 + Math.PI * 2.25))).toBeLessThan(1e-6);
  });
});

describe("offsetThrough", () => {
  it("offsets a line through a point 3.25 away", () => {
    const { drawing, id } = single({
      layer: "0",
      style: BY_LAYER,
      type: "line",
      a: [0, 0],
      b: [10, 0],
    });
    const e = byId(offsetThrough(drawing, id, [3, 3.25]).drawing, "e2");
    if (e.type !== "line") throw new Error("expected a line");
    expect(near9(e.a, [0, 3.25])).toBe(true);
    expect(near9(e.b, [10, 3.25])).toBe(true);
  });

  it("offsets a circle through a point", () => {
    const { drawing, id } = single({
      layer: "0",
      style: BY_LAYER,
      type: "circle",
      c: [0, 0],
      r: 5,
    });
    const e = byId(offsetThrough(drawing, id, [0, -8.25]).drawing, "e2");
    if (e.type === "circle") expect(e.r).toBeCloseTo(8.25, 12);
    else throw new Error("expected a circle");
  });

  it("offsets a polyline through a point 3.25 away", () => {
    const { drawing, id } = single(DOME);
    const out = offsetThrough(drawing, id, [5, -3.25]);
    const e = byId(out.drawing, out.ids[0]);
    expect(allParallel(entitySegments(e), entitySegments(byId(drawing, id)), 3.25, 1e-9)).toBe(
      true,
    );
    if (e.type === "polyline") expect(near9(e.vertices[0]?.p ?? [0, 0], [-3.25, -3.25])).toBe(true);
  });

  it("refuses a point on the object", () => {
    const { drawing, id } = single({
      layer: "0",
      style: BY_LAYER,
      type: "line",
      a: [0, 0],
      b: [10, 0],
    });
    expect(() => offsetThrough(drawing, id, [4, 0])).toThrow(
      "Pick a point to one side of the object.",
    );
  });
});

describe("offsetEntity: review fixes", () => {
  const sq = pts([
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ]);

  function shapes(item: NewEntity, distance: number, side: Vec2): DrawEntity[] {
    const { drawing, id } = single(item);
    const out = offsetEntity(drawing, id, distance, side);
    return out.ids.map((rid) => byId(out.drawing, rid));
  }

  function vertsOf(e: DrawEntity | undefined): Vec2[] {
    if (e?.type !== "polyline") throw new Error("expected a polyline");
    return e.vertices.map((v) => v.p);
  }

  function expectVerts(e: DrawEntity | undefined, want: Vec2[]): void {
    const got = vertsOf(e);
    expect(got).toHaveLength(want.length);
    got.forEach((p, i) => {
      expect(near9(p, want[i] ?? [NaN, NaN])).toBe(true);
    });
  }

  it("keeps an open wall with a short return to its own side", () => {
    const wall = poly(
      pts([
        [0, 0],
        [10, 0],
        [10, 0.2],
      ]),
      false,
    );
    const out = shapes(wall, 0.3, [5, 1]);
    expect(out).toHaveLength(1);
    expectVerts(out[0], [
      [0, 0.3],
      [10 - Math.sqrt(0.08), 0.3],
    ]);
  });

  it("keeps an open wall with two returns to its own side", () => {
    const wall = poly(
      pts([
        [0, 0.2],
        [0, 0],
        [10, 0],
        [10, 0.2],
      ]),
      false,
    );
    const out = shapes(wall, 0.3, [5, 1]);
    expect(out).toHaveLength(1);
    expectVerts(out[0], [
      [Math.sqrt(0.08), 0.3],
      [10 - Math.sqrt(0.08), 0.3],
    ]);
  });

  it("refuses an open U narrower than twice the distance", () => {
    const u = poly(
      pts([
        [0, 10],
        [0, 0],
        [2, 0],
        [2, 10],
      ]),
      false,
    );
    const { drawing, id } = single(u);
    expect(() => offsetEntity(drawing, id, 1.5, [1, 5])).toThrow(
      "The offset is larger than the shape.",
    );
  });

  it("never puts an open V's deep inside offset below the vertex", () => {
    const v = poly(
      pts([
        [0, 10],
        [5, 0],
        [10, 10],
      ]),
      false,
    );
    const { drawing, id } = single(v);
    const src = entitySegments(byId(drawing, id));
    let out: DrawEntity[] = [];
    try {
      out = shapes(v, 8, [5, 8]);
    } catch (err) {
      expect(String(err)).toContain("The offset is larger than the shape.");
    }
    for (const e of out) {
      const segs = entitySegments(e);
      expect(wrongSide(segs, src, false, 1)).toBe(0);
      for (const seg of segs) expect(pointAt(seg, 0.5)[1]).toBeGreaterThan(0);
    }
  });

  it("merges collinear pieces: an open return offset outward has three vertices", () => {
    const wall = poly(
      pts([
        [0, 0],
        [10, 0],
        [10, 0.2],
      ]),
      false,
    );
    const out = shapes(wall, 0.3, [5, -1]);
    expect(out).toHaveLength(1);
    expectVerts(out[0], [
      [0, -0.3],
      [10.3, -0.3],
      [10.3, 0.2],
    ]);
  });

  it("offsets a closed ring that repeats its first vertex, both ways", () => {
    const ring = poly(
      pts([
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ]),
      true,
    );
    const outer = shapes(ring, 1, [-5, 5]);
    expect(outer).toHaveLength(1);
    expect(
      Math.abs(closedArea(entitySegments(outer[0] ?? (ring as DrawEntity))) - 144),
    ).toBeLessThan(1e-9);
    const inner = shapes(ring, 1, [5, 5]);
    expect(inner).toHaveLength(1);
    expect(
      Math.abs(closedArea(entitySegments(inner[0] ?? (ring as DrawEntity))) - 64),
    ).toBeLessThan(1e-9);
  });

  it("offsets an open chain with a duplicate middle vertex", () => {
    const chain = poly(
      pts([
        [0, 0],
        [10, 0],
        [10, 0],
        [10, 10],
      ]),
      false,
    );
    const out = shapes(chain, 1, [15, -5]);
    expect(out).toHaveLength(1);
    expectVerts(out[0], [
      [0, -1],
      [11, -1],
      [11, 10],
    ]);
  });

  it("refuses an inward offset that collapses a pill to a line", () => {
    const pill = poly(
      [
        { p: [1, 0], bulge: 0 },
        { p: [3, 0], bulge: 1 },
        { p: [3, 2], bulge: 0 },
        { p: [1, 2], bulge: 1 },
      ],
      true,
    );
    const { drawing, id } = single(pill);
    expect(() => offsetEntity(drawing, id, 1, [2, 1])).toThrow(
      "The offset is larger than the shape.",
    );
  });

  it("offsets through a corner point along the nearest edge's offset", () => {
    const { drawing, id } = single(poly(sq, true));
    const out = offsetThrough(drawing, id, [-1, -1]);
    const e = byId(out.drawing, out.ids[0]);
    expect(vertsOf(e).some((p) => near9(p, [-1, -1]))).toBe(true);
    expect(Math.abs(closedArea(entitySegments(e)) - 144)).toBeLessThan(1e-9);
  });
});

describe("offsetEntity: mitred results only (R-7c)", () => {
  /** The C-shaped wall: 1 m walls round a wedge that points into the opening. */
  const C_WALL = poly(
    pts([
      [0, 0],
      [10, 0],
      [10, 1],
      [1, 1],
      [1, 3],
      [8, 2],
      [1, 4],
      [0, 4],
    ]),
    true,
  );

  /** Gives a ring's vertices rotated to start at the one nearest a point. */
  function ringFrom(e: DrawEntity | undefined, start: Vec2): Vec2[] {
    if (e?.type !== "polyline") throw new Error("expected a polyline");
    const ps = e.vertices.map((v) => v.p);
    const k = ps.reduce(
      (best, p, i) =>
        Math.hypot(p[0] - start[0], p[1] - start[1]) <
        Math.hypot((ps[best] ?? p)[0] - start[0], (ps[best] ?? p)[1] - start[1])
          ? i
          : best,
      0,
    );
    return [...ps.slice(k), ...ps.slice(0, k)];
  }

  it("offsets a C-shaped wall inward by 0.45 with square corners", () => {
    const { drawing, id } = single(C_WALL);
    const out = offsetEntity(drawing, id, 0.45, [0.5, 2]);
    expect(out.ids).toHaveLength(1);
    expect(out.roundedCorners).toBe(0);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.vertices.every((v) => v.bulge === 0)).toBe(true);
    const want: Vec2[] = [
      [0.45, 0.45],
      [9.55, 0.45],
      [9.55, 0.55],
      [0.55, 0.55],
      [0.55, 3.518854359334209],
      [1.5419700344843035, 3.37714435440788],
      [0.9369752749118838, 3.55],
      [0.45, 3.55],
    ];
    const got = ringFrom(e, [0.45, 0.45]);
    expect(got).toHaveLength(want.length);
    got.forEach((p, i) => {
      expect(near9(p, want[i] ?? [NaN, NaN])).toBe(true);
    });
  });

  it("refuses the C-shaped wall inward by 0.5: the mitred walls close up, no rounded stand-in", () => {
    const { drawing, id } = single(C_WALL);
    expect(() => offsetEntity(drawing, id, 0.5, [0.5, 2])).toThrow(
      "The offset is larger than the shape.",
    );
  });

  it("mitres an open hook whose end comes back, without rounding", () => {
    const src: Vec2[] = [
      [6.1337, 17.0784],
      [6.8415, 8.1398],
      [16.2912, 4.5852],
      [8.3242, 5.1923],
    ];
    const d = 4.9048;
    const { drawing, id } = single(poly(pts(src), false));
    const out = offsetEntity(drawing, id, d, [2, 12]);
    expect(out.roundedCorners).toBe(0);
    expect(out.ids).toHaveLength(1);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.vertices.every((v) => v.bulge === 0)).toBe(true);
    // Right of each segment, by d: the first two offsets meet at their mitre, and the second
    // stops where it comes within d of the hook's end.
    const shift = (a: Vec2, b: Vec2): [Vec2, Vec2] => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n: Vec2 = [((b[1] - a[1]) / len) * d, (-(b[0] - a[0]) / len) * d];
      return [
        [a[0] + n[0], a[1] + n[1]],
        [b[0] + n[0], b[1] + n[1]],
      ];
    };
    const [p0, p1] = shift(src[0] ?? [0, 0], src[1] ?? [0, 0]);
    const [q0, q1] = shift(src[1] ?? [0, 0], src[2] ?? [0, 0]);
    const cross = (u: Vec2, v: Vec2): number => u[0] * v[1] - u[1] * v[0];
    const u: Vec2 = [p1[0] - p0[0], p1[1] - p0[1]];
    const v: Vec2 = [q1[0] - q0[0], q1[1] - q0[1]];
    const t = cross([q0[0] - p0[0], q0[1] - p0[1]], v) / cross(u, v);
    const mitre: Vec2 = [p0[0] + t * u[0], p0[1] + t * u[1]];
    const got = e.vertices.map((x) => x.p);
    expect(got).toHaveLength(3);
    expect(near9(got[0] ?? [0, 0], p0)).toBe(true);
    expect(near9(got[1] ?? [0, 0], mitre)).toBe(true);
    const end = got[2] ?? [0, 0];
    const hook = src[3] ?? [0, 0];
    expect(Math.abs(Math.hypot(end[0] - hook[0], end[1] - hook[1]) - d)).toBeLessThan(1e-9);
    expect(Math.abs(cross([end[0] - q0[0], end[1] - q0[1]], v))).toBeLessThan(1e-9);
  });

  it("rounds only a corner whose offsets cannot meet, and reports it", () => {
    // A line, then a clockwise half circle (r 2, centre [12, 0]): offset 1.5 to the right,
    // the arc's offset (r 0.5) never reaches the line's offset, so that corner is rounded.
    const hookArc = poly(
      [
        { p: [0, 0], bulge: 0 },
        { p: [10, 0], bulge: -1 },
        { p: [14, 0], bulge: 0 },
      ],
      false,
    );
    const { drawing, id } = single(hookArc);
    const out = offsetEntity(drawing, id, 1.5, [5, -5]);
    expect(out.roundedCorners).toBe(1);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    const got = e.vertices.map((x) => x.p);
    expect(near9(got[0] ?? [0, 0], [0, -1.5])).toBe(true);
    expect(near9(got[1] ?? [0, 0], [10, -1.5])).toBe(true);
    expect(near9(got[2] ?? [0, 0], [11.5, 0])).toBe(true);
    expect(near9(got[3] ?? [0, 0], [12.5, 0])).toBe(true);
  });

  it("rounds a corner whose mitre is cut partway, keeping the offset in one piece", () => {
    // The mitre at [10, 0] runs along y = −1 past the wall end at [40, −1.6], which cuts it;
    // the round-join offset is whole there, so that corner is rounded and reported.
    const wall = pts([
      [40, -1.6],
      [40, -5],
      [60, -5],
      [60, 3],
      [40, 3],
      [-3, 3],
      [-3, 0],
      [10, 0],
      [1, 0.4],
    ]);
    const { drawing, id } = single(poly(wall, false));
    const out = offsetEntity(drawing, id, 1, [5, -0.5]);
    expect(out.roundedCorners).toBe(1);
    expect(out.ids).toHaveLength(1);
    const e = byId(out.drawing, out.ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.closed).toBe(false);
    const got = e.vertices.map((x) => x.p);
    expect(got).toHaveLength(9);
    expect(near9(got[0] ?? [0, 0], [39, -1.6])).toBe(true);
    expect(near9(got[6] ?? [0, 0], [10, -1])).toBe(true);
    expect(e.vertices.filter((x) => x.bulge !== 0)).toHaveLength(1);
    expect(e.vertices[6]?.bulge).toBeGreaterThan(0);
    const len = Math.hypot(9, 0.4);
    expect(near9(got[8] ?? [0, 0], [1 + 0.4 / len, 0.4 + 9 / len])).toBe(true);
  });

  it("leaves a line-only offset mitred where the round offset is split too", () => {
    // The wall end at [11.5, −0.2] reaches into the round about [10, 0] itself: the offset is
    // truly in two parts there, and no corner is rounded.
    const wall = pts([
      [11.5, -0.2],
      [11.5, -5],
      [60, -5],
      [60, 3],
      [40, 3],
      [-3, 3],
      [-3, 0],
      [10, 0],
      [1, 0.4],
    ]);
    const { drawing, id } = single(poly(wall, false));
    const out = offsetEntity(drawing, id, 1, [5, -0.5]);
    expect(out.roundedCorners).toBe(0);
    expect(out.ids).toHaveLength(2);
    for (const k of out.ids) {
      const e = byId(out.drawing, k);
      if (e.type !== "polyline") throw new Error("expected a polyline");
      expect(e.vertices.every((x) => x.bulge === 0)).toBe(true);
    }
  });

  it("reports no rounded corners for an ordinary mitred offset or a through offset", () => {
    const sq = pts([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const { drawing, id } = single(poly(sq, true));
    expect(offsetEntity(drawing, id, 1, [-1, 5]).roundedCorners).toBe(0);
    expect(offsetThrough(drawing, id, [-1, -1]).roundedCorners).toBe(0);
  });
});
