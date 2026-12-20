import { describe, expect, it } from "vitest";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame, type LocalFrame } from "../../src/core/crs/local-frame";
import { planImage } from "../../src/core/raster/capture-plan";
import { mercatorPixelMapping } from "../../src/core/raster/mercator-mapping";
import { resampleToLocal, type RgbaImage } from "../../src/core/raster/resample";
import { worldFileExtension, worldFileText } from "../../src/core/raster/world-file";
import type {
  ImageExportOptions,
  ImageFormat,
  LocalMultiPolygon,
  SiteBoundary,
  Units,
  Vec2,
} from "../../src/core/types";

function makeFrame(rotationDeg: number, units: Units = "m"): LocalFrame {
  const crs = EPSG_CATALOG.find((d) => d.code === 3414);
  if (!crs) throw new Error("missing 3414");
  return createLocalFrame(crs, units, {
    kind: "point",
    easting: 28001.642,
    northing: 38744.572,
    rotationDeg,
    crsKey: null,
  });
}

function options(mpp: number, format: ImageFormat = "png"): ImageExportOptions {
  return { include: true, format, quality: 0.9, lossless: false, metersPerPixel: mpp };
}

function rectBoundary(w: number, h: number): SiteBoundary {
  const ring: Vec2[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
    [0, 0],
  ];
  return { kind: "shape", area: [[ring]], drawingScale: 1000, frameRotationDeg: null };
}

function plan(frame: LocalFrame, w: number, h: number, mpp: number, format?: ImageFormat) {
  return planImage({
    frame,
    boundary: rectBoundary(w, h),
    dataExtentLocal: [0, 0, 1, 1],
    options: options(mpp, format),
  });
}

describe("planImage", () => {
  it("plans 100 m x 50 m at 0.25 m/px as 400 x 200 px", () => {
    const p = plan(makeFrame(0), 100, 50, 0.25);
    expect([p.widthPx, p.heightPx, p.pixelSize]).toEqual([400, 200, 0.25]);
    expect(p.localOrigin).toEqual([0, 0]);
    expect(p.oversize).toBe(false);
    expect(p.estimatedBytes).toBe(400 * 200 * 3);
  });

  it("uses the per-format byte factors", () => {
    expect(plan(makeFrame(0), 10, 10, 1, "jpeg").estimatedBytes).toBeCloseTo(30);
    expect(plan(makeFrame(0), 10, 10, 1, "webp").estimatedBytes).toBeCloseTo(25);
  });

  it("flags 5 km at 0.25 m/px as oversize", () => {
    const p = plan(makeFrame(0), 5000, 5000, 0.25);
    expect(p.widthPx).toBe(20000);
    expect(p.oversize).toBe(true);
  });

  it("expresses pixel size in CAD units", () => {
    const p = plan(makeFrame(0, "mm"), 100000, 50000, 0.25);
    expect(p.pixelSize).toBeCloseTo(250);
    expect(p.widthPx).toBe(Math.ceil(100000 / 250));
  });

  it("uses the data extent when the boundary is none", () => {
    const p = planImage({
      frame: makeFrame(0),
      boundary: { kind: "none", area: null, drawingScale: 1000, frameRotationDeg: null },
      dataExtentLocal: [10, 20, 30, 60],
      options: options(1),
    });
    expect([p.localOrigin, p.widthPx, p.heightPx]).toEqual([[10, 20], 20, 40]);
  });

  it("rejects a non-positive pixel size", () => {
    expect(() => plan(makeFrame(0), 10, 10, 0)).toThrow(/positive/);
  });

  it("pads mercatorBounds so every output pixel lies inside, with a rotated base point", () => {
    const frame = makeFrame(30);
    const p = plan(frame, 800, 500, 5);
    const [w, s, e, n] = p.mercatorBounds;
    for (let i = 0; i <= 20; i++) {
      for (let j = 0; j <= 20; j++) {
        const [lng, lat] = frame.toLngLat([
          p.localOrigin[0] + (p.widthPx * p.pixelSize * i) / 20,
          p.localOrigin[1] + (p.heightPx * p.pixelSize * j) / 20,
        ]);
        expect(lng).toBeGreaterThanOrEqual(w);
        expect(lng).toBeLessThanOrEqual(e);
        expect(lat).toBeGreaterThanOrEqual(s);
        expect(lat).toBeLessThanOrEqual(n);
      }
    }
  });
});

describe("world file", () => {
  it("maps formats to extensions", () => {
    expect(worldFileExtension("png")).toBe(".pgw");
    expect(worldFileExtension("jpeg")).toBe(".jgw");
    expect(worldFileExtension("webp")).toBe(".wpw");
  });

  it("writes six fixed-precision lines for origin (0,0), 400 x 200, 0.25", () => {
    const text = worldFileText(plan(makeFrame(0), 100, 50, 0.25));
    expect(text).toBe(
      "0.2500000000\n0.0000000000\n0.0000000000\n-0.2500000000\n0.1250000000\n49.8750000000\n",
    );
  });
});

