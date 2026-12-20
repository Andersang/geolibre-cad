/**
 * Placing a read DXF survey in the drawing: scaling file units to metres, undoing a local frame
 * and reprojecting from the file's CRS to the drawing's.
 * @packageDocumentation
 */

import { crsKeyOf, type CrsDef } from "../crs/epsg-catalog";
import { createLocalFrame } from "../crs/local-frame";
import { createProjector, resolveCrs } from "../crs/projector";
import { normAngle } from "../draw/geom/angle";
import { bulgeToArc } from "../draw/geom/arc";
import { arcSeg } from "../draw/geom/segments";
import { tessellate } from "../draw/geom/tessellate";
import type { DrawEntity, PolyVertex, ResolvedCrs, SurveyReference } from "../draw/types";
import type { CrsChoice, Vec2 } from "../types";
import { METRES_PER_UNIT, type ImportUnits, type ReadDxfResult } from "./read-dxf";

/** How a read survey is placed. */
export interface PlaceOptions {
  /** The file's units (from `$INSUNITS`, or chosen by the user). */
  units: ImportUnits;
  /** As-is (file coordinates are CRS coordinates) or the local frame they were drawn in. */
  placement: SurveyReference["placement"];
  /** The CRS the file's (placed) coordinates are in. */
  fileCrs: CrsChoice;
  /** The drawing's CRS, or `null` when the drawing has none yet. */
  drawingCrs: CrsChoice | null;
  /** Site centre `[lon, lat]`, used to resolve an automatic UTM choice. */
  siteLngLat: Vec2;
}

import { CHORD_TOL_M } from "../cad/constants";

/**
 * Turns a CRS choice into its stored, resolved form.
 * @param choice - The choice.
 * @param def - Its resolved definition.
 * @returns The choice itself, or the EPSG code an automatic UTM choice resolved to.
 */
function resolvedChoice(choice: CrsChoice, def: CrsDef): ResolvedCrs {
  if (choice.kind !== "auto-utm") return choice;
  return def.code === null
    ? { kind: "custom", proj4: def.proj4, wkt: def.wkt }
    : { kind: "epsg", code: def.code };
}

/**
 * Builds the map from file coordinates to the file CRS in metres.
 * @param opts - The placement options.
 * @param fileDef - The file's resolved CRS.
 * @returns The point map and the angle (radians) added to every direction.
 */
function placementMap(
  opts: PlaceOptions,
  fileDef: CrsDef,
): { place: (p: Vec2) => Vec2; turn: number } {
  const k = METRES_PER_UNIT[opts.units];
  const placement = opts.placement;
  if (placement.kind === "as-is") {
    return { place: k === 1 ? (p) => p : (p) => [p[0] * k, p[1] * k], turn: 0 };
  }
  const frame = createLocalFrame(fileDef, "m", {
    kind: "point",
    easting: placement.easting,
    northing: placement.northing,
    rotationDeg: placement.rotationDeg,
    crsKey: crsKeyOf(fileDef),
  });
  return {
    place: (p) => frame.localToProjected([p[0] * k, p[1] * k]),
    turn: (-placement.rotationDeg * Math.PI) / 180,
  };
}

/**
 * Places an entity without reprojection: a similarity, so arcs and bulges stay exact.
 * @param e - The entity in file units.
 * @param place - The point map.
 * @param k - Metres per file unit.
 * @param turn - The angle added to every direction.
 * @returns The placed entity.
 */
function placeExact(e: DrawEntity, place: (p: Vec2) => Vec2, k: number, turn: number): DrawEntity {
  const { id, layer, style } = e;
  switch (e.type) {
    case "line":
      return { id, layer, style, type: "line", a: place(e.a), b: place(e.b) };
    case "arc":
      return {
        id,
        layer,
        style,
        type: "arc",
        c: place(e.c),
        r: e.r * k,
        start: normAngle(e.start + turn),
        end: normAngle(e.end + turn),
      };
    case "circle":
      return { id, layer, style, type: "circle", c: place(e.c), r: e.r * k };
    case "polyline": {
      const vertices: PolyVertex[] = [];
      for (const v of e.vertices) vertices.push({ p: place(v.p), bulge: v.bulge });
      return { id, layer, style, type: "polyline", vertices, closed: e.closed };
    }
    case "hatch":
      return {
        ...e,
        loops: e.loops.map((loop) => loop.map((v) => ({ p: place(v.p), bulge: v.bulge }))),
        angle: normAngle(e.angle + turn),
      };
    case "text":
      return {
        id,
        layer,
        style,
        type: "text",
        at: place(e.at),
        height: e.height * k,
        rotation: normAngle(e.rotation + turn),
        text: e.text,
      };
    case "dimension":
      // readDxf never produces dimensions.
      return e;
  }
}

/**
 * Reprojects a placed entity point by point; arcs, circles and bulged segments are tessellated
 * to {@link CHORD_TOL_M} (1 mm) first, and text turns with the local grid convergence. Text
 * height is kept and dimensions are returned unchanged.
 * @param e - The placed entity, in source CRS metres.
 * @param project - The map from the source CRS to the target coordinates.
 * @returns The reprojected entity (a polyline for arcs and circles).
 */
