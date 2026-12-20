/**
 * Builds the CadScene IR from source layers, export settings, the local frame and the site.
 * @packageDocumentation
 */

import { cadColor } from "../cad/color";
import { lineweightFor } from "../cad/lineweight";
import { DXF_NAME_MAX, layerNameFor, truncateText } from "../cad/names";
import { crsKeyOf } from "../crs/epsg-catalog";
import type { LocalFrame } from "../crs/local-frame";
import { resolveCrs } from "../crs/projector";
import type { Drawing, ResolvedCrs } from "../draw/types";
import { appendAll } from "../geom/append";
import type {
  CadDimStyle,
  CadEntity,
  CadLayer,
  CadScene,
  ExportSettings,
  SiteBoundary,
  SourceLayer,
  Vec2,
} from "../types";
import { drawingToScene, referenceToScene, type DrawingScene } from "./cad-entities";
import { exportLayer, type LayerPlan, type SceneSink } from "./export-layer";
import { openRing } from "./geometry";
import { labelHeight } from "./labels";
import { referenceEntities } from "./markers";

/** A georeferenced raster written next to the DXF (PNG or JPEG only; WebP is never referenced). */
export interface CadImageRef {
  /** Path of the image relative to the DXF. */
  path: string;
  /** Lower-left corner in local coordinates. */
  origin: Vec2;
  /** Image width in pixels. */
  widthPx: number;
  /** Image height in pixels. */
  heightPx: number;
  /** Size of one pixel in drawing units. */
  pixelSize: number;
  /** True for formats with an alpha channel (PNG), so the IMAGE shows its transparency. */
  transparent?: boolean;
}

/** Inputs for {@link buildScene}. */
export interface BuildSceneInput {
  /** Source layers; only those included in `settings.layers` are exported, in this order. */
  layers: readonly SourceLayer[];
  /** Export settings: per-layer options, clip mode and drawing units. */
  settings: ExportSettings;
  /** The local frame that maps WGS84 to drawing coordinates (and holds the base point). */
  frame: LocalFrame;
  /** The resolved site: clip area, boundary kind and drawing scale. */
  boundary: SiteBoundary;
  /** Rasters to reference on the `IMAGES` layer. */
  images: readonly CadImageRef[];
  /** The CAD drawing to export with the layers, or `null` (the default) for none. */
  drawing?: Drawing | null;
  /** Whether the drawing's survey reference is exported too (default `false`). */
  includeReference?: boolean;
}

/** Fixed layers for plugin-generated content. */
const BOUNDARY_LAYER: CadLayer = {
  name: "BOUNDARY",
  color: { trueColor: 0xff0000, aci: 1 },
  lineweight: 35,
};
const SHEET_LAYER: CadLayer = {
  name: "SHEET",
  color: { trueColor: null, aci: 7 },
  lineweight: 50,
};
const REFERENCE_LAYER: CadLayer = {
  name: "00_REFERENCE",
  color: { trueColor: 0xff0000, aci: 1 },
  lineweight: 18,
};
const IMAGES_LAYER: CadLayer = {
  name: "IMAGES",
  color: { trueColor: null, aci: 7 },
  lineweight: 0,
};

function geometryKinds(g: unknown, out: Set<string>): Set<string> {
  if (typeof g !== "object" || g === null) return out;
  const { type, geometries } = g as { type?: unknown; geometries?: unknown };
  if (type === "Point" || type === "MultiPoint") out.add("point");
  else if (type === "LineString" || type === "MultiLineString") out.add("line");
  else if (type === "Polygon" || type === "MultiPolygon") out.add("polygon");
  else if (Array.isArray(geometries)) for (const child of geometries) geometryKinds(child, out);
  return out;
}

function companionName(base: string, suffix: string, used: Set<string>): string {
  return layerNameFor(`${truncateText(base, DXF_NAME_MAX - suffix.length)}${suffix}`, used);
}

function cadLayers(plan: LayerPlan): CadLayer[] {
  const lineweight = lineweightFor(plan.source.style.strokeWidthPx);
  const color = plan.colors.line;
  const layers: CadLayer[] = [{ name: plan.name, color, lineweight }];
  if (plan.textLayer !== null) layers.push({ name: plan.textLayer, color, lineweight });
  if (plan.fillLayer !== null) {
    layers.push({ name: plan.fillLayer, color: plan.colors.fill, lineweight });
  }
  if (plan.meshLayer !== null) {
    layers.push({ name: plan.meshLayer, color: plan.colors.mesh, lineweight });
  }
  return layers;
}

