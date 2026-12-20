/**
 * Exports the features of one layer into the scene: entities, blocks, labels and skip counts.
 * @packageDocumentation
 */

import { BY_BLOCK, entityColor } from "../cad/color";
import { ID_TAG } from "../cad/constants";
import { attributeTagsFor, attributeValue } from "../cad/names";
import { clipGeometry, InvalidGeometryError, type LocalGeometry } from "../clip/clip";
import { localHeight, type LocalFrame } from "../crs/local-frame";
import { mapFillPatternToCad } from "../dxf/hatch-patterns";
import { appendAll } from "../geom/append";
import type {
  CadAttribute,
  CadBlock,
  CadColor,
  CadEntity,
  ClipMode,
  LayerExportOptions,
  SiteBoundary,
  SourceLayer,
  Vec3,
} from "../types";
import {
  firstVertex,
  geometryEntities,
  toLocalGeometry,
  type HatchFill,
  type SkipReason,
} from "./geometry";
import { extrudePolygon, MAX_MESH_RECORDS } from "./extrusion";
import { labelEntity } from "./labels";
import { blockNameFor, markerBlock, markerRadius } from "./markers";
import { buildTerrainMeshes } from "./terrain-mesh";

/** One included layer with its resolved DXF names. */
export interface LayerPlan {
  source: SourceLayer;
  options: LayerExportOptions;
  /** Final DXF layer name. */
  name: string;
  /** Companion text layer, or `null` without a label field. */
  textLayer: string | null;
  /** Companion fill layer, or `null` when polygons are not hatched. */
  fillLayer: string | null;
  /** Companion layer of the 3D building meshes, or `null` when none are written. */
  meshLayer: string | null;
  /** Colours of the layer (also of its text layer), of its fill layer and of its mesh layer. */
  colors: { line: CadColor; fill: CadColor; mesh: CadColor };
}

/** A feature's own entity colours by role; an absent role stays ByLayer. */
interface FeatureColors {
  line?: CadColor;
  fill?: CadColor;
  point?: CadColor;
  extrusion?: CadColor;
}

/** Scene state shared by all layers; `blockNames`, `blocks` and `entities` are appended to. */
export interface SceneSink {
  frame: LocalFrame;
  boundary: SiteBoundary;
  clipMode: ClipMode;
  /** Label text height in drawing units. */
  textHeight: number;
  /** Lower-cased block names already taken. */
  blockNames: Set<string>;
  blocks: CadBlock[];
  entities: CadEntity[];
}

/**
 * Reads a feature's own colours, evaluating each data-driven colour role it draws once.
 * @param plan - The layer; its map colours apply only with `keepMapColours`.
 * @param feature - The feature.
 * @param clipped - The feature's clipped geometry, which decides the roles it draws.
 * @returns The colours that differ from their layer's colour.
 */
function featureColors(
  plan: LayerPlan,
  feature: GeoJSON.Feature,
  clipped: readonly LocalGeometry[],
): FeatureColors {
  const readers = plan.options.keepMapColours ? plan.source.mapColors : undefined;
  if (!readers) return {};
  const colors: FeatureColors = {};
  const draws = (type: LocalGeometry["type"]): boolean => clipped.some((g) => g.type === type);
  const set = (role: keyof FeatureColors, layerColor: CadColor, auto: boolean): void => {
    const reader = readers[role];
    const color = reader ? entityColor(reader(feature), layerColor, auto) : null;
    if (color) colors[role] = color;
  };
  if (draws("line") || draws("polygon")) set("line", plan.colors.line, true);
  if (plan.fillLayer !== null && draws("polygon")) set("fill", plan.colors.fill, false);
  if (draws("point")) set("point", plan.colors.line, true);
  if (plan.meshLayer !== null && draws("polygon")) set("extrusion", plan.colors.mesh, false);
  return colors;
}

/** Gives points, polylines and hatches their feature's colour; the list itself when it has none. */
function withColors(entities: CadEntity[], colors: FeatureColors): CadEntity[] {
  if (!colors.line && !colors.fill && !colors.point) return entities;
  return entities.map((e) => {
    const color =
      e.kind === "polyline"
        ? colors.line
        : e.kind === "hatch"
          ? colors.fill
          : e.kind === "point"
            ? colors.point
            : undefined;
    return color ? { ...e, color } : e;
  });
}

/**
 * Extrudes a feature's clipped polygons into closed meshes on the layer's mesh layer, from its
 * base to its height as the map evaluates them. Like MapLibre, a negative height or base counts
 * as the ground; an unknown height counts as 0.
 * @param plan - The layer; it writes meshes when `meshLayer` is set.
 * @param feature - The feature.
 * @param clipped - The feature's geometry after clipping to the site.
 * @param frame - The local frame, which scales heights to drawing units.
 * @param color - The feature's own extrusion colour, or `undefined` for ByLayer.
 * @returns The meshes, one per polygon (none without polygons or a mesh layer); `flat` when the
 *   feature has polygons but its height is not above its base; and the number of polygons left
 *   out because their mesh would have more than {@link MAX_MESH_RECORDS} vertices or faces.
 */
