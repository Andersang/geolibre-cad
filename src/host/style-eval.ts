/**
 * Evaluates a style layer's paint property for one feature through the host map's own MapLibre
 * evaluator, so data-driven colours (GeoLibre's Categorized, Graduated, rule-based and expression
 * styles) export exactly as they are drawn.
 * @packageDocumentation
 */

import type { Feature, Geometry } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * A feature in the shape MapLibre's evaluator reads: the geometry type as its tile number
 * (`["geometry-type"]`), the properties and the id. The geometry is left out: MapLibre's is in
 * tile coordinates, so `within` and `distance` evaluate to their no-geometry results.
 */
interface EvaluationFeature {
  type: 0 | 1 | 2 | 3;
  properties: Record<string, unknown>;
  id?: string | number;
}

/** A rendered style layer as far as evaluation needs it. */
interface EvaluableLayer {
  paint?: { get?: (prop: string) => unknown };
}

/** MapLibre's evaluated paint value (`PossiblyEvaluatedPropertyValue`). */
interface PaintValue {
  evaluate: (feature: EvaluationFeature, featureState: Record<string, unknown>) => unknown;
}

/** MapLibre's colour: channels 0 to 1, premultiplied by the alpha. */
interface PremultipliedColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** MapLibre's geometry type numbers by GeoJSON type; multi-geometries count as their kind. */
const GEOMETRY_TYPES: Readonly<Record<string, 1 | 2 | 3>> = {
  Point: 1,
  MultiPoint: 1,
  LineString: 2,
  MultiLineString: 2,
  Polygon: 3,
  MultiPolygon: 3,
};

/**
 * Evaluates a paint property of a style layer for one feature, at the zoom the map last drew.
 * @param map - The host map, or `null` when there is none.
 * @param styleLayerId - The MapLibre style layer id.
 * @param prop - The paint property, such as `fill-color`.
 * @param feature - The GeoJSON feature.
 * @returns MapLibre's evaluated value (a colour is its `Color` object), or `null` when the map
 *   has no such rendered layer or the evaluation fails.
 * @throws Never throws.
 */
export function evaluatePaint(
  map: MapLibreMap | null,
  styleLayerId: string,
  prop: string,
  feature: Feature,
): unknown {
  try {
    const host = map as unknown as { getLayer?: (id: string) => EvaluableLayer | undefined };
    const value = host.getLayer?.(styleLayerId)?.paint?.get?.(prop) as PaintValue | undefined;
    if (typeof value?.evaluate !== "function") return null;
    return value.evaluate(evaluationFeature(feature), {}) ?? null;
  } catch {
    return null;
  }
}

/**
 * Evaluates a colour paint property of a style layer for one feature.
 * @param map - The host map, or `null` when there is none.
 * @param styleLayerId - The MapLibre style layer id.
 * @param prop - The colour paint property, such as `fill-color`.
 * @param feature - The GeoJSON feature.
 * @returns The colour as `#rrggbb` (alpha dropped), or `null` when it cannot be evaluated or is
 *   fully transparent.
 * @throws Never throws.
 */
export function evaluateColor(
  map: MapLibreMap | null,
  styleLayerId: string,
  prop: string,
  feature: Feature,
): string | null {
  const value = evaluatePaint(map, styleLayerId, prop, feature);
  if (!isPremultipliedColor(value) || !(value.a > 0)) return null;
  const channel = (c: number): string =>
    Math.min(255, Math.max(0, Math.round((c / value.a) * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(value.r)}${channel(value.g)}${channel(value.b)}`;
}

/**
 * Evaluates a numeric paint property of a style layer for one feature.
 * @param map - The host map, or `null` when there is none.
 * @param styleLayerId - The MapLibre style layer id.
 * @param prop - The numeric paint property, such as `fill-extrusion-height`.
 * @param feature - The GeoJSON feature.
 * @returns The finite number, or `null` when it cannot be evaluated.
 * @throws Never throws.
 */
export function evaluateNumber(
  map: MapLibreMap | null,
  styleLayerId: string,
  prop: string,
  feature: Feature,
): number | null {
  const value = evaluatePaint(map, styleLayerId, prop, feature);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Converts a GeoJSON feature to the shape MapLibre's evaluator reads. */
function evaluationFeature(feature: Feature): EvaluationFeature {
  // Null geometries reach the export although GeoJSON's typings leave them out.
  const geometry = feature.geometry as Geometry | null;
  const type = GEOMETRY_TYPES[geometry?.type ?? ""] ?? 0;
  const out: EvaluationFeature = { type, properties: feature.properties ?? {} };
  if (feature.id !== undefined) out.id = feature.id;
  return out;
}

/** True for an object with finite numeric `r`, `g`, `b` and `a`. */
function isPremultipliedColor(value: unknown): value is PremultipliedColor {
  if (typeof value !== "object" || value === null) return false;
  const { r, g, b, a } = value as Record<string, unknown>;
  return [r, g, b, a].every((n) => typeof n === "number" && Number.isFinite(n));
}