function planLayers(input: BuildSceneInput, used: Set<string>): LayerPlan[] {
  const included = input.layers.flatMap((source) => {
    const options = input.settings.layers[source.id];
    return options?.include ? [{ source, options }] : [];
  });
  // User layers are named first so they keep their names; companions yield on collision.
  const named = included.map((l) => ({
    ...l,
    name: layerNameFor(l.source.name, used),
  }));
  return named.map(({ source, options, name }, index) => {
    const { style } = source;
    const hasPolygons = source.features.some((f) =>
      geometryKinds(f.geometry, new Set()).has("polygon"),
    );
    const wantsFill = style.fillColor !== null && hasPolygons && source.terrainMesh === undefined;
    const wantsMesh =
      options.export3d &&
      source.extrusion !== undefined &&
      hasPolygons &&
      source.terrainMesh === undefined;
    return {
      source,
      options,
      name,
      textLayer: options.labelField === null ? null : companionName(name, "-TEXT", used),
      fillLayer: wantsFill ? companionName(name, "-FILL", used) : null,
      meshLayer: wantsMesh ? companionName(name, "-3D", used) : null,
      // Outlines take the map's stroke colour; only the -FILL layer takes the fill.
      colors: {
        line: cadColor(style.strokeColor, index),
        fill: cadColor(style.fillColor, index, false),
        mesh: cadColor(source.extrusion?.color ?? null, index, false),
      },
    };
  });
}

function outline(area: SiteBoundary["area"], layer: string): CadEntity[] {
  return (area ?? []).flatMap((rings) =>
    rings.map((ring): CadEntity => {
      return {
        kind: "polyline",
        layer,
        points: openRing(ring).map((p) => [p[0], p[1], 0]),
        closed: true,
        is3d: false,
      };
    }),
  );
}

/**
 * Tells whether stored entities are in the export CRS.
 * @param crs - The entities' CRS, or `null` when unknown.
 * @param frame - The local frame of the export.
 * @returns `true` when the CRS is unknown or resolves to the frame's CRS.
 * @throws Error when the CRS cannot be resolved.
 */
function crsMatches(crs: ResolvedCrs | null, frame: LocalFrame): boolean {
  return crs === null || crsKeyOf(resolveCrs(crs, [0, 0])) === crsKeyOf(frame.crs);
}

/**
 * Converts the drawing, and its reference when asked, after the map layers.
 * @param input - The scene inputs; `input.drawing` is not `null`.
 * @param drawing - The drawing.
 * @param used - Lower-cased DXF layer names already taken.
 * @returns The drawing's (then the reference's) layers, entities and warnings.
 * @throws Error when a CRS cannot be resolved or parsed.
 */
function drawingParts(input: BuildSceneInput, drawing: Drawing, used: Set<string>): DrawingScene[] {
  const { frame, boundary, settings } = input;
  const scale = boundary.drawingScale;
  const parts = [
    drawingToScene(
      drawing,
      frame,
      crsMatches(drawing.crs, frame),
      boundary,
      settings.clipMode,
      scale,
      used,
    ),
  ];
  const ref = drawing.reference;
  if (input.includeReference && ref) {
    parts.push(
      referenceToScene(
        ref,
        frame,
        crsMatches(ref.crs, frame),
        boundary,
        settings.clipMode,
        scale,
        used,
        drawing.dimStyle,
      ),
    );
  }
  return parts;
}

/**
 * Scales the drawing's dimension style from paper millimetres to drawing units, with DIMLFAC
 * set so that recomputed values read in metres.
 * @param input - The scene inputs (for the frame's units).
 * @param drawing - The drawing.
 * @param paperUnit - Drawing units per paper millimetre.
 * @returns The `GCAD` dimension style.
 */
function cadDimStyle(input: BuildSceneInput, drawing: Drawing, paperUnit: number): CadDimStyle {
  const s = drawing.dimStyle;
  return {
    textHeight: s.textHeight * paperUnit,
    arrowSize: s.arrowSize * paperUnit,
    extOffset: s.extOffset * paperUnit,
    extBeyond: s.extBeyond * paperUnit,
    decimals: s.decimals,
    linearFactor: 1 / input.frame.unitsPerMeter,
  };
}

