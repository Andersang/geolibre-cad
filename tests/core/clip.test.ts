import { describe, expect, it } from "vitest";
import { clipGeometry, InvalidGeometryError, type LocalGeometry } from "../../src/core/clip/clip";
import type { LocalMultiPolygon, Vec3 } from "../../src/core/types";

const SQUARE: LocalMultiPolygon = [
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

const SQUARE_WITH_HOLE: LocalMultiPolygon = [
  [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    [
      [4, 4],
      [4, 6],
      [6, 6],
      [6, 4],
      [4, 4],
    ],
  ],
];

function line(...pts: Vec3[]): LocalGeometry {
  return { type: "line", parts: [pts] };
}

function ringArea(ring: readonly Vec3[]): number {
  let s = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (a && b) s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

describe("clipGeometry", () => {
  it("returns the input unchanged when there is no area", () => {
    const g = line([0, 0, 0], [5, 5, 0]);
    expect(clipGeometry(g, null, "exact")).toBe(g);
  });

  it("clips a line crossing a square twice into one part ending on the boundary", () => {
    const out = clipGeometry(line([-5, 5, 0], [15, 5, 0]), SQUARE, "exact");
    expect(out).toEqual({
      type: "line",
      parts: [
        [
          [0, 5, 0],
          [10, 5, 0],
        ],
      ],
    });
  });

  it("splits a line over a square with a hole into two parts", () => {
    const out = clipGeometry(line([-5, 5, 0], [15, 5, 0]), SQUARE_WITH_HOLE, "exact");
    expect(out).toEqual({
      type: "line",
      parts: [
        [
          [0, 5, 0],
          [4, 5, 0],
        ],
        [
          [6, 5, 0],
          [10, 5, 0],
        ],
      ],
    });
  });

  it("interpolates Z at the split points", () => {
    const out = clipGeometry(line([-10, 5, 0], [10, 5, 20]), SQUARE, "exact");
    expect(out).toEqual({
      type: "line",
      parts: [
        [
          [0, 5, 10],
          [10, 5, 20],
        ],
      ],
    });
  });

  it("keeps a multi-vertex line inside as a single part", () => {
    const g = line([1, 1, 0], [5, 2, 0], [8, 8, 0]);
    expect(clipGeometry(g, SQUARE, "exact")).toEqual(g);
  });

  it("drops a line entirely outside", () => {
    expect(clipGeometry(line([20, 0, 0], [30, 5, 0]), SQUARE, "exact")).toBeNull();
  });

  it("preserves the hole of a polygon that is half outside", () => {
    const g: LocalGeometry = {
      type: "polygon",
      polygons: [
        [
          [
            [-10, 0, 0],
            [10, 0, 0],
            [10, 10, 0],
            [-10, 10, 0],
            [-10, 0, 0],
          ],
          [
            [4, 4, 0],
            [4, 6, 0],
            [6, 6, 0],
            [6, 4, 0],
            [4, 4, 0],
          ],
        ],
      ],
    };
    const out = clipGeometry(g, SQUARE, "exact");
    expect(out?.type).toBe("polygon");
    if (out?.type !== "polygon") return;
    expect(out.polygons).toHaveLength(1);
    const rings = out.polygons[0] ?? [];
    expect(rings).toHaveLength(2);
    expect(Math.abs(ringArea(rings[0] ?? []))).toBeCloseTo(100, 6);
    expect(Math.abs(ringArea(rings[1] ?? []))).toBeCloseTo(4, 6);
  });

  it("drops a polygon entirely outside", () => {
    const g: LocalGeometry = {
      type: "polygon",
      polygons: [
        [
          [
            [20, 20, 0],
            [30, 20, 0],
            [30, 30, 0],
            [20, 20, 0],
          ],
        ],
      ],
    };
    expect(clipGeometry(g, SQUARE, "exact")).toBeNull();
  });

  it("drops a point outside and keeps only inside coords of a multipoint", () => {
    expect(clipGeometry({ type: "point", coords: [[20, 20, 0]] }, SQUARE, "exact")).toBeNull();
    const out = clipGeometry(
      {
        type: "point",
        coords: [
          [5, 5, 1],
          [20, 20, 2],
          [10, 5, 3],
        ],
      },
      SQUARE,
      "exact",
    );
    expect(out).toEqual({
      type: "point",
      coords: [
        [5, 5, 1],
        [10, 5, 3],
      ],
    });
  });

  it("does not count a point in a hole as inside", () => {
    expect(
      clipGeometry({ type: "point", coords: [[5, 5, 0]] }, SQUARE_WITH_HOLE, "exact"),
    ).toBeNull();
  });

  it("keeps an 80%-outside line whole in intersecting mode", () => {
    const g = line([-40, 5, 0], [2, 5, 0]);
    expect(clipGeometry(g, SQUARE, "intersecting")).toBe(g);
  });

  it("keeps a line crossing without any vertex inside in intersecting mode", () => {
    const g = line([-5, 5, 0], [15, 5, 0]);
    expect(clipGeometry(g, SQUARE, "intersecting")).toBe(g);
  });

  it("drops disjoint geometry in intersecting mode", () => {
    expect(clipGeometry(line([20, 0, 0], [30, 5, 0]), SQUARE, "intersecting")).toBeNull();
  });

  it("keeps a polygon that encloses the area in intersecting mode", () => {
    const g: LocalGeometry = {
      type: "polygon",
      polygons: [
        [
          [
            [-50, -50, 0],
            [50, -50, 0],
            [50, 50, 0],
            [-50, 50, 0],
            [-50, -50, 0],
          ],
        ],
      ],
    };
    expect(clipGeometry(g, SQUARE, "intersecting")).toBe(g);
  });

  it("throws InvalidGeometryError for a polygon with a NaN vertex in both modes", () => {
    const g: LocalGeometry = {
      type: "polygon",
      polygons: [
        [
          [
            [0, 0, 0],
            [10, 0, 0],
            [Number.NaN, 10, 0],
            [0, 0, 0],
          ],
        ],
      ],
    };
    expect(() => clipGeometry(g, SQUARE, "exact")).toThrow(InvalidGeometryError);
    expect(() => clipGeometry(g, SQUARE, "intersecting")).toThrow(InvalidGeometryError);
  });

  it("never throws a non-InvalidGeometryError for a degenerate polygon", () => {
    const g: LocalGeometry = {
      type: "polygon",
      polygons: [
        [
          [
            [1, 1, 0],
            [5, 5, 0],
            [9, 9, 0],
            [1, 1, 0],
          ],
        ],
      ],
    };
    for (const mode of ["exact", "intersecting"] as const) {
      try {
        clipGeometry(g, SQUARE, mode);
      } catch (error) {
        expect(error).toBeInstanceOf(InvalidGeometryError);
      }
    }
  });

  it("clips a line across a multipolygon area into two parts", () => {
    const area: LocalMultiPolygon = [
      [
        [
          [0, 0],
          [4, 0],
          [4, 10],
          [0, 10],
          [0, 0],
        ],
      ],
      [
        [
          [6, 0],
          [10, 0],
          [10, 10],
          [6, 10],
          [6, 0],
        ],
      ],
    ];
    const out = clipGeometry(line([-5, 5, 0], [15, 5, 0]), area, "exact");
    expect(out?.type === "line" && out.parts).toEqual([
      [
        [0, 5, 0],
        [4, 5, 0],
      ],
      [
        [6, 5, 0],
        [10, 5, 0],
      ],
    ]);
  });

  it("drops a polygon lying inside a hole of the area", () => {
    const g: LocalGeometry = {
      type: "polygon",
      polygons: [
        [
          [
            [4.5, 4.5, 0],
            [5.5, 4.5, 0],
            [5.5, 5.5, 0],
            [4.5, 5.5, 0],
            [4.5, 4.5, 0],
          ],
        ],
      ],
    };
    expect(clipGeometry(g, SQUARE_WITH_HOLE, "exact")).toBeNull();
  });
});
