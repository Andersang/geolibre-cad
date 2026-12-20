import { describe, expect, it } from "vitest";
import { paperFrameRing } from "../../src/core/boundary/paper";
import { resolveSiteBoundary } from "../../src/core/boundary/site-boundary";
import { createLocalFrame, type LocalFrame } from "../../src/core/crs/local-frame";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { bufferPolygon } from "../../src/core/geom/buffer";
import type { BasePoint, BoundaryChoice, Units, Vec2 } from "../../src/core/types";

type PaperChoice = Extract<BoundaryChoice, { kind: "paper" }>;

const CENTER: Vec2 = [103.8333333333, 1.3666666667];

function makeFrame(units: Units = "m", basePoint: BasePoint = { kind: "none" }): LocalFrame {
  const def = EPSG_CATALOG.find((d) => d.code === 3414);
  if (!def) throw new Error("missing 3414");
  return createLocalFrame(def, units, basePoint);
}

function basePoint(rotationDeg: number): BasePoint {
  return { kind: "point", easting: 28100, northing: 38700, rotationDeg, crsKey: "EPSG:3414" };
}

function paper(overrides: Partial<PaperChoice> = {}): PaperChoice {
  return {
    kind: "paper",
    paper: "A1",
    customMm: null,
    orientation: "landscape",
    scale: 500,
    rotationDeg: 0,
    centerLngLat: null,
    ...overrides,
  };
}

function sides(ring: readonly Vec2[]): number[] {
  return [0, 1, 2, 3].map((i) => {
    const a = ring[i];
    const b = ring[i + 1];
    if (!a || !b) throw new Error("short ring");
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
}

function ringArea(ring: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (a && b) s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

function lngLatSquare(c: Vec2, d: number): GeoJSON.Feature {
  const [x, y] = c;
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [x - d, y - d],
          [x + d, y - d],
          [x + d, y + d],
          [x - d, y + d],
          [x - d, y - d],
        ],
      ],
    },
  };
}

function resolve(
  choice: BoundaryChoice,
  extra: Partial<Parameters<typeof resolveSiteBoundary>[0]> = {},
) {
  return resolveSiteBoundary({
    choice,
    offsetM: 0,
    drawingScale: 1000,
    frame: makeFrame(),
    viewBounds: null,
    selected: [],
    sketches: [],
    fallbackCenter: CENTER,
    ...extra,
  });
}

