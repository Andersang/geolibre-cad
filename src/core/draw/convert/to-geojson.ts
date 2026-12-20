/**
 * Converting the drawing to GeoJSON: styled features for map display, and ordinary features for
 * copying entities out to a GeoLibre layer.
 * @packageDocumentation
 */

import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { ACI_PALETTE } from "../../cad/aci-palette";
import { CHORD_TOL_M } from "../../cad/constants";
import type { CadColor, Vec2 } from "../../types";
import { dimensionDisplay } from "../dim/dimension";
import { nearPt } from "../geom/eps";
import { entitySegments, loopSegments } from "../geom/segments";
import { tessellate } from "../geom/tessellate";
import type { DimStyle, DrawEntity, DrawLayer, Drawing, Linetype, PolyVertex } from "../types";

/**
 * MapLibre `line-dasharray` per linetype, in line widths; `null` draws a solid line.
 */
export const LINETYPE_DASH: Readonly<Record<Linetype, readonly number[] | null>> = {
  Continuous: null,
  Dashed: [4, 2],
  Hidden: [2, 2],
  Center: [8, 2, 2, 2],
  Phantom: [8, 2, 2, 2, 2, 2],
  Dot: [0.5, 2],
};

/** Display colour of ACI 7 ("white or black by background") on the light basemap. */
const ACI7_DISPLAY = "#1a1a1a";

/** Pixels per millimetre at 96 dpi. */
const PX_PER_MM = 96 / 25.4;

/**
 * Converts a CAD colour to a CSS colour for the map. ACI 7 shows as near-black because the map
 * background is light.
 * @param color - The colour.
 * @returns The colour as `#rrggbb`.
 */
function cssColor(color: CadColor): string {
  if (color.trueColor !== null) return `#${color.trueColor.toString(16).padStart(6, "0")}`;
  const rgb = ACI_PALETTE[color.aci];
  if (color.aci === 7 || rgb === undefined) return ACI7_DISPLAY;
  return `#${rgb.toString(16).padStart(6, "0")}`;
}

/**
 * Converts a lineweight to a line width on screen.
 * @param lineweight - Lineweight in 1/100 mm; negative values are the DXF defaults.
 * @returns The width in pixels, at least 1, to one decimal.
 */
function lineWidthPx(lineweight: number): number {
  if (lineweight < 0) return 1;
  return Math.max(1, Math.round((lineweight / 100) * PX_PER_MM * 10) / 10);
}

/**
 * Gives the on-map rotation of text, which accounts for grid convergence.
 * @param at - The text anchor in drawing metres.
 * @param rotation - The text direction in radians, counter-clockwise from grid east.
 * @param toLngLat - Maps drawing metres to longitude / latitude.
 * @returns MapLibre `text-rotate` degrees, clockwise relative to the screen, in `(-180, 180]`.
 */
function mapTextRotation(at: Vec2, rotation: number, toLngLat: (p: Vec2) => Vec2): number {
  const a = toLngLat(at);
  const b = toLngLat([at[0] + Math.cos(rotation), at[1] + Math.sin(rotation)]);
  const dlng = ((((b[0] - a[0] + 180) % 360) + 360) % 360) - 180;
  const dx = dlng * Math.cos((a[1] * Math.PI) / 180);
  const dy = b[1] - a[1];
  // Compass bearing of the baseline, then turned so that east reads as 0.
  const bearing = (Math.atan2(dx, dy) * 180) / Math.PI;
  let deg = bearing - 90;
  if (deg <= -180) deg += 360;
  return Math.round(deg * 1e9) / 1e9;
}

/**
 * Tessellates a closed hatch loop into one ring of points ending exactly at its first point.
 * @param loop - The loop vertices.
 * @param chordTol - The chord tolerance in metres.
 * @returns The closed ring points.
 */
function loopPoints(loop: readonly PolyVertex[], chordTol: number): Vec2[] {
  const segs = loopSegments(loop);
  const pts: Vec2[] = [];
  for (const seg of segs) {
    const run = tessellate(seg, chordTol);
    for (const p of run.slice(pts.length === 0 ? 0 : 1)) pts.push(p);
  }
  const first = pts[0];
  if (first && pts.length > 1) pts[pts.length - 1] = first;
  return pts;
}

/**
 * Tessellates a curve entity into one run of points.
 * @param e - The entity.
 * @param chordTol - The chord tolerance in metres.
 * @returns The points, or `null` for text, dimensions and degenerate entities; closed shapes end
 *   exactly at their first point.
 */
