/**
 * Collects the exportable layers, rasters and styles from the GeoLibre host.
 * @packageDocumentation
 */

import type { Feature } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import type {
  Extrusion,
  FeatureNumberReader,
  MapColors,
  RasterSource,
  SourceLayer,
  UnexportableLayer,
} from "../core/types";
import { decodeTerrainMesh, TERRAIN_MESH_PROP_PREFIX } from "../core/scene/terrain-mesh";
import type { HostApp, HostLayerSummary } from "./app-types";
import { CAD_LAYER_PREFIX } from "./draw/layer-style";
import {
  basemapGroups,
  OWN_LAYER_PREFIX,
  readLayerStyle,
  styleLayerIdsFor,
  type ColorPaints,
  type ExtrusionStyle,
  type PaintRef,
} from "./read-style";
import { evaluateColor, evaluateNumber } from "./style-eval";

/** Id of the basemap raster entry. */
export const BASEMAP_ID = "__basemap__";

/**
 * GeoLibre layer types whose inline GeoJSON features plugins can read: exported as vector
 * layers, copied into the drawing and snapped to.
 */
export const VECTOR_TYPES: ReadonlySet<string> = new Set(["geojson"]);
/** Layer types exported as images. */
const RASTER_TYPES: ReadonlySet<string> = new Set([
  "cog",
  "raster",
  "wms",
  "wmts",
  "xyz",
  "image",
  "mbtiles",
]);
/** Prefix of GeoEditor's internal feature properties. */
const EDITOR_PREFIX = "__gm_";
/** Property carrying the text of a GeoEditor text marker. */
const TEXT_MARKER_FIELD = "__gm_text";

/** Everything collected from the host. */
export interface CollectedLayers {
  vectors: SourceLayer[];
  rasters: RasterSource[];
  unexportable: UnexportableLayer[];
  /**
   * Ids of the shown layers. `__basemap__` is always included because the basemap's visibility
   * is not exposed to plugins.
   */
  visibleIds: Set<string>;
}

/**
 * Reads every layer from the host and sorts it into vector, raster or unexportable. The plugin's
 * own `gce-` layers are skipped, and so are the CAD drawing's `gcad-` layers, which are exported
 * through the drawing.
 * @param app - The GeoLibre host API.
 * @returns The collected layers; empty when the host cannot list layers.
 * @throws Never throws; a failing layer becomes unexportable with the error message.
 */
