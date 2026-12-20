import { describe, expect, it } from "vitest";
import { clipSegsToBoundary } from "../../../src/core/clip/clip-arcs";
import { normAngle } from "../../../src/core/draw/geom/angle";
import { bulgeToArc } from "../../../src/core/draw/geom/arc";
import { arcSeg, type Seg } from "../../../src/core/draw/geom/segments";
import { bufferPolygon } from "../../../src/core/geom/buffer";
import type { LocalMultiPolygon, Vec2 } from "../../../src/core/types";

/** The rectangle [0, 20] × [−20, 20]. */
const RIGHT_HALF: LocalMultiPolygon = [
  [
    [
      [0, -20],
      [20, -20],
      [20, 20],
      [0, 20],
      [0, -20],
    ],
  ],
];

function rect(x0: number, y0: number, x1: number, y1: number): Vec2[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ];
}

function circle(c: Vec2, r: number): Seg {
  return arcSeg(c, r, 0, 2 * Math.PI, true);
}

function line(a: Vec2, b: Vec2): Seg {
  return { kind: "line", a, b };
}

function expectPoint(p: Vec2, want: Vec2, tol = 1e-9): void {
  expect(Math.abs(p[0] - want[0])).toBeLessThanOrEqual(tol);
  expect(Math.abs(p[1] - want[1])).toBeLessThanOrEqual(tol);
}

