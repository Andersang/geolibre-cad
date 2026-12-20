import { describe, expect, it } from "vitest";
import { near9 } from "../../../helpers/geom-assert";
import {
  angleOnArc,
  angleOnSeg,
  arcFrom3Points,
  arcQuadrants,
  arcToBulge,
  bulgeToArc,
  isFullTurn,
  sweep,
} from "../../../../src/core/draw/geom/arc";
import { arcSeg, pointAt, segEnd, segStart } from "../../../../src/core/draw/geom/segments";
import { DrawOpError } from "../../../../src/core/draw/errors";
import type { Vec2 } from "../../../../src/core/types";

const TAU = 2 * Math.PI;

describe("bulgeToArc", () => {
  it("turns bulge 1 into a CCW semicircle below the chord", () => {
    const seg = bulgeToArc([0, 0], [2, 0], 1);
    if (seg.kind !== "arc") throw new Error("expected an arc");
    expect(near9(seg.c, [1, 0])).toBe(true);
    expect(seg.r).toBeCloseTo(1, 12);
    expect(seg.ccw).toBe(true);
    expect(near9(pointAt(seg, 0.5), [1, -1])).toBe(true);
  });

  it("returns a line for bulge 0", () => {
    expect(bulgeToArc([0, 0], [2, 0], 0)).toEqual({ kind: "line", a: [0, 0], b: [2, 0] });
  });

  it("runs clockwise for a negative bulge and keeps the end points", () => {
    const p1: Vec2 = [372000.5, 142500.25];
    const p2: Vec2 = [372010, 142505];
    const seg = bulgeToArc(p1, p2, -0.5);
    if (seg.kind !== "arc") throw new Error("expected an arc");
    expect(seg.ccw).toBe(false);
    expect(near9(segStart(seg), p1)).toBe(true);
    expect(near9(segEnd(seg), p2)).toBe(true);
  });

  it("treats a bulge whose sagitta is within EPS as a line", () => {
    for (const b of [1e-17, -1e-17, 1e-12, 1e-9]) {
      expect(bulgeToArc([0, 0], [1, 0], b)).toEqual({ kind: "line", a: [0, 0], b: [1, 0] });
    }
  });

  it("keeps the source vertices as exact arc end points", () => {
    const p1: Vec2 = [597000.37, 6650000.11];
    const p2: Vec2 = [597050.13, 6650003];
    for (const b of [1e-5, 0.3, -0.7, 3]) {
      const seg = bulgeToArc(p1, p2, b);
      expect(segStart(seg)).toBe(p1);
      expect(segEnd(seg)).toBe(p2);
    }
  });

  it("round-trips through arcToBulge", () => {
    for (const b of [0.25, -0.5, 1, -2]) {
      const seg = bulgeToArc([1, 2], [5, -1], b);
      if (seg.kind !== "arc") throw new Error("expected an arc");
      expect(Math.abs(arcToBulge(seg) - b)).toBeLessThanOrEqual(1e-9);
    }
  });
});

describe("arcFrom3Points", () => {
  it("finds the circle through three points", () => {
    const arc = arcFrom3Points([1, 0], [0, 1], [-1, 0]);
    expect(near9(arc.c, [0, 0])).toBe(true);
    expect(Math.abs(arc.r - 1)).toBeLessThanOrEqual(1e-9);
    expect(arc.ccw).toBe(true);
    expect(near9(pointAt(arc, 0.5), [0, 1])).toBe(true);
  });

  it("runs clockwise when the points turn clockwise", () => {
    const arc = arcFrom3Points([-1, 0], [0, 1], [1, 0]);
    expect(arc.ccw).toBe(false);
    expect(near9(segStart(arc), [-1, 0])).toBe(true);
    expect(near9(segEnd(arc), [1, 0])).toBe(true);
  });

  it("keeps the first and last points as exact end points", () => {
    const arc = arcFrom3Points([597001, 6650000], [597000, 6650001], [596999, 6650000]);
    expect(arc.a).toEqual([597001, 6650000]);
    expect(arc.b).toEqual([596999, 6650000]);
  });

  it("throws for collinear points", () => {
    expect(() => arcFrom3Points([0, 0], [1, 1], [2, 2])).toThrow(DrawOpError);
    expect(() => arcFrom3Points([0, 0], [1, 1], [2, 2])).toThrow("The three points are in a line.");
  });
});

describe("sweep and angleOnArc", () => {
  it("measures the CCW sweep in (0, 2π]", () => {
    expect(sweep(0, Math.PI / 2)).toBeCloseTo(Math.PI / 2, 12);
    expect(sweep(Math.PI / 2, 0)).toBeCloseTo(1.5 * Math.PI, 12);
    expect(sweep(1, 1)).toBe(TAU);
    expect(sweep(0, TAU)).toBe(TAU);
  });

  it("tells whether an angle lies on a CCW arc", () => {
    expect(angleOnArc(Math.PI, 0, 1.5 * Math.PI, 1)).toBe(true);
    expect(angleOnArc(1.75 * Math.PI, 0, 1.5 * Math.PI, 1)).toBe(false);
    expect(angleOnArc(0, 1.5 * Math.PI, 0.5 * Math.PI, 1)).toBe(true);
    expect(angleOnArc(Math.PI, 1.5 * Math.PI, 0.5 * Math.PI, 1)).toBe(false);
    expect(angleOnArc(-1e-12, 0, 1, 1)).toBe(true);
  });

  it("uses a length-based tolerance at the arc's ends", () => {
    // 1e-7 rad at r = 100 km is 1 cm past the end: off the arc.
    expect(angleOnArc(1 + 1e-7, 0, 1, 100000)).toBe(false);
    expect(angleOnArc(-1e-7, 0, 1, 100000)).toBe(false);
    // 5e-5 rad at r = 1 cm is 0.5 µm past the end: on the arc.
    expect(angleOnArc(1 + 5e-5, 0, 1, 0.01)).toBe(true);
    expect(angleOnArc(-5e-5, 0, 1, 0.01)).toBe(true);
  });
});

describe("isFullTurn", () => {
  it("tells a full turn from a partial sweep", () => {
    expect(isFullTurn(0, TAU)).toBe(true);
    expect(isFullTurn(0.3, 0.3)).toBe(true);
    expect(isFullTurn(0, Math.PI)).toBe(false);
  });
});

describe("angleOnSeg", () => {
  it("follows the arc's own direction", () => {
    expect(angleOnSeg(arcSeg([0, 0], 1, Math.PI / 2, 0, false), Math.PI / 4)).toBe(true);
    expect(angleOnSeg(arcSeg([0, 0], 1, Math.PI / 2, 0, false), Math.PI)).toBe(false);
    expect(angleOnSeg(arcSeg([0, 0], 1, Math.PI / 2, 0, true), Math.PI)).toBe(true);
  });
});

describe("arcQuadrants", () => {
  it("gives the quadrant points on the sweep, in the arc's direction-independent order", () => {
    expect(arcQuadrants(arcSeg([1, 2], 3, 0, TAU, true))).toEqual([
      [4, 2],
      [1, 5],
      [-2, 2],
      [1, -1],
    ]);
    expect(arcQuadrants(arcSeg([0, 0], 1, Math.PI / 2 + 0.1, 0.1, false))).toEqual([[0, 1]]);
    expect(arcQuadrants(arcSeg([0, 0], 1, 0.2, 1, true))).toEqual([]);
  });
});
