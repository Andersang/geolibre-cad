/**
 * Turns the CAD drawing and its survey reference into exact CadScene entities: lines, true
 * arcs and circles, bulged polylines, text and true dimensions, in local drawing units.
 * @packageDocumentation
 */

import { intersection } from "polygon-clipping";
import { CHORD_TOL_M, ZERO_LAYER } from "../cad/constants";
import { DXF_NAME_MAX, layerNameFor, truncateText } from "../cad/names";
import { clipSegsToBoundary, insideBoundary } from "../clip/clip-arcs";
import type { CrsDef } from "../crs/epsg-catalog";
import type { LocalFrame } from "../crs/local-frame";
import { createProjector, resolveCrs } from "../crs/projector";
import { dimensionDisplay, dimensionText, measureDimension } from "../draw/dim/dimension";
import { normAngle } from "../draw/geom/angle";
import { entitySegments, loopSegments, segmentsToPolyline, type Seg } from "../draw/geom/segments";
import { tessellate } from "../draw/geom/tessellate";
import { applyToEntity, translation, type Similarity } from "../draw/geom/transform";
import { DEFAULT_DIM_STYLE } from "../draw/model";
import { toClippingMulti } from "../geom/clipping-input";
import type {
  DimensionDef,
  DimStyle,
  DrawEntity,
  Drawing,
  EntityStyle,
  ResolvedCrs,
  SurveyReference,
} from "../draw/types";
import { reproject } from "../import/place";
import type {
  CadColor,
  CadEntity,
  CadEntityStyle,
  CadLayer,
  ClipMode,
  LocalMultiPolygon,
  SiteBoundary,
  Vec2,
} from "../types";

/** The end of the warning given when arcs had to be tessellated for a CRS mismatch. */
export const ARC_APPROXIMATION_SUFFIX = ": arcs were converted to short segments.";

/** Layer-name prefix of the survey reference's layers. */
const REFERENCE_PREFIX = "XREF-";

/** ACI value meaning ByLayer. */
const BY_LAYER_COLOR: CadColor = { aci: 256, trueColor: null };

/** DXF lineweight meaning ByLayer. */
const BY_LAYER_LINEWEIGHT = -1;

/** DXF lineweight meaning the default. */
const DEFAULT_LINEWEIGHT = -3;

/** Radians to degrees. */
const DEG = 180 / Math.PI;

/** Layers, entities and warnings produced from a drawing or a reference. */
export interface DrawingScene {
  layers: CadLayer[];
  entities: CadEntity[];
  warnings: string[];
}

/** Per-call conversion settings. */
interface Context {
  /** Maps a drawing entity (CRS metres) to local drawing units. */
  toLocal: (e: DrawEntity) => DrawEntity;
  /** The clip area, or `null` for none. */
  area: LocalMultiPolygon | null;
  clipMode: ClipMode;
  dimStyle: DimStyle;
  /** The scale denominator times units per metre, for dimension layout in local units. */
  displayScale: number;
  /** Drawing units per metre, for tessellating clipped hatches. */
  unitsPerMeter: number;
}

/**
 * Names a CRS for a warning.
 * @param def - The CRS.
 * @returns `EPSG:<code>`, or the CRS name for a custom definition.
 */
function crsLabel(def: CrsDef): string {
  return def.code === null ? def.name : `EPSG:${String(def.code)}`;
}

/**
 * Builds the warning for a drawing whose CRS differs from the export CRS.
 * @param from - The drawing's (or reference's) CRS.
 * @param to - The export CRS.
 * @returns The warning line.
 */
function mismatchWarning(from: CrsDef, to: CrsDef): string {
  const what = `Drawing CRS ${crsLabel(from)} differs from export CRS ${crsLabel(to)}`;
  return `${what}${ARC_APPROXIMATION_SUFFIX}`;
}

/**
 * Builds the exact map from projected metres to local units: the frame's similarity
 * `R(rotation)·(p − base)·unitsPerMeter`, applied as a shift and then a turn and scale so that
 * large coordinates keep their precision. Arcs stay arcs and their angles turn with the frame.
 * @param frame - The local frame.
 * @returns The entity map.
 */
