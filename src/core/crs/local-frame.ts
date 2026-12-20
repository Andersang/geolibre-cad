import type { BasePoint, Units, Vec2 } from "../types";
import type { CrsDef } from "./epsg-catalog";
import { assertProjectedMetres, createProjector } from "./projector";

/** Metres to drawing units for each supported unit. */
const UNITS_PER_METER: Readonly<Record<Units, number>> = { m: 1, mm: 1000, ft: 1 / 0.3048 };

/** A local CAD frame: projected CRS, optional base point and rotation, and drawing units. */
export interface LocalFrame {
  /** The projected CRS the frame is built on. */
  crs: CrsDef;
  /** Drawing units of local coordinates. */
  units: Units;
  /** The base point that becomes the local origin. */
  basePoint: BasePoint;
  /** Converts `[lon, lat]` to local coordinates. */
  toLocal(lngLat: Vec2): Vec2;
  /** Converts local coordinates to `[lon, lat]`. */
  toLngLat(local: Vec2): Vec2;
  /** Converts projected CRS coordinates (metres) to local coordinates. */
  projectedToLocal(p: Vec2): Vec2;
  /** Converts local coordinates to projected CRS coordinates (metres). */
  localToProjected(p: Vec2): Vec2;
  /** Converts `[lon, lat]` directly to projected CRS coordinates (metres). */
  lngLatToProjected(lngLat: Vec2): Vec2;
  /** Drawing units per metre. */
  unitsPerMeter: number;
}

/**
 * Creates a local frame: `local = R(rotationDeg) · (projected − base) · unitsPerMeter`, with `R`
 * rotating counter-clockwise. Without a base point the transform is identity times the unit scale.
 *
 * @param crs - The projected CRS.
 * @param units - Drawing units.
 * @param basePoint - Base point and rotation, or `none`.
 * @returns The frame.
 * @throws NonMetricCrsError when the CRS is geographic or not in metres; Error when the CRS
 *   definition cannot be parsed.
 */
export function createLocalFrame(crs: CrsDef, units: Units, basePoint: BasePoint): LocalFrame {
  assertProjectedMetres(crs);
  const projector = createProjector(crs);
  const unitsPerMeter = UNITS_PER_METER[units];
  const [bx, by, rot] =
    basePoint.kind === "point"
      ? [basePoint.easting, basePoint.northing, (basePoint.rotationDeg * Math.PI) / 180]
      : [0, 0, 0];
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);

  const projectedToLocal = (p: Vec2): Vec2 => {
    const dx = p[0] - bx;
    const dy = p[1] - by;
    return [(dx * cos - dy * sin) * unitsPerMeter, (dx * sin + dy * cos) * unitsPerMeter];
  };
  const localToProjected = (p: Vec2): Vec2 => {
    const x = p[0] / unitsPerMeter;
    const y = p[1] / unitsPerMeter;
    return [x * cos + y * sin + bx, -x * sin + y * cos + by];
  };

  return {
    crs,
    units,
    basePoint,
    unitsPerMeter,
    projectedToLocal,
    localToProjected,
    lngLatToProjected: (lngLat) => projector.forward(lngLat),
    toLocal: (lngLat) => projectedToLocal(projector.forward(lngLat)),
    toLngLat: (local) => projector.inverse(localToProjected(local)),
  };
}

/**
 * Converts a height in metres to a local Z in drawing units. Heights scale by the unit factor
 * only: the base point and its rotation move and turn the plan, never the elevation.
 *
 * @param frame - The local frame.
 * @param metres - The height in metres.
 * @returns The Z in drawing units.
 */
export function localHeight(frame: LocalFrame, metres: number): number {
  return metres * frame.unitsPerMeter;
}
