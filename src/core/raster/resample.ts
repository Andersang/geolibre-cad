import { BoundaryIndex } from "../clip/boundary-index";
import type { LocalFrame } from "../crs/local-frame";
import { scanlineIntervals } from "../geom/point-in-polygon";
import type { LocalMultiPolygon, Vec2 } from "../types";
import type { ImagePlan } from "./capture-plan";

/** A raster image of RGBA bytes, rows top-down. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Converts sorted scanline X crossings into pixel column spans `[iStart, iEnd]` whose pixel
 * centres fall inside `[x0, x1)`, matching the even-odd `+∞` ray rule `x < xCross`.
 */
function columnSpans(
  xs: number[],
  originX: number,
  pixelSize: number,
  widthPx: number,
): [number, number][] {
  const spans: [number, number][] = [];
  for (const [x0, x1] of scanlineIntervals(xs)) {
    let i0 = Math.max(0, Math.ceil((x0 - originX) / pixelSize - 0.5));
    let i1 = Math.min(widthPx - 1, Math.floor((x1 - originX) / pixelSize - 0.5));
    // Enforce exact half-open interval [x0, x1) at floating-point boundaries.
    while (i0 <= i1 && originX + (i0 + 0.5) * pixelSize < x0) i0 += 1;
    while (i0 <= i1 && originX + (i1 + 0.5) * pixelSize >= x1) i1 -= 1;
    if (i0 <= i1) spans.push([i0, i1]);
  }
  return spans;
}

/** Bilinearly samples `source` at continuous pixel position `(px, py)`, or `null` outside it. */
function sampleBilinear(source: RgbaImage, px: number, py: number): number[] | null {
  const { width, height, data } = source;
  if (!(px >= 0 && py >= 0 && px < width && py < height)) return null;
  const fx = px - 0.5;
  const fy = py - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const col = (x: number): number => Math.min(width - 1, Math.max(0, x));
  const row = (y: number): number => Math.min(height - 1, Math.max(0, y));
  const out = [0, 0, 0, 0];
  const corners: [number, number, number][] = [
    [x0, y0, (1 - tx) * (1 - ty)],
    [x0 + 1, y0, tx * (1 - ty)],
    [x0, y0 + 1, (1 - tx) * ty],
    [x0 + 1, y0 + 1, tx * ty],
  ];
  for (const [cx, cy, w] of corners) {
    const at = (row(cy) * width + col(cx)) * 4;
    for (let c = 0; c < 4; c++) out[c] = (out[c] ?? 0) + w * (data[at + c] ?? 0);
  }
  return out;
}

/**
 * Resamples a Web Mercator capture into the local CAD grid. For every output pixel centre the
 * local position is converted to lng/lat and then to a source pixel, which is sampled bilinearly.
 * Pixels outside the source or outside the mask become fully transparent. Output rows are
 * top-down: row 0 is the highest local Y.
 *
 * @param input - The source image with its two pixel mappings, the plan, the frame and an
 *   optional mask polygon in local coordinates.
 * @returns The output image of `plan.widthPx` by `plan.heightPx` pixels.
 */
export function resampleToLocal(input: {
  source: RgbaImage;
  sourceToLngLat(px: number, py: number): Vec2;
  lngLatToSource(lngLat: Vec2): Vec2;
  plan: ImagePlan;
  frame: LocalFrame;
  mask: LocalMultiPolygon | null;
}): RgbaImage {
  const { source, plan, frame, mask } = input;
  const { widthPx, heightPx, pixelSize, localOrigin } = plan;
  const data = new Uint8ClampedArray(widthPx * heightPx * 4);
  const top = localOrigin[1] + heightPx * pixelSize;
  const index = mask ? BoundaryIndex.of(mask) : null;
  for (let j = 0; j < heightPx; j++) {
    const y = top - (j + 0.5) * pixelSize;
    const spans = index
      ? columnSpans(index.scanlineX(y), localOrigin[0], pixelSize, widthPx)
      : [[0, widthPx - 1] as [number, number]];
    for (const [i0, i1] of spans) {
      for (let i = i0; i <= i1; i++) {
        const x = localOrigin[0] + (i + 0.5) * pixelSize;
        const [px, py] = input.lngLatToSource(frame.toLngLat([x, y]));
        const rgba = sampleBilinear(source, px, py);
        if (rgba) data.set(rgba, (j * widthPx + i) * 4);
      }
    }
  }
  return { width: widthPx, height: heightPx, data };
}
