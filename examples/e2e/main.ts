/**
 * End-to-end harness: a real MapLibre map and a GeoLibre-like host backed by it, with the fixture
 * layers, a generated raster image and the GeoLibre CAD plugin activated. It follows GeoLibre's
 * conventions: `source-<id>` sources, `layer-<id>-<kind>` style layers, a bottom-first
 * `listLayers`, a preserved drawing buffer and layer visibility applied on the next frame. Layers
 * a plugin paints itself (`registerExternalNativeLayer`) are listed like the others, in layer
 * groups, and their visibility goes to their MapLibre layers and paint bridge as in GeoLibre.
 * Project state saved in session storage under {@link PROJECT_STATE_KEY} is applied before the
 * plugin is activated, as GeoLibre does when it opens a project.
 * @packageDocumentation
 */

import type { Feature, FeatureCollection, Geometry } from "geojson";
import { Map as MapLibreMap, type LayerSpecification, type SourceSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { createProjector, resolveCrs } from "../../src/core/crs/projector";
import plugin from "../../src/geolibre";
import type {
  HostApp,
  HostLayerGroupSummary,
  HostLayerSummary,
  HostNativePaintBridge,
} from "../../src/host/app-types";
import type {
  GeoLibreRightPanelRegistration,
  GeoLibreToolbarMenu,
} from "../../src/lib/geolibre/host-api";
import parcelsText from "../../tests/fixtures/layers/parcels.geojson?raw";
import roadsText from "../../tests/fixtures/layers/roads.geojson?raw";
import treesText from "../../tests/fixtures/layers/trees.geojson?raw";
import {
  INITIAL_CAMERA,
  MARKER_LNG_LAT,
  PROJECT_STATE_KEY,
  MARKER_SIDE_PX,
  RASTER_BOX,
  RASTER_SIZE,
  rasterPixelOf,
  SELECTED_RING,
} from "./scene";

/** The map's camera, layer visibility and style layer visibility at one moment. */
export interface HarnessSnapshot {
  camera: { center: [number, number]; zoom: number; bearing: number; pitch: number };
  /** `visible` of every host layer, by layer id. */
  appVisibility: Record<string, boolean>;
  /** `layout.visibility` of every style layer, by style layer id. */
  styleVisibility: Record<string, string>;
}

/** What the harness exposes to the test on `window.gceHarness`. */
export interface Harness {
  /** True once the plugin is active and the map has rendered. */
  ready: boolean;
  /** Reads the current map state. */
  snapshot: () => HarnessSnapshot;
  /** The harness map. */
  map: MapLibreMap;
  /** The plugin's project state, as GeoLibre would save it. */
  projectState: () => unknown;
  /** Sets the text the next `importTextFile` call returns; `null` makes it a cancel. */
  setImportText: (text: string | null) => void;
  /** Shows or hides a layer as GeoLibre's Layers panel does. */
  setLayerVisibility: (id: string, visible: boolean) => void;
  /** Summaries of every layer, as `listLayers` gives them. */
  listLayers: () => HostLayerSummary[];
  /** Projects a lon/lat to an EPSG CRS with the plugin's own projector (as the drawing does). */
  projectTo: (code: number, lngLat: [number, number]) => [number, number];
}

declare global {
  interface Window {
    gceHarness?: Harness;
  }
}

/** One host layer: its summary, inline features and style layer ids. */
interface HarnessLayer {
  summary: HostLayerSummary;
  features: Feature<Geometry | null>[];
  styleIds: string[];
  /** The paint bridge of a layer the plugin paints itself. */
  bridge?: HostNativePaintBridge;
}

/** Draws the raster image: a grey grid with a red marker square, as a PNG data URL. */
function rasterDataUrl(): string {
  const canvas = document.createElement("canvas");
  canvas.width = RASTER_SIZE.width;
  canvas.height = RASTER_SIZE.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas");
  context.fillStyle = "#d9d9d9";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#555555";
  for (let x = 0; x < canvas.width; x += 50) context.fillRect(x, 0, 2, canvas.height);
  for (let y = 0; y < canvas.height; y += 50) context.fillRect(0, y, canvas.width, 2);
  const [mx, my] = rasterPixelOf(MARKER_LNG_LAT);
  context.fillStyle = "#ff0000";
  context.fillRect(
    mx - MARKER_SIDE_PX / 2,
    my - MARKER_SIDE_PX / 2,
    MARKER_SIDE_PX,
    MARKER_SIDE_PX,
  );
  return canvas.toDataURL("image/png");
}

/** Waits for the map's `load` event. */
function loaded(map: MapLibreMap): Promise<void> {
  return new Promise((resolve) => {
    if (map.loaded()) resolve();
    else
      map.once("load", () => {
        resolve();
      });
  });
}

/** What the host does besides the map and the layers: the text the next file import returns. */
interface HostInputs {
  importText: string | null;
}

/** Applies a layer's visibility to its style layers, as GeoLibre's store sync does. */
function applyVisibility(map: MapLibreMap, layer: HarnessLayer): void {
  for (const styleId of layer.styleIds) {
    if (map.getLayer(styleId)) {
      map.setLayoutProperty(styleId, "visibility", layer.summary.visible ? "visible" : "none");
    }
  }
}

/** Builds the host API over the map and the layer list. */
function createHost(map: MapLibreMap, layers: HarnessLayer[], inputs: HostInputs): HostApp {
  const panels = new Map<string, GeoLibreRightPanelRegistration>();
  const groups: HostLayerGroupSummary[] = [];
  const toolbar = document.getElementById("toolbar");
  const panelBox = document.getElementById("panel");
  let openPanel: { id: string; cleanup: (() => void) | null } | null = null;
  const find = (id: string): HarnessLayer | undefined =>
    layers.find((layer) => layer.summary.id === id);

  return {
    addMapControl: (control) => {
      map.addControl(control, "top-right");
      return true;
    },
    removeMapControl: (control) => {
      map.removeControl(control);
    },
    getMap: () => map,
    getViewBounds: () => {
      const b = map.getBounds();
      return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    },
    getMapProjection: () => "mercator",
    getMapCrs: () => null,
    listLayers: () => layers.map((layer) => ({ ...layer.summary })),
    getLayers: () => layers.map((layer) => layer.summary.id),
    getLayerFeatures: (id) => {
      const layer = find(id);
      if (!layer) throw new Error(`No layer with id "${id}"`);
      return structuredClone(layer.features);
    },
    getSelectedFeatures: () => [
      {
        type: "Feature",
        properties: { name: "Site" },
        geometry: { type: "Polygon", coordinates: [SELECTED_RING.map((p) => [...p])] },
      },
    ],
    getDrawnFeatures: () => [],
    setLayerVisibility: (id, visible) => {
      const layer = find(id);
      if (!layer) return;
      layer.summary.visible = visible;
      // GeoLibre's store sync writes the style on a later frame, then tells a plugin-painted
      // layer through its paint bridge.
      requestAnimationFrame(() => {
        applyVisibility(map, layer);
        layer.bridge?.setVisibility?.(layer.summary.visible);
      });
    },
    onLayersChanged: () => () => undefined,
    registerExternalNativeLayer: (registration) => {
      const known = find(registration.id);
      if (known) {
        // Registering again updates the layer and keeps its visibility and position.
        known.summary.name = registration.name;
        known.styleIds = [...registration.nativeLayerIds];
        if (registration.paintBridge) known.bridge = registration.paintBridge;
        applyVisibility(map, known);
        return;
      }
      const layer: HarnessLayer = {
        summary: {
          id: registration.id,
          name: registration.name,
          type: registration.type ?? "external-native",
          visible: true,
          opacity: registration.opacity ?? 1,
        },
        features: [],
        styleIds: [...registration.nativeLayerIds],
      };
      if (registration.paintBridge) layer.bridge = registration.paintBridge;
      layers.push(layer);
    },
    unregisterExternalNativeLayer: (id) => {
      const index = layers.findIndex((layer) => layer.summary.id === id);
      if (index >= 0) layers.splice(index, 1);
    },
    addLayerGroup: (name = "Group") => {
      const id = crypto.randomUUID();
      groups.push({ id, name, parentId: null, visible: true, opacity: 1, collapsed: false });
      return id;
    },
    removeLayerGroup: (id) => {
      const index = groups.findIndex((group) => group.id === id);
      if (index >= 0) groups.splice(index, 1);
    },
    listLayerGroups: () => groups.map((group) => ({ ...group })),
    getActiveMapTool: () => null,
    importTextFile: () => Promise.resolve(inputs.importText),
    registerRightPanel: (panel) => {
      panels.set(panel.id, panel);
      return () => {
        panels.delete(panel.id);
      };
    },
    openRightPanel: (id) => {
      const panel = panels.get(id);
      if (!panel || !panelBox) return false;
      if (openPanel?.id === id) return true;
      openPanel?.cleanup?.();
      panelBox.replaceChildren();
      openPanel = { id, cleanup: panel.render(panelBox) ?? null };
      return true;
    },
    closeRightPanel: (id) => {
      if (openPanel?.id !== id) return;
      openPanel.cleanup?.();
      openPanel = null;
      panelBox?.replaceChildren();
    },
    registerToolbarMenu: (menu: GeoLibreToolbarMenu) => {
      const box = document.createElement("div");
      box.dataset.menu = menu.id;
      for (const item of menu.items) {
        if (item.type === "submenu" || item.type === "separator") continue;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = item.label;
        button.addEventListener("click", () => {
          item.onSelect();
        });
        box.append(button);
      }
      toolbar?.append(box);
      return () => {
        box.remove();
      };
    },
  };
}

/** Adds a host layer with its source and style layers, on top of the others. */
function addLayer(
  map: MapLibreMap,
  layers: HarnessLayer[],
  summary: Omit<HostLayerSummary, "id" | "opacity">,
  source: SourceSpecification,
  styles: (Omit<LayerSpecification, "id" | "source"> & { suffix: string })[],
  features: Feature<Geometry | null>[] = [],
): void {
  const id = crypto.randomUUID();
  map.addSource(`source-${id}`, source);
  const styleIds: string[] = [];
  for (const { suffix, ...style } of styles) {
    const styleId = `layer-${id}-${suffix}`;
    const visibility = summary.visible ? "visible" : "none";
    const layout = { ...("layout" in style ? style.layout : {}), visibility };
    map.addLayer({ ...style, id: styleId, source: `source-${id}`, layout } as LayerSpecification);
    styleIds.push(styleId);
  }
  layers.push({ summary: { ...summary, id, opacity: 1 }, features, styleIds });
}

/** Parses a fixture file; MapLibre's typings omit null geometries, which it skips. */
function fixture(text: string): FeatureCollection {
  return JSON.parse(text) as FeatureCollection;
}

/** Builds the map, the layers and the host, then activates the plugin. */
async function main(): Promise<void> {
  const map = new MapLibreMap({
    container: "map",
    style: {
      version: 8,
      glyphs: `${location.origin}/glyphs/{fontstack}/{range}.pbf`,
      sources: {},
      layers: [{ id: "background", type: "background", paint: { "background-color": "#f4f1ea" } }],
    },
    ...INITIAL_CAMERA,
    canvasContextAttributes: { preserveDrawingBuffer: true },
  });
  await loaded(map);

  const layers: HarnessLayer[] = [];
  const [west, south, east, north] = RASTER_BOX;
  addLayer(
    map,
    layers,
    { name: "Grid", type: "xyz", visible: true },
    {
      type: "image",
      url: rasterDataUrl(),
      coordinates: [
        [west, north],
        [east, north],
        [east, south],
        [west, south],
      ],
    },
    [{ suffix: "raster", type: "raster", paint: { "raster-fade-duration": 0 } }],
  );
  const parcels = fixture(parcelsText);
  addLayer(
    map,
    layers,
    { name: "Parcels", type: "geojson", visible: true },
    { type: "geojson", data: parcels },
    [
      { suffix: "fill", type: "fill", paint: { "fill-color": "#cccccc", "fill-opacity": 0.5 } },
      { suffix: "line", type: "line", paint: { "line-color": "#333333", "line-width": 2 } },
    ],
    parcels.features,
  );
  const roads = fixture(roadsText);
  addLayer(
    map,
    layers,
    { name: "Roads", type: "geojson", visible: true },
    { type: "geojson", data: roads },
    [
      { suffix: "line", type: "line", paint: { "line-color": "#1f4fbf", "line-width": 3 } },
      {
        suffix: "label",
        type: "symbol",
        layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"] },
      },
    ],
    roads.features,
  );
  const trees = fixture(treesText);
  addLayer(
    map,
    layers,
    { name: "Trees", type: "geojson", visible: false },
    { type: "geojson", data: trees },
    [
      {
        suffix: "circle",
        type: "circle",
        paint: { "circle-color": "#00aa00", "circle-radius": 4 },
      },
    ],
    trees.features,
  );

  const inputs: HostInputs = { importText: null };
  const app = createHost(map, layers, inputs);
  // GeoLibre restores a project's plugin state before it activates the plugins.
  const saved = sessionStorage.getItem(PROJECT_STATE_KEY);
  if (saved !== null) plugin.applyProjectState?.(app, JSON.parse(saved) as unknown);
  await plugin.activate(app);
  await new Promise<void>((resolve) =>
    map.once("idle", () => {
      resolve();
    }),
  );

  window.gceHarness = {
    ready: true,
    map,
    projectState: () => plugin.getProjectState?.(),
    setImportText: (text) => {
      inputs.importText = text;
    },
    setLayerVisibility: (id, visible) => {
      app.setLayerVisibility?.(id, visible);
    },
    listLayers: () => layers.map((layer) => ({ ...layer.summary })),
    projectTo: (code, lngLat) => {
      const [x, y] = createProjector(resolveCrs({ kind: "epsg", code }, lngLat)).forward(lngLat);
      return [x, y];
    },
    snapshot: () => {
      const center = map.getCenter();
      const styleVisibility: Record<string, string> = {};
      for (const layer of map.getStyle().layers) {
        const value: unknown = map.getLayoutProperty(layer.id, "visibility");
        styleVisibility[layer.id] = typeof value === "string" ? value : "visible";
      }
      return {
        camera: {
          center: [center.lng, center.lat],
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          pitch: map.getPitch(),
        },
        appVisibility: Object.fromEntries(
          layers.map((layer) => [layer.summary.id, layer.summary.visible]),
        ),
        styleVisibility,
      };
    },
  };
}

void main();
