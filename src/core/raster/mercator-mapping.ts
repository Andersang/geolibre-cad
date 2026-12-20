import type { Vec2 } from "../types";

/** Spherical Mercator (EPSG:3857) sphere radius in metres. */
const EARTH_RADIUS = 6378137;

/** Converts a longitude and latitude in degrees to spherical Mercator metres. */
function toMercator([lng, lat]: Vec2): Vec2 {
  const phi = (lat * Math.PI) / 180;
  return [
    (EARTH_RADIUS * lng * Math.PI) / 180,
    EARTH_RADIUS * Math.log(Math.tan(Math.PI / 4 + phi / 2)),
  ];
}

/** Converts spherical Mercator metres to a longitude and latitude in degrees. */
function fromMercator([x, y]: Vec2): Vec2 {
  const lng = (x / EARTH_RADIUS) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / EARTH_RADIUS)) - Math.PI / 2) * (180 / Math.PI);
  return [lng, lat];
}

/** Two-way mapping between a Web Mercator image and longitude/latitude. */
export interface MercatorPixelMapping {
  /** Converts continuous source pixel coordinates (top-left origin, y down) to `[lng, lat]`. */
  sourceToLngLat(px: number, py: number): Vec2;
  /** Converts `[lng, lat]` to continuous source pixel coordinates (top-left origin, y down). */
  lngLatToSource(lngLat: Vec2): Vec2;
}

/**
 * Builds the pixel mapping of an image that covers a lng/lat box in spherical Mercator, so pixels
 * are linear in Mercator metres. Pixel coordinates are continuous: the image spans `[0, width]`
 * and pixel `i` has its centre at `i + 0.5`.
 *
 * @param bounds - The covered box `[west, south, east, north]` in degrees.
 * @param width - Image width in pixels.
 * @param height - Image height in pixels.
 * @returns The two mapping functions.
 */
export function mercatorPixelMapping(
  bounds: readonly [number, number, number, number],
  width: number,
  height: number,
): MercatorPixelMapping {
  const [x0, yBottom] = toMercator([bounds[0], bounds[1]]);
  const [x1, yTop] = toMercator([bounds[2], bounds[3]]);
  const sx = (x1 - x0) / width;
  const sy = (yTop - yBottom) / height;
  return {
    sourceToLngLat: (px, py) => fromMercator([x0 + px * sx, yTop - py * sy]),
    lngLatToSource: (lngLat) => {
      const [mx, my] = toMercator(lngLat);
      return [(mx - x0) / sx, (yTop - my) / sy];
    },
  };
}
