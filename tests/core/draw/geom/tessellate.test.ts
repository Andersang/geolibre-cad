import { describe, expect, it } from "vitest";
import { near9 } from "../../../helpers/geom-assert";
import { arcSeg, segEnd, segStart, type Seg } from "../../../../src/core/draw/geom/segments";
import { tessellate } from "../../../../src/core/draw/geom/tessellate";

/** Largest distance from a chord midpoint to the true arc. */
function maxSagitta(s: Extract<Seg, { kind: "arc" }>, pts: readonly (readonly [number, number])[]) {
  let worst = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1];
    const q = pts[i];
    if (!p || !q) throw new Error("missing point");
    const mid = [(p[0] + q[0]) / 2 - s.c[0], (p[1] + q[1]) / 2 - s.c[1]] as const;
    worst = Math.max(worst, s.r - Math.hypot(mid[0], mid[1]));
  }
  return worst;
}

describe("tessellate", () => {
  it("keeps the sagitta within the chord tolerance", () => {
    const arc = arcSeg([0, 0], 100, 0, Math.PI / 2, true);
    const pts = tessellate(arc, 0.001);
    expect(pts.length).toBeLessThanOrEqual(4096);
    expect(maxSagitta(arc, pts)).toBeLessThanOrEqual(0.001);
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (!first || !last) throw new Error("missing point");
    expect(near9(first, segStart(arc))).toBe(true);
    expect(near9(last, segEnd(arc))).toBe(true);
  });

  it("follows clockwise arcs", () => {
    const arc = arcSeg([0, 0], 1, Math.PI / 2, 0, false);
    const pts = tessellate(arc, 0.01);
    for (const p of pts) expect(p[0] >= -1e-12 && p[1] >= -1e-12).toBe(true);
  });

  it("uses at least three steps for a sweep over π", () => {
    const pts = tessellate(arcSeg([0, 0], 1, 0, 2 * Math.PI, true), 5);
    expect(pts).toHaveLength(4);
    expect(near9(pts[1] ?? [0, 0], pts[0] ?? [0, 0])).toBe(false);
    expect(tessellate(arcSeg([0, 0], 1, 0, 3.5, true), 5)).toHaveLength(4);
  });

  it("starts and ends exactly on the segment's end points", () => {
    const arc = arcSeg([597000, 6650000], 30, 0.3, 2.9, true);
    const pts = tessellate(arc, 0.01);
    expect(pts[0]).toBe(arc.a);
    expect(pts[pts.length - 1]).toBe(arc.b);
  });

  it("returns the two end points of a line", () => {
    expect(tessellate({ kind: "line", a: [0, 0], b: [1, 1] }, 0.1)).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it("caps the point count and keeps at least two points", () => {
    const big = arcSeg([0, 0], 1e6, 0, 2 * Math.PI, true);
    expect(tessellate(big, 1e-9)).toHaveLength(4096);
    const small = arcSeg([0, 0], 1, 0, 0.1, true);
    expect(tessellate(small, 10)).toHaveLength(2);
  });
});
