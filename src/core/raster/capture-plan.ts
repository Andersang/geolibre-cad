import type { LocalFrame } from "../crs/local-frame";
import type { ImageExportOptions, ImageFormat, SiteBoundary, Vec2 } from "../types";

/** Longest side, in pixels, beyond which an image is flagged oversize. */
const OVERSIZE_PIXELS = 10000;

/** Padding applied to the Mercator bounds, as a fraction of each side. */
const BOUNDS_PADDING = 0.02;

/** Estimated encoded bytes per pixel for each format. */
const BYTES_PER_PIXEL: Readonly<Record<ImageFormat, number>> = { png: 3, jpeg: 0.3, webp: 0.25 };

/** Thrown when the area an image would cover has no width or height. */
export class EmptyImageExtentError extends Error {
  /** Creates the error with the message `image extent is empty`. */
  constructor() {
    super("image extent is empty");
    this.name = "EmptyImageExtentError";
  }
}

/** The planned output image in the local CAD grid. */
export interface ImagePlan {
  /** Local coordinates of the image's bottom-left corner. */
  localOrigin: Vec2;
  /** Output width in pixels. */
  widthPx: number;
  /** Output height in pixels. */
  heightPx: number;
  /** Pixel size in CAD (local) units. */
  pixelSize: number;
  /** Estimated encoded file size in bytes. */
  estimatedBytes: number;
  /** True when the longest side exceeds 10000 pixels. */
  oversize: boolean;
  /** `[west, south, east, north]` lng/lat box the capture must cover, padded 2%. */
  mercatorBounds: [number, number, number, number];
}

/** Bounding box `[minX, minY, maxX, maxY]` of every ring vertex, or `null` when there are none. */
function areaExtent(area: SiteBoundary["area"]): [number, number, number, number] | null {
  let box: [number, number, number, number] | null = null;
  for (const polygon of area ?? []) {
    for (const ring of polygon) {
      for (const [x, y] of ring) {
        box ??= [x, y, x, y];
        box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
      }
    }
  }
  return box;
}

/**
 * Plans the output image: the local rectangle it covers, its pixel grid, size estimate and the
 * lng/lat box a Web Mercator capture must cover to fill every output pixel.
 *
 * @param input - The frame, site boundary, data extent `[minX, minY, maxX, maxY]` in local units,
 *   and the image options.
 * @returns The image plan.
 * @throws Error when the pixel size is not positive; EmptyImageExtentError when the output
 *   rectangle is empty.
 */
export function planImage(input: {
  frame: LocalFrame;
  boundary: SiteBoundary;
  dataExtentLocal: [number, number, number, number];
  options: ImageExportOptions;
}): ImagePlan {
  const { frame, boundary, dataExtentLocal, options } = input;
  const pixelSize = options.metersPerPixel * frame.unitsPerMeter;
  if (!(pixelSize > 0)) throw new Error("metersPerPixel must be positive");
  const [minX, minY, maxX, maxY] =
    boundary.kind === "none" ? dataExtentLocal : (areaExtent(boundary.area) ?? dataExtentLocal);
  const widthPx = Math.ceil((maxX - minX) / pixelSize);
  const heightPx = Math.ceil((maxY - minY) / pixelSize);
  if (!(widthPx >= 1) || !(heightPx >= 1)) throw new EmptyImageExtentError();

  const right = minX + widthPx * pixelSize;
  const top = minY + heightPx * pixelSize;
  const midX = (minX + right) / 2;
  const midY = (minY + top) / 2;
  const samples: Vec2[] = [
    [minX, minY],
    [midX, minY],
    [right, minY],
    [right, midY],
    [right, top],
    [midX, top],
    [minX, top],
    [minX, midY],
  ];
  const lngLats = samples.map((p) => frame.toLngLat(p));
  const lngs = lngLats.map((p) => p[0]);
  const lats = lngLats.map((p) => p[1]);
  const west = Math.min(...lngs);
  const east = Math.max(...lngs);
  const south = Math.min(...lats);
  const north = Math.max(...lats);
  const padX = (east - west) * BOUNDS_PADDING;
  const padY = (north - south) * BOUNDS_PADDING;

  return {
    localOrigin: [minX, minY],
    widthPx,
    heightPx,
    pixelSize,
    estimatedBytes: widthPx * heightPx * BYTES_PER_PIXEL[options.format],
    oversize: Math.max(widthPx, heightPx) > OVERSIZE_PIXELS,
    mercatorBounds: [west - padX, south - padY, east + padX, north + padY],
  };
}
