/**
 * Snapshot and restore of the user's map: camera, app layer visibility and style layer
 * visibility. Used so a capture always leaves the map exactly as it found it.
 * @packageDocumentation
 */

import type { Map as MapLibreMap, PaddingOptions, TerrainSpecification } from "maplibre-gl";
import type { HostApp } from "./app-types";
import { basemapStyleLayerIds, overlayStyleLayerIds } from "./read-style";

/** The map state a capture changes. */
export interface MapStateSnapshot {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
  padding: PaddingOptions;
  /** The terrain specification, or `null` when the map has none. */
  terrain: TerrainSpecification | null;
  /** The host's map projection before capture, or `null` when unavailable. */
  projection: "globe" | "mercator" | null;
  /** Visibility of every app layer, by layer id. */
  appVisibility: ReadonlyMap<string, boolean>;
  /** The `layout.visibility` of each basemap and overlay style layer; `undefined` when unset. */
  styleVisibility: ReadonlyMap<string, unknown>;
}

/**
 * Ids of the style layers a capture may hide: the basemap's, the plugin's own and the host's
 * overlays such as the selection highlight.
 */
function hideableStyleLayerIds(app: HostApp, map: MapLibreMap): string[] {
  const appIds = (app.listLayers?.() ?? []).map((layer) => layer.id);
  return [...basemapStyleLayerIds(map, appIds), ...overlayStyleLayerIds(map)];
}

/**
 * Records the camera, every app layer's visibility and the visibility of every basemap and
 * overlay (plugin or host highlight) style layer.
 * @param app - The host API.
 * @param map - The map.
 * @returns The snapshot to pass to {@link restoreState}.
 * @throws Error when the map cannot report its style.
 */
export function captureState(app: HostApp, map: MapLibreMap): MapStateSnapshot {
  const center = map.getCenter();
  const styleVisibility = new Map<string, unknown>();
  for (const id of hideableStyleLayerIds(app, map)) {
    styleVisibility.set(id, map.getLayoutProperty(id, "visibility"));
  }
  return {
    center: [center.lng, center.lat],
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    padding: map.getPadding(),
    terrain: map.getTerrain(),
    projection: app.getMapProjection?.() ?? null,
    appVisibility: new Map((app.listLayers?.() ?? []).map((l) => [l.id, l.visible])),
    styleVisibility,
  };
}

/**
 * Puts the map back as recorded. Best effort: a step that fails does not stop the others.
 * @param app - The host API.
 * @param map - The map.
 * @param snap - The snapshot from {@link captureState}.
 * @returns Nothing.
 * @throws Never throws.
 */
export function restoreState(app: HostApp, map: MapLibreMap, snap: MapStateSnapshot): void {
  const attempt = (step: () => void): void => {
    try {
      step();
    } catch {
      // Keep restoring the remaining state.
    }
  };
  for (const [id, value] of snap.styleVisibility) {
    attempt(() => {
      map.setLayoutProperty(id, "visibility", value === "none" ? "none" : "visible");
    });
  }
  const current = new Map((app.listLayers?.() ?? []).map((layer) => [layer.id, layer.visible]));
  for (const [id, visible] of snap.appVisibility) {
    if (current.get(id) !== visible) attempt(() => app.setLayerVisibility?.(id, visible));
  }
  if (snap.terrain) attempt(() => map.setTerrain(snap.terrain));
  if (snap.projection === "globe" && typeof app.setMapProjection === "function") {
    attempt(() => app.setMapProjection?.("globe"));
  }
  attempt(() => {
    map.jumpTo({
      padding: snap.padding,
      center: snap.center,
      zoom: snap.zoom,
      bearing: snap.bearing,
      pitch: snap.pitch,
    });
  });
}
