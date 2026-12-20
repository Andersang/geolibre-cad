/**
 * GeoJSON geometry to local geometry, and local geometry to CAD entities.
 * @packageDocumentation
 */

import type { LocalGeometry } from "../clip/clip";
import type { HatchSpec } from "../dxf/hatch-patterns";
import { appendAll } from "../geom/append";
import { localHeight, type LocalFrame } from "../crs/local-frame";
import type { CadEntity, Vec2, Vec3 } from "../types";
import { polygonSelfIntersects } from "./self-intersection";

/**
 * Why a feature was skipped. Stable vocabulary, shown to users in `README.txt`:
 * `null geometry` (no geometry), `empty geometry` (no coordinates), `invalid coordinates`
 * (missing, non-numeric or non-finite values, longitude outside ±180 or latitude outside ±90, or
 * a projection failure) and `invalid geometry`
 * (too few positions, unclosed rings, unknown types, or geometry the clipper rejects).
 */
export type SkipReason =
  "null geometry" | "empty geometry" | "invalid coordinates" | "invalid geometry";

/** Internal early exit carrying the skip reason. */
class Skip extends Error {
  constructor(readonly reason: SkipReason) {
    super(reason);
    this.name = "Skip";
  }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function list(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw new Skip("invalid geometry");
  return v as unknown[];
}

function nonEmpty(v: unknown): unknown[] {
  const items = list(v);
  if (items.length === 0) throw new Skip("empty geometry");
  return items;
}

function position(p: unknown, frame: LocalFrame, fallbackZMetres: number): Vec3 {
  if (!Array.isArray(p) || p.length < 2) throw new Skip("invalid coordinates");
  const [x, y, z] = p as unknown[];
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || (z !== undefined && !isFiniteNumber(z))) {
    throw new Skip("invalid coordinates");
  }
  if (Math.abs(x) > 180 || Math.abs(y) > 90) throw new Skip("invalid coordinates");
  const [lx, ly] = frame.toLocal([x, y]);
  if (!Number.isFinite(lx) || !Number.isFinite(ly)) throw new Skip("invalid coordinates");
  return [lx, ly, localHeight(frame, z ?? fallbackZMetres)];
}

function lineString(v: unknown, frame: LocalFrame, fallbackZMetres: number): Vec3[] {
  const positions = nonEmpty(v);
  if (positions.length < 2) throw new Skip("invalid geometry");
  return positions.map((p) => position(p, frame, fallbackZMetres));
}

function ring(v: unknown, frame: LocalFrame, fallbackZMetres: number): Vec3[] {
  const positions = nonEmpty(v);
  if (positions.length < 4) throw new Skip("invalid geometry");
  const local = positions.map((p) => position(p, frame, fallbackZMetres));
  const first = positions[0] as number[];
  const last = positions[positions.length - 1] as number[];
  if (first[0] !== last[0] || first[1] !== last[1]) throw new Skip("invalid geometry");
  return local;
}

function polygon(v: unknown, frame: LocalFrame, fallbackZMetres: number): Vec3[][] {
  return nonEmpty(v).map((r) => ring(r, frame, fallbackZMetres));
}

/** Accumulates flattened parts per kind, remembering the order kinds first appear in. */
interface Parts {
  order: LocalGeometry["type"][];
  points: Vec3[];
  lines: Vec3[][];
  polygons: Vec3[][][];
}

function note(parts: Parts, type: LocalGeometry["type"]): void {
  if (!parts.order.includes(type)) parts.order.push(type);
}

function collect(g: unknown, frame: LocalFrame, parts: Parts, fallbackZMetres: number): void {
  if (typeof g !== "object" || g === null) throw new Skip("invalid geometry");
  const { type, coordinates, geometries } = g as Record<string, unknown>;
  switch (type) {
    case "Point":
      parts.points.push(position(nonEmpty(coordinates), frame, fallbackZMetres));
      note(parts, "point");
      return;
    case "MultiPoint":
      appendAll(
        parts.points,
        nonEmpty(coordinates).map((p) => position(p, frame, fallbackZMetres)),
      );
      note(parts, "point");
      return;
    case "LineString":
      parts.lines.push(lineString(coordinates, frame, fallbackZMetres));
      note(parts, "line");
      return;
    case "MultiLineString":
      appendAll(
        parts.lines,
        nonEmpty(coordinates).map((l) => lineString(l, frame, fallbackZMetres)),
      );
      note(parts, "line");
      return;
    case "Polygon":
      parts.polygons.push(polygon(coordinates, frame, fallbackZMetres));
      note(parts, "polygon");
      return;
    case "MultiPolygon":
      appendAll(
        parts.polygons,
        nonEmpty(coordinates).map((p) => polygon(p, frame, fallbackZMetres)),
      );
      note(parts, "polygon");
      return;
    case "GeometryCollection":
      for (const child of nonEmpty(geometries)) collect(child, frame, parts, fallbackZMetres);
      return;
    default:
      throw new Skip("invalid geometry");
  }
}

/**
 * Converts a GeoJSON geometry to local geometry.
 *
 * Multi-geometries and collections are flattened into at most one geometry per kind, in the
 * order the kinds first appear. Explicit Z (including `0`) is kept when present; 2D coordinates
 * without Z take `fallbackZMetres`, and all Z values are scaled to drawing units by
 * `unitsPerMeter` only. The whole feature is rejected
 * when any part is null, empty, non-finite or out of WGS84 range, a line with fewer than 2
 * positions, or a ring with fewer than 4 positions or not closed. Self-intersecting rings are
 * accepted here; {@link geometryEntities} exports them without fill.
 *
 * @param g - The GeoJSON geometry, or `null`.
 * @param frame - The local frame.
 * @param fallbackZMetres - Height in metres used for positions that carry no Z (default `0`).
 * @returns The local geometries, or the reason the feature must be skipped.
 * @throws Error only for unexpected failures (bugs, such as a throwing projector); invalid input
 *   never throws.
 */
