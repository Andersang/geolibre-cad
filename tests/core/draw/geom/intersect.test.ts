import { describe, expect, it } from "vitest";
import {
  closestOnSeg,
  intersectSegs,
  perpendicularFoot,
  tangentPoints,
} from "../../../../src/core/draw/geom/intersect";
import { nearPt } from "../../../../src/core/draw/geom/eps";
import { arcSeg, type Seg } from "../../../../src/core/draw/geom/segments";
import type { Vec2 } from "../../../../src/core/types";
import { near9 } from "../../../helpers/geom-assert";
import { mulberry32 } from "../../../helpers/prng";

const line = (a: Vec2, b: Vec2): Seg => ({ kind: "line", a, b });

/**
 * Measures the distance from a point to a segment.
 * @param s - The segment.
 * @param p - The point.
 * @returns The distance.
 */
function distTo(s: Seg, p: Vec2): number {
  const q = closestOnSeg(s, p);
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
}

/**
 * Sorts points by x, then y, so results compare independently of order.
 * @param ps - The points.
 * @returns The sorted copy.
 */
function sorted(ps: readonly Vec2[]): Vec2[] {
  return [...ps].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
}

describe("intersectSegs", () => {
  it("finds two crossing lines at [5, 5]", () => {
    const hits = intersectSegs(line([0, 0], [10, 10]), line([0, 10], [10, 0]));
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [5, 5])).toBe(true);
  });

  it("gives nothing for parallel lines", () => {
    expect(intersectSegs(line([0, 0], [10, 0]), line([0, 1], [10, 1]))).toEqual([]);
    expect(intersectSegs(line([0, 0], [10, 0]), line([2, 0], [5, 0]))).toEqual([]);
  });

  it("gives nothing when the crossing lies off a line unless that line is extended", () => {
    const a = line([0, 0], [4, 0]);
    const b = line([5, -1], [5, 1]);
    expect(intersectSegs(a, b)).toEqual([]);
    const hits = intersectSegs(a, b, { a: true, b: false });
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [5, 0])).toBe(true);
  });

  it("finds a line crossing an arc at two points", () => {
    const hits = sorted(
      intersectSegs(line([-2, 0.5], [2, 0.5]), arcSeg([0, 0], 1, 0, Math.PI, true)),
    );
    expect(hits).toHaveLength(2);
    const x = Math.sqrt(0.75);
    expect(near9(hits[0] ?? [NaN, NaN], [-x, 0.5])).toBe(true);
    expect(near9(hits[1] ?? [NaN, NaN], [x, 0.5])).toBe(true);
  });

  it("finds a line tangent to a circle once", () => {
    const circle = arcSeg([0, 0], 1, 0, 2 * Math.PI, true);
    const hits = intersectSegs(line([-2, 1], [2, 1]), circle);
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [0, 1])).toBe(true);
  });

  it("finds two tangent arcs touching at one point", () => {
    const hits = intersectSegs(
      arcSeg([0, 0], 1, -1, 1, true),
      arcSeg([2, 0], 1, Math.PI - 1, Math.PI + 1, true),
    );
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [1, 0])).toBe(true);
  });

  it("finds internally tangent circles touching at one point", () => {
    const hits = intersectSegs(
      arcSeg([0, 0], 2, 0, 2 * Math.PI, true),
      arcSeg([1, 0], 1, 0, 2 * Math.PI, true),
    );
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [2, 0])).toBe(true);
  });

  it("merges the crossings of a line clearing into a circle of radius 50 by 1e-7 m", () => {
    // The sliver between the crossings deviates from the line by 1e-7 m, under EPS.
    const circle = arcSeg([0, 0], 50, 0, 2 * Math.PI, true);
    const hits = intersectSegs(line([-60, 50 - 1e-7], [60, 50 - 1e-7]), circle);
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [0, 50])).toBe(true);
  });

  it("gives one point for a line exactly tangent to a circle of radius 50", () => {
    const circle = arcSeg([0, 0], 50, 0, 2 * Math.PI, true);
    const hits = intersectSegs(line([-60, 50], [60, 50]), circle);
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [0, 50])).toBe(true);
  });

  it("merges the crossings of circles of radius 50 overlapping by 2e-7 m", () => {
    const hits = intersectSegs(
      arcSeg([0, 0], 50, 0, 2 * Math.PI, true),
      arcSeg([100 - 2e-7, 0], 50, 0, 2 * Math.PI, true),
    );
    expect(hits).toHaveLength(1);
    expect(nearPt(hits[0] ?? [NaN, NaN], [50, 0], 1e-6)).toBe(true);
    expect(Math.abs(hits[0]?.[1] ?? NaN)).toBeLessThanOrEqual(1e-9);
  });

  it("gives one point for circles of radius 50 exactly touching", () => {
    const hits = intersectSegs(
      arcSeg([0, 0], 50, 0, 2 * Math.PI, true),
      arcSeg([100, 0], 50, 0, 2 * Math.PI, true),
    );
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [50, 0])).toBe(true);
  });

  it.each([1, 50, 5000])(
    "gives one point for 200 lines through computed tangent points at UTM, r = %d",
    (r) => {
      const rand = mulberry32(r);
      for (let i = 0; i < 200; i++) {
        const c: Vec2 = [372000 + rand() * 100, 6650000 + rand() * 100];
        const circle = arcSeg(c, r, 0, 2 * Math.PI, true);
        const ang = rand() * 2 * Math.PI;
        const from: Vec2 = [c[0] + 3 * r * Math.cos(ang), c[1] + 3 * r * Math.sin(ang)];
        const t = tangentPoints(circle, from)[0] ?? [NaN, NaN];
        const l = line(from, [2 * t[0] - from[0], 2 * t[1] - from[1]]);
        const hits = intersectSegs(l, circle);
        expect(hits).toHaveLength(1);
        expect(nearPt(hits[0] ?? [NaN, NaN], t, 1e-6)).toBe(true);
      }
    },
  );

  it("gives one point for 300 externally tangent circle pairs built at UTM", () => {
    const rand = mulberry32(300);
    for (let i = 0; i < 300; i++) {
      const c1: Vec2 = [372000 + rand() * 1000, 6650000 + rand() * 1000];
      const r1 = 1 + rand() * 100;
      const r2 = 1 + rand() * 100;
      const ang = rand() * 2 * Math.PI;
      const c2: Vec2 = [c1[0] + (r1 + r2) * Math.cos(ang), c1[1] + (r1 + r2) * Math.sin(ang)];
      const hits = intersectSegs(
        arcSeg(c1, r1, 0, 2 * Math.PI, true),
        arcSeg(c2, r2, 0, 2 * Math.PI, true),
      );
      expect(hits).toHaveLength(1);
      const touch: Vec2 = [c1[0] + r1 * Math.cos(ang), c1[1] + r1 * Math.sin(ang)];
      expect(nearPt(hits[0] ?? [NaN, NaN], touch, 1e-6)).toBe(true);
    }
  });

  it.each([
    ["small", 0, 0],
    ["UTM", 372000, 6650000],
  ])("finds T- and L-junctions at exact segment ends (%s coordinates)", (_name, e, n) => {
    const base = line([e, n], [e + 10, n]);
    const t = intersectSegs(base, line([e + 5, n], [e + 5, n + 5]));
    expect(t).toHaveLength(1);
    expect(nearPt(t[0] ?? [NaN, NaN], [e + 5, n], 1e-9)).toBe(true);
    const l = intersectSegs(base, line([e + 10, n], [e + 10, n + 5]));
    expect(l).toHaveLength(1);
    expect(nearPt(l[0] ?? [NaN, NaN], [e + 10, n], 1e-9)).toBe(true);
    const tReversed = intersectSegs(line([e + 5, n + 5], [e + 5, n]), base);
    expect(tReversed).toHaveLength(1);
  });

  it.each([
    ["ccw", arcSeg([0, 0], 1, 0, Math.PI / 2, true)],
    ["cw", arcSeg([0, 0], 1, Math.PI / 2, 0, false)],
  ])("finds a line through a %s arc's end points", (_name, arc) => {
    // x = 0 meets the circle at [0, 1] (an arc end) and [0, −1] (off the sweep).
    const up = intersectSegs(line([0, -5], [0, 5]), arc);
    expect(up).toHaveLength(1);
    expect(near9(up[0] ?? [NaN, NaN], [0, 1])).toBe(true);
    // A line ending exactly at the arc's [1, 0] end.
    const right = intersectSegs(line([3, 0], [1, 0]), arc);
    expect(right).toHaveLength(1);
    expect(near9(right[0] ?? [NaN, NaN], [1, 0])).toBe(true);
  });

  it("finds a line through an arc's exact end at UTM coordinates", () => {
    const c: Vec2 = [372000, 6650000];
    const arc = arcSeg(c, 10, 0, Math.PI / 2, true);
    const hits = intersectSegs(line([c[0], c[1] - 20], [c[0], c[1] + 20]), arc);
    expect(hits).toHaveLength(1);
    expect(nearPt(hits[0] ?? [NaN, NaN], arc.b, 1e-6)).toBe(true);
  });

  it("extends a clockwise arc to its full circle", () => {
    const cw = arcSeg([0, 0], 1, Math.PI / 2, 0, false);
    const l = line([-2, -0.5], [2, -0.5]);
    expect(intersectSegs(l, cw)).toEqual([]);
    expect(intersectSegs(l, cw, { a: false, b: true })).toHaveLength(2);
    expect(intersectSegs(cw, l, { a: true, b: false })).toHaveLength(2);
  });

  it("extends either arc of an arc pair", () => {
    // The circles cross at [0.5, ±√0.75]: the upper point is on A only, the lower on B only.
    const a = arcSeg([0, 0], 1, 0, Math.PI, true);
    const b = arcSeg([1, 0], 1, Math.PI, 0, true);
    const y = Math.sqrt(0.75);
    expect(intersectSegs(a, b)).toEqual([]);
    const extA = intersectSegs(a, b, { a: true, b: false });
    expect(extA).toHaveLength(1);
    expect(near9(extA[0] ?? [NaN, NaN], [0.5, -y])).toBe(true);
    const extB = intersectSegs(a, b, { a: false, b: true });
    expect(extB).toHaveLength(1);
    expect(near9(extB[0] ?? [NaN, NaN], [0.5, y])).toBe(true);
    expect(intersectSegs(a, b, { a: true, b: true })).toHaveLength(2);
  });

  it("finds two crossing circles at two points and nothing for concentric ones", () => {
    const hits = sorted(
      intersectSegs(
        arcSeg([0, 0], 1, 0, 2 * Math.PI, true),
        arcSeg([1, 0], 1, 0, 2 * Math.PI, true),
      ),
    );
    expect(hits).toHaveLength(2);
    expect(near9(hits[0] ?? [NaN, NaN], [0.5, -Math.sqrt(0.75)])).toBe(true);
    expect(near9(hits[1] ?? [NaN, NaN], [0.5, Math.sqrt(0.75)])).toBe(true);
    const c = arcSeg([0, 0], 1, 0, 2 * Math.PI, true);
    expect(intersectSegs(c, c)).toEqual([]);
  });

  it("excludes points outside an arc's sweep unless the arc is extended", () => {
    // Upper half arc; the line y = −0.5 meets only the lower half of its circle.
    const l = line([-2, -0.5], [2, -0.5]);
    const upper = arcSeg([0, 0], 1, 0, Math.PI, true);
    expect(intersectSegs(l, upper)).toEqual([]);
    expect(intersectSegs(l, upper, { a: false, b: true })).toHaveLength(2);
  });

  it("respects a clockwise arc's sweep", () => {
    // Clockwise from π/2 to 0 is the first quadrant.
    const cw = arcSeg([0, 0], 1, Math.PI / 2, 0, false);
    const hits = intersectSegs(line([-2, 0.5], [2, 0.5]), cw);
    expect(hits).toHaveLength(1);
    expect(near9(hits[0] ?? [NaN, NaN], [Math.sqrt(0.75), 0.5])).toBe(true);
  });

  it("finds crossings at UTM coordinates within 1e-6 m", () => {
    const e = 372000;
    const n = 142500;
    const hits = intersectSegs(line([e, n], [e + 10, n + 10]), line([e, n + 10], [e + 10, n]));
    expect(hits).toHaveLength(1);
    expect(nearPt(hits[0] ?? [NaN, NaN], [e + 5, n + 5], 1e-6)).toBe(true);

    const N = 6650000;
    const arcHits = intersectSegs(
      line([e - 20, N + 3], [e + 20, N + 3]),
      arcSeg([e, N], 5, 0, 2 * Math.PI, true),
    );
    expect(arcHits).toHaveLength(2);
    for (const p of arcHits) {
      expect(Math.abs(Math.hypot(p[0] - e, p[1] - N) - 5)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(p[1] - (N + 3))).toBeLessThanOrEqual(1e-6);
    }
  });

  it("gives tangent circles one point at UTM coordinates", () => {
    const c1: Vec2 = [372000, 6650000];
    const c2: Vec2 = [372000 + 30, 6650000 + 40];
    const hits = intersectSegs(
      arcSeg(c1, 20, 0, 2 * Math.PI, true),
      arcSeg(c2, 30, 0, 2 * Math.PI, true),
    );
    expect(hits).toHaveLength(1);
    expect(nearPt(hits[0] ?? [NaN, NaN], [372012, 6650016], 1e-6)).toBe(true);
  });

  it("never gives NaN or points off either segment for near-parallel UTM lines", () => {
    const rand = mulberry32(42);
    let found = 0;
    for (let i = 0; i < 500; i++) {
      const e = 372000 + rand() * 1000;
      const n = 6650000 + rand() * 1000;
      const ang = rand() * Math.PI;
      const tilt = (rand() - 0.5) * 1e-9;
      const len = 1 + rand() * 100;
      const off = (rand() - 0.5) * 2e-6;
      const a = line([e, n], [e + len * Math.cos(ang), n + len * Math.sin(ang)]);
      const b = line(
        [e - off * Math.sin(ang), n + off * Math.cos(ang)],
        [e + len * Math.cos(ang + tilt), n + len * Math.sin(ang + tilt)],
      );
      for (const p of intersectSegs(a, b)) {
        found++;
        expect(Number.isFinite(p[0]) && Number.isFinite(p[1])).toBe(true);
        expect(distTo(a, p)).toBeLessThanOrEqual(1e-6);
        expect(distTo(b, p)).toBeLessThanOrEqual(1e-6);
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it("never gives NaN or points off the circle for near-tangent UTM lines", () => {
    const rand = mulberry32(7);
    const c: Vec2 = [372000, 142500];
    const counts = [0, 0, 0];
    for (let i = 0; i < 500; i++) {
      const r = 1 + rand() * 50;
      const y = c[1] + r + (rand() - 0.5) * 4e-6;
      const arc = arcSeg(c, r, 0, 2 * Math.PI, true);
      const l = line([c[0] - 2 * r, y], [c[0] + 2 * r, y]);
      const hits = intersectSegs(l, arc);
      counts[hits.length] = (counts[hits.length] ?? 0) + 1;
      for (const p of hits) {
        expect(Number.isFinite(p[0]) && Number.isFinite(p[1])).toBe(true);
        expect(distTo(l, p)).toBeLessThanOrEqual(1e-6);
        expect(distTo(arc, p)).toBeLessThanOrEqual(1e-6);
      }
    }
    // The sample straddles the tangent band, so it exercises none, one and two crossings.
    expect(counts.every((n) => n > 0)).toBe(true);
  });
});

describe("closestOnSeg", () => {
  it("projects onto a line and clamps to its ends", () => {
    const l = line([0, 0], [10, 0]);
    expect(closestOnSeg(l, [3, 4])).toEqual([3, 0]);
    expect(closestOnSeg(l, [-3, 4])).toEqual([0, 0]);
    expect(closestOnSeg(l, [13, 4])).toEqual([10, 0]);
  });

  it("projects radially onto an arc and falls back to the nearer end off the sweep", () => {
    const upper = arcSeg([0, 0], 1, 0, Math.PI, true);
    expect(near9(closestOnSeg(upper, [0, 3]), [0, 1])).toBe(true);
    expect(closestOnSeg(upper, [0.5, -3])).toBe(upper.a);
    expect(closestOnSeg(upper, [-0.5, -3])).toBe(upper.b);
  });
});

describe("perpendicularFoot", () => {
  it("gives the foot on a line, or null when it is off the segment", () => {
    const l = line([0, 0], [10, 0]);
    expect(perpendicularFoot(l, [4, 5])).toEqual([4, 0]);
    expect(perpendicularFoot(l, [12, 5])).toBeNull();
  });

  it("accepts a foot within EPS past a line's end and rejects one beyond", () => {
    const l = line([0, 0], [10, 0]);
    expect(perpendicularFoot(l, [10 + 5e-7, 3])).not.toBeNull();
    expect(perpendicularFoot(l, [-5e-7, 3])).not.toBeNull();
    expect(perpendicularFoot(l, [10 + 2e-6, 3])).toBeNull();
  });

  it("gives the nearer radial point on an arc, or null when it is off the sweep", () => {
    const upper = arcSeg([0, 0], 1, 0, Math.PI, true);
    expect(near9(perpendicularFoot(upper, [0, 3]) ?? [NaN, NaN], [0, 1])).toBe(true);
    // From below, the nearer radial point [0, −1] is off the sweep; the far one [0, 1] is on it.
    expect(near9(perpendicularFoot(upper, [0, -3]) ?? [NaN, NaN], [0, 1])).toBe(true);
    const quarter = arcSeg([0, 0], 1, 0, Math.PI / 4, true);
    expect(perpendicularFoot(quarter, [-3, 0.1])).toBeNull();
  });
});

describe("tangentPoints", () => {
  it("gives the two tangent points from [2, 0] to the unit circle", () => {
    const circle = arcSeg([0, 0], 1, 0, 2 * Math.PI, true);
    const pts = sorted(tangentPoints(circle, [2, 0]));
    expect(pts).toHaveLength(2);
    expect(near9(pts[0] ?? [NaN, NaN], [0.5, -Math.sqrt(0.75)])).toBe(true);
    expect(near9(pts[1] ?? [NaN, NaN], [0.5, Math.sqrt(0.75)])).toBe(true);
  });

  it("gives one point on the circle and none inside it", () => {
    const circle = arcSeg([0, 0], 1, 0, 2 * Math.PI, true);
    const on = tangentPoints(circle, [0, 1]);
    expect(on).toHaveLength(1);
    expect(near9(on[0] ?? [NaN, NaN], [0, 1])).toBe(true);
    expect(tangentPoints(circle, [0.2, 0.1])).toEqual([]);
  });

  it("keeps only tangent points on the arc's sweep", () => {
    const upper = arcSeg([0, 0], 1, 0, Math.PI, true);
    const pts = tangentPoints(upper, [2, 0]);
    expect(pts).toHaveLength(1);
    expect(near9(pts[0] ?? [NaN, NaN], [0.5, Math.sqrt(0.75)])).toBe(true);
  });
});
