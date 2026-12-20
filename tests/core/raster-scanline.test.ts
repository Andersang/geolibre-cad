import { describe, expect, it } from "vitest";
import { BoundaryIndex } from "../../src/core/clip/boundary-index";
import { clipGeometry } from "../../src/core/clip/clip";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import { pointInMultiPolygon } from "../../src/core/geom/point-in-polygon";
import type { ImagePlan } from "../../src/core/raster/capture-plan";
import { resampleToLocal, type RgbaImage } from "../../src/core/raster/resample";
import type { LocalMultiPolygon, Vec2, Vec3 } from "../../src/core/types";

const SVY21 = EPSG_CATALOG.find((c) => c.code === 3414);
if (!SVY21) throw new Error("missing EPSG:3414");
const FRAME = createLocalFrame(SVY21, "m", { kind: "none" });

function solidSource(width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = x % 256;
      data[i + 1] = y % 256;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

function makePlan(widthPx: number, heightPx: number, pixelSize: number): ImagePlan {
  return {
    localOrigin: [0, 0],
    widthPx,
    heightPx,
    pixelSize,
    estimatedBytes: 0,
    oversize: false,
    mercatorBounds: [103.8, 1.25, 103.9, 1.35],
  };
}

describe("BoundaryIndex.scanlineX and resampleToLocal", () => {
  it("matches brute-force pointInMultiPolygon pixel-for-pixel on concave polygons with holes", () => {
    const concaveWithHole: LocalMultiPolygon = [
      [
        [
          [5, 5],
          [55, 5],
          [55, 55],
          [35, 55],
          [30, 30],
          [20, 55],
          [5, 55],
          [5, 5],
        ],
        [
          [15, 15],
          [40, 15],
          [40, 25],
          [15, 25],
          [15, 15],
        ],
      ],
      [
        [
          [62, 10],
          [75, 10],
          [75, 45],
          [62, 45],
          [62, 10],
        ],
      ],
    ];
    const plan = makePlan(80, 60, 1);
    const source = solidSource(80, 60);
    const resampled = resampleToLocal({
      source,
      sourceToLngLat: (px, py) => FRAME.toLngLat([px, py]),
      lngLatToSource: (lngLat) => FRAME.toLocal(lngLat),
      plan,
      frame: FRAME,
      mask: concaveWithHole,
    });
    const top = plan.localOrigin[1] + plan.heightPx * plan.pixelSize;
    for (let j = 0; j < plan.heightPx; j++) {
      const y = top - (j + 0.5) * plan.pixelSize;
      for (let i = 0; i < plan.widthPx; i++) {
        const x = plan.localOrigin[0] + (i + 0.5) * plan.pixelSize;
        const expectedInside = pointInMultiPolygon([x, y], concaveWithHole);
        const alpha = resampled.data[(j * plan.widthPx + i) * 4 + 3] ?? 0;
        expect(
          alpha > 0,
          `pixel (${String(i)}, ${String(j)}) at (${String(x)}, ${String(y)})`,
        ).toBe(expectedInside);
      }
    }
  });

  it("resamples a 2000-vertex circular boundary mask accurately", () => {
    const n = 2000;
    const ring: Vec2[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      ring.push([50 + 40 * Math.cos(a), 50 + 40 * Math.sin(a)]);
    }
    const mask: LocalMultiPolygon = [[ring]];
    const plan = makePlan(100, 100, 1);
    const out = resampleToLocal({
      source: solidSource(100, 100),
      sourceToLngLat: (px, py) => FRAME.toLngLat([px, py]),
      lngLatToSource: (lngLat) => FRAME.toLocal(lngLat),
      plan,
      frame: FRAME,
      mask,
    });
    const index = BoundaryIndex.of(mask);
    expect(index.scanlineX(50)).toHaveLength(2);
    // Centre (50, 50) inside, corner (2, 2) outside.
    expect(out.data[(49 * 100 + 49) * 4 + 3]).toBeGreaterThan(0);
    expect(out.data[(2 * 100 + 2) * 4 + 3]).toBe(0);
  });
});

describe("clipGeometry Z lookup optimization", () => {
  const area: LocalMultiPolygon = [
    [
      [
        [0, 0],
        [50, 0],
        [50, 50],
        [0, 50],
        [0, 0],
      ],
    ],
  ];

  it("keeps z=0 cleanly on 2D polygons", () => {
    const poly: Vec3[][][] = [
      [
        [
          [-10, -10, 0],
          [60, -10, 0],
          [60, 60, 0],
          [-10, 60, 0],
          [-10, -10, 0],
        ],
      ],
    ];
    const clipped = clipGeometry({ type: "polygon", polygons: poly }, area, "exact");
    expect(clipped?.type).toBe("polygon");
    if (clipped?.type === "polygon") {
      for (const p of clipped.polygons[0]?.[0] ?? []) expect(p[2]).toBe(0);
    }
  });

  it("restores nearest vertex Z accurately on elevated polygons via RBush", () => {
    const poly: Vec3[][][] = [
      [
        [
          [0, 0, 10],
          [100, 0, 20],
          [100, 100, 30],
          [0, 100, 40],
          [0, 0, 10],
        ],
      ],
    ];
    const clipped = clipGeometry({ type: "polygon", polygons: poly }, area, "exact");
    expect(clipped?.type).toBe("polygon");
    if (clipped?.type === "polygon") {
      const ring = clipped.polygons[0]?.[0] ?? [];
      const corner00 = ring.find(([x, y]) => Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6);
      const corner50 = ring.find(([x, y]) => Math.abs(x - 50) < 1e-6 && Math.abs(y) < 1e-6);
      expect(corner00?.[2]).toBe(10);
      expect(corner50?.[2]).toBe(10);
    }
  });
});
