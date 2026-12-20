import { describe, expect, it } from "vitest";
import { closedArea } from "../../../../src/core/draw/geom/measure";
import { offsetOutward, offsetSegments } from "../../../../src/core/draw/geom/offset-chain";
import type { Seg } from "../../../../src/core/draw/geom/segments";
import { entitySegments } from "../../../../src/core/draw/geom/segments";
import type { PolyVertex } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { near9 } from "../../../helpers/geom-assert";
import {
  crossesItself,
  maxDeviation,
  minDistance,
  perimeter,
  regularPolygon,
  wrongSide,
} from "../../../helpers/offset-assert";
import { mulberry32 } from "../../../helpers/prng";

function segsOf(vertices: PolyVertex[], closed: boolean): Seg[] {
  return entitySegments({
    id: "x",
    layer: "0",
    style: BY_LAYER,
    type: "polyline",
    vertices,
    closed,
  });
}

function pts(points: Vec2[]): PolyVertex[] {
  return points.map((p) => ({ p, bulge: 0 }));
}

/** 10×10 square, CCW, whose top edge is a bulge-1 semicircle (r 5, centre [5, 10]). */
const DOME: PolyVertex[] = [
  { p: [0, 0], bulge: 0 },
  { p: [10, 0], bulge: 0 },
  { p: [10, 10], bulge: 1 },
  { p: [0, 10], bulge: 0 },
];

describe("offsetOutward", () => {
  it("offsets the dome outward by 1 with round joins", () => {
    const original = segsOf(DOME, true);
    const rings = offsetOutward(original, 1);
    expect(rings).toHaveLength(1);
    const result = rings[0]?.segs ?? [];
    expect(result.some((s) => s.kind === "arc" && Math.abs(s.r - 6) < 1e-9)).toBe(true);
    expect(maxDeviation(result, original, 1)).toBeLessThan(1e-9);
    const grown = closedArea(result) - closedArea(original);
    expect(Math.abs(grown - (perimeter(original) + Math.PI))).toBeLessThan(1e-9);
  });

  it("offsets a clockwise ring outward too", () => {
    const ring = segsOf(regularPolygon(64, 50).reverse(), true);
    const out = offsetOutward(ring, 2);
    expect(out).toHaveLength(1);
    const grown = closedArea(out[0]?.segs ?? []) - closedArea(ring);
    expect(Math.abs(grown + (perimeter(ring) * 2 + Math.PI * 4))).toBeLessThan(1e-9);
  });

  it("ignores a ring's repeated first vertex", () => {
    const ring = segsOf(
      pts([
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ]),
      true,
    );
    const out = offsetOutward(ring, 1);
    expect(out).toHaveLength(1);
    const grown = closedArea(out[0]?.segs ?? []) - closedArea(ring);
    expect(Math.abs(grown - (40 + Math.PI))).toBeLessThan(1e-9);
  });
});