export function toLocalGeometry(
  g: GeoJSON.Geometry | null,
  frame: LocalFrame,
  fallbackZMetres = 0,
): LocalGeometry[] | { skipped: SkipReason } {
  if (g === null) return { skipped: "null geometry" };
  const parts: Parts = { order: [], points: [], lines: [], polygons: [] };
  try {
    collect(g, frame, parts, fallbackZMetres);
  } catch (error) {
    if (error instanceof Skip) return { skipped: error.reason };
    throw error;
  }
  return parts.order.map((type): LocalGeometry => {
    if (type === "point") return { type, coords: parts.points };
    if (type === "line") return { type, parts: parts.lines };
    return { type, polygons: parts.polygons };
  });
}

/**
 * Drops the closing vertex of a closed ring.
 *
 * @param ring - A ring whose last vertex may repeat the first.
 * @returns The vertices without the repeated closing vertex.
 */
export function openRing<T extends Vec2 | Vec3>(ring: readonly T[]): T[] {
  const first = ring[0];
  const last = ring[ring.length - 1];
  const closed = ring.length > 1 && first && last && first[0] === last[0] && first[1] === last[1];
  return closed ? ring.slice(0, -1) : [...ring];
}

/**
 * Returns the first vertex of a geometry.
 *
 * @param g - The geometry.
 * @returns The first vertex, or the origin when the geometry has none.
 */
export function firstVertex(g: LocalGeometry): Vec3 {
  const v =
    g.type === "point"
      ? g.coords[0]
      : g.type === "line"
        ? g.parts[0]?.[0]
        : g.polygons[0]?.[0]?.[0];
  return v ?? [0, 0, 0];
}

/** The layer and opacity of the hatches written for polygons. */
export interface HatchFill {
  /** Layer of the hatches. */
  layer: string;
  /** Opacity strictly between 0 and 1, or `undefined` for an opaque hatch. */
  opacity?: number | undefined;
  /** Hatch pattern specification; omitted or `SOLID` writes a solid fill. */
  pattern?: HatchSpec | undefined;
}

/**
 * True when the ring encloses no area (all vertices equal or on one line). The area is summed
 * relative to the first vertex so that rounding at projected coordinates (millions of units)
 * does not swamp it.
 */
function isFlat(ring: readonly Vec3[]): boolean {
  const origin = ring[0];
  if (!origin) return true;
  let twiceArea = 0;
  let span = 0;
  for (let i = 1; i + 1 < ring.length; i++) {
    const p = ring[i];
    const q = ring[i + 1];
    if (!p || !q) continue;
    const px = p[0] - origin[0];
    const py = p[1] - origin[1];
    const qx = q[0] - origin[0];
    const qy = q[1] - origin[1];
    twiceArea += px * qy - qx * py;
    span = Math.max(span, Math.abs(px), Math.abs(py), Math.abs(qx), Math.abs(qy));
  }
  return !(Math.abs(twiceArea) > 1e-9 * span * span);
}

function shift(p: Vec3, offset: Vec3): Vec3 {
  return [p[0] - offset[0], p[1] - offset[1], p[2] - offset[2]];
}

/**
 * Converts local geometry to CAD entities, optionally relative to an offset (for block contents).
 *
 * Points become `point` entities, line parts open polylines, polygon rings closed polylines
 * without the repeated closing vertex, plus one `hatch` per polygon when `fill` is given and
 * the polygon's rings do not cross (see {@link polygonSelfIntersects}); each polygon left unfilled
 * for that reason is reported through `onUnfilled`. A polygon whose outer ring has no area gets
 * its outline only. A polyline is 3D when any of its vertices has
 * a non-zero Z (checked before the offset).
 *
 * @param g - The geometry.
 * @param layer - Layer of points and polylines.
 * @param fill - Layer and opacity of the hatches, or `null` for no hatches.
 * @param offset - Subtracted from every vertex; the origin by default.
 * @param onUnfilled - Called once per self-intersecting polygon that would have been hatched.
 * @returns The entities.
 */
export function geometryEntities(
  g: LocalGeometry,
  layer: string,
  fill: HatchFill | null,
  offset: Vec3 = [0, 0, 0],
  onUnfilled: () => void = () => undefined,
): CadEntity[] {
  const polyline = (points: readonly Vec3[], closed: boolean): CadEntity => ({
    kind: "polyline",
    layer,
    points: points.map((p) => shift(p, offset)),
    closed,
    is3d: points.some((p) => p[2] !== 0),
  });
  switch (g.type) {
    case "point":
      return g.coords.map((p) => ({ kind: "point", layer, at: shift(p, offset) }));
    case "line":
      return g.parts.map((part) => polyline(part, false));
    case "polygon":
      return g.polygons.flatMap((rings) => {
        const out = rings.map((r) => polyline(openRing(r), true));
        if (fill === null || isFlat(rings[0] ?? [])) return out;
        if (polygonSelfIntersects(rings)) onUnfilled();
        else {
          out.push({
            kind: "hatch",
            layer: fill.layer,
            ...(fill.opacity === undefined ? {} : { opacity: fill.opacity }),
            ...(fill.pattern === undefined ? {} : { pattern: fill.pattern }),
            rings: rings.map((r) =>
              openRing(r).map((p): Vec2 => [p[0] - offset[0], p[1] - offset[1]]),
            ),
          });
        }
        return out;
      });
  }
}
