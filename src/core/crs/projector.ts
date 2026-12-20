import proj4 from "proj4";
import type { CrsChoice, Vec2 } from "../types";
import { EPSG_CATALOG, type CrsDef } from "./epsg-catalog";

/** Longitude/latitude on WGS 84, the source of every projection. */
const WGS84_LONGLAT = "+proj=longlat +datum=WGS84 +no_defs";

/** Maximum width or height, in metres, before an export is considered too large. */
const MAX_EXTENT_M = 500_000;

/** Mean metres per degree of latitude, used for the extent estimate. */
const METRES_PER_DEGREE = 111_320;

/** What the user is told when a CRS is geographic or not in metres (ruling R24). */
export const NON_METRIC_CRS_MESSAGE =
  "This CRS uses degrees or non-metre units. Choose a projected CRS in metres.";

/** EPSG codes of geographic CRSs a saved setting or origin file may still name. */
const GEOGRAPHIC_CODES: ReadonlySet<number> = new Set([4326]);

/** proj4 projection names that mean longitude/latitude in degrees. */
const GEOGRAPHIC_PROJ_NAMES: ReadonlySet<string> = new Set([
  "longlat",
  "latlong",
  "lonlat",
  "latlon",
]);

/** proj4 unit names that mean metres. */
const METRE_UNITS: ReadonlySet<string> = new Set(["m", "metre", "meter"]);

/** WKT root keywords of a geographic CRS. */
const GEOGRAPHIC_WKT_ROOT = /^\s*(GEOGCS|GEOGCRS|GEOGRAPHICCRS)\s*\[/i;

/** Thrown when a CRS is geographic or its units are not metres. */
export class NonMetricCrsError extends Error {
  /** Creates the error with {@link NON_METRIC_CRS_MESSAGE}. */
  constructor() {
    super(NON_METRIC_CRS_MESSAGE);
    this.name = "NonMetricCrsError";
  }
}

/** The parts of a parsed proj4 definition that tell its kind and units. */
interface ParsedProjection {
  projName?: unknown;
  units?: unknown;
  to_meter?: unknown;
}

/**
 * Checks that a CRS is projected and measured in metres, as the local frame assumes.
 *
 * @param def - The CRS definition.
 * @returns Nothing.
 * @throws NonMetricCrsError when the definition is geographic (`+proj=longlat`/`latlong`, a WKT
 *   `GEOGCS` root, EPSG:4326) or uses units other than metres (`+units=` other than `m`,
 *   `+to_meter=` other than 1); Error when proj4 cannot parse the definition.
 */
export function assertProjectedMetres(def: CrsDef): void {
  if (def.code !== null && GEOGRAPHIC_CODES.has(def.code)) throw new NonMetricCrsError();
  if (GEOGRAPHIC_WKT_ROOT.test(def.proj4) || (def.wkt && GEOGRAPHIC_WKT_ROOT.test(def.wkt))) {
    throw new NonMetricCrsError();
  }
  const parsed = new proj4.Proj(def.proj4) as ParsedProjection;
  const name = typeof parsed.projName === "string" ? parsed.projName.toLowerCase() : "";
  const units = typeof parsed.units === "string" ? parsed.units.toLowerCase() : "m";
  const toMeter = typeof parsed.to_meter === "number" ? parsed.to_meter : 1;
  if (GEOGRAPHIC_PROJ_NAMES.has(name) || !METRE_UNITS.has(units) || Math.abs(toMeter - 1) > 1e-12) {
    throw new NonMetricCrsError();
  }
}

/**
 * The panel warning for EPSG:3857, whose scale error is `1 / cos(latitude)`.
 *
 * @param latDeg - Latitude of the site centre in degrees.
 * @returns The warning, with the scale factor rounded to two decimals.
 */
export function webMercatorScaleWarning(latDeg: number): string {
  const k = 1 / Math.cos((latDeg * Math.PI) / 180);
  return (
    `Web Mercator distorts scale: about ${k.toFixed(2)}× at this latitude. ` +
    "Choose a local projected CRS for CAD."
  );
}

/** A forward/inverse coordinate converter between WGS 84 lon/lat and a target CRS. */
export interface Projector {
  /** Converts `[lon, lat]` in degrees to `[x, y]` in the target CRS. */
  forward(p: Vec2): Vec2;
  /** Converts `[x, y]` in the target CRS to `[lon, lat]` in degrees. */
  inverse(p: Vec2): Vec2;
}

/**
 * Resolves a CRS choice to a concrete definition.
 *
 * @param choice - The user's CRS choice.
 * @param siteLngLat - Site centre as `[lon, lat]`, used for automatic UTM zone selection.
 * @returns The matching catalogue entry, or a custom definition with `code: null`.
 * @throws NonMetricCrsError when the choice is EPSG:4326 or a custom CRS that is geographic or not
 *   in metres; Error when an `epsg` choice names a code that is not in the catalogue or a custom
 *   definition cannot be parsed.
 */
export function resolveCrs(choice: CrsChoice, siteLngLat: Vec2): CrsDef {
  switch (choice.kind) {
    case "custom": {
      const def: CrsDef = { code: null, name: "Custom CRS", proj4: choice.proj4, wkt: choice.wkt };
      assertProjectedMetres(def);
      return def;
    }
    case "epsg": {
      if (GEOGRAPHIC_CODES.has(choice.code)) throw new NonMetricCrsError();
      const found = EPSG_CATALOG.find((def) => def.code === choice.code);
      if (!found) throw new Error(`EPSG:${String(choice.code)} is not in the bundled catalogue`);
      return found;
    }
    case "auto-utm": {
      const [lon, lat] = siteLngLat;
      const zone = Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
      const code = (lat >= 0 ? 32600 : 32700) + zone;
      const found = EPSG_CATALOG.find((def) => def.code === code);
      if (!found) throw new Error(`EPSG:${String(code)} is not in the bundled catalogue`);
      return found;
    }
  }
}

/**
 * Creates a projector for a CRS using a private proj4 converter; nothing is registered globally.
 *
 * @param def - The target CRS definition.
 * @returns A projector converting between WGS 84 lon/lat and the target CRS.
 * @throws Error when the proj4 definition string cannot be parsed.
 */
export function createProjector(def: CrsDef): Projector {
  const converter = proj4(WGS84_LONGLAT, def.proj4);
  return {
    forward: (p) => {
      const [x, y] = converter.forward([p[0], p[1]]);
      return [x, y];
    },
    inverse: (p) => {
      const [lon, lat] = converter.inverse([p[0], p[1]]);
      return [lon, lat];
    },
  };
}

/**
 * Warns when a lon/lat bounding box is too large or crosses the antimeridian.
 *
 * @param bboxLngLat - Bounding box as `[west, south, east, north]` in degrees.
 * @returns A warning message, or `null` when the extent is acceptable.
 */
export function extentWarning(
  bboxLngLat: readonly [number, number, number, number],
): string | null {
  const [west, south, east, north] = bboxLngLat;
  if (west > east) {
    return "The export area crosses the antimeridian (180° longitude); coordinates will be wrong.";
  }
  const midLat = ((south + north) / 2) * (Math.PI / 180);
  const widthM = (east - west) * METRES_PER_DEGREE * Math.cos(midLat);
  const heightM = (north - south) * METRES_PER_DEGREE;
  if (widthM > MAX_EXTENT_M || heightM > MAX_EXTENT_M) {
    return "The export area is larger than 500 km; a single projection may distort it.";
  }
  return null;
}
