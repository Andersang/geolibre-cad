/**
 * Types of the drawing model: entities, layers, dimension style, survey reference and the
 * drawing itself. Pure type declarations, no runtime code.
 * @packageDocumentation
 */

import type { HatchPatternName } from "../dxf/hatch-patterns";
import type { CadColor, CrsChoice, Vec2 } from "../types";

/** Identifier of a drawing entity: `"e1"`, `"e2"`, and so on. */
export type EntityId = string;

/** Supported hatch patterns on drawing entities. */
export type DrawHatchPattern = HatchPatternName;

/** Linetypes a drawing can use. */
export type Linetype = "Continuous" | "Dashed" | "Hidden" | "Center" | "Phantom" | "Dot";

/** Per-entity style overrides; `null` means ByLayer. Lineweight is in 1/100 mm (DXF). */
export interface EntityStyle {
  color: CadColor | null;
  linetype: Linetype | null;
  lineweight: number | null;
}

/** A polyline vertex; `bulge` belongs to the segment from this vertex to the next. */
export interface PolyVertex {
  p: Vec2;
  bulge: number;
}

/**
 * The definition of a dimension entity. A linear dimension measures along `rotation` (radians in
 * `[0, 2π)`; 0 is horizontal, π/2 vertical).
 */
export type DimensionDef =
  | { kind: "linear"; p1: Vec2; p2: Vec2; at: Vec2; rotation: number; text: string | null }
  | { kind: "aligned"; p1: Vec2; p2: Vec2; at: Vec2; text: string | null }
  | { kind: "angular"; vertex: Vec2; p1: Vec2; p2: Vec2; at: Vec2; text: string | null }
  | { kind: "radius" | "diameter"; c: Vec2; r: number; angle: number; text: string | null };

/** A CRS choice that has been resolved: never `auto-utm`. */
export type ResolvedCrs = Exclude<CrsChoice, { kind: "auto-utm" }>;

/** Fields shared by every entity. */
interface EntityBase {
  id: EntityId;
  layer: string;
  style: EntityStyle;
}

/** A drawing entity. Arc angles are counter-clockwise from `start` to `end`, in `[0, 2π)`. */
export type DrawEntity = EntityBase &
  (
    | { type: "line"; a: Vec2; b: Vec2 }
    | { type: "arc"; c: Vec2; r: number; start: number; end: number }
    | { type: "circle"; c: Vec2; r: number }
    | { type: "polyline"; vertices: readonly PolyVertex[]; closed: boolean }
    | { type: "text"; at: Vec2; height: number; rotation: number; text: string }
    | { type: "dimension"; dim: DimensionDef }
    | {
        type: "hatch";
        /** Outer boundary first, followed by zero or more inner island hole loops; each loop has at least 2 vertices and is closed. */
        loops: readonly (readonly PolyVertex[])[];
        pattern: DrawHatchPattern;
        /** Pattern scale (strictly positive; 1 by default). */
        scale: number;
        /** Pattern rotation angle in radians in `[0, 2π)`. */
        angle: number;
      }
  );

/** A drawing entity before it is given an id (distributes over the entity variants). */
export type NewEntity = DrawEntity extends infer E
  ? E extends DrawEntity
    ? Omit<E, "id">
    : never
  : never;

/** A drawing layer. Lineweight is in 1/100 mm; `-3` means the DXF default. */
export interface DrawLayer {
  name: string;
  color: CadColor;
  linetype: Linetype;
  lineweight: number;
  on: boolean;
  locked: boolean;
}

/** Dimension style, in paper millimetres (scaled to metres by the drawing scale). */
export interface DimStyle {
  textHeight: number;
  arrowSize: number;
  extOffset: number;
  extBeyond: number;
  decimals: number;
}

/** An imported survey drawing shown beneath the drawing. */
export interface SurveyReference {
  fileName: string;
  crs: ResolvedCrs;
  /** The CRS the file is drawn in, when known; differs from `crs` when the survey was reprojected. */
  fileCrs?: ResolvedCrs;
  units: "mm" | "cm" | "m" | "ft" | "in";
  placement:
    { kind: "as-is" } | { kind: "local"; easting: number; northing: number; rotationDeg: number };
  layers: readonly { name: string; color: CadColor; on: boolean }[];
  entities: readonly DrawEntity[];
  approximate: boolean;
  skipped: Readonly<Record<string, number>>;
}

/** A whole drawing. `crs` is stored resolved: never `auto-utm`. */
export interface Drawing {
  version: 1;
  crs: ResolvedCrs | null;
  layers: readonly DrawLayer[];
  currentLayer: string;
  entities: readonly DrawEntity[];
  dimStyle: DimStyle;
  nextId: number;
  reference: SurveyReference | null;
}