describe("mercatorPixelMapping", () => {
  it("round-trips and puts the bounds on the image corners", () => {
    const m = mercatorPixelMapping([103.8, 1.3, 103.9, 1.4], 1000, 900);
    const [lng, lat] = m.sourceToLngLat(0, 0);
    expect(lng).toBeCloseTo(103.8, 9);
    expect(lat).toBeCloseTo(1.4, 9);
    const [px, py] = m.lngLatToSource(m.sourceToLngLat(321.5, 77.25));
    expect(px).toBeCloseTo(321.5, 6);
    expect(py).toBeCloseTo(77.25, 6);
  });
});

/**
 * A source whose channels encode the source pixel so the sampled position can be read back:
 * R = column block, G = 4 x column offset in its block of 64, B = 4 x row offset, A = 16 + row
 * block. Within one block every channel is linear, so bilinear sampling keeps it exact.
 */
function encodedSource(size: number): RgbaImage {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = (y * size + x) * 4;
      data.set([Math.floor(x / 64), (x % 64) * 4, (y % 64) * 4, 16 + Math.floor(y / 64)], at);
    }
  }
  return { width: size, height: size, data };
}

describe("resampleToLocal", () => {
  for (const rotation of [0, 30]) {
    it(`lands within 0.5 px of the world-file position, 5 km at 10 m/px (rot ${String(rotation)})`, () => {
      const frame = makeFrame(rotation);
      const p = plan(frame, 5000, 5000, 10);
      expect([p.widthPx, p.heightPx]).toEqual([500, 500]);
      const size = 1024;
      const map = mercatorPixelMapping(p.mercatorBounds, size, size);
      const out = resampleToLocal({
        source: encodedSource(size),
        ...map,
        plan: p,
        frame,
        mask: null,
      });
      const [, , , , wxRaw, wyRaw] = worldFileText(p).split("\n").map(Number);
      const [wx = 0, wy = 0] = [wxRaw, wyRaw];
      let checked = 0;
      let worst = 0;
      for (let k = 0; k < 600 && checked < 60; k++) {
        const i = 7 + ((k * 37) % 486);
        const j = 11 + ((k * 53) % 478);
        const [r = 0, g = 0, b = 0, a = 0] = out.data.subarray(
          (j * out.width + i) * 4,
          (j * out.width + i) * 4 + 4,
        );
        // Skip samples whose 2x2 source neighbourhood may straddle a 64 px block boundary.
        const predicted: Vec2 = [wx + i * p.pixelSize, wy - j * p.pixelSize];
        const [ex, ey] = map.lngLatToSource(frame.toLngLat(predicted));
        if (ex % 64 < 2 || ex % 64 > 62 || ey % 64 < 2 || ey % 64 > 62) continue;
        const sx = r * 64 + g / 4 + 0.5;
        const sy = (a - 16) * 64 + b / 4 + 0.5;
        const back = frame.toLocal(map.sourceToLngLat(sx, sy));
        const err = Math.hypot(back[0] - predicted[0], back[1] - predicted[1]) / p.pixelSize;
        worst = Math.max(worst, err);
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(50);
      expect(worst).toBeLessThan(0.5);
    });
  }

  it("makes pixels outside the mask transparent and keeps those inside", () => {
    const frame = makeFrame(0);
    const triangle: LocalMultiPolygon = [
      [
        [
          [0, 0],
          [200, 0],
          [0, 200],
          [0, 0],
        ],
      ],
    ];
    const p = planImage({
      frame,
      boundary: { kind: "shape", area: triangle, drawingScale: 1000, frameRotationDeg: null },
      dataExtentLocal: [0, 0, 1, 1],
      options: options(10),
    });
    const map = mercatorPixelMapping(p.mercatorBounds, 64, 64);
    const source: RgbaImage = {
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(64 * 64 * 4).fill(200),
    };
    const out = resampleToLocal({ source, ...map, plan: p, frame, mask: triangle });
    const alpha = (i: number, j: number) => out.data[(j * out.width + i) * 4 + 3];
    expect(alpha(1, p.heightPx - 2)).toBe(200); // near the origin corner, inside
    expect(alpha(p.widthPx - 2, 1)).toBe(0); // top-right corner, outside the hypotenuse
  });
});

describe("why we resample", () => {
  it("a single affine fit over 5 km drifts past 0.5 px at 0.1 m/px", () => {
    const frame = makeFrame(0);
    const half = 2500;
    const merc = (local: Vec2): Vec2 => {
      const [lng, lat] = frame.toLngLat(local);
      const phi = (lat * Math.PI) / 180;
      return [(6378137 * lng * Math.PI) / 180, 6378137 * Math.log(Math.tan(Math.PI / 4 + phi / 2))];
    };
    // Affine through three corners of the 5 km square (exact there), scored at the opposite corner.
    const o = merc([-half, -half]);
    const ex = merc([half, -half]);
    const ey = merc([-half, half]);
    const far = merc([half, half]);
    const predicted: Vec2 = [ex[0] + ey[0] - o[0], ex[1] + ey[1] - o[1]];
    const errMetres = Math.hypot(far[0] - predicted[0], far[1] - predicted[1]);
    // Roughly 0.09 m (0.9 px at 0.1 m/px): Mercator scale varies with latitude across the site.
    expect(errMetres / 0.1).toBeGreaterThan(0.5);
  });
});
