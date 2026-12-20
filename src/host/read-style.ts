/**
 * Reads the rendered style of a GeoLibre layer from the MapLibre style layers it owns.
 * GeoLibre exposes no style model to plugins, so paint and layout properties are the source.
 * @packageDocumentation
 */

import type { Map as MapLibreMap } from "maplibre-gl";
import type { LayerStyle } from "../core/types";
import { CAD_LAYER_PREFIX } from "./draw/layer-style";

/** Prefix of the MapLibre style layers that belong to the plugin's own overlays. */
export const OWN_LAYER_PREFIX = "gce-";
/** Prefix of the host's own overlay style layers, such as the selection highlight
 * (`geolibre-highlight-fill`); never basemap, always hidden during a capture.
 */
const HOST_OVERLAY_PREFIX = "geolibre-";
/** Prefix of GeoLibre OpenTopography's non-layer overlays (`got-area-preview-*`, `got-labels-*`). */
const OTHER_PLUGIN_OVERLAY_PREFIXES: readonly string[] = ["got-area-preview-", "got-labels-"];
/** Prefix of the raster control's native layers (the COG engine). */
const RASTER_ENGINE_PREFIX = "raster-";
/** MapLibre style layer types that make a basemap worth exporting. */
const BASEMAP_DRAWABLE_TYPES: ReadonlySet<string> = new Set([
  "raster",
  "fill",
  "line",
  "background",
  "symbol",
]);

/** A group of style-level basemap layers sharing a source (or collapsed into one entry). */
export interface BasemapGroup {
  id: string;
  name: string;
  styleLayerIds: readonly string[];
}

/** The untyped property readers of a map; style properties are arbitrary strings here. */
interface PropertyReader {
  getPaintProperty: (layerId: string, name: string) => unknown;
  getLayoutProperty: (layerId: string, name: string) => unknown;
}

/** A paint property of one style layer. */
export interface PaintRef {
  styleLayerId: string;
  prop: string;
}

/**
 * The data-driven colour paint properties of a layer by role (see `MapColors`); a role is `null`
 * when its colour is a literal or absent.
 */
export interface ColorPaints {
  line: PaintRef | null;
  fill: PaintRef | null;
  point: PaintRef | null;
  extrusion: PaintRef | null;
}

/**
 * A shown `fill-extrusion` style layer: its literal colour (`""` when data-driven) and its
 * height and base, each a literal number in metres or the data-driven paint to evaluate.
 */
export interface ExtrusionStyle {
  styleLayerId: string;
  color: string;
  height: number | PaintRef;
  base: number | PaintRef;
}

/**
 * The style of a layer, the field its host labels display, its data-driven colours and its 3D
 * extrusion, or `null` when the map shows none.
 */
export interface ReadStyleResult {
  style: LayerStyle;
  hostLabelField: string | null;
  colorPaints: ColorPaints;
  extrusion: ExtrusionStyle | null;
}

/** Colour paints of a layer without data-driven colours. */
const NO_COLOR_PAINTS: ColorPaints = { line: null, fill: null, point: null, extrusion: null };

/** MapLibre's default `fill-extrusion-height` and `fill-extrusion-base`, in metres. */
const DEFAULT_EXTRUSION_METRES = 0;

/** The style used when the map or the style layers are unavailable. */
const DEFAULT_STYLE: LayerStyle = {
  strokeColor: "#000000",
  fillColor: null,
  strokeWidthPx: 1,
  markerShape: "circle",
  iconName: null,
  markerSizePx: 8,
};

/**
 * Lists the ids of the MapLibre style layers GeoLibre created for an app layer.
 * @param map - The map to inspect, or `null` when there is none.
 * @param layerId - The GeoLibre layer id.
 * @returns Style layer ids starting with `layer-<layerId>-`, in style order.
 * @throws Never throws; a map that fails to answer yields an empty list.
 */
