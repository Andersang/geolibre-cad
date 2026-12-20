import { describe, expect, it } from "vitest";
import { arcSeg } from "../../../../src/core/draw/geom/segments";
import { closestOnSeg } from "../../../../src/core/draw/geom/intersect";
import { buildSnapIndex } from "../../../../src/core/draw/snap/index";
import type { SnapSource } from "../../../../src/core/draw/snap/snap";
import type { Vec2 } from "../../../../src/core/types";
import { mulberry32 } from "../../../helpers/prng";

/**
 * Builds random short lines in a 10 km square at UTM coordinates.
 * @param n - How many sources.
 * @param seed - The PRNG seed.
 * @returns The sources, one line each.
 */
function randomSources(n: number, seed: number): SnapSource[] {
  const rand = mulberry32(seed);
  const out: SnapSource[] = [];
  for (let i = 0; i < n; i++) {
    const x = 372000 + rand() * 10000;
    const y = 142500 + rand() * 10000;
    const b: Vec2 = [x + (rand() - 0.5) * 40, y + (rand() - 0.5) * 40];
    out.push({ id: `s${String(i)}`, segs: [{ kind: "line", a: [x, y], b }] });
  }
  return out;
}

describe("buildSnapIndex", () => {
  it("returns every source with a segment within the tolerance, each once", () => {
    const sources = randomSources(2000, 1);
    const index = buildSnapIndex(sources);
    const rand = mulberry32(2);
    for (let q = 0; q < 50; q++) {
      const cursor: Vec2 = [372000 + rand() * 10000, 142500 + rand() * 10000];
      const tol = 50;
      const got = new Set(index.query(cursor, tol).map((s) => s.id));
      expect(got.size).toBe(index.query(cursor, tol).length);
      for (const s of sources) {
        const seg = s.segs[0];
        if (!seg) continue;
        const p = closestOnSeg(seg, cursor);
        if (Math.hypot(p[0] - cursor[0], p[1] - cursor[1]) <= tol) {
          expect(got.has(s.id)).toBe(true);
        }
      }
    }
  });

  it("finds an arc near its centre and along its bulge, not far from it", () => {
    const arc: SnapSource = { id: "arc", segs: [arcSeg([0, 0], 10, 0, Math.PI, true)] };
    const index = buildSnapIndex([arc]);
    expect(index.query([0, 0.1], 0.5)).toEqual([arc]);
    expect(index.query([0, 10.2], 0.5)).toEqual([arc]);
    expect(index.query([0, -5], 0.5)).toEqual([]);
  });

  it("bounds clockwise and partial arcs by their sweep only", () => {
    const r = 10;
    // Clockwise from π/2 to 0: the first quadrant only.
    const cw: SnapSource = { id: "cw", segs: [arcSeg([0, 0], r, Math.PI / 2, 0, false)] };
    // Counter-clockwise from π/2 to 0: three quarters, through π and 3π/2.
    const ccw: SnapSource = { id: "ccw", segs: [arcSeg([0, 0], r, Math.PI / 2, 0, true)] };
    // Partial arc from 0.2 to 1 rad: no quadrant on it.
    const part: SnapSource = { id: "part", segs: [arcSeg([100, 0], r, 0.2, 1, true)] };
    const index = buildSnapIndex([cw, ccw, part]);
    const ids = (p: Vec2, tol: number): string[] =>
      index
        .query(p, tol)
        .map((s) => s.id)
        .sort();
    expect(ids([7, 7], 0.5)).toEqual(["ccw", "cw"]);
    expect(ids([-r - 0.3, 0], 0.5)).toEqual(["ccw"]);
    expect(ids([0, -r - 0.3], 0.5)).toEqual(["ccw"]);
    // x = 100 + r lies beyond the partial arc's bounds (its max x is 100 + r·cos 0.2).
    expect(ids([100 + r + 0.05, 0.3 * r], 0.1)).toEqual([]);
    const end: Vec2 = [100 + r * Math.cos(1), r * Math.sin(1)];
    expect(ids(end, 0.01)).toEqual(["part"]);
  });

  it("answers a query over 100 000 sources in under 5 ms (median of 50)", () => {
    const index = buildSnapIndex(randomSources(100000, 3));
    const rand = mulberry32(4);
    const times: number[] = [];
    for (let q = 0; q < 50; q++) {
      const cursor: Vec2 = [372000 + rand() * 10000, 142500 + rand() * 10000];
      const t0 = performance.now();
      index.query(cursor, 5);
      times.push(performance.now() - t0);
    }
    times.sort((x, y) => x - y);
    expect(times[25]).toBeLessThan(5);
  });
});