function entityPoints(e: DrawEntity, chordTol: number): Vec2[] | null {
  const segs = entitySegments(e);
  if (segs.length === 0) return null;
  const pts: Vec2[] = [];
  for (const seg of segs) {
    const run = tessellate(seg, chordTol);
    for (const p of run.slice(pts.length === 0 ? 0 : 1)) pts.push(p);
  }
  const closed = e.type === "circle" || (e.type === "polyline" && e.closed);
  const first = pts[0];
  if (closed && first) pts[pts.length - 1] = first;
  return pts;
}

/**
 * Converts a drawing point to a mutable GeoJSON position.
 * @param p - The point in drawing metres.
 * @param toLngLat - Maps drawing metres to longitude / latitude.
 * @returns The position.
 */
function position(p: Vec2, toLngLat: (p: Vec2) => Vec2): Position {
  const q = toLngLat(p);
  return [q[0], q[1]];
}

/**
 * Builds a LineString geometry.
 * @param pts - The points in drawing metres.
 * @param toLngLat - Maps drawing metres to longitude / latitude.
 * @returns The geometry.
 */
function lineString(pts: readonly Vec2[], toLngLat: (p: Vec2) => Vec2): Geometry {
  return { type: "LineString", coordinates: pts.map((p) => position(p, toLngLat)) };
}

/**
 * Resolves a layer-dependent entity style.
 * @param e - The entity.
 * @param layer - The entity's layer.
 * @returns The colour, width and dash.
 */
function resolveStyle(
  e: DrawEntity,
  layer: DrawLayer,
): { color: string; width: number; dash: readonly number[] | null } {
  return {
    color: cssColor(e.style.color ?? layer.color),
    width: lineWidthPx(e.style.lineweight ?? layer.lineweight),
    dash: LINETYPE_DASH[e.style.linetype ?? layer.linetype],
  };
}

/**
 * Builds map-display GeoJSON for one drawing layer. Closed shapes are closed LineStrings (never
 * Polygons); dimension arrowheads are filled Polygons; text and dimension text are Points.
 * @param d - The drawing.
 * @param layer - The name of the drawing layer to show.
 * @param toLngLat - Maps drawing metres to longitude / latitude.
 * @param chordTol - The chord tolerance in metres, applied before projecting.
 * @param drawingScale - The scale denominator, for dimension sizes.
 * @returns Features with `id`, `entity`, `color`, `width`, `dash` and `kind` (`"geom"`,
 *   `"arrow"` or `"text"`); text also has `label`, `rotation` (degrees) and `sizeM` (text
 *   height in metres). Empty when the layer is off or missing.
 */
export function displayGeoJson(
  d: Drawing,
  layer: string,
  toLngLat: (p: Vec2) => Vec2,
  chordTol: number,
  drawingScale: number,
): FeatureCollection {
  const drawLayer = d.layers.find((l) => l.name === layer);
  const features: Feature[] = [];
  if (!drawLayer?.on) return { type: "FeatureCollection", features };
  for (const e of d.entities) {
    if (e.layer !== layer) continue;
    const style = resolveStyle(e, drawLayer);
    const base = { id: e.id, entity: e.id, color: style.color };
    const text = (at: Vec2, rotation: number, height: number, label: string): Feature => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: position(at, toLngLat) },
      properties: {
        ...base,
        kind: "text",
        label,
        rotation: mapTextRotation(at, rotation, toLngLat),
        sizeM: height,
      },
    });
    const geom = (pts: readonly Vec2[]): Feature => ({
      type: "Feature",
      geometry: lineString(pts, toLngLat),
      properties: { ...base, kind: "geom", width: style.width, dash: style.dash },
    });
    if (e.type === "text") {
      features.push(text(e.at, e.rotation, e.height, e.text));
    } else if (e.type === "dimension") {
      const dim = dimensionDisplay(e.dim, d.dimStyle, drawingScale);
      for (const line of dim.lines) features.push(geom(line));
      for (const tri of dim.arrows) {
        const [tip] = tri;
        if (!tip) continue;
        const ring = [...tri, tip].map((p) => position(p, toLngLat));
        features.push({
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [ring] },
          properties: { ...base, kind: "arrow" },
        });
      }
      const t = dim.text;
      features.push(text(t.at, t.rotation, t.height, t.value));
    } else if (e.type === "hatch") {
      const rings = e.loops.map((loop, i) => {
        const ring = loopPoints(loop, chordTol).map((p) => position(p, toLngLat));
        return i === 0 ? counterClockwise(ring) : clockwise(ring);
      });
      if (rings.length > 0 && (rings[0]?.length ?? 0) >= 4) {
        features.push({
          type: "Feature",
          geometry: { type: "Polygon", coordinates: rings },
          properties: { ...base, kind: "hatch", pattern: e.pattern },
        });
      }
    } else {
      const pts = entityPoints(e, chordTol);
      if (pts) features.push(geom(pts));
    }
  }
  return { type: "FeatureCollection", features };
}