export function styleLayerIdsFor(map: MapLibreMap | null, layerId: string): string[] {
  const prefix = `layer-${layerId}-`;
  return allStyleLayerIds(map).filter((id) => id.startsWith(prefix));
}

/**
 * Lists the basemap style layers: those owned by no app layer, no COG engine, not this plugin
 * (its `gce-` overlays and `gcad-` CAD drawing) and not a host overlay such as the selection
 * highlight.
 * @param map - The map to inspect, or `null` when there is none.
 * @param appLayerIds - Ids of every GeoLibre layer.
 * @returns The ids of the basemap style layers, in style order.
 * @throws Never throws; a map that fails to answer yields an empty list.
 */
export function basemapStyleLayerIds(
  map: MapLibreMap | null,
  appLayerIds: readonly string[],
): string[] {
  const prefixes = appLayerIds.map((id) => `layer-${id}-`);
  const owned = new Set(appLayerIds);
  return allStyleLayerIds(map).filter(
    (id) =>
      !owned.has(id) &&
      !id.startsWith(RASTER_ENGINE_PREFIX) &&
      !id.startsWith(OWN_LAYER_PREFIX) &&
      !id.startsWith(CAD_LAYER_PREFIX) &&
      !id.startsWith(HOST_OVERLAY_PREFIX) &&
      !OTHER_PLUGIN_OVERLAY_PREFIXES.some((prefix) => id.startsWith(prefix)) &&
      !prefixes.some((prefix) => id.startsWith(prefix)),
  );
}

/**
 * Partitions visible basemap style layers by MapLibre `source`. Sourceless `background` layers
 * attach to the bottom-most source group (or form a single `"Basemap"` group if alone). When
 * at most one source group exists, the single entry keeps id `"__basemap__"` and name `"Basemap"`.
 * @param map - The map to inspect, or `null` when there is none.
 * @param appLayerIds - Ids of every GeoLibre layer.
 * @returns Basemap groups in bottom-to-top style order.
 */
export function basemapGroups(
  map: MapLibreMap | null,
  appLayerIds: readonly string[],
): BasemapGroup[] {
  if (!map) return [];
  const ids = basemapStyleLayerIds(map, appLayerIds);
  const bySource = new Map<string, string[]>();
  const backgrounds: string[] = [];
  for (const id of ids) {
    const layer = safe(() => map.getLayer(id)) as { type?: string; source?: string } | undefined;
    if (!layer?.type || !BASEMAP_DRAWABLE_TYPES.has(layer.type)) continue;
    const visibility = safe(() => map.getLayoutProperty(id, "visibility"));
    if (visibility === "none") continue;
    if (layer.type === "background") {
      backgrounds.push(id);
      continue;
    }
    const sourceId =
      typeof layer.source === "string" && layer.source !== "" ? layer.source : "__default__";
    const existing = bySource.get(sourceId);
    if (existing) existing.push(id);
    else bySource.set(sourceId, [id]);
  }
  const entries = [...bySource.entries()];
  if (entries.length === 0) {
    if (backgrounds.length === 0) return [];
    return [{ id: "__basemap__", name: "Basemap", styleLayerIds: backgrounds }];
  }
  if (entries.length === 1) {
    const first = entries[0];
    return [
      {
        id: "__basemap__",
        name: "Basemap",
        styleLayerIds: [...backgrounds, ...(first?.[1] ?? [])],
      },
    ];
  }
  return entries.map(([sourceId, layerIds], index) => ({
    id: `__basemap__:${sourceId}`,
    name: `Basemap: ${sourceId}`,
    styleLayerIds: index === 0 ? [...backgrounds, ...layerIds] : layerIds,
  }));
}

