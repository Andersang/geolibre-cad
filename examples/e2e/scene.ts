/**
 * Inputs of the end-to-end harness shared by the page and the Playwright test: where the map
 * starts, the raster image's box and marker, and the preselected site polygon.
 * @packageDocumentation
 */

/** A `[west, south, east, north]` box in degrees. */
export type LngLatBox = readonly [number, number, number, number];

/** The camera the harness map starts with; bearing and pitch are non-zero on purpose. */
export const INITIAL_CAMERA = {
  center: [103.852, 1.293] as [number, number],
  zoom: 15.5,
  bearing: 20,
  pitch: 30,
};

/** The box the generated raster image covers. */
export const RASTER_BOX: LngLatBox = [103.848, 1.288, 103.855, 1.299];

/** Size of the generated raster image in pixels (about 0.5 m per pixel). */
export const RASTER_SIZE = { width: 1558, height: 2448 };

/** Where the red marker square sits, as `[lon, lat]`. */
export const MARKER_LNG_LAT: readonly [number, number] = [103.8512, 1.2951];

/** Side of the red marker square in raster pixels. */
export const MARKER_SIDE_PX = 24;

/** The polygon the harness host reports as selected: a lon/lat rectangle around the site. */
export const SELECTED_RING: readonly (readonly [number, number])[] = [
  [103.8495, 1.2895],
  [103.8535, 1.2895],
  [103.8535, 1.2975],
  [103.8495, 1.2975],
  [103.8495, 1.2895],
];

/**
 * The Web Mercator y of a latitude, in units of the world height (0 at the north edge).
 * @param lat - Latitude in degrees.
 * @returns The normalised Mercator y.
 */
function mercatorY(lat: number): number {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}

/**
 * The pixel of the generated raster image at a lon/lat, as MapLibre's image source draws it
 * (linear in Web Mercator between the corners).
 * @param lngLat - The position as `[lon, lat]`.
 * @returns The `[x, y]` pixel position, y down.
 */
export function rasterPixelOf(lngLat: readonly [number, number]): [number, number] {
  const [west, south, east, north] = RASTER_BOX;
  const x = ((lngLat[0] - west) / (east - west)) * RASTER_SIZE.width;
  const y =
    ((mercatorY(lngLat[1]) - mercatorY(north)) / (mercatorY(south) - mercatorY(north))) *
    RASTER_SIZE.height;
  return [x, y];
}

/** Session storage key of the project state the harness applies before activating the plugin. */
export const PROJECT_STATE_KEY = "gce-e2e.projectState";

/**
 * The camera the drawing test draws at: about 0.15 m per pixel, rotated so that grid north is not
 * screen up, and flat so that pixel distances are the same everywhere.
 */
export const DRAW_CAMERA = {
  center: [103.852, 1.293] as [number, number],
  zoom: 20,
  bearing: 20,
  pitch: 0,
};