function exactToLocal(frame: LocalFrame): (e: DrawEntity) => DrawEntity {
  const base = frame.basePoint;
  const [bx, by, rot] =
    base.kind === "point"
      ? [base.easting, base.northing, (base.rotationDeg * Math.PI) / 180]
      : [0, 0, 0];
  const k = frame.unitsPerMeter;
  const shift = translation(-bx, -by);
  const turn: Similarity = {
    a: k * Math.cos(rot),
    b: k * Math.sin(rot),
    tx: 0,
    ty: 0,
    mirror: false,
  };
  return (e) => applyToEntity(applyToEntity(e, shift), turn);
}

/**
 * Gives the local direction of a CRS direction at a point.
 * @param p - The point in the source CRS.
 * @param angle - The direction in radians.
 * @param project - The map to local coordinates.
 * @returns The direction in local coordinates, in `[0, 2π)`.
 */
function mapDirection(p: Vec2, angle: number, project: (q: Vec2) => Vec2): number {
  const q0 = project(p);
  const q1 = project([p[0] + Math.cos(angle), p[1] + Math.sin(angle)]);
  return normAngle(Math.atan2(q1[1] - q0[1], q1[0] - q0[0]));
}

/**
 * Carries a dimension through a non-similar map point by point.
 * @param d - The dimension in the source CRS.
 * @param project - The map to local coordinates.
 * @param k - Local units per metre.
 * @returns The dimension in local coordinates.
 */
function reprojectDimension(d: DimensionDef, project: (q: Vec2) => Vec2, k: number): DimensionDef {
  switch (d.kind) {
    case "linear":
      return {
        ...d,
        p1: project(d.p1),
        p2: project(d.p2),
        at: project(d.at),
        rotation: mapDirection(d.at, d.rotation, project),
      };
    case "aligned":
      return { ...d, p1: project(d.p1), p2: project(d.p2), at: project(d.at) };
    case "angular":
      return {
        ...d,
        vertex: project(d.vertex),
        p1: project(d.p1),
        p2: project(d.p2),
        at: project(d.at),
      };
    case "radius":
    case "diameter":
      return { ...d, c: project(d.c), r: d.r * k, angle: mapDirection(d.c, d.angle, project) };
  }
}

/**
 * Builds the approximate map for a drawing in another CRS: every point goes through WGS 84
 * into the frame, with arcs, circles and bulges tessellated to 1 mm first.
 * @param frame - The local frame.
 * @param from - The drawing's CRS.
 * @returns The entity map.
 */
function reprojectedToLocal(frame: LocalFrame, from: CrsDef): (e: DrawEntity) => DrawEntity {
  const projector = createProjector(from);
  const project = (p: Vec2): Vec2 => frame.toLocal(projector.inverse(p));
  const k = frame.unitsPerMeter;
  return (e) => {
    if (e.type === "dimension") return { ...e, dim: reprojectDimension(e.dim, project, k) };
    const out = reproject(e, project);
    return out.type === "text" ? { ...out, height: out.height * k } : out;
  };
}

/**
 * Turns a drawing entity style into a CAD entity style.
 * @param style - The style; `null` fields are ByLayer.
 * @returns ACI 256, linetype `ByLayer` and lineweight -1 for ByLayer fields.
 */
function cadStyle(style: EntityStyle): CadEntityStyle {
  return {
    color: style.color ?? BY_LAYER_COLOR,
    linetype: style.linetype ?? "ByLayer",
    lineweight: style.lineweight ?? BY_LAYER_LINEWEIGHT,
  };
}

/**
 * Gives a dimension's text override: an empty override counts as none.
 * @param d - The dimension.
 * @returns The override, or `null`.
 */
function overrideOf(d: DimensionDef): string | null {
  return d.text === "" ? null : d.text;
}

/**
 * Gives the text the app shows for a dimension: the measured value in metres (or degrees), or
 * the override with each `<>` replaced by that value.
 * @param d - The dimension in CRS metres, as stored in the drawing.
 * @param style - The dimension style.
 * @returns The text.
 */
function shownText(d: DimensionDef, style: DimStyle): string {
  const measured = dimensionText({ ...d, text: null }, style);
  const override = overrideOf(d);
  return override === null ? measured : override.replaceAll("<>", measured);
}

/**
 * Writes a local entity as it is.
 * @param e - The entity in local units.
 * @param source - The same entity in CRS metres, as stored in the drawing.
 * @param layer - The DXF layer name.
 * @param ctx - The conversion settings.
 * @returns The CAD entity.
 */
