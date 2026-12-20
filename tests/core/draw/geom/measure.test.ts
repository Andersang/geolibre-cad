import { describe, expect, it } from "vitest";
import { near9 } from "../../../helpers/geom-assert";
import {
  closedArea,
  entityBounds,
  entityLength,
  segLength,
} from "../../../../src/core/draw/geom/measure";
import { arcSeg, entitySegments } from "../../../../src/core/draw/geom/segments";
import type { DrawEntity } from "../../../../src/core/draw/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";

const base = { id: "e1", layer: "0", style: BY_LAYER };

/** A closed 10×10 square whose bottom side is a semicircle bulging outward. */
function bulgedSquare(reverse: boolean, ox = 0, oy = 0): DrawEntity {
  const ccw = [
    { p: [0, 0] as const, bulge: 1 },
    { p: [10, 0] as const, bulge: 0 },
    { p: [10, 10] as const, bulge: 0 },
    { p: [0, 10] as const, bulge: 0 },
  ];
  const cw = [
    { p: [10, 0] as const, bulge: -1 },
    { p: [0, 0] as const, bulge: 0 },
    { p: [0, 10] as const, bulge: 0 },
    { p: [10, 10] as const, bulge: 0 },
  ];
  const shift = (v: { p: readonly [number, number]; bulge: number }) => ({
    p: [v.p[0] + ox, v.p[1] + oy] as const,
    bulge: v.bulge,
  });
  return { ...base, type: "polyline", vertices: (reverse ? cw : ccw).map(shift), closed: true };
}

describe("lengths", () => {
  it("measures lines, arcs, circles and polylines", () => {
    expect(segLength({ kind: "line", a: [0, 0], b: [3, 4] })).toBe(5);
    expect(segLength(arcSeg([0, 0], 2, 0, Math.PI / 2, false))).toBeCloseTo(3 * Math.PI, 12);
    expect(entityLength({ ...base, type: "circle", c: [0, 0], r: 1 })).toBeCloseTo(2 * Math.PI, 12);
    expect(Math.abs(entityLength(bulgedSquare(false)) - (30 + 5 * Math.PI))).toBeLessThanOrEqual(
      1e-9,
    );
    expect(
      entityLength({ ...base, type: "text", at: [0, 0], height: 1, rotation: 0, text: "a" }),
    ).toBe(0);
  });
});

describe("closedArea", () => {
  it("is exact for a square with a semicircular side, signed by direction", () => {
    const expected = 100 + (Math.PI * 25) / 2;
    expect(
      Math.abs(closedArea(entitySegments(bulgedSquare(false))) - expected),
    ).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(closedArea(entitySegments(bulgedSquare(true))) + expected)).toBeLessThanOrEqual(
      1e-9,
    );
  });

  it("stays exact at UTM coordinates", () => {
    const expected = 100 + (Math.PI * 25) / 2;
    const segs = entitySegments(bulgedSquare(false, 597000.123, 6650000.456));
    expect(Math.abs(closedArea(segs) - expected)).toBeLessThanOrEqual(1e-6);
  });

  it("gives πr² for a circle", () => {
    const segs = entitySegments({ ...base, type: "circle", c: [5, 5], r: 2 });
    expect(Math.abs(closedArea(segs) - 4 * Math.PI)).toBeLessThanOrEqual(1e-9);
  });
});

describe("entityBounds", () => {
  it("includes the quadrant points an arc passes", () => {
    const e: DrawEntity = {
      ...base,
      type: "arc",
      c: [0, 0],
      r: 1,
      start: 0,
      end: (Math.PI / 2) * 3,
    };
    const b = entityBounds(e);
    expect(near9(b.min, [-1, -1])).toBe(true);
    expect(near9(b.max, [1, 1])).toBe(true);
  });

  it("uses the end points when the arc passes no quadrant point", () => {
    const b = entityBounds({ ...base, type: "arc", c: [0, 0], r: 1, start: 0.1, end: 1.0 });
    expect(Math.abs(b.max[0] - Math.cos(0.1))).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(b.max[1] - Math.sin(1.0))).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(b.min[0] - Math.cos(1.0))).toBeLessThanOrEqual(1e-9);
  });

  it("bounds polylines with bulges, circles, text and dimensions", () => {
    const sq = entityBounds(bulgedSquare(false));
    expect(near9(sq.min, [0, -5])).toBe(true);
    expect(near9(sq.max, [10, 10])).toBe(true);
    const circle = entityBounds({ ...base, type: "circle", c: [1, 2], r: 3 });
    expect(near9(circle.min, [-2, -1])).toBe(true);
    const text = entityBounds({
      ...base,
      type: "text",
      at: [5, 6],
      height: 1,
      rotation: 0,
      text: "a",
    });
    expect(text).toEqual({ min: [5, 6], max: [5, 6] });
    const dim = entityBounds({
      ...base,
      type: "dimension",
      dim: { kind: "aligned", p1: [0, 0], p2: [10, 5], at: [5, 7], text: null },
    });
    expect(dim).toEqual({ min: [0, 0], max: [10, 7] });
  });
});
