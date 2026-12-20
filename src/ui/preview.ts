/**
 * Shows the export boundary on the map as a dashed outline: a plain MapLibre source
 * `gce-boundary-preview` and line layer `gce-boundary-preview-line` on top of the style. It is not
 * registered with the host, so it never enters the Layers panel or the user's project; the
 * plugin's `gce-` prefix keeps it out of layer collection and image capture.
 * @packageDocumentation
 */

import type { FeatureCollection, Position } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";

/** Id of the preview's MapLibre source. */
const PREVIEW_SOURCE_ID = "gce-boundary-preview";
/** Id of the preview's MapLibre line layer. */
const PREVIEW_LAYER_ID = "gce-boundary-preview-line";

/** The preview's handle. */
export interface BoundaryPreview {
  /** Shows the polygons, or removes the preview for `null` or an empty list. */
  update(polygons: Position[][][] | null): void;
  /** Removes the preview and its listener from the map. */
  dispose(): void;
}

/** Runs a map call, ignoring failures: the preview is a convenience. */
function attempt(call: () => void): void {
  try {
    call();
  } catch {
    // The preview is best effort.
  }
}

/** Adds the source and the dashed layer when missing, and sets the source's data. */
function draw(map: MapLibreMap, data: FeatureCollection): void {
  const source = map.getSource<GeoJSONSource>(PREVIEW_SOURCE_ID);
  if (source) void source.setData(data);
  else map.addSource(PREVIEW_SOURCE_ID, { type: "geojson", data });
  if (!map.getLayer(PREVIEW_LAYER_ID)) {
    map.addLayer({
      id: PREVIEW_LAYER_ID,
      type: "line",
      source: PREVIEW_SOURCE_ID,
      paint: { "line-color": "#e8590c", "line-width": 2, "line-dasharray": [3, 2] },
    });
  }
}

/** Removes the layer and its source. */
function erase(map: MapLibreMap): void {
  attempt(() => {
    if (map.getLayer(PREVIEW_LAYER_ID)) map.removeLayer(PREVIEW_LAYER_ID);
  });
  attempt(() => {
    if (map.getSource(PREVIEW_SOURCE_ID)) map.removeSource(PREVIEW_SOURCE_ID);
  });
}

/**
 * Creates the boundary preview on a map. A basemap switch replaces the style and drops the
 * preview, so it is drawn again on every `styledata` event while shown.
 * @param map - The map, or `null` when there is none (the preview then does nothing).
 * @returns The preview handle.
 */
export function createBoundaryPreview(map: MapLibreMap | null): BoundaryPreview {
  let shownKey: string | null = null;
  let data: FeatureCollection | null = null;

  const redraw = (): void => {
    if (map && data) {
      const current = data;
      attempt(() => {
        if (!map.getLayer(PREVIEW_LAYER_ID) || !map.getSource(PREVIEW_SOURCE_ID)) {
          draw(map, current);
        }
      });
    }
  };
  if (map) attempt(() => map.on("styledata", redraw));

  const remove = (): void => {
    if (map) erase(map);
    shownKey = null;
    data = null;
  };

  return {
    update(polygons) {
      if (!polygons || polygons.length === 0) {
        if (shownKey !== null) remove();
        return;
      }
      const key = JSON.stringify(polygons);
      if (key === shownKey) return;
      shownKey = key;
      const next: FeatureCollection = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "MultiPolygon", coordinates: polygons },
            properties: {},
          },
        ],
      };
      data = next;
      if (map)
        attempt(() => {
          draw(map, next);
        });
    },
    dispose() {
      remove();
      if (map) attempt(() => map.off("styledata", redraw));
    },
  };
}
