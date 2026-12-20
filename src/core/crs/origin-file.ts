import { UNITS } from "../cad/constants";
import type { ExportSettings, Units, Vec2 } from "../types";
import { EPSG_CATALOG } from "./epsg-catalog";
import type { LocalFrame } from "./local-frame";

/** Contents of the origin file that lets a drawing be placed back on the map. */
export interface OriginFile {
  /** EPSG code of the projected CRS, or `null` for a custom CRS. */
  epsg: number | null;
  /** proj4 definition of the projected CRS. */
  proj4Def: string;
  /** Drawing units. */
  units: Units;
  /** Base point in projected coordinates, or `null` when none was used. */
  originProjected: Vec2 | null;
  /** Base point as `[lon, lat]`, or `null` when none was used. */
  originWgs84: Vec2 | null;
  /** Rotation of the local frame in degrees, counter-clockwise positive. */
  northAngleDeg: number;
}

/**
 * Describes a local frame as an origin file.
 *
 * @param frame - The local frame.
 * @returns The origin file contents.
 * @throws Error when the frame's CRS definition cannot be parsed.
 */
export function toOriginFile(frame: LocalFrame): OriginFile {
  const base = frame.basePoint;
  const common = { epsg: frame.crs.code, proj4Def: frame.crs.proj4, units: frame.units };
  if (base.kind === "none") {
    return { ...common, originProjected: null, originWgs84: null, northAngleDeg: 0 };
  }
  const projected: Vec2 = [base.easting, base.northing];
  return {
    ...common,
    originProjected: projected,
    originWgs84: frame.toLngLat([0, 0]),
    northAngleDeg: base.rotationDeg,
  };
}

function isVec2(value: unknown): value is Vec2 {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

/**
 * Parses and validates origin file text.
 *
 * @param text - JSON text of an origin file.
 * @returns The validated origin file.
 * @throws Error `Invalid origin file: <reason>` when the text is not a valid origin file.
 */
export function parseOriginFile(text: string): OriginFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Invalid origin file: not valid JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid origin file: expected an object");
  }
  const o = raw as Record<string, unknown>;
  const { epsg, proj4Def, units, originProjected, originWgs84, northAngleDeg } = o;
  if (epsg !== null && (typeof epsg !== "number" || !Number.isInteger(epsg) || epsg <= 0)) {
    throw new Error("Invalid origin file: epsg must be a positive integer or null");
  }
  if (typeof proj4Def !== "string" || proj4Def === "") {
    throw new Error("Invalid origin file: proj4Def must be a non-empty string");
  }
  if (typeof units !== "string" || !(UNITS as readonly string[]).includes(units)) {
    throw new Error("Invalid origin file: units must be m, mm or ft");
  }
  if (originProjected !== null && !isVec2(originProjected)) {
    throw new Error("Invalid origin file: originProjected must be [x, y] or null");
  }
  if (originWgs84 !== null && !isVec2(originWgs84)) {
    throw new Error("Invalid origin file: originWgs84 must be [lon, lat] or null");
  }
  if (typeof northAngleDeg !== "number" || !Number.isFinite(northAngleDeg)) {
    throw new Error("Invalid origin file: northAngleDeg must be a number");
  }
  return {
    epsg,
    proj4Def,
    units: units as Units,
    originProjected,
    originWgs84,
    northAngleDeg,
  };
}

/**
 * Converts an origin file into export settings.
 *
 * @param o - The origin file.
 * @returns The CRS, units and base point settings it describes.
 */
export function originFileToSettings(
  o: OriginFile,
): Pick<ExportSettings, "crs" | "units" | "basePoint"> {
  const code = o.epsg;
  const known = code !== null && EPSG_CATALOG.some((def) => def.code === code);
  const crs: ExportSettings["crs"] = known
    ? { kind: "epsg", code }
    : { kind: "custom", proj4: o.proj4Def, wkt: null };
  const crsKey = known ? `EPSG:${String(code)}` : o.proj4Def;
  const basePoint: ExportSettings["basePoint"] = o.originProjected
    ? {
        kind: "point",
        easting: o.originProjected[0],
        northing: o.originProjected[1],
        rotationDeg: o.northAngleDeg,
        crsKey,
      }
    : { kind: "none" };
  return { crs, units: o.units, basePoint };
}
