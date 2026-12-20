/**
 * The drawing overlay: rubber-band preview, snap marker and selection highlight, drawn into the
 * plugin's own `gce-draw-*` MapLibre sources and style layers. They are never registered with
 * GeoLibre, never exported and never captured in raster images (the `gce-` prefix).
 * @packageDocumentation
 */

import type { Feature, FeatureCollection, Position } from "geojson";
import type { AddLayerObject, GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import type { Projector } from "../../core/crs/projector";
import { displayGeoJson } from "../../core/draw/convert/to-geojson";
import type { SnapHit, SnapKind } from "../../core/draw/snap/snap";
import type { DrawEntity, DrawLayer, Drawing, NewEntity } from "../../core/draw/types";
import type { Vec2 } from "../../core/types";
import type { HostApp } from "../app-types";
import { decorate, metresPerPixel, MIN_METRES_PER_PIXEL, styleFont, textSize } from "./layer-style";
import { currentMap } from "./map-interaction";

/** Prefix of every overlay source and style layer id. */
const DRAW_OVERLAY_PREFIX = "gce-draw-";

/** Drawing scale denominator assumed when none is given (the export default). */
export const DEFAULT_DRAWING_SCALE = 500;

/** Delay after the last `zoomend` before the overlay is re-tessellated, in milliseconds. */
const ZOOM_SETTLE_MS = 100;

/** Entities a part shows, kept to draw them again after zooming. */
interface ShownEntities {
  entities: readonly (NewEntity | DrawEntity)[];
  drawing: Drawing;
}

/** The overlay's preview, snap marker and selection highlight. */
export interface DrawOverlay {
  /**
   * Shows entities as the rubber-band preview of the command in progress.
   * @param entities - The entities; an empty list clears the preview.
   * @param drawing - The drawing, for its dimension style.
   */
  setPreview(entities: readonly NewEntity[], drawing: Drawing): void;
  /**
   * Shows the snap marker, its shape telling the kind of snap.
   * @param hit - The snap, or `null` to hide the marker.
   */
  setSnap(hit: SnapHit | null): void;
  /**
   * Highlights selected entities.
   * @param entities - The entities; an empty list clears the highlight.
   * @param drawing - The drawing, for its dimension style.
   */
  setSelection(entities: readonly DrawEntity[], drawing: Drawing): void;
  /**
   * Shows draggable vertex grips for selected lines and polylines.
   * @param points - Grip positions in drawing coordinates; an empty list clears them.
   * @param active - Optional grip currently being dragged or moved.
   */
  setGrips(points: readonly Vec2[], active?: Vec2 | null): void;
  /** Removes every overlay source and style layer and stops listening to the map. */
  dispose(): void;
}

/** One overlay part, each with its own source; listed bottom first. */
type Channel = "selection" | "preview" | "grips" | "snap";

/** The parts, bottom first. */
const CHANNELS: readonly Channel[] = ["selection", "preview", "grips", "snap"];

/** Overlay colours (map data, not UI). */
const HIGHLIGHT_COLOUR = "#1e88e5";
const GRIP_ACTIVE_COLOUR = "#d32f2f";
const SNAP_COLOUR = "#f5a300";

/** Half the size of a snap marker, in pixels. */
const MARKER_HALF_PX = 6;

/** Name given to overlay entities so `displayGeoJson` shows them. */
const OVERLAY_LAYER_NAME = "overlay";

/** The ByLayer, always-on layer overlay entities are drawn on. */
const OVERLAY_LAYER: DrawLayer = {
  name: OVERLAY_LAYER_NAME,
  color: { aci: 7, trueColor: null },
  linetype: "Continuous",
  lineweight: -3,
  on: true,
  locked: false,
};

/** An empty collection. */
const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };

/**
 * Gives the source id of a part.
 * @param channel - The part.
 * @returns The source id.
 */
function sourceId(channel: Channel): string {
  return `${DRAW_OVERLAY_PREFIX}${channel}`;
}

/**
 * Gives the style layer ids of a part.
 * @param channel - The part.
 * @returns The ids, bottom first.
 */
function layerIds(channel: Channel): string[] {
  const source = sourceId(channel);
  if (channel === "snap") return [`${source}-line`];
  if (channel === "grips") return [`${source}-circle`];
  return [`${source}-line`, `${source}-fill`, `${source}-text`];
}