function direct(e: DrawEntity, source: DrawEntity, layer: string, ctx: Context): CadEntity {
  const style = cadStyle(e.style);
  switch (e.type) {
    case "line":
      return { kind: "line", layer, a: e.a, b: e.b, style };
    case "arc":
      return {
        kind: "arc",
        layer,
        c: e.c,
        r: e.r,
        startDeg: e.start * DEG,
        endDeg: e.end * DEG,
        style,
      };
    case "circle":
      return { kind: "circle", layer, c: e.c, r: e.r, style };
    case "polyline":
      return {
        kind: "lwpolyline",
        layer,
        vertices: e.vertices.map((v) => ({ p: v.p, bulge: v.bulge })),
        closed: e.closed,
        style,
      };
    case "text":
      return {
        kind: "text",
        layer,
        at: e.at,
        text: e.text,
        height: e.height,
        rotationDeg: e.rotation * DEG,
        style,
      };
    case "dimension": {
      const display = dimensionDisplay(e.dim, ctx.dimStyle, ctx.displayScale);
      const { text } = display;
      return {
        kind: "dimension",
        layer,
        dim: e.dim,
        measurement: measureDimension(e.dim),
        text: overrideOf(e.dim),
        graphics: {
          lines: display.lines,
          arrows: display.arrows,
          text: {
            at: text.at,
            height: text.height,
            rotationDeg: text.rotation * DEG,
            value: source.type === "dimension" ? shownText(source.dim, ctx.dimStyle) : text.value,
          },
        },
        style,
      };
    }
    case "hatch":
      return {
        kind: "hatch",
        layer,
        rings: [],
        loops: e.loops.map((loop) => loop.map((v) => ({ p: v.p, bulge: v.bulge }))),
        pattern: { pattern: e.pattern, scale: e.scale, angleDeg: e.angle * DEG },
        style,
      };
  }
}

/**
 * Tessellates a CAD hatch entity's bulged loops into closed rings and clips them against `area`.
 */
function clipHatchEntity(
  e: Extract<DrawEntity, { type: "hatch" }>,
  layer: string,
  area: LocalMultiPolygon,
  clipMode: ClipMode,
  chordTol: number,
): CadEntity[] {
  const rings = e.loops.map((loop) => {
    const pts: Vec2[] = [];
    for (const seg of loopSegments(loop)) {
      const run = tessellate(seg, chordTol);
      for (const p of run.slice(pts.length === 0 ? 0 : 1)) pts.push(p);
    }
    const first = pts[0];
    if (first && pts.length > 1) pts[pts.length - 1] = first;
    return pts;
  });
  if (rings.length === 0) return [];
  let clipped;
  try {
    clipped = intersection(toClippingMulti([rings]), toClippingMulti(area));
  } catch {
    return [];
  }
  if (clipped.length === 0) return [];
  const style = cadStyle(e.style);
  const pattern = { pattern: e.pattern, scale: e.scale, angleDeg: e.angle * DEG };
  if (clipMode === "intersecting") {
    return [
      {
        kind: "hatch",
        layer,
        rings: [],
        loops: e.loops.map((loop) => loop.map((v) => ({ p: v.p, bulge: v.bulge }))),
        pattern,
        style,
      },
    ];
  }
  return clipped.map((poly) => ({
    kind: "hatch",
    layer,
    rings: poly.map((ring) => ring.map(([x, y]): Vec2 => [x, y])),
    pattern,
    style,
  }));
}

/**
 * Writes a clipped chain as a line, an arc or an open bulged polyline.
 * @param chain - The chain in local units.
 * @param layer - The DXF layer name.
 * @param style - The entity style.
 * @returns The CAD entity.
 */
function chainEntity(chain: readonly Seg[], layer: string, style: CadEntityStyle): CadEntity {
  const [only] = chain;
  if (chain.length === 1 && only?.kind === "line") {
    return { kind: "line", layer, a: only.a, b: only.b, style };
  }
  if (chain.length === 1 && only?.kind === "arc") {
    const [start, end] = only.ccw ? [only.start, only.end] : [only.end, only.start];
    return {
      kind: "arc",
      layer,
      c: only.c,
      r: only.r,
      startDeg: start * DEG,
      endDeg: end * DEG,
      style,
    };
  }
  const vertices = segmentsToPolyline(chain, false);
  return { kind: "lwpolyline", layer, vertices, closed: false, style };
}

/**
 * Lists the points that must lie inside the boundary for a dimension to be kept.
 * @param d - The dimension.
 * @returns Its defining points; for a radius also the rim point it points at, for a diameter
 *   both rim points.
 */