export function reproject(e: DrawEntity, project: (p: Vec2) => Vec2): DrawEntity {
  const { id, layer, style } = e;
  const polyline = (pts: readonly Vec2[], closed: boolean): DrawEntity => {
    const vertices: PolyVertex[] = [];
    for (const p of pts) vertices.push({ p: project(p), bulge: 0 });
    return { id, layer, style, type: "polyline", vertices, closed };
  };
  switch (e.type) {
    case "line":
      return { id, layer, style, type: "line", a: project(e.a), b: project(e.b) };
    case "arc":
      return polyline(tessellate(arcSeg(e.c, e.r, e.start, e.end, true), CHORD_TOL_M), false);
    case "circle": {
      const pts = tessellate(arcSeg(e.c, e.r, 0, 0, true), CHORD_TOL_M);
      pts.pop();
      return polyline(pts, true);
    }
    case "polyline": {
      const pts: Vec2[] = [];
      const n = e.vertices.length;
      for (let i = 0; i < n; i++) {
        const v = e.vertices[i];
        if (!v) continue;
        pts.push(v.p);
        const next = e.vertices[(i + 1) % n];
        if (v.bulge === 0 || !next || (!e.closed && i === n - 1)) continue;
        const curve = tessellate(bulgeToArc(v.p, next.p, v.bulge), CHORD_TOL_M);
        for (let j = 1; j + 1 < curve.length; j++) pts.push(curve[j] ?? v.p);
      }
      return polyline(pts, e.closed);
    }
    case "hatch": {
      const loops = e.loops.map((loop) => {
        const pts: PolyVertex[] = [];
        const n = loop.length;
        for (let i = 0; i < n; i++) {
          const v = loop[i];
          if (!v) continue;
          pts.push({ p: project(v.p), bulge: 0 });
          const next = loop[(i + 1) % n];
          if (v.bulge === 0 || !next) continue;
          const curve = tessellate(bulgeToArc(v.p, next.p, v.bulge), CHORD_TOL_M);
          for (let j = 1; j + 1 < curve.length; j++) {
            const q = curve[j];
            if (q) pts.push({ p: project(q), bulge: 0 });
          }
        }
        return pts;
      });
      return { ...e, loops };
    }
    case "text": {
      const q0 = project(e.at);
      const q1 = project([e.at[0] + Math.cos(e.rotation), e.at[1] + Math.sin(e.rotation)]);
      const rotation = normAngle(Math.atan2(q1[1] - q0[1], q1[0] - q0[0]));
      return { id, layer, style, type: "text", at: q0, height: e.height, rotation, text: e.text };
    }
    case "dimension":
      // readDxf never produces dimensions.
      return e;
  }
}

/**
 * Places a read survey as the drawing's reference: file units are scaled to metres, a local
 * placement is undone (the inverse of `createLocalFrame` with the same base point and
 * rotation), and when the drawing has a different CRS every point is carried through WGS 84
 * lon/lat into it, with arcs, circles and bulged segments tessellated to 1 mm first. A metre
 * file placed as-is without reprojection shares `read.entities` (both are immutable).
 *
 * @param read - The result of `readDxf`.
 * @param fileName - The file's name, kept for display.
 * @param opts - Units, placement and CRSs.
 * @returns The reference, in drawing-CRS metres; its `crs` is the drawing's when reprojected,
 *   otherwise the file's, resolved; `approximate` is also set when reprojected.
 * @throws NonMetricCrsError when a CRS is geographic or not in metres; Error when a CRS is not
 *   in the catalogue or cannot be parsed.
 */
export function placeReference(
  read: ReadDxfResult,
  fileName: string,
  opts: PlaceOptions,
): SurveyReference {
  const fileDef = resolveCrs(opts.fileCrs, opts.siteLngLat);
  const drawingDef = opts.drawingCrs ? resolveCrs(opts.drawingCrs, opts.siteLngLat) : null;
  const reprojecting = drawingDef !== null && crsKeyOf(drawingDef) !== crsKeyOf(fileDef);
  const { place, turn } = placementMap(opts, fileDef);
  const k = METRES_PER_UNIT[opts.units];
  let entities: DrawEntity[] = read.entities;
  if (opts.placement.kind !== "as-is" || k !== 1) {
    entities = [];
    for (const e of read.entities) entities.push(placeExact(e, place, k, turn));
  }
  let crs = resolvedChoice(opts.fileCrs, fileDef);
  if (reprojecting && opts.drawingCrs) {
    const from = createProjector(fileDef);
    const to = createProjector(drawingDef);
    const project = (p: Vec2): Vec2 => to.forward(from.inverse(p));
    const placed = entities;
    entities = [];
    for (const e of placed) entities.push(reproject(e, project));
    crs = resolvedChoice(opts.drawingCrs, drawingDef);
  }
  return {
    fileName,
    crs,
    units: opts.units,
    placement: opts.placement,
    layers: read.layers.map((l) => ({ name: l.name, color: l.color, on: true })),
    entities,
    approximate: read.approximate || reprojecting,
    skipped: read.skipped,
  };
}