describe("offsetSegments", () => {
  it("ignores a duplicate middle vertex of an open chain", () => {
    const src = segsOf(
      pts([
        [0, 0],
        [10, 0],
        [10, 0],
        [10, 10],
      ]),
      false,
    );
    const out = offsetSegments(src, false, -1, "miter").chains;
    expect(out).toHaveLength(1);
    const segs = out[0]?.segs ?? [];
    expect(segs.map((s) => [s.a, s.b])).toHaveLength(2);
    expect(near9(segs[0]?.a ?? [0, 0], [0, -1])).toBe(true);
    expect(near9(segs[0]?.b ?? [0, 0], [11, -1])).toBe(true);
    expect(near9(segs[1]?.b ?? [0, 0], [11, 10])).toBe(true);
  });

  it("merges collinear consecutive lines", () => {
    const src = segsOf(
      pts([
        [0, 0],
        [10, 0],
        [10, 0.2],
      ]),
      false,
    );
    const segs = offsetSegments(src, false, -0.3, "miter").chains[0]?.segs ?? [];
    expect(segs).toHaveLength(2);
  });

  it("counts the rounded corners that are left in a mitred result", () => {
    const src = segsOf(
      [
        { p: [0, 0], bulge: 0 },
        { p: [10, 0], bulge: -1 },
        { p: [14, 0], bulge: 0 },
      ],
      false,
    );
    expect(offsetSegments(src, false, -1.5, "miter").roundedCorners).toBe(1);
    expect(offsetSegments(src, false, -1.5, "round").roundedCorners).toBe(0);
    expect(offsetSegments(src, false, -1, "miter").roundedCorners).toBe(0);
  });

  it("keeps a mitre leg that runs into the far side of a folded open chain but stays clear", () => {
    // The second segment's offset runs on, beyond its mitre, into the region left of the last
    // arc: it stays at least the distance from every part of the source, so it is kept up to
    // where it comes within reach of that arc.
    const src = segsOf(
      [
        { p: [18.5742, 13.2115], bulge: 0 },
        { p: [19.175, 15.8222], bulge: 0 },
        { p: [10.5804, 13.0603], bulge: 0.0718 },
        { p: [18.3298, 1.6131], bulge: 0 },
        { p: [8.1678, 8.9993], bulge: 0 },
        { p: [3.3682, 13.0596], bulge: -0.2293 },
        { p: [15.403, 4.5347], bulge: 0 },
      ],
      false,
    );
    const out = offsetSegments(src, false, -3.7262, "miter");
    expect(out.roundedCorners).toBe(0);
    expect(out.chains).toHaveLength(1);
    const segs = out.chains[0]?.segs ?? [];
    const got = [segs[0]?.a, ...segs.map((s) => s.b)];
    const want: Vec2[] = [
      [22.205484507210898, 12.375833040206725],
      [24.276571199924255, 21.37547689617671],
      [7.259446655115674, 15.906973850042302],
    ];
    expect(got).toHaveLength(want.length);
    got.forEach((p, i) => {
      const w = want[i] ?? [NaN, NaN];
      expect(Math.hypot((p?.[0] ?? NaN) - w[0], (p?.[1] ?? NaN) - w[1])).toBeLessThan(1e-6);
    });
  });

  it("rounds an open chain's corner whose mitre runs off and leaves the offset broken there", () => {
    // Two arcs meet at [3.252, 4.3415]: their offset circles cross only far from the corner,
    // and that mitre is dropped where it runs into reach of the chain, which would break the
    // offset in two at the corner. That corner alone is rounded; the others stay mitred.
    const src = segsOf(
      [
        { p: [14.767, 16.6292], bulge: 0 },
        { p: [0.6159, 13.9126], bulge: 0 },
        { p: [18.6014, 5.9447], bulge: -0.5688 },
        { p: [3.252, 4.3415], bulge: 0.3373 },
        { p: [13.0364, 3.2191], bulge: 0.3479 },
        { p: [2.8445, 6.2681], bulge: -0.6845 },
      ],
      false,
    );
    const d = 0.39765029679983854;
    const out = offsetSegments(src, false, d, "miter");
    expect(out.roundedCorners).toBe(1);
    expect(out.chains).toHaveLength(1);
    const segs = out.chains[0]?.segs ?? [];
    for (let i = 1; i < segs.length; i++) {
      expect(near9(segs[i - 1]?.b ?? [NaN, NaN], segs[i]?.a ?? [0, 0])).toBe(true);
    }
    const rounds = segs.filter((s) => s.kind === "arc" && Math.abs(s.r - d) < 1e-9);
    expect(rounds).toHaveLength(1);
    const round = rounds[0];
    expect(round?.kind === "arc" && near9(round.c, [3.252, 4.3415])).toBe(true);
    // The corner at [18.6014, 5.9447] between the line and the first arc stays mitred.
    expect(segs.some((s) => s.kind === "arc" && near9(s.c, [18.6014, 5.9447]))).toBe(false);
    expect(minDistance(segs, src)).toBeGreaterThan(d - 1e-9);
  });

  /** Tells whether each segment of a chain starts where the one before it ends. */
  function contiguous(segs: readonly Seg[]): boolean {
    return segs.every((s, i) => i === 0 || near9(segs[i - 1]?.b ?? [NaN, NaN], s.a));
  }

  it("rounds a corner whose mitre leg another part of the chain cuts partway", () => {
    // The mitre at [10, 0] runs east along y = −1 to its tip near x = 55 and passes the wall
    // end at [40, −1.6] on the way, which cuts it between x = 39.2 and 40.8. The round-join
    // offset turns back at [10, 0] and is whole, so that corner is rounded, not left broken.
    const src = segsOf(
      pts([
        [40, -1.6],
        [40, -5],
        [60, -5],
        [60, 3],
        [40, 3],
        [-3, 3],
        [-3, 0],
        [10, 0],
        [1, 0.4],
      ]),
      false,
    );
    const round = offsetSegments(src, false, -1, "round");
    expect(round.chains).toHaveLength(1);
    const out = offsetSegments(src, false, -1, "miter");
    expect(out.chains).toHaveLength(round.chains.length);
    expect(out.roundedCorners).toBe(1);
    const segs = out.chains[0]?.segs ?? [];
    expect(contiguous(segs)).toBe(true);
    const arcs = segs.filter((s) => s.kind === "arc");
    expect(arcs).toHaveLength(1);
    const arc = arcs[0];
    expect(arc?.kind === "arc" && near9(arc.c, [10, 0]) && Math.abs(arc.r - 1) < 1e-9).toBe(true);
    // The other corners stay square, and the offset runs from the wall's end to the tail's.
    const got = [segs[0]?.a, ...segs.map((s) => s.b)];
    const want: Vec2[] = [
      [39, -1.6],
      [39, -6],
      [61, -6],
      [61, 4],
      [-4, 4],
      [-4, -1],
      [10, -1],
    ];
    want.forEach((w, i) => {
      expect(near9(got[i] ?? [NaN, NaN], w)).toBe(true);
    });
    expect(got).toHaveLength(want.length + 2);
    expect(minDistance(segs, src)).toBeGreaterThan(1 - 1e-9);
  });

  it("rounds a corner whose mitre leg is cut partway beside a pocket of the chain", () => {
    // As above, with a pocket at x 38 to 40 whose corner [38, −0.6] cuts both mitre legs.
    const src = segsOf(
      pts([
        [40, -1.6],
        [40, -5],
        [60, -5],
        [60, 3],
        [40, 3],
        [40, -0.6],
        [38, -0.6],
        [38, 5],
        [-3, 5],
        [-3, 0],
        [10, 0],
        [1, 0.4],
      ]),
      false,
    );
    const round = offsetSegments(src, false, -1, "round");
    expect(round.chains).toHaveLength(1);
    const out = offsetSegments(src, false, -1, "miter");
    expect(out.chains).toHaveLength(round.chains.length);
    expect(out.roundedCorners).toBeGreaterThanOrEqual(1);
    const segs = out.chains[0]?.segs ?? [];
    expect(contiguous(segs)).toBe(true);
    expect(segs.some((s) => s.kind === "arc" && near9(s.c, [10, 0]))).toBe(true);
    expect(near9(segs[0]?.a ?? [NaN, NaN], [39, -1.6])).toBe(true);
    expect(minDistance(segs, src)).toBeGreaterThan(1 - 1e-9);
  });

  it("leaves a corner mitred, and the offset split, where the round offset is split too", () => {
    // The wall end at [11.5, −0.2] reaches into the round about [10, 0] itself: the offset is
    // truly in two parts there, so rounding the corner would mend nothing. Lines only: 0.
    const src = segsOf(
      pts([
        [11.5, -0.2],
        [11.5, -5],
        [60, -5],
        [60, 3],
        [40, 3],
        [-3, 3],
        [-3, 0],
        [10, 0],
        [1, 0.4],
      ]),
      false,
    );
    const round = offsetSegments(src, false, -1, "round");
    expect(round.chains).toHaveLength(2);
    const out = offsetSegments(src, false, -1, "miter");
    expect(out.roundedCorners).toBe(0);
    expect(out.chains).toHaveLength(2);
    for (const c of out.chains) {
      expect(c.segs.every((s) => s.kind === "line")).toBe(true);
      expect(minDistance(c.segs, src)).toBeGreaterThan(1 - 1e-9);
    }
  });

  it("keeps the offset whole where a cut-off piece of a mitre leg ends on it", () => {
    // The spike at the second vertex has a long mitre. Its near part is dropped (in reach of
    // the chain); its far part stays and ends where it crosses the last segment's offset. That
    // stray piece must not take the offset's onward piece: the offset runs on, start to end.
    const src = segsOf(
      pts([
        [7.8393445909023285, 1.360385911539197],
        [12.10726689081639, 13.008936224505305],
        [10.009039589203894, 0.6452581379562616],
        [6.252302783541381, 1.6684252815321088],
        [12.662882613949478, 19.75823867600411],
        [18.352538086473942, 9.692400838248432],
      ]),
      false,
    );
    const d = 2.3939085751771927;
    const out = offsetSegments(src, false, d, "miter");
    expect(out.roundedCorners).toBe(0);
    const main = out.chains.find((c) => {
      const a = c.segs[0]?.a ?? [NaN, NaN];
      return Math.hypot(a[0] - 14.349, a[1] - 11.9104) < 1e-4;
    });
    const segs = main?.segs ?? [];
    expect(contiguous(segs)).toBe(true);
    const got = [segs[0]?.a, ...segs.map((s) => s.b)];
    const want: Vec2[] = [
      [14.349, 11.9104],
      [11.9274, -2.3583],
      [3.1342, 0.0365],
      [12.1615, 25.5102],
      [20.4366, 10.8704],
    ];
    expect(got).toHaveLength(want.length);
    got.forEach((p, i) => {
      const w = want[i] ?? [NaN, NaN];
      expect(Math.hypot((p?.[0] ?? NaN) - w[0], (p?.[1] ?? NaN) - w[1])).toBeLessThan(1e-4);
    });
    for (const c of out.chains) expect(minDistance(c.segs, src)).toBeGreaterThan(d - 1e-9);
  });

  it("rounds just the corner whose long mitre runs into another part of an outward offset", () => {
    // A sliver between two arcs: the mitre at its sharp top-left corner runs back over the
    // shape, so the mitred outer loop cannot close until that one corner is rounded.
    const src = JSON.parse(
      '[{"kind":"line","a":[3.869640356861055,13.036155109293759],"b":[3.436824381351471,13.851822968572378]},{"kind":"line","a":[3.436824381351471,13.851822968572378],"b":[6.134699806571007,0.659866719506681]},{"kind":"arc","c":[-10.326016591118105,6.973677532217069],"r":17.630070655100898,"start":5.916923848547635,"end":0.7649610163555206,"ccw":true,"a":[6.134699806571007,0.659866719506681],"b":[2.39248130004853,19.18265794403851]},{"kind":"arc","c":[23.44557660300345,20.991495052113237],"r":21.130658142113102,"start":3.227300043366725,"end":3.5275900137342022,"ccw":true,"a":[2.39248130004853,19.18265794403851],"b":[3.869640356861055,13.036155109293759]}]',
    ) as Seg[];
    const d = -1.7393422685563564;
    const out = offsetSegments(src, true, d, "miter");
    expect(out.roundedCorners).toBe(1);
    expect(out.chains).toHaveLength(1);
    const loop = out.chains[0]?.segs ?? [];
    expect(closedArea(loop)).toBeGreaterThan(closedArea(src));
    expect(crossesItself(loop, true)).toBe(false);
    expect(minDistance(loop, src)).toBeGreaterThan(Math.abs(d) - 1e-9);
    const rounds = loop.filter((s) => s.kind === "arc" && Math.abs(s.r - Math.abs(d)) < 1e-9);
    expect(rounds).toHaveLength(1);
    const round = rounds[0];
    expect(round?.kind === "arc" && near9(round.c, [3.436824381351471, 13.851822968572378])).toBe(
      true,
    );
  });
});