describe("clipSegsToBoundary", () => {
  it("clips a circle r 10 at the origin to exactly one arc from −90° to 90°", () => {
    const chains = clipSegsToBoundary([circle([0, 0], 10)], RIGHT_HALF, "exact");
    expect(chains).toHaveLength(1);
    const chain = chains[0] ?? [];
    expect(chain).toHaveLength(1);
    const arc = chain[0];
    if (arc?.kind !== "arc") throw new Error("expected an arc");
    expect(arc.ccw).toBe(true);
    expect(arc.r).toBe(10);
    expect(arc.c).toEqual([0, 0]);
    expect(normAngle(arc.start)).toBeCloseTo((3 * Math.PI) / 2, 12);
    expect(normAngle(arc.end)).toBeCloseTo(Math.PI / 2, 12);
    expectPoint(arc.a, [0, -10]);
    expectPoint(arc.b, [0, 10]);
  });

  it("cuts a line exactly at the boundary", () => {
    const chains = clipSegsToBoundary([line([-10, 5], [10, 5])], RIGHT_HALF, "exact");
    expect(chains).toEqual([[line([0, 5], [10, 5])]]);
  });

  it("returns the input chain itself when everything is inside", () => {
    const segs = [line([1, 1], [5, 5]), arcSeg([5, 0], 5, Math.PI / 2, Math.PI, true)];
    const chains = clipSegsToBoundary(segs, RIGHT_HALF, "exact");
    expect(chains).toHaveLength(1);
    expect(chains[0]).toHaveLength(2);
    expect(chains[0]?.every((s, i) => s === segs[i])).toBe(true);
  });

  it("drops segments entirely outside", () => {
    expect(clipSegsToBoundary([line([-10, 0], [-5, 5])], RIGHT_HALF, "exact")).toEqual([]);
  });

  it("keeps a crossing chain whole in intersecting mode", () => {
    const segs = [line([-10, 5], [10, 5])];
    expect(clipSegsToBoundary(segs, RIGHT_HALF, "intersecting")).toEqual([segs]);
    expect(clipSegsToBoundary([line([-10, 0], [-5, 5])], RIGHT_HALF, "intersecting")).toEqual([]);
  });

  it("turns a clipped closed ring into one open piece joined across its start", () => {
    // A closed square ring starting inside the boundary at (5, -5).
    const ring = [
      line([5, -5], [5, 5]),
      line([5, 5], [-5, 5]),
      line([-5, 5], [-5, -5]),
      line([-5, -5], [5, -5]),
    ];
    const chains = clipSegsToBoundary(ring, RIGHT_HALF, "exact");
    expect(chains).toHaveLength(1);
    const chain = chains[0] ?? [];
    expect(chain).toHaveLength(3);
    expectPoint(chain[0]?.a ?? [NaN, NaN], [0, -5]);
    expectPoint(chain[2]?.b ?? [NaN, NaN], [0, 5]);
  });

  it("keeps a bulge arc an arc when it is cut", () => {
    const arc = bulgeToArc([-5, 0], [5, 0], -1);
    const chains = clipSegsToBoundary([arc], RIGHT_HALF, "exact");
    expect(chains).toHaveLength(1);
    const piece = chains[0]?.[0];
    if (piece?.kind !== "arc") throw new Error("expected an arc");
    expect(piece.r).toBeCloseTo(5, 12);
    expect(piece.ccw).toBe(false);
    expectPoint(piece.a, [0, 5]);
    expectPoint(piece.b, [5, 0]);
  });

  it("keeps a circle inscribed in the boundary whole (tangent touches do not cut)", () => {
    const segs = [circle([0, 0], 10)];
    for (const area of [rect(-10, -10, 10, 10), rect(-10, -20, 20, 20), rect(-20, -20, 10, 20)]) {
      const chains = clipSegsToBoundary(segs, [[area]], "exact");
      expect(chains).toHaveLength(1);
      expect(chains[0]?.[0]).toBe(segs[0]);
    }
  });

  it("keeps a closed ring whole when the boundary touches one of its sides", () => {
    // A notch in the top edge reaches down to (3, 5), on the square's top side.
    const notched: Vec2[] = [
      [0, -20],
      [20, -20],
      [20, 20],
      [4, 20],
      [3, 5],
      [2, 20],
      [0, 20],
      [0, -20],
    ];
    const ring = [
      line([1, 1], [5, 1]),
      line([5, 1], [5, 5]),
      line([5, 5], [1, 5]),
      line([1, 5], [1, 1]),
    ];
    const chains = clipSegsToBoundary(ring, [[notched]], "exact");
    expect(chains).toHaveLength(1);
    expect(chains[0]?.every((s, i) => s === ring[i])).toBe(true);
    expect(chains[0]).toHaveLength(4);
  });

  it("drops a circle that touches the boundary from outside", () => {
    expect(clipSegsToBoundary([circle([0, 0], 10)], [[rect(10, -5, 20, 5)]], "exact")).toEqual([]);
  });

  it("leaves out the part inside a hole", () => {
    const area: LocalMultiPolygon = [[rect(-20, -20, 20, 20), rect(-5, -5, 5, 5)]];
    const chains = clipSegsToBoundary([line([-15, 0], [15, 0])], area, "exact");
    expect(chains).toEqual([[line([-15, 0], [-5, 0])], [line([5, 0], [15, 0])]]);
  });

  it("keeps the parts inside each polygon of a multipolygon", () => {
    const area: LocalMultiPolygon = [[rect(-20, -5, -10, 5)], [rect(10, -5, 20, 5)]];
    const chains = clipSegsToBoundary([line([-30, 0], [30, 0])], area, "exact");
    expect(chains).toEqual([[line([-20, 0], [-10, 0])], [line([10, 0], [20, 0])]]);
  });

  it("clips 5000 short lines against an 8000-vertex buffered boundary in well under 1 s", () => {
    const jagged: Vec2[] = [];
    let seed = 1;
    const random = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 2000; i++) {
      const t = (2 * Math.PI * i) / 2000;
      const r = 200 + 20 * random();
      jagged.push([r * Math.cos(t), r * Math.sin(t)]);
    }
    jagged.push(jagged[0] ?? [0, 0]);
    const area = bufferPolygon([[jagged]], 5);
    expect(area[0]?.[0]?.length).toBeGreaterThan(5000);
    const t0 = performance.now();
    let kept = 0;
    for (let i = 0; i < 5000; i++) {
      const x = -250 + (i % 100) * 5;
      const y = -250 + Math.floor(i / 100) * 10;
      kept += clipSegsToBoundary([line([x, y], [x + 4, y + 3])], area, "exact").length;
    }
    expect(performance.now() - t0).toBeLessThan(500);
    expect(kept).toBeGreaterThan(2000);
  });
});