/**
 * Builds the CAD scene from source layers, drawing objects, site boundary and image references.
 *
 * One `CadLayer` per included layer, plus `-TEXT` (label field set), `-FILL` (fill colour,
 * polygons present) and `-3D` (the map extrudes the polygons and `export3d` is on: one closed
 * mesh per clipped polygon, see `exportLayer`) companions; hatches are opaque unless the style
 * has a literal fill opacity below 1. With `keepMapColours` on, a feature whose map colour is
 * data-driven and differs from its layer's colour gets that colour on its own entities (see
 * `exportLayer`). Features are converted to local geometry, clipped to the site, then written
 * as plain entities, marker-block inserts or per-feature blocks with invisible attributes.
 * Broken features are skipped and counted per layer and reason as
 * `Skipped <n> features in <DXF layer name>: <reason>` (reasons: see `SkipReason` in
 * geometry.ts), and self-intersecting polygons are exported unfilled with a note line
 * `Exported <n> self-intersecting polygons in <DXF layer name> without fill`; a layer with
 * nothing left after clipping is reported as
 * `<DXF layer name>: no features inside the boundary`. Fixed layers `BOUNDARY` or `SHEET`,
 * `00_REFERENCE` (base point set) follow the user layers; `IMAGES` (images given) holds the IMAGE
 * entities, which come before every vector entity so that they are drawn underneath.
 *
 * A drawing (when given) follows the map layers with its exact entities and dimensions (see
 * `drawingToScene`), then its survey reference on `XREF-` layers when `includeReference` is set;
 * their warnings are added to the skipped lines once each, and the scene gets the `GCAD`
 * dimension style. `paperUnit` is always set from the drawing scale and units.
 *
 * @param input - Layers, settings, frame, site boundary and image references.
 * @returns The scene, with `units` taken from the settings.
 * @throws Error for unexpected failures (bugs) and when the drawing's or reference's CRS
 *   cannot be resolved; invalid geometry never throws.
 */
export function buildScene(input: BuildSceneInput): CadScene {
  const { frame, boundary, settings, images } = input;
  const ctx: SceneSink = {
    frame,
    boundary,
    clipMode: settings.clipMode,
    textHeight: labelHeight(boundary.drawingScale, frame.unitsPerMeter),
    blockNames: new Set(),
    blocks: [],
    entities: [],
  };
  const used = new Set<string>();
  const plans = planLayers(input, used);
  const layers = plans.flatMap(cadLayers);
  const skipped = plans.flatMap((plan) => exportLayer(plan, ctx));
  const drawing = input.drawing ?? null;
  for (const part of drawing ? drawingParts(input, drawing, used) : []) {
    appendAll(layers, part.layers);
    appendAll(ctx.entities, part.entities);
    for (const w of part.warnings) if (!skipped.includes(w)) skipped.push(w);
  }

  if (boundary.area !== null && boundary.kind !== "none") {
    const layer = boundary.kind === "paper" ? SHEET_LAYER : BOUNDARY_LAYER;
    layers.push(layer);
    appendAll(ctx.entities, outline(boundary.area, layer.name));
  }
  if (frame.basePoint.kind === "point") {
    layers.push(REFERENCE_LAYER);
    appendAll(
      ctx.entities,
      referenceEntities(
        REFERENCE_LAYER.name,
        frame.basePoint.rotationDeg,
        frame.unitsPerMeter,
        ctx.textHeight,
      ),
    );
  }
  // Images come first: CAD programs draw in database order, so later vectors stay on top.
  const imageEntities: CadEntity[] = [];
  if (images.length > 0) {
    layers.push(IMAGES_LAYER);
    for (const image of images) {
      imageEntities.push({ kind: "image", layer: IMAGES_LAYER.name, ...image });
    }
  }
  const entities = [...imageEntities, ...ctx.entities];

  const paperUnit = (boundary.drawingScale / 1000) * frame.unitsPerMeter;
  const scene: CadScene = {
    units: settings.units,
    layers,
    blocks: ctx.blocks,
    entities,
    skipped,
    paperUnit,
  };
  return drawing ? { ...scene, dimStyle: cadDimStyle(input, drawing, paperUnit) } : scene;
}