export function collectLayers(app: HostApp): CollectedLayers {
  const result: CollectedLayers = {
    vectors: [],
    rasters: [],
    unexportable: [],
    visibleIds: new Set(),
  };
  // The plugin's own layers (the boundary preview, the CAD drawing) are never exported as layers.
  const summaries = (attempt(() => app.listLayers?.(), undefined) ?? []).filter(
    (summary) =>
      !summary.id.startsWith(OWN_LAYER_PREFIX) && !summary.id.startsWith(CAD_LAYER_PREFIX),
  );
  const map = attempt(() => app.getMap?.() ?? null, null);

  for (const summary of summaries) {
    if (summary.visible) result.visibleIds.add(summary.id);
    try {
      collectOne(app, map, summary, result);
    } catch (error) {
      result.unexportable.push({
        id: summary.id,
        name: summary.name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const appLayerIds = summaries.map((summary) => summary.id);
  const groups = basemapGroups(map, appLayerIds);
  for (const group of groups) {
    result.rasters.push({
      id: group.id,
      name: group.name,
      isBasemap: true,
      ...(groups.length >= 2 ? { styleLayerIds: group.styleLayerIds } : {}),
    });
    result.visibleIds.add(group.id);
  }
  if (groups.length === 0) result.visibleIds.add(BASEMAP_ID);
  return result;
}

/** Sorts a single layer into the result. */
function collectOne(
  app: HostApp,
  map: MapLibreMap | null,
  summary: HostLayerSummary,
  result: CollectedLayers,
): void {
  const { id, name, type } = summary;
  if (RASTER_TYPES.has(type)) {
    result.rasters.push({ id, name, isBasemap: false });
    return;
  }
  if (!VECTOR_TYPES.has(type)) {
    result.unexportable.push({ id, name, reason: `${type} layers can't be exported yet` });
    return;
  }
  if (!app.getLayerFeatures) {
    result.unexportable.push({
      id,
      name,
      reason: "This GeoLibre version can't provide layer features to plugins",
    });
    return;
  }
  const styleIds = styleLayerIdsFor(map, id);
  // Null-geometry features are kept (the scene builder counts them); GeoJSON typings omit null.
  const features = app.getLayerFeatures(id) as Feature[];
  if (features.length === 0 && styleIds.length > 0) {
    const reason = isInlineSource(map, id)
      ? "The layer has no features."
      : "This layer is too large for plugins to read";
    result.unexportable.push({ id, name, reason });
    return;
  }
  const read = readLayerStyle(map, styleIds);
  const { style, hostLabelField } = read;
  const mapColors = mapColorsOf(map, read.colorPaints);
  const terrainMesh = decodeTerrainMesh(features);
  result.vectors.push({
    id,
    name,
    features,
    style,
    hostLabelField: hostLabelField ?? (hasTextMarkers(features) ? TEXT_MARKER_FIELD : null),
    fields: fieldsOf(features),
    ...(mapColors ? { mapColors } : {}),
    ...(read.extrusion ? { extrusion: extrusionOf(map, read.extrusion) } : {}),
    ...(terrainMesh ? { terrainMesh } : {}),
  });
}

/**
 * Builds the per-feature height and base readers of a layer's extrusion. Nothing is evaluated
 * here: a data-driven height or base is evaluated for one feature when the export asks for it.
 */
function extrusionOf(map: MapLibreMap | null, style: ExtrusionStyle): Extrusion {
  const reader = (value: number | PaintRef): FeatureNumberReader =>
    typeof value === "number"
      ? () => value
      : (feature) => evaluateNumber(map, value.styleLayerId, value.prop, feature);
  return { height: reader(style.height), base: reader(style.base), color: style.color };
}

/**
 * Builds the per-feature colour readers of a layer's data-driven colours. Nothing is evaluated
 * here: each reader evaluates one feature when the export asks for it.
 */
function mapColorsOf(map: MapLibreMap | null, paints: ColorPaints): MapColors | null {
  const mapColors: MapColors = {};
  for (const role of ["line", "fill", "point", "extrusion"] as const) {
    const ref = paints[role];
    if (ref !== null) {
      mapColors[role] = (feature) => evaluateColor(map, ref.styleLayerId, ref.prop, feature);
    }
  }
  return Object.keys(mapColors).length > 0 ? mapColors : null;
}

/**
 * True when GeoLibre draws the layer from an inline GeoJSON source, so empty features mean an
 * empty layer. Large layers use a tiled `vector` source and keep no features for plugins; an
 * unknown source is treated like a tiled one.
 */
function isInlineSource(map: MapLibreMap | null, layerId: string): boolean {
  return attempt(() => map?.getSource(`source-${layerId}`)?.type, undefined) === "geojson";
}

/** Union of the property keys of the features, without internal GeoEditor/OpenTopography keys. */
function fieldsOf(features: readonly Feature[]): string[] {
  const fields = new Set<string>();
  for (const feature of features) {
    for (const key of Object.keys(feature.properties ?? {})) {
      if (!key.startsWith(EDITOR_PREFIX) && !key.startsWith(TERRAIN_MESH_PROP_PREFIX)) {
        fields.add(key);
      }
    }
  }
  return [...fields];
}

/** True when any feature is a GeoEditor text marker. */
function hasTextMarkers(features: readonly Feature[]): boolean {
  return features.some((feature) => feature.properties?.__gm_shape === "text_marker");
}

/** Runs a host call, returning `fallback` when it throws. */
function attempt<T, F>(call: () => T, fallback: F): T | F {
  try {
    return call();
  } catch {
    return fallback;
  }
}