/**
 * Orients a ring counter-clockwise in longitude / latitude.
 * @param ring - A closed ring.
 * @returns The ring, reversed when it ran clockwise.
 */
function signedRingArea(ring: readonly Position[]): number {
  let area = 0;
  let prev = ring[0];
  for (const cur of ring.slice(1)) {
    const [ax = 0, ay = 0] = prev ?? [];
    const [bx = 0, by = 0] = cur;
    area += ax * by - bx * ay;
    prev = cur;
  }
  return area;
}

function counterClockwise(ring: readonly Position[]): Position[] {
  return signedRingArea(ring) < 0 ? [...ring].reverse() : [...ring];
}

function clockwise(ring: readonly Position[]): Position[] {
  return signedRingArea(ring) > 0 ? [...ring].reverse() : [...ring];
}

/**
 * Tells whether a ring has at least three distinct points, the least a Polygon can be made of.
 * @param pts - The ring's points.
 * @returns `true` once three points more than EPS apart are found.
 */
function hasThreeDistinct(pts: readonly Vec2[]): boolean {
  const distinct: Vec2[] = [];
  for (const p of pts) {
    if (distinct.some((q) => nearPt(p, q))) continue;
    distinct.push(p);
    if (distinct.length === 3) return true;
  }
  return false;
}

/**
 * Converts entities to ordinary GeoJSON for a GeoLibre layer (spec section 6.8, call 3).
 * Closed polylines and circles become Polygons (outer ring counter-clockwise, closed); a closed
 * polyline with fewer than three distinct points is left out and counted, since no Polygon can
 * be made of it. Other curves become LineStrings; text becomes a Point with `text`; a dimension
 * becomes its lines plus a Point with `value`. Curves are tessellated to 1 mm in drawing metres.
 * @param entities - The entities to copy.
 * @param toLngLat - Maps drawing metres to longitude / latitude.
 * @param style - The dimension style.
 * @param drawingScale - The scale denominator, for dimension sizes.
 * @returns `data`: features with properties `cadLayer` and `cadType` (`"line"`, `"arc"`,
 *   `"circle"`, `"polyline"`, `"text"` or `"dimension"`); `skipped`: how many closed polylines
 *   were left out.
 */
export function toOrdinaryGeoJson(
  entities: readonly DrawEntity[],
  toLngLat: (p: Vec2) => Vec2,
  style: DimStyle,
  drawingScale: number,
): { data: FeatureCollection; skipped: number } {
  const features: Feature[] = [];
  let skipped = 0;
  for (const e of entities) {
    const properties = {
      cadLayer: e.layer,
      cadType: e.type === "dimension" ? "dimension" : e.type,
    };
    if (e.type === "text") {
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: position(e.at, toLngLat) },
        properties: { ...properties, text: e.text },
      });
    } else if (e.type === "dimension") {
      const dim = dimensionDisplay(e.dim, style, drawingScale);
      for (const line of dim.lines) {
        features.push({ type: "Feature", geometry: lineString(line, toLngLat), properties });
      }
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: position(dim.text.at, toLngLat) },
        properties: { ...properties, value: dim.text.value },
      });
    } else if (e.type === "hatch") {
      const rings = e.loops.map((loop) => loopPoints(loop, CHORD_TOL_M));
      const outer = rings[0];
      if (!outer || !hasThreeDistinct(outer)) {
        skipped += 1;
        continue;
      }
      const coordinates = rings.map((r, i) => {
        const pos = r.map((p) => position(p, toLngLat));
        return i === 0 ? counterClockwise(pos) : clockwise(pos);
      });
      features.push({
        type: "Feature",
        geometry: { type: "Polygon", coordinates },
        properties: { ...properties, pattern: e.pattern },
      });
    } else {
      const pts = entityPoints(e, CHORD_TOL_M);
      if (!pts) continue;
      const closed = e.type === "circle" || (e.type === "polyline" && e.closed);
      if (closed && !hasThreeDistinct(pts)) {
        skipped += 1;
        continue;
      }
      const geometry: Geometry = closed
        ? {
            type: "Polygon",
            coordinates: [counterClockwise(pts.map((p) => position(p, toLngLat)))],
          }
        : lineString(pts, toLngLat);
      features.push({ type: "Feature", geometry, properties });
    }
  }
  return { data: { type: "FeatureCollection", features }, skipped };
}