describe("paperFrameRing", () => {
  it("A1 landscape at 1:500 is 420.5 m by 297 m", () => {
    const ring = paperFrameRing(paper(), makeFrame(), CENTER);
    expect(ring).toHaveLength(5);
    const [w, h] = sides(ring);
    expect(w).toBeCloseTo(420.5, 6);
    expect(h).toBeCloseTo(297, 6);
  });

  it("keeps side lengths and centre under 30 degree rotation", () => {
    const frame = makeFrame();
    const flat = paperFrameRing(paper(), frame, CENTER);
    const rot = paperFrameRing(paper({ rotationDeg: 30 }), frame, CENTER);
    const [w, h] = sides(rot);
    expect(w).toBeCloseTo(420.5, 6);
    expect(h).toBeCloseTo(297, 6);
    const centre = (r: readonly Vec2[]) => [0, 1, 2, 3].map((i) => (r[i] ?? [0, 0])[0]);
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / 4;
    expect(mean(centre(rot))).toBeCloseTo(mean(centre(flat)), 6);
  });

  it("uses centerLngLat when given", () => {
    const frame = makeFrame();
    const other: Vec2 = [103.84, 1.38];
    const ring = paperFrameRing(paper({ centerLngLat: other }), frame, CENTER);
    const cx = [0, 1, 2, 3].reduce((a, i) => a + (ring[i] ?? [0, 0])[0], 0) / 4;
    expect(cx).toBeCloseTo(frame.toLocal(other)[0], 6);
  });

  it("keeps the sheet's ground footprint when the base point rotation or units change", () => {
    const choice = paper({ rotationDeg: 25 });
    const reference = makeFrame();
    const expected = paperFrameRing(choice, reference, CENTER).map((p) => reference.toLngLat(p));
    for (const frame of [makeFrame("m", basePoint(40)), makeFrame("mm", basePoint(-25))]) {
      const lngLat = paperFrameRing(choice, frame, CENTER).map((p) => frame.toLngLat(p));
      lngLat.forEach((p, i) => {
        expect(p[0]).toBeCloseTo(expected[i]?.[0] ?? NaN, 9);
        expect(p[1]).toBeCloseTo(expected[i]?.[1] ?? NaN, 9);
      });
    }
  });

  it("is axis-aligned in local coordinates when the base rotation is minus the frame's", () => {
    const ring = paperFrameRing(paper({ rotationDeg: 25 }), makeFrame("m", basePoint(-25)), CENTER);
    for (let i = 0; i < 4; i++) {
      const a = ring[i] ?? [0, 0];
      const b = ring[i + 1] ?? [0, 0];
      expect(Math.min(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))).toBeLessThan(1e-6);
    }
    const [w, h] = sides(ring);
    expect(w).toBeCloseTo(420.5, 6);
    expect(h).toBeCloseTo(297, 6);
  });

  it("portrait swaps the sides", () => {
    const [w, h] = sides(paperFrameRing(paper({ orientation: "portrait" }), makeFrame(), CENTER));
    expect(w).toBeCloseTo(297, 6);
    expect(h).toBeCloseTo(420.5, 6);
  });
});

/** A closed regular polygon of `n` vertices on a circle of radius `r` about the origin. */
function regularRing(n: number, r: number): Vec2[] {
  const ring: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    ring.push([r * Math.cos(t), r * Math.sin(t)]);
  }
  ring.push(ring[0] ?? [0, 0]);
  return ring;
}

/** Distance from a point to a closed ring of line segments. */
function distToRing(p: Vec2, ring: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i] ?? [0, 0];
    const b = ring[i + 1] ?? [0, 0];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = Math.max(
      0,
      Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)),
    );
    best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  }
  return best;
}

describe("bufferPolygon", () => {
  const square: Vec2[][][] = [
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
  ];

  it("buffers a 10 m square by 1 m to about 10^2 + 4*10*1 + pi", () => {
    const out = bufferPolygon(square, 1);
    const ring = out[0]?.[0];
    if (!ring) throw new Error("no ring");
    const expected = 100 + 40 + Math.PI;
    expect(Math.abs(ringArea(ring) - expected) / expected).toBeLessThan(0.005);
  });

  it("offsets a concave L shape with every vertex 1 m (±1 mm) from the ring", () => {
    const l: Vec2[] = [
      [0, 0],
      [20, 0],
      [20, 5],
      [5, 5],
      [5, 20],
      [0, 20],
      [0, 0],
    ];
    const out = bufferPolygon([[l]], 1);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(1);
    for (const p of out[0]?.[0] ?? []) {
      expect(Math.abs(distToRing(p, l) - 1)).toBeLessThanOrEqual(0.001);
    }
  });

  it("keeps far-apart polygons apart and merges ones closer than twice the offset", () => {
    const square = (x: number): Vec2[] => [
      [x, 0],
      [x + 10, 0],
      [x + 10, 10],
      [x, 10],
      [x, 0],
    ];
    expect(bufferPolygon([[square(0)], [square(50)]], 1)).toHaveLength(2);
    expect(bufferPolygon([[square(0)], [square(11)]], 1)).toHaveLength(1);
  });

  it("returns the input unchanged for distance 0", () => {
    expect(bufferPolygon(square, 0)).toBe(square);
  });

  it("buffers a 100-vertex polygon without spreading arguments", () => {
    const ring: Vec2[] = [];
    for (let i = 0; i < 100; i++) {
      const t = (2 * Math.PI * i) / 100;
      ring.push([100 * Math.cos(t), 100 * Math.sin(t)]);
    }
    ring.push(ring[0] ?? [0, 0]);
    const out = bufferPolygon([[ring]], 2);
    expect(out.length).toBeGreaterThan(0);
  });

  it("offsets a 64-vertex circle r 50 by 5 with every vertex 5 m (±1 mm) from the ring", () => {
    const ring = regularRing(64, 50);
    const out = bufferPolygon([[ring]], 5);
    expect(out).toHaveLength(1);
    const result = out[0]?.[0] ?? [];
    expect(result.length).toBeGreaterThan(64);
    for (const p of result) expect(Math.abs(distToRing(p, ring) - 5)).toBeLessThanOrEqual(0.001);
  });

  it("offsets a 10 000-vertex ring in under 3 s", () => {
    const ring = regularRing(10_000, 500);
    const t0 = performance.now();
    const out = bufferPolygon([[ring]], 5);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(out).toHaveLength(1);
  });

  it("gives a user-facing message, not a RangeError, for a huge polygon", () => {
    const count = 80_000;
    const ring: Vec2[] = [];
    for (let i = 0; i < count; i++) {
      const t = (2 * Math.PI * i) / count;
      ring.push([1000 * Math.cos(t), 1000 * Math.sin(t)]);
    }
    ring.push(ring[0] ?? [0, 0]);
    expect(() => bufferPolygon([[ring]], 5)).toThrow(
      "The boundary is too complex to offset (80001 vertices). Simplify it or set the offset to 0.",
    );
  });
});