/** Builds a random star-shaped chain, or `null` when it crosses itself. */
function randomStar(rnd: () => number, closed: boolean): Seg[] | null {
  const n = 4 + Math.floor(rnd() * 10);
  const vertices: PolyVertex[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const r = 5 + rnd() * 10;
    const bulge = rnd() < 0.3 ? (rnd() - 0.5) * 1.2 : 0;
    vertices.push({ p: [r * Math.cos(a), r * Math.sin(a)], bulge });
  }
  const src = segsOf(vertices, closed);
  return crossesItself(src, closed) ? null : src;
}

/** Builds a random scattered chain, or `null` when it crosses itself. */
function randomScatter(rnd: () => number, closed: boolean): Seg[] | null {
  const n = (closed ? 3 : 2) + Math.floor(rnd() * 5);
  const vertices: PolyVertex[] = [];
  for (let i = 0; i < n; i++) {
    vertices.push({ p: [rnd() * 20, rnd() * 20], bulge: rnd() < 0.3 ? (rnd() - 0.5) * 1.5 : 0 });
  }
  const src = segsOf(vertices, closed);
  return crossesItself(src, closed) ? null : src;
}

describe("offsetSegments on random shapes", () => {
  it("rounds stay the distance away; both joins stay on their side and loop cleanly", () => {
    const rnd = mulberry32(20261220);
    let checked = 0;
    let attempts = 0;
    while (checked < 400 && attempts < 4000) {
      attempts++;
      const closed = rnd() < 0.5;
      const src = rnd() < 0.5 ? randomStar(rnd, closed) : randomScatter(rnd, closed);
      const distance = (rnd() - 0.5) * 10;
      if (!src) continue;
      checked++;
      const outward = closed && closedArea(src) * distance < 0;
      for (const join of ["round", "miter"] as const) {
        const out = offsetSegments(src, closed, distance, join).chains;
        if (outward) expect(out.length).toBeGreaterThan(0);
        for (const c of out) {
          if (join === "round") {
            // Within EPS: a corner that barely turns is bridged straight.
            expect(maxDeviation(c.segs, src, Math.abs(distance))).toBeLessThan(1e-6);
          } else {
            expect(minDistance(c.segs, src)).toBeGreaterThan(Math.abs(distance) - 1e-6);
          }
          // Strict for closed sources; open mitre legs are judged by the kernel (see wrongSide).
          expect(wrongSide(c.segs, src, closed, Math.sign(distance), Math.abs(distance))).toBe(0);
          if (closed) {
            expect(c.closed).toBe(true);
            expect(crossesItself(c.segs, true)).toBe(false);
            expect(Math.abs(closedArea(c.segs))).toBeGreaterThan(1e-6);
          }
        }
      }
    }
    expect(checked).toBe(400);
  });
});