function buildingMeshes(
  plan: LayerPlan,
  feature: GeoJSON.Feature,
  clipped: readonly LocalGeometry[],
  frame: LocalFrame,
  color: CadColor | undefined,
): { meshes: CadEntity[]; flat: boolean; tooDetailed: number } {
  const none = { meshes: [], flat: false, tooDetailed: 0 };
  const { extrusion } = plan.source;
  const layer = plan.meshLayer;
  const polygons = clipped.flatMap((g) => (g.type === "polygon" ? g.polygons : []));
  if (!extrusion || layer === null || polygons.length === 0) return none;
  const base = Math.max(0, extrusion.base(feature) ?? 0);
  const top = Math.max(0, extrusion.height(feature) ?? 0);
  if (!Number.isFinite(base) || !Number.isFinite(top) || !(top > base)) {
    return { ...none, flat: true };
  }
  const meshes: CadEntity[] = [];
  let tooDetailed = 0;
  for (const rings of polygons) {
    const mesh = extrudePolygon(rings, localHeight(frame, base), localHeight(frame, top));
    const tooLarge =
      mesh.vertices.length > MAX_MESH_RECORDS || mesh.faces.length > MAX_MESH_RECORDS;
    if (tooLarge) tooDetailed++;
    else if (mesh.faces.length > 0) {
      meshes.push({ kind: "mesh", layer, ...mesh, ...(color ? { color } : {}) });
    }
  }
  return { meshes, flat: false, tooDetailed };
}

function property(feature: GeoJSON.Feature, key: string): unknown {
  const props = feature.properties;
  return props && Object.hasOwn(props, key) ? props[key] : undefined;
}

