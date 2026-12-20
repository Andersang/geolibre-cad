import { nearPt } from "../../src/core/draw/geom/eps";
import { closestOnSeg, intersectSegs } from "../../src/core/draw/geom/intersect";
import { segLength } from "../../src/core/draw/geom/measure";
import type { Seg } from "../../src/core/draw/geom/segments";
import { pointAt } from "../../src/core/draw/geom/segments";
import type { PolyVertex } from "../../src/core/draw/types";
import type { Vec2 } from "../../src/core/types";

/**
 * Measures the distance from a point to the nearest of some segments.
 * @param segs - The segments.
 * @param p - The point.
 * @returns The distance.
 */
function distTo(segs: readonly Seg[], p: Vec2): number {
  let best = Infinity;
  for (const s of segs) {
    const q = closestOnSeg(s, p);
    best = Math.min(best, Math.hypot(q[0] - p[0], q[1] - p[1]));
  }
  return best;
}

/**
 * Measures how far sample points on `result` stray from distance `dist` to `original`.
 * @param result - The offset segments.
 * @param original - The source segments.
 * @param dist - The expected distance.
 * @returns The largest deviation.
 */
export function maxDeviation(
  result: readonly Seg[],
  original: readonly Seg[],
  dist: number,
): number {
  let worst = 0;
  for (const s of result) {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      worst = Math.max(worst, Math.abs(distTo(original, pointAt(s, t)) - dist));
    }
  }
  return worst;
}

/**
 * Tells whether every result segment runs parallel to some source segment at a distance: a
 * line along a source line's carrier, an arc concentric with a source arc.
 * @param result - The offset segments.
 * @param original - The source segments.
 * @param dist - The distance.
 * @param tol - The tolerance.
 * @returns `true` when every result segment has such a source segment.
 */
export function allParallel(
  result: readonly Seg[],
  original: readonly Seg[],
  dist: number,
  tol: number,
): boolean {
  return result.every((r) =>
    original.some((o) => {
      if (r.kind === "arc") {
        return (
          o.kind === "arc" && nearPt(r.c, o.c, tol) && Math.abs(Math.abs(r.r - o.r) - dist) < tol
        );
      }
      if (o.kind !== "line") return false;
      const len = Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1]);
      if (len === 0) return false;
      const off = (p: Vec2): number =>
        ((o.b[0] - o.a[0]) * (p[1] - o.a[1]) - (o.b[1] - o.a[1]) * (p[0] - o.a[0])) / len;
      const da = off(r.a);
      return Math.abs(Math.abs(da) - dist) < tol && Math.abs(off(r.b) - da) < tol;
    }),
  );
}

/**
 * Measures the smallest distance from sample points on `result` to `original`.
 * @param result - The offset segments.
 * @param original - The source segments.
 * @returns The smallest distance.
 */
export function minDistance(result: readonly Seg[], original: readonly Seg[]): number {
  let least = Infinity;
  for (const s of result) {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      least = Math.min(least, distTo(original, pointAt(s, t)));
    }
  }
  return least;
}

/**
 * Computes the area of a regular n-gon.
 * @param n - The number of sides.
 * @param apothem - The apothem.
 * @returns The area.
 */
export function ngonArea(n: number, apothem: number): number {
  return n * apothem * apothem * Math.tan(Math.PI / n);
}

/**
 * Finds the intersections between non-adjacent segments of a closed chain.
 * @param segs - The chain.
 * @returns The intersection points.
 */
export function selfIntersections(segs: readonly Seg[]): Vec2[] {
  const out: Vec2[] = [];
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const a = segs[i];
      const b = segs[j];
      if (a && b) for (const p of intersectSegs(a, b)) out.push(p);
    }
  }
  return out;
}

/**
 * Tells whether a chain crosses itself anywhere but at the meeting points of neighbours.
 * @param segs - The chain.
 * @param closed - Whether the chain is closed.
 * @returns `true` when it crosses itself.
 */