function definingPoints(d: DimensionDef): Vec2[] {
  switch (d.kind) {
    case "linear":
    case "aligned":
      return [d.p1, d.p2];
    case "angular":
      return [d.vertex, d.p1, d.p2];
    case "radius":
    case "diameter": {
      const u: Vec2 = [Math.cos(d.angle) * d.r, Math.sin(d.angle) * d.r];
      const rim: Vec2 = [d.c[0] + u[0], d.c[1] + u[1]];
      if (d.kind === "radius") return [d.c, rim];
      return [d.c, rim, [d.c[0] - u[0], d.c[1] - u[1]]];
    }
  }
}

/**
 * Converts and clips the entities on exported layers.
 * @param entities - The entities in CRS metres.
 * @param layerNames - Drawing layer name to DXF layer name, for exported layers only.
 * @param ctx - The conversion settings.
 * @returns The CAD entities and the number of dimensions left out by the boundary.
 */
function convertEntities(
  entities: readonly DrawEntity[],
  layerNames: ReadonlyMap<string, string>,
  ctx: Context,
): { entities: CadEntity[]; droppedDims: number } {
  const out: CadEntity[] = [];
  let droppedDims = 0;
  for (const source of entities) {
    const layer = layerNames.get(source.layer);
    if (layer === undefined) continue;
    const e = ctx.toLocal(source);
    const area = ctx.area;
    if (area === null) {
      out.push(direct(e, source, layer, ctx));
      continue;
    }
    if (e.type === "text") {
      if (insideBoundary(e.at, area)) out.push(direct(e, source, layer, ctx));
      continue;
    }
    if (e.type === "dimension") {
      const inside = definingPoints(e.dim).every((p) => insideBoundary(p, area));
      if (inside) out.push(direct(e, source, layer, ctx));
      else droppedDims += 1;
      continue;
    }
    if (e.type === "hatch") {
      out.push(...clipHatchEntity(e, layer, area, ctx.clipMode, CHORD_TOL_M * ctx.unitsPerMeter));
      continue;
    }
    const segs = entitySegments(e);
    const chains = clipSegsToBoundary(segs, area, ctx.clipMode);
    const [first] = chains;
    const whole =
      chains.length === 1 && first?.length === segs.length && first.every((s, i) => s === segs[i]);
    if (whole) out.push(direct(e, source, layer, ctx));
    else for (const chain of chains) out.push(chainEntity(chain, layer, cadStyle(e.style)));
  }
  return { entities: out, droppedDims };
}

/**
 * Builds the conversion settings for entities stored in a CRS.
 * @param crs - The entities' CRS, or `null` when unknown (treated as matching).
 * @param matches - Whether that CRS is the export CRS.
 * @param frame - The local frame.
 * @param boundary - The site, or `null` for no clipping.
 * @param clipMode - The clip mode.
 * @param dimStyle - The dimension style.
 * @param drawingScale - The scale denominator.
 * @returns The context and the CRS-mismatch warning, if any.
 * @throws Error when the CRS cannot be resolved or parsed.
 */
function contextFor(
  crs: ResolvedCrs | null,
  matches: boolean,
  frame: LocalFrame,
  boundary: SiteBoundary | null,
  clipMode: ClipMode,
  dimStyle: DimStyle,
  drawingScale: number,
): { ctx: Context; warnings: string[] } {
  const from = matches || crs === null ? null : resolveCrs(crs, [0, 0]);
  return {
    ctx: {
      toLocal: from === null ? exactToLocal(frame) : reprojectedToLocal(frame, from),
      area: boundary?.area ?? null,
      clipMode,
      dimStyle,
      displayScale: drawingScale * frame.unitsPerMeter,
      unitsPerMeter: frame.unitsPerMeter,
    },
    warnings: from === null ? [] : [mismatchWarning(from, frame.crs)],
  };
}

/**
 * Adds the boundary warning for dimensions left out.
 * @param warnings - The warnings so far.
 * @param dropped - How many dimensions were left out.
 * @returns The warnings.
 */
function withDroppedDims(warnings: string[], dropped: number): string[] {
  if (dropped > 0)
    warnings.push(`${String(dropped)} dimensions outside the boundary were left out.`);
  return warnings;
}