/**
 * Reads the visual style of a layer from its MapLibre style layers.
 * @param map - The map, or `null` when none is available (defaults are returned).
 * @param styleLayerIds - The layer's style layer ids, see {@link styleLayerIdsFor}.
 * @returns The style (non-literal colours become `""`; a literal fill opacity of 0 removes the
 *   fill, one below 1 becomes `fillOpacity`), the label field, or `null`, and the data-driven
 *   colour paints: lines from the paint the stroke colour is read from (with neither a line nor
 *   a fill layer, a shown extrusion's `fill-extrusion-color`), fills from `fill-color`
 *   (or `circle-color` without a fill layer), points from `circle-color`, else
 *   `circle-stroke-color`, 3D buildings from `fill-extrusion-color`; and the extrusion of a
 *   `-extrusion` style layer that is not hidden (`visibility` `none`).
 * @throws Never throws; unreadable properties keep their defaults.
 */
export function readLayerStyle(
  map: MapLibreMap | null,
  styleLayerIds: readonly string[],
): ReadStyleResult {
  const style: LayerStyle = { ...DEFAULT_STYLE };
  if (!map) {
    return { style, hostLabelField: null, colorPaints: NO_COLOR_PAINTS, extrusion: null };
  }
  const props = map as unknown as PropertyReader;
  const find = (suffix: string, exclude?: string): string | undefined =>
    styleLayerIds.find((id) => id.endsWith(suffix) && !(exclude && id.endsWith(exclude)));
  const paint = (id: string | undefined, prop: string): unknown =>
    id === undefined ? undefined : safe(() => props.getPaintProperty(id, prop));
  const layout = (id: string | undefined, prop: string): unknown =>
    id === undefined ? undefined : safe(() => props.getLayoutProperty(id, prop));

  const line = find("-line");
  const fill = find("-fill", "-inverted-fill");
  const circle = find("-circle");
  const symbol = find("-symbol") ?? find("-marker");
  const label = find("-label");
  // GeoLibre's extrusion style layer (packages/map/src/style-layer-ids.ts:34-36); hidden with
  // its layer through `visibility` (packages/map/src/layer-sync-vector-render.ts:417).
  const extrusionId = find("-extrusion");
  const extruded = extrusionId !== undefined && layout(extrusionId, "visibility") !== "none";

  // A colour role's paint, when it is data-driven (an expression or a function, not a literal).
  const dataDriven = (id: string | undefined, prop: string): PaintRef | null => {
    const value = paint(id, prop);
    return id !== undefined && typeof value === "object" && value !== null
      ? { styleLayerId: id, prop }
      : null;
  };
  const colorPaints: ColorPaints = { ...NO_COLOR_PAINTS };

  if (line !== undefined) {
    style.strokeColor = literalColor(paint(line, "line-color"), style.strokeColor);
    style.strokeWidthPx = literalNumber(paint(line, "line-width"), style.strokeWidthPx);
    colorPaints.line = dataDriven(line, "line-color");
  } else if (fill !== undefined) {
    // MapLibre draws a fill's 1 px outline in fill-outline-color, which defaults to fill-color.
    const hasOutline = (paint(fill, "fill-outline-color") ?? null) !== null;
    const outlineProp = hasOutline ? "fill-outline-color" : "fill-color";
    style.strokeColor = literalColor(paint(fill, outlineProp), style.strokeColor);
    colorPaints.line = dataDriven(fill, outlineProp);
  } else if (extruded) {
    // GeoLibre draws extruded polygons with the extrusion layer alone (no line or fill layer,
    // packages/map/src/layer-sync-vector-render.ts:517), so footprints take the building colour.
    const colorProp = "fill-extrusion-color";
    style.strokeColor = literalColor(paint(extrusionId, colorProp), style.strokeColor);
    colorPaints.line = dataDriven(extrusionId, colorProp);
  } else if (circle !== undefined) {
    style.strokeColor = literalColor(paint(circle, "circle-stroke-color"), style.strokeColor);
    colorPaints.line = dataDriven(circle, "circle-stroke-color");
  }
  if (fill !== undefined) {
    const pattern = paint(fill, "fill-pattern");
    const fillPattern = typeof pattern === "string" && pattern.trim() !== "" ? pattern : null;
    if (fillPattern !== null) style.fillPattern = fillPattern;
    style.fillColor = literalColor(paint(fill, "fill-color"), "");
    if (fillPattern !== null && style.fillColor === "") style.fillColor = "#808080";
    colorPaints.fill = dataDriven(fill, "fill-color");
    const opacity = paint(fill, "fill-opacity");
    if (opacity === 0 && fillPattern === null) style.fillColor = null;
    else if (typeof opacity === "number" && opacity > 0 && opacity < 1) {
      style.fillOpacity = opacity;
    }
  } else if (circle !== undefined) {
    style.fillColor = literalColor(paint(circle, "circle-color"), "");
    colorPaints.fill = dataDriven(circle, "circle-color");
  }
  colorPaints.point =
    dataDriven(circle, "circle-color") ?? dataDriven(circle, "circle-stroke-color");
  if (circle !== undefined) {
    style.markerSizePx = 2 * literalNumber(paint(circle, "circle-radius"), style.markerSizePx / 2);
  }
  let extrusion: ExtrusionStyle | null = null;
  if (extruded) {
    // A height or base is a literal number, or an expression evaluated per feature.
    const amount = (prop: string): number | PaintRef => {
      const value = paint(extrusionId, prop);
      return dataDriven(extrusionId, prop) ?? literalNumber(value, DEFAULT_EXTRUSION_METRES);
    };
    extrusion = {
      styleLayerId: extrusionId,
      color: literalColor(paint(extrusionId, "fill-extrusion-color"), ""),
      height: amount("fill-extrusion-height"),
      base: amount("fill-extrusion-base"),
    };
    colorPaints.extrusion = dataDriven(extrusionId, "fill-extrusion-color");
  }
  const iconImage = layout(symbol, "icon-image");
  if (typeof iconImage === "string" && iconImage !== "") {
    style.markerShape = "icon";
    style.iconName = iconImage;
  }
  return {
    style,
    hostLabelField: labelFieldOf(layout(label, "text-field")),
    colorPaints,
    extrusion,
  };
}