export function crossesItself(segs: readonly Seg[], closed: boolean): boolean {
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = segs[i];
      const b = segs[j];
      if (!a || !b) continue;
      const shared: Vec2[] = [];
      if (j === i + 1) shared.push(a.b);
      if (closed && i === 0 && j === n - 1) shared.push(a.a);
      for (const p of intersectSegs(a, b)) if (!shared.some((q) => nearPt(p, q))) return true;
    }
  }
  return false;
}

/**
 * Sums segment lengths.
 * @param segs - The segments.
 * @returns The total length.
 */
export function perimeter(segs: readonly Seg[]): number {
  let total = 0;
  for (const s of segs) total += segLength(s);
  return total;
}

/**
 * Builds the vertices of a counter-clockwise regular polygon.
 * @param n - The number of vertices.
 * @param r - The circumradius.
 * @param c - The centre.
 * @returns The vertices, without bulges.
 */
export function regularPolygon(n: number, r: number, c: Vec2 = [0, 0]): PolyVertex[] {
  const v: PolyVertex[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    v.push({ p: [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)], bulge: 0 });
  }
  return v;
}

/**
 * Gives a segment's unit tangent at a point, in its direction.
 * @param s - The segment.
 * @param p - A point on it.
 * @returns The tangent.
 */
function tangent(s: Seg, p: Vec2): Vec2 {
  const [x, y] =
    s.kind === "line" ? [s.b[0] - s.a[0], s.b[1] - s.a[1]] : [p[0] - s.c[0], p[1] - s.c[1]];
  const l = Math.hypot(x, y);
  if (s.kind === "line") return [x / l, y / l];
  return s.ccw ? [-y / l, x / l] : [y / l, -x / l];
}

/**
 * Counts sample points on `result` lying on the other side of the source than `sign`, judged
 * at their nearest source point (at a vertex, by the mean of the two tangents). Points nearest
 * an open source's own end, or within 1e-6 of the tangent line, are not judged. With `dist`
 * given, neither are points of an open source's offset farther than `dist` (+1e-6) from it:
 * only a mitre's leg runs there, and where a chain folds back on itself, a leg can run into the
 * region beyond another part while still on its own segment's side (the kernel judges those
 * against that segment).
 * @param result - The offset segments.
 * @param src - The source segments.
 * @param closed - Whether the source is closed.
 * @param sign - `1` for left, `-1` for right.
 * @param dist - The offset distance, to leave out open mitre legs.
 * @returns The number of wrong-side samples.
 */
export function wrongSide(
  result: readonly Seg[],
  src: readonly Seg[],
  closed: boolean,
  sign: number,
  dist = Infinity,
): number {
  const n = src.length;
  let wrong = 0;
  for (const r of result) {
    for (const t of [0.25, 0.5, 0.75]) {
      const p = pointAt(r, t);
      let best = Infinity;
      let k = -1;
      let q: Vec2 = p;
      src.forEach((s, i) => {
        const c = closestOnSeg(s, p);
        const d = Math.hypot(c[0] - p[0], c[1] - p[1]);
        if (d < best - 1e-9) {
          best = d;
          k = i;
          q = c;
        }
      });
      const s = src[k];
      if (!s) continue;
      if (!closed && best > dist + 1e-6) continue;
      const atA = nearPt(q, s.a, 1e-7);
      const atB = nearPt(q, s.b, 1e-7);
      if (!closed && ((k === 0 && atA) || (k === n - 1 && atB))) continue;
      let tg = tangent(s, q);
      const other = atA ? src[(k - 1 + n) % n] : atB ? src[(k + 1) % n] : undefined;
      if (other) {
        const t2 = atA ? tangent(other, other.b) : tangent(other, other.a);
        tg = [tg[0] + t2[0], tg[1] + t2[1]];
      }
      const cross = tg[0] * (p[1] - q[1]) - tg[1] * (p[0] - q[0]);
      if (Math.abs(cross) < 1e-6) continue;
      if (Math.sign(cross) !== sign) wrong++;
    }
  }
  return wrong;
}
