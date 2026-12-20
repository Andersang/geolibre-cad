/**
 * GeoLibre's own vector layers as snap targets: the vertices and edges of the visible GeoJSON
 * layers, projected into the drawing CRS. The layers are read when the sources are stale (a
 * command started, or GeoLibre's layers changed), never on a mouse move.
 * @packageDocumentation
 */

import type { Feature } from "geojson";
import type { Projector } from "../../core/crs/projector";
import { featuresToSnapSources } from "../../core/draw/convert/from-geojson";
import type { SnapSource } from "../../core/draw/snap/snap";
import type { DrawingStore } from "../../core/draw/store";
import type { ResolvedCrs } from "../../core/draw/types";
import type { Vec2 } from "../../core/types";
import { OWN_LAYER_PREFIX } from "../read-style";
import type { HostApp } from "../app-types";
import { VECTOR_TYPES } from "../collect-layers";
import { CAD_LAYER_PREFIX } from "./layer-style";

/** Most vertices of visible GeoLibre layers that are snapped to; above it none are. */
export const GEOLIBRE_SNAP_VERTEX_LIMIT = 200_000;

/** Note shown once when the visible GeoLibre layers exceed {@link GEOLIBRE_SNAP_VERTEX_LIMIT}. */
export const TOO_LARGE_NOTE = "GeoLibre layers are too large to snap to.";

/** The sources while there are none, kept as one array so the snap index is kept. */
const NONE: readonly SnapSource[] = [];

/** The snap sources of GeoLibre's visible vector layers. */
export interface GeoLibreSnap {
  /** Marks the sources stale, so the next {@link GeoLibreSnap.sources} reads the layers again. */
  invalidate(): void;
  /**
   * The snap sources, rebuilt when stale or after the drawing CRS changed; otherwise the same
   * array, so the controller keeps its snap index.
   * @returns The sources; empty without a drawing CRS or above the vertex limit.
   */
  sources(): readonly SnapSource[];
  /** Stops following GeoLibre's layer changes. */
  dispose(): void;
}

/** Counts the positions of a GeoJSON geometry, stopping early past `limit`. */
function countPositions(geometry: unknown, limit: number): number {
  let count = 0;
  const walk = (value: unknown): void => {
    if (count > limit || !Array.isArray(value)) return;
    if (typeof value[0] === "number") {
      count += 1;
      return;
    }
    for (const child of value) walk(child);
  };
  const visit = (g: unknown): void => {
    if (typeof g !== "object" || g === null) return;
    const { coordinates, geometries } = g as { coordinates?: unknown; geometries?: unknown };
    if (Array.isArray(geometries)) for (const child of geometries) visit(child);
    else walk(coordinates);
  };
  visit(geometry);
  return count;
}

/**
 * Follows GeoLibre's visible vector layers as snap sources.
 *
 * A layer counts when GeoLibre lists it as visible, its type is `geojson` (inline features) and
 * it is not one of the plugin's own (`gce-`, `gcad-`). Each feature part becomes one source of
 * line segments (points: a zero-length segment), projected with `projector`. When the layers
 * hold more than {@link GEOLIBRE_SNAP_VERTEX_LIMIT} vertices in total no source is made and
 * `onTooLarge` is called with {@link TOO_LARGE_NOTE}, once until they fit again.
 * @param app - The host API; `listLayers`, `getLayerFeatures` and `onLayersChanged` are used.
 * @param store - The drawing store, for the drawing CRS.
 * @param projector - Converts lon/lat to drawing metres.
 * @param onTooLarge - Shows the note about too large layers.
 * @returns The sources; call `dispose` on deactivate.
 * @throws Never throws; failing host calls give fewer sources.
 */
export function createGeoLibreSnap(
  app: HostApp,
  store: DrawingStore,
  projector: Projector,
  onTooLarge: (note: string) => void,
): GeoLibreSnap {
  let stale = true;
  let builtFor: ResolvedCrs | null = null;
  let current: readonly SnapSource[] = NONE;
  let tooLarge = false;

  const build = (): readonly SnapSource[] => {
    let summaries: ReturnType<NonNullable<HostApp["listLayers"]>>;
    try {
      summaries = app.listLayers?.() ?? [];
    } catch {
      return NONE;
    }
    const layers: { id: string; features: Feature[] }[] = [];
    let vertices = 0;
    for (const s of summaries) {
      if (!s.visible || !VECTOR_TYPES.has(s.type)) continue;
      if (s.id.startsWith(CAD_LAYER_PREFIX) || s.id.startsWith(OWN_LAYER_PREFIX)) continue;
      let features: Feature[];
      try {
        features = (app.getLayerFeatures?.(s.id) ?? []) as Feature[];
      } catch {
        continue;
      }
      for (const f of features) {
        vertices += countPositions(f.geometry, GEOLIBRE_SNAP_VERTEX_LIMIT);
        if (vertices > GEOLIBRE_SNAP_VERTEX_LIMIT) break;
      }
      layers.push({ id: s.id, features });
      if (vertices > GEOLIBRE_SNAP_VERTEX_LIMIT) break;
    }
    if (vertices > GEOLIBRE_SNAP_VERTEX_LIMIT) {
      if (!tooLarge) {
        tooLarge = true;
        onTooLarge(TOO_LARGE_NOTE);
      }
      return NONE;
    }
    tooLarge = false;
    const sources: SnapSource[] = [];
    const project = (p: Vec2): Vec2 => projector.forward(p);
    for (const layer of layers) {
      for (const source of featuresToSnapSources(layer.features, project, `gl:${layer.id}:`)) {
        sources.push(source);
      }
    }
    return sources;
  };

  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = app.onLayersChanged?.(() => {
      stale = true;
    });
  } catch {
    unsubscribe = undefined;
  }

  return {
    invalidate() {
      stale = true;
    },
    sources() {
      const crs = store.get().crs;
      if (!crs) {
        builtFor = null;
        current = NONE;
        return current;
      }
      if (stale || crs !== builtFor) {
        stale = false;
        builtFor = crs;
        current = build();
      }
      return current;
    },
    dispose() {
      try {
        unsubscribe?.();
      } catch {
        // Nothing left to stop.
      }
      unsubscribe = undefined;
      current = NONE;
    },
  };
}