/**
 * Converts the drawing into scene layers and entities. Only layers that are on are exported
 * (locking does not matter); each takes its ACI colour, linetype and lineweight, and its name
 * goes through `layerNameFor`, except that layer "0" stays DXF layer "0". Entity styles that
 * are ByLayer become ACI 256, linetype `ByLayer` and lineweight -1. A dimension's picture shows
 * the app's text (metres, or the override with `<>` filled in; an empty override is none).
 *
 * With a matching CRS every entity goes through the frame's similarity, so arcs stay arcs,
 * bulges are kept and arc and text angles turn with the frame; otherwise every point is carried
 * through WGS 84 into the frame, arcs are tessellated to 1 mm and the warning
 * `Drawing CRS <a> differs from export CRS <b>: arcs were converted to short segments.` is
 * given. With a boundary, curves are cut exactly at it (a clipped circle becomes arcs, a
 * clipped closed polyline open pieces), text is kept when its insertion point is inside and a
 * dimension when all its defining points are; others are counted in
 * `<n> dimensions outside the boundary were left out.`.
 *
 * @param d - The drawing.
 * @param frame - The local frame of the export.
 * @param drawingCrsMatches - Whether the drawing's CRS is the export CRS.
 * @param boundary - The site, or `null` for no clipping.
 * @param clipMode - The clip mode.
 * @param drawingScale - The scale denominator (paper mm × scale / 1000 gives metres).
 * @param used - Lower-cased DXF layer names already taken; updated with the new names.
 * @returns The layers, entities and warnings.
 * @throws Error when the drawing's CRS cannot be resolved or parsed.
 */
export function drawingToScene(
  d: Drawing,
  frame: LocalFrame,
  drawingCrsMatches: boolean,
  boundary: SiteBoundary | null,
  clipMode: ClipMode,
  drawingScale: number,
  used = new Set<string>(),
): DrawingScene {
  const { ctx, warnings } = contextFor(
    d.crs,
    drawingCrsMatches,
    frame,
    boundary,
    clipMode,
    d.dimStyle,
    drawingScale,
  );
  const layers: CadLayer[] = [];
  const names = new Map<string, string>();
  for (const l of d.layers) {
    if (!l.on) continue;
    // Keep the drawing's layer "0" as DXF layer "0" (map layers never reserve it).
    const name = l.name === ZERO_LAYER ? ZERO_LAYER : layerNameFor(l.name, used);
    names.set(l.name, name);
    layers.push({ name, color: l.color, linetype: l.linetype, lineweight: l.lineweight });
  }
  const out = convertEntities(d.entities, names, ctx);
  return { layers, entities: out.entities, warnings: withDroppedDims(warnings, out.droppedDims) };
}

/**
 * Converts the survey reference like {@link drawingToScene}, on layers named `XREF-<name>`
 * (only layers that are on), with the default lineweight and Continuous linetype. A reference
 * in another CRS gives the same warning, naming the reference's CRS.
 *
 * @param ref - The survey reference.
 * @param frame - The local frame of the export.
 * @param refCrsMatches - Whether the reference's CRS is the export CRS.
 * @param boundary - The site, or `null` for no clipping.
 * @param clipMode - The clip mode.
 * @param drawingScale - The scale denominator.
 * @param used - Lower-cased DXF layer names already taken; updated with the new names.
 * @param dimStyle - The drawing's dimension style, for any dimensions in the reference.
 * @returns The layers, entities and warnings.
 * @throws Error when the reference's CRS cannot be resolved or parsed.
 */
export function referenceToScene(
  ref: SurveyReference,
  frame: LocalFrame,
  refCrsMatches: boolean,
  boundary: SiteBoundary | null,
  clipMode: ClipMode,
  drawingScale: number,
  used = new Set<string>(),
  dimStyle: DimStyle = DEFAULT_DIM_STYLE,
): DrawingScene {
  const { ctx, warnings } = contextFor(
    ref.crs,
    refCrsMatches,
    frame,
    boundary,
    clipMode,
    dimStyle,
    drawingScale,
  );
  const layers: CadLayer[] = [];
  const names = new Map<string, string>();
  for (const l of ref.layers) {
    if (!l.on) continue;
    const kept = truncateText(l.name, DXF_NAME_MAX - REFERENCE_PREFIX.length);
    const prefixed = `${REFERENCE_PREFIX}${kept}`;
    const name = layerNameFor(prefixed, used);
    names.set(l.name, name);
    layers.push({ name, color: l.color, lineweight: DEFAULT_LINEWEIGHT });
  }
  const out = convertEntities(ref.entities, names, ctx);
  return { layers, entities: out.entities, warnings: withDroppedDims(warnings, out.droppedDims) };
}