/**
 * Finds the bottom style layer of the parts drawn above a part, to keep the parts in order.
 * @param map - The map.
 * @param channel - The part.
 * @returns The layer id, or `undefined` when no part above it is on the map.
 */
function firstLayerAbove(map: MapLibreMap, channel: Channel): string | undefined {
  for (const above of CHANNELS.slice(CHANNELS.indexOf(channel) + 1)) {
    const id = layerIds(above).find((layerId) => map.getLayer(layerId));
    if (id) return id;
  }
  return undefined;
}

/**
 * Builds the style layers of a part.
 * @param channel - The part.
 * @param font - The text font stack.
 * @param pxPerM - Screen pixels per metre, for the text size.
 * @returns The style layers, bottom first.
 */
function channelLayers(channel: Channel, font: string[], pxPerM: number): AddLayerObject[] {
  const source = sourceId(channel);
  if (channel === "snap") {
    return [
      {
        id: `${source}-line`,
        type: "line",
        source,
        paint: { "line-color": SNAP_COLOUR, "line-width": 2 },
      },
    ];
  }
  if (channel === "grips") {
    return [
      {
        id: `${source}-circle`,
        type: "circle",
        source,
        paint: {
          "circle-radius": ["case", ["get", "active"], 6, 4.5],
          "circle-color": ["case", ["get", "active"], GRIP_ACTIVE_COLOUR, HIGHLIGHT_COLOUR],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
        },
      },
    ];
  }
  const selection = channel === "selection";
  return [
    {
      id: `${source}-line`,
      type: "line",
      source,
      filter: ["==", ["get", "kind"], "geom"],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: selection
        ? { "line-color": HIGHLIGHT_COLOUR, "line-width": 5, "line-opacity": 0.45 }
        : { "line-color": HIGHLIGHT_COLOUR, "line-width": 1.5, "line-dasharray": [3, 2] },
    },
    {
      id: `${source}-fill`,
      type: "fill",
      source,
      filter: ["==", ["get", "kind"], "arrow"],
      paint: { "fill-color": HIGHLIGHT_COLOUR, "fill-opacity": selection ? 0.45 : 1 },
    },
    {
      id: `${source}-text`,
      type: "symbol",
      source,
      filter: ["==", ["get", "kind"], "text"],
      layout: {
        "text-field": ["get", "label"],
        "text-font": font,
        "text-size": textSize(pxPerM),
        "text-rotate": ["get", "rotation"],
        "text-anchor": ["get", "anchor"],
        "text-rotation-alignment": "map",
        "text-pitch-alignment": "map",
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: selection
        ? {
            "text-color": HIGHLIGHT_COLOUR,
            "text-halo-color": HIGHLIGHT_COLOUR,
            "text-halo-width": 2,
          }
        : { "text-color": HIGHLIGHT_COLOUR },
    },
  ];
}

/**
 * Gives a closed run of points on a circle around the marker centre.
 * @param r - The radius in pixels.
 * @returns The run, 16 sides.
 */
function pixelCircle(r: number): Vec2[] {
  const run: Vec2[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = (i / 16) * 2 * Math.PI;
    run.push([r * Math.cos(t), r * Math.sin(t)]);
  }
  return run;
}

/**
 * Gives the outline of a snap marker in screen pixels around its point (y down), in the shapes
 * CAD programs use: square endpoint, triangle midpoint, circle centre, diamond quadrant, cross
 * intersection, right-angle perpendicular, circle-and-bar tangent, hourglass nearest.
 * @param kind - The kind of snap.
 * @returns The marker's polylines.
 */
function markerOutline(kind: SnapKind): Vec2[][] {
  const h = MARKER_HALF_PX;
  switch (kind) {
    case "endpoint":
      return [
        [
          [-h, -h],
          [h, -h],
          [h, h],
          [-h, h],
          [-h, -h],
        ],
      ];
    case "midpoint":
      return [
        [
          [0, -h],
          [h, h],
          [-h, h],
          [0, -h],
        ],
      ];
    case "center":
      return [pixelCircle(h)];
    case "quadrant":
      return [
        [
          [0, -h],
          [h, 0],
          [0, h],
          [-h, 0],
          [0, -h],
        ],
      ];
    case "intersection":
      return [
        [
          [-h, -h],
          [h, h],
        ],
        [
          [-h, h],
          [h, -h],
        ],
      ];
    case "perpendicular":
      return [
        [
          [-h, -h],
          [-h, h],
          [h, h],
        ],
        [
          [-h, 0],
          [0, 0],
          [0, h],
        ],
      ];
    case "tangent":
      return [
        pixelCircle(h * 0.75),
        [
          [-h, -h * 0.75],
          [h, -h * 0.75],
        ],
      ];
    case "nearest":
      return [
        [
          [-h, -h],
          [h, -h],
          [-h, h],
          [h, h],
          [-h, -h],
        ],
      ];
  }
}

/**
 * Creates the drawing overlay. A part's source and layers are added to the map only once it has
 * content, are kept above every other layer, are drawn again after a style change
 * (`style.load`) with what they showed, and are re-tessellated 100 ms after zooming settles.
 * @param app - The host API; the map comes from `getMap()` on every call.
 * @param projector - Converts between lon/lat and the drawing CRS.
 * @param getDrawingScale - The drawing scale denominator, for dimension sizes in the preview.
 * @returns The overlay. Map failures are logged with `console.warn` and never thrown.
 * @throws Never throws.
 */
export function createDrawOverlay(
  app: HostApp,
  projector: Projector,
  getDrawingScale: () => number,
): DrawOverlay {
  const data = new Map<Channel, FeatureCollection>();
  const shown = new Map<"selection" | "preview", ShownEntities>();
  const lastPxPerM = new Map<Channel, number>();
  let lastHit: SnapHit | null = null;
  let attached: MapLibreMap | null = null;
  let zoomTimer: ReturnType<typeof setTimeout> | null = null;

  const toLngLat = (p: Vec2): Vec2 => projector.inverse(p);

  const metresPerPx = (map: MapLibreMap): number => {
    try {
      return metresPerPixel(map, projector);
    } catch {
      return MIN_METRES_PER_PIXEL;
    }
  };

  /** Adds any missing source and style layer of every part that has had content. */
  const ensure = (map: MapLibreMap): void => {
    for (const channel of CHANNELS) {
      const fc = data.get(channel);
      if (!fc) continue;
      const id = sourceId(channel);
      if (!map.getSource(id)) map.addSource(id, { type: "geojson", data: fc });
      if (layerIds(channel).every((layerId) => map.getLayer(layerId))) continue;
      // Reading the style's font copies the whole style, so only when a layer is missing.
      const layers = channelLayers(channel, styleFont(map), 1 / metresPerPx(map));
      const before = firstLayerAbove(map, channel);
      for (const layer of layers) {
        if (!map.getLayer(layer.id)) map.addLayer(layer, before);
      }
    }
  };

  /** Moves the overlay layers back on top when another layer was added above them. */
  const raise = (map: MapLibreMap): void => {
    const order =
      typeof map.getLayersOrder === "function"
        ? map.getLayersOrder()
        : map.getStyle().layers.map((layer) => layer.id);
    const own = new Set<string>();
    for (const channel of CHANNELS) for (const id of layerIds(channel)) own.add(id);
    const first = order.findIndex((id) => own.has(id));
    if (first < 0 || order.slice(first).every((id) => own.has(id))) return;
    for (const id of order) {
      if (own.has(id)) map.moveLayer(id);
    }
  };

  const onStyleLoad = (): void => {
    lastPxPerM.clear();
    const map = attached;
    if (map) {
      safely(() => {
        ensure(map);
      });
    }
  };

  const onZoomEnd = (): void => {
    if (zoomTimer !== null) clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => {
      zoomTimer = null;
      for (const [channel, entities] of shown) {
        show(channel, entitiesCollection(entities.entities, entities.drawing));
      }
      if (lastHit) show("snap", markerCollection(lastHit));
    }, ZOOM_SETTLE_MS);
  };

  const detach = (): void => {
    const map = attached;
    if (!map) return;
    attached = null;
    if (zoomTimer !== null) clearTimeout(zoomTimer);
    zoomTimer = null;
    lastPxPerM.clear();
    safely(() => {
      map.off("style.load", onStyleLoad);
      map.off("zoomend", onZoomEnd);
      for (const channel of [...CHANNELS].reverse()) {
        for (const id of layerIds(channel).reverse()) {
          if (map.getLayer(id)) map.removeLayer(id);
        }
        if (map.getSource(sourceId(channel))) map.removeSource(sourceId(channel));
      }
    });
  };

  /** Attaches to the current map, if it changed, and returns it. */
  const mapForUpdate = (): MapLibreMap | null => {
    const map = currentMap(app);
    if (map !== attached) {
      detach();
      if (map) {
        attached = map;
        safely(() => {
          map.on("style.load", onStyleLoad);
          map.on("zoomend", onZoomEnd);
        });
      }
    }
    return map;
  };

  const show = (channel: Channel, fc: FeatureCollection): void => {
    // A part that never had content gets no source.
    if (fc.features.length === 0 && !data.has(channel)) return;
    data.set(channel, fc);
    const map = mapForUpdate();
    if (!map) return;
    safely(() => {
      ensure(map);
      raise(map);
      const source = map.getSource<GeoJSONSource>(sourceId(channel));
      if (source) void source.setData(fc);
      if (channel !== "snap" && channel !== "grips") {
        const pxPerM = 1 / metresPerPx(map);
        if (lastPxPerM.get(channel) !== pxPerM) {
          const id = `${sourceId(channel)}-text`;
          map.setLayoutProperty(id, "text-size", textSize(pxPerM));
          lastPxPerM.set(channel, pxPerM);
        }
      }
    });
  };

  const entitiesCollection = (
    entities: readonly (NewEntity | DrawEntity)[],
    drawing: Drawing,
  ): FeatureCollection => {
    if (entities.length === 0) return EMPTY;
    const map = attached ?? currentMap(app);
    const chordTol = map ? metresPerPx(map) : MIN_METRES_PER_PIXEL;
    const own: DrawEntity[] = entities.map((e, i) => ({
      ...e,
      id: `o${String(i)}`,
      layer: OVERLAY_LAYER_NAME,
      style: { color: null, linetype: null, lineweight: null },
    }));
    const d: Drawing = { ...drawing, layers: [OVERLAY_LAYER], entities: own };
    const textIds = new Set(own.filter((e) => e.type === "text").map((e) => e.id));
    let scale = DEFAULT_DRAWING_SCALE;
    safely(() => {
      scale = getDrawingScale();
    });
    return decorate(displayGeoJson(d, OVERLAY_LAYER_NAME, toLngLat, chordTol, scale), textIds);
  };

  const markerCollection = (hit: SnapHit): FeatureCollection => {
    const map = attached ?? currentMap(app);
    if (!map) return EMPTY;
    try {
      const [lng, lat] = toLngLat(hit.p);
      const centre = map.project({ lng, lat });
      const features: Feature[] = markerOutline(hit.kind).map((run) => {
        const coordinates: Position[] = run.map(([dx, dy]) => {
          const q = map.unproject([centre.x + dx, centre.y + dy]);
          return [q.lng, q.lat];
        });
        return {
          type: "Feature",
          geometry: { type: "LineString", coordinates },
          properties: { kind: hit.kind },
        };
      });
      return { type: "FeatureCollection", features };
    } catch (error) {
      console.warn("[GeoLibre CAD] Could not draw the snap marker", error);
      return EMPTY;
    }
  };

  const showEntities = (
    channel: "selection" | "preview",
    entities: readonly (NewEntity | DrawEntity)[],
    drawing: Drawing,
  ): void => {
    if (entities.length === 0) shown.delete(channel);
    else shown.set(channel, { entities, drawing });
    show(channel, entitiesCollection(entities, drawing));
  };

  const gripsCollection = (points: readonly Vec2[], active: Vec2 | null): FeatureCollection => {
    if (points.length === 0) return EMPTY;
    const features: Feature[] = points.map((p) => {
      const [lng, lat] = toLngLat(p);
      const isActive = active?.[0] === p[0] && active[1] === p[1];
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [lng, lat] },
        properties: { active: isActive },
      };
    });
    return { type: "FeatureCollection", features };
  };

  return {
    setPreview(entities, drawing) {
      showEntities("preview", entities, drawing);
    },
    setSnap(hit) {
      lastHit = hit;
      if (!hit) {
        show("snap", EMPTY);
        return;
      }
      mapForUpdate();
      show("snap", markerCollection(hit));
    },
    setSelection(entities, drawing) {
      showEntities("selection", entities, drawing);
    },
    setGrips(points, active = null) {
      show("grips", gripsCollection(points, active));
    },
    dispose() {
      detach();
      data.clear();
      shown.clear();
      lastHit = null;
    },
  };
}

/**
 * Runs a map update, logging instead of throwing.
 * @param update - The update.
 */
function safely(update: () => void): void {
  try {
    update();
  } catch (error) {
    console.warn("[GeoLibre CAD] Could not update the drawing overlay", error);
  }
}
