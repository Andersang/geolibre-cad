/**
 * Copying GeoJSON features into the drawing: as polyline entities, and as snap sources.
 * @packageDocumentation
 */

import type { Feature, Geometry, Position } from "geojson";
import type { Vec2 } from "../../types";
import { nearPt } from "../geom/eps";
import type { Seg } from "../geom/segments";
import type { SnapSource } from "../snap/snap";
import type { NewEntity } from "../types";

/** One part of a feature: a point, an open line or a polygon ring. */
interface FeaturePart {
  kind: "point" | "line" | "ring";
  coordinates: readonly Position[];
}

/**
 * Splits a geometry into its parts; `null` stands for a missing geometry.
 * @param geometry - The geometry, or `null`.
 * @param out - Receives the parts in order; a `null` entry counts one missing geometry.
 */
function collectParts(geometry: Geometry | null, out: (FeaturePart | null)[]): void {
  if (!geometry) {
    out.push(null);
    return;
  }
  switch (geometry.type) {
    case "Point":
      out.push({ kind: "point", coordinates: [geometry.coordinates] });
      break;
    case "MultiPoint":
      for (const p of geometry.coordinates) out.push({ kind: "point", coordinates: [p] });
      break;
    case "LineString":
      out.push({ kind: "line", coordinates: geometry.coordinates });
      break;
    case "MultiLineString":
      for (const line of geometry.coordinates) out.push({ kind: "line", coordinates: line });
      break;
    case "Polygon":
      for (const ring of geometry.coordinates) out.push({ kind: "ring", coordinates: ring });
      break;
    case "MultiPolygon":
      for (const poly of geometry.coordinates) {
        for (const ring of poly) out.push({ kind: "ring", coordinates: ring });
      }
      break;
    case "GeometryCollection":
      for (const g of geometry.geometries) collectParts(g, out);
      break;
  }
}

/**
 * Projects a part's coordinates and drops consecutive duplicates (and, for a ring, a closing
 * vertex that repeats the first).
 * @param part - The part.
 * @param project - Maps a longitude / latitude pair to drawing metres.
 * @returns The distinct projected vertices.
 */
function distinctVertices(part: FeaturePart, project: (lngLat: Vec2) => Vec2): Vec2[] {
  const out: Vec2[] = [];
  for (const c of part.coordinates) {
    const lon = c[0];
    const lat = c[1];
    if (typeof lon !== "number" || typeof lat !== "number") continue;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const p = project([lon, lat]);
    const last = out[out.length - 1];
    if (!last || !nearPt(last, p)) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (part.kind === "ring" && first && last && out.length > 1 && nearPt(first, last)) out.pop();
  return out;
}

/**
 * Converts GeoJSON features to polyline entities (spec section 6.8, call 1). Attributes are
 * dropped; every entity is ByLayer.
 * @param features - The features; a missing geometry counts as one skipped part.
 * @param project - Maps a longitude / latitude pair to drawing metres.
 * @param layer - The drawing layer for the new entities.
 * @returns The entities, and how many parts were skipped: points, missing geometries and parts
 *   with fewer than 2 distinct vertices (3 for a ring).
 */
export function featuresToEntities(
  features: readonly Feature<Geometry | null>[],
  project: (lngLat: Vec2) => Vec2,
  layer: string,
): { entities: NewEntity[]; skipped: number } {
  const entities: NewEntity[] = [];
  let skipped = 0;
  for (const feature of features) {
    const parts: (FeaturePart | null)[] = [];
    collectParts(feature.geometry, parts);
    for (const part of parts) {
      if (!part || part.kind === "point") {
        skipped += 1;
        continue;
      }
      const pts = distinctVertices(part, project);
      if (pts.length < (part.kind === "ring" ? 3 : 2)) {
        skipped += 1;
        continue;
      }
      entities.push({
        layer,
        style: { color: null, linetype: null, lineweight: null },
        type: "polyline",
        vertices: pts.map((p) => ({ p, bulge: 0 })),
        closed: part.kind === "ring",
      });
    }
  }
  return { entities, skipped };
}

/**
 * Builds snap sources from GeoJSON features, one per feature part. Points become zero-length
 * line segments so their position can be snapped to as an endpoint.
 * @param features - The features.
 * @param project - Maps a longitude / latitude pair to drawing metres.
 * @param idPrefix - Prefix of the source ids, which are `${idPrefix}${featureIndex}:${partIndex}`.
 * @returns The snap sources; missing geometries and empty parts give none.
 */
export function featuresToSnapSources(
  features: readonly Feature[],
  project: (lngLat: Vec2) => Vec2,
  idPrefix: string,
): SnapSource[] {
  const sources: SnapSource[] = [];
  features.forEach((feature, featureIndex) => {
    const parts: (FeaturePart | null)[] = [];
    collectParts(feature.geometry, parts);
    let partIndex = 0;
    for (const part of parts) {
      if (!part) continue;
      const pts = distinctVertices(part, project);
      const first = pts[0];
      if (!first) continue;
      const segs: Seg[] = [];
      if (pts.length === 1) segs.push({ kind: "line", a: first, b: first });
      const count = part.kind === "ring" ? pts.length : pts.length - 1;
      for (let i = 0; pts.length > 1 && i < count; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (a && b) segs.push({ kind: "line", a, b });
      }
      sources.push({ id: `${idPrefix}${String(featureIndex)}:${String(partIndex)}`, segs });
      partIndex += 1;
    }
  });
  return sources;
}