/**
 * Lists the overlay style layers a capture hides: the plugin's own (including the CAD drawing,
 * which must never be baked into an image) and the host's (highlight).
 * @param map - The map to inspect, or `null` when there is none.
 * @returns Ids starting with `gce-`, `gcad-` or `geolibre-`, in style order.
 * @throws Never throws; a map that fails to answer yields an empty list.
 */
export function overlayStyleLayerIds(map: MapLibreMap | null): string[] {
  return allStyleLayerIds(map).filter(
    (id) =>
      id.startsWith(OWN_LAYER_PREFIX) ||
      id.startsWith(CAD_LAYER_PREFIX) ||
      id.startsWith(HOST_OVERLAY_PREFIX) ||
      OTHER_PLUGIN_OVERLAY_PREFIXES.some((prefix) => id.startsWith(prefix)),
  );
}

/** Returns every style layer id, or `[]` when the map is missing or fails. */
function allStyleLayerIds(map: MapLibreMap | null): string[] {
  if (!map) return [];
  const layers = safe(() => map.getStyle().layers);
  return layers ? layers.map((layer) => layer.id) : [];
}

/** Runs a host read and returns `undefined` when it throws. */
function safe<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** A literal colour string, `""` for any non-literal value, `fallback` when absent. */
function literalColor(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback;
  return typeof value === "string" ? value : "";
}

/** A literal number, or `fallback` when absent or an expression. */
function literalNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Extracts the field name from a `text-field` value, or `null` for anything else. */
function labelFieldOf(textField: unknown): string | null {
  if (typeof textField === "string") {
    const match = /^\{([^{}]+)\}$/.exec(textField);
    return match?.[1] ?? null;
  }
  if (!Array.isArray(textField)) return null;
  if (textField[0] === "get" && textField.length === 2 && typeof textField[1] === "string") {
    return textField[1];
  }
  if (textField[0] === "to-string" && textField.length === 2) return labelFieldOf(textField[1]);
  return null;
}