/** Reads a feature's elevation fallback in metres from `heightField`, or `0` when absent/invalid. */
function featureHeightMetres(feature: GeoJSON.Feature, heightField: string | null): number {
  if (heightField === null) return 0;
  const raw = property(feature, heightField);
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return 0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Attribute fields of a layer: the chosen fields, or all (layer fields, else property keys). */
function attributeFields(plan: LayerPlan): string[] {
  const chosen = plan.options.metadataFields;
  if (chosen !== "all") return [...new Set(chosen)];
  if (plan.source.fields.length > 0) return [...new Set(plan.source.fields)];
  return [...new Set(plan.source.features.flatMap((f) => Object.keys(f.properties ?? {})))];
}

/**
 * Exports one layer's features into the sink.
 *
 * Features are converted to local geometry and clipped; broken ones are counted per reason and
 * features clipped away entirely are dropped. Self-intersecting polygons are exported
 * as outlines without hatch and counted separately. With a mesh layer, each feature's clipped
 * polygons are also written there as closed meshes in model space (see `buildingMeshes`);
 * features whose height is not above their base, and polygons whose mesh would be too large
 * for a DXF polyface, get none and are counted. With
 * `keepMapColours` on, each feature's data-driven map colours are read once and set on its
 * outlines, hatches, meshes, points and marker inserts where they differ from the layer's
 * colour; marker blocks are then drawn ByBlock.
 *
 * @param plan - The layer and its resolved names.
 * @param ctx - The shared scene state, appended to.
 * @returns Report lines: `Skipped <n> features in <layer>: <reason>` per reason; then
 *   `<layer>: no features inside the boundary` when clipping removed every feature; then
 *   `Exported <n> self-intersecting polygons in <layer> without fill` when any; then
 *   `Skipped <n> features in <mesh layer>: height not above the base` when any; then
 *   `1 building in <mesh layer> was too detailed for a 3D mesh and was left flat.` (or
 *   `<n> buildings in <mesh layer> were too detailed for a 3D mesh and were left flat.`) when any.
 * @throws Error for unexpected failures (bugs); errors other than InvalidGeometryError from
 *   clipping propagate.
 */
export function exportLayer(plan: LayerPlan, ctx: SceneSink): string[] {
  const { frame, boundary, clipMode } = ctx;
  const { source, options, name } = plan;
  if (source.terrainMesh) {
    const built = buildTerrainMeshes(source.terrainMesh, frame, boundary, clipMode, name);
    appendAll(ctx.entities, built.meshes);
    return built.warnings;
  }
  const fields = options.metadata ? attributeFields(plan) : [];
  const tags = attributeTagsFor(fields);
  const attributeTags = options.metadata ? [...fields.map((f) => tags.get(f) ?? f), ID_TAG] : [];
  const attributes = (feature: GeoJSON.Feature, index: number): CadAttribute[] =>
    options.metadata
      ? [
          ...fields.map((f) => ({
            tag: tags.get(f) ?? f,
            value: attributeValue(property(feature, f)),
            visible: false,
          })),
          { tag: ID_TAG, value: attributeValue(feature.id ?? index), visible: false },
        ]
      : [];

  let marker: CadBlock | null = null;
  const markerName = (): string => {
    if (!marker) {
      const radius = markerRadius(
        source.style.markerSizePx,
        boundary.drawingScale,
        frame.unitsPerMeter,
      );
      // Inserts that may carry their own colour need ByBlock marker entities to show it.
      const byBlock = options.keepMapColours && source.mapColors?.point !== undefined;
      marker = markerBlock(
        name,
        source.style,
        radius,
        attributeTags,
        ctx.blockNames,
        byBlock ? BY_BLOCK : null,
      );
      ctx.blocks.push(marker);
    }
    return marker.name;
  };
  const inserts = (
    g: LocalGeometry & { type: "point" },
    attrs: CadAttribute[],
    color: CadColor | undefined,
  ): CadEntity[] =>
    g.coords.map((at) => ({
      kind: "insert",
      layer: name,
      block: markerName(),
      at,
      scale: 1,
      attributes: attrs,
      ...(color ? { color } : {}),
    }));

  const counts = new Map<SkipReason, number>();
  const skip = (reason: SkipReason): void => {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  };
  const patternScale = (boundary.drawingScale / 1000) * frame.unitsPerMeter;
  const hatchPattern = mapFillPatternToCad(source.style.fillPattern ?? null, patternScale);
  const fill: HatchFill | null =
    plan.fillLayer === null
      ? null
      : {
          layer: plan.fillLayer,
          opacity: source.style.fillOpacity,
          ...(hatchPattern ? { pattern: hatchPattern } : {}),
        };
  let blockCount = 0;
  let written = 0;
  let clippedAway = 0;
  let unfilled = 0;
  let flat = 0;
  let tooDetailed = 0;
  const onUnfilled = (): void => {
    unfilled++;
  };

  source.features.forEach((feature, index) => {
    const local = toLocalGeometry(
      feature.geometry,
      frame,
      featureHeightMetres(feature, options.heightField),
    );
    if (!Array.isArray(local)) {
      skip(local.skipped);
      return;
    }
    let clipped: LocalGeometry[];
    try {
      clipped = local.flatMap((g) => clipGeometry(g, boundary.area, clipMode) ?? []);
    } catch (error) {
      if (!(error instanceof InvalidGeometryError)) throw error;
      skip("invalid geometry");
      return;
    }
    if (clipped.length === 0) {
      clippedAway++;
      return;
    }
    written++;
    const colors = featureColors(plan, feature, clipped);
    const entitiesOf = (g: LocalGeometry, offset?: Vec3, hatch = fill): CadEntity[] =>
      withColors(geometryEntities(g, name, hatch, offset, onUnfilled), colors);

    const pointsOnly = clipped.every((g) => g.type === "point");
    if (options.metadata && !pointsOnly) {
      blockCount++;
      const origin = clipped[0] ? firstVertex(clipped[0]) : ([0, 0, 0] as const);
      const block: CadBlock = {
        name: blockNameFor("F_", name, `_${String(blockCount)}`, ctx.blockNames),
        entities: clipped.flatMap((g) => entitiesOf(g, origin)),
        attributeTags,
      };
      ctx.blocks.push(block);
      ctx.entities.push({
        kind: "insert",
        layer: name,
        block: block.name,
        at: origin,
        scale: 1,
        attributes: attributes(feature, index),
      });
    } else {
      for (const g of clipped) {
        if (g.type !== "point") appendAll(ctx.entities, entitiesOf(g));
        else if (options.metadata) {
          appendAll(ctx.entities, inserts(g, attributes(feature, index), colors.point));
        } else if (options.pointMode === "block") {
          appendAll(ctx.entities, inserts(g, [], colors.point));
        } else appendAll(ctx.entities, entitiesOf(g, undefined, null));
      }
    }

    const buildings = buildingMeshes(plan, feature, clipped, frame, colors.extrusion);
    if (buildings.flat) flat++;
    tooDetailed += buildings.tooDetailed;
    appendAll(ctx.entities, buildings.meshes);

    if (plan.textLayer !== null && options.labelField !== null) {
      const text = attributeValue(property(feature, options.labelField));
      const label = labelEntity(clipped, text, ctx.textHeight, plan.textLayer);
      if (label) ctx.entities.push(label);
    }
  });

  const lines = [...counts].map(
    ([reason, n]) => `Skipped ${String(n)} features in ${name}: ${reason}`,
  );
  if (written === 0 && clippedAway > 0) {
    lines.push(`${name}: no features inside the boundary`);
  }
  if (unfilled > 0) {
    lines.push(`Exported ${String(unfilled)} self-intersecting polygons in ${name} without fill`);
  }
  if (flat > 0 && plan.meshLayer !== null) {
    lines.push(`Skipped ${String(flat)} features in ${plan.meshLayer}: height not above the base`);
  }
  if (tooDetailed > 0 && plan.meshLayer !== null) {
    lines.push(
      tooDetailed === 1
        ? `1 building in ${plan.meshLayer} was too detailed for a 3D mesh and was left flat.`
        : `${String(tooDetailed)} buildings in ${plan.meshLayer} were too detailed for a 3D mesh and were left flat.`,
    );
  }
  return lines;
}