describe("resolveSiteBoundary", () => {
  it("extent gives no area", () => {
    const b = resolve({ kind: "extent" });
    expect(b).toEqual({ kind: "none", area: null, drawingScale: 1000, frameRotationDeg: null });
  });

  it("view gives a 4-vertex polygon", () => {
    const b = resolve({ kind: "view" }, { viewBounds: [103.8, 1.3, 103.9, 1.4] });
    expect(b.kind).toBe("shape");
    expect(b.area?.[0]?.[0]).toHaveLength(5);
  });

  it("view without bounds throws", () => {
    expect(() => resolve({ kind: "view" })).toThrow("Map view is not available");
  });

  it("selected with only points throws", () => {
    const pt: GeoJSON.Feature = {
      type: "Feature",
      properties: {},
      geometry: { type: "Point", coordinates: [103.83, 1.36] },
    };
    expect(() => resolve({ kind: "selected" }, { selected: [pt] })).toThrow("No polygon selected");
  });

  it("sketch without polygons throws", () => {
    expect(() => resolve({ kind: "sketch" })).toThrow("No sketch polygon");
  });

  it("unions two overlapping sketch polygons into one", () => {
    const b = resolve(
      { kind: "sketch" },
      {
        sketches: [
          lngLatSquare(CENTER, 0.001),
          lngLatSquare([CENTER[0] + 0.001, CENTER[1]], 0.001),
        ],
      },
    );
    expect(b.area).toHaveLength(1);
    expect(b.frameRotationDeg).toBeNull();
    expect(b.drawingScale).toBe(1000);
  });

  it("paper reports scale and rotation", () => {
    const b = resolve(paper({ scale: 250, rotationDeg: 15 }));
    expect(b.kind).toBe("paper");
    expect(b.drawingScale).toBe(250);
    expect(b.frameRotationDeg).toBe(15);
  });

  it("applies a metric offset in local units", () => {
    const base = resolve(paper());
    const grown = resolve(paper(), { offsetM: 10 });
    const area = (b: typeof base) => ringArea(b.area?.[0]?.[0] ?? []);
    expect(area(grown)).toBeGreaterThan(area(base) + 2 * (420.5 + 297) * 10 * 0.99);
  });

  it("rejects negative offsets", () => {
    expect(() => resolve(paper(), { offsetM: -1 })).toThrow("Offset must be zero or positive");
  });
});
