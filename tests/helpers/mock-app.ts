/**
 * In-memory GeoLibre host for tests: a plain-object host API and a fake MapLibre map.
 * No maplibre-gl runtime import; the map is a structural stand-in.
 */

import type { Map as MapLibreMap } from "maplibre-gl";
import type { HostApp } from "../../src/host/app-types";

/** A fake MapLibre style layer. */
export interface MockStyleLayer {
  id: string;
  type: string;
  source?: string;
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
}

/** A fake MapLibre interaction handler (`dragPan`, `doubleClickZoom`, ...). */
export interface MockHandler {
  enable: () => void;
  disable: () => void;
  isEnabled: () => boolean;
}

/**
 * Builds a fake interaction handler.
 * @param enabled - The initial state.
 * @returns The handler.
 */
function makeHandler(enabled = true): MockHandler {
  let on = enabled;
  return {
    enable: () => {
      on = true;
    },
    disable: () => {
      on = false;
    },
    isEnabled: () => on,
  };
}

/** The fake map plus helpers to fire its events and count its listeners. */
export type MockMap = MapLibreMap & {
  emit: (type: string, event?: unknown) => void;
  /** Number of listeners registered across every event type. */
  listenerCount: () => number;
  /** Data last set on each GeoJSON source, by source id. */
  sourceData: Map<string, unknown>;
  /** Sets the zoom that `getZoom`, `project` and `unproject` use. */
  setZoom: (zoom: number) => void;
  /** Offsets passed to `panBy`, in call order. */
  pans: [number, number][];
  /** Removes every style layer and source, as `setStyle` with `diff: false` does. */
  wipeStyle: () => void;
};

type Listener = (event?: unknown) => void;

/**
 * Builds a fake map answering the style queries, the listener methods and the source and layer
 * methods the panel's preview uses.
 * @param initialLayers - The style layers the map reports.
 * @returns The fake map.
 */
export function makeMockMap(initialLayers: readonly MockStyleLayer[] = []): MockMap {
  const layers: MockStyleLayer[] = [...initialLayers];
  const listeners = new Map<string, Set<Listener>>();
  const onceWrappers = new Map<Listener, Listener>();
  const sourceData = new Map<string, unknown>();
  const sourceTypes = new Map<string, string | undefined>();
  const canvas = { style: { cursor: "" } };
  // A real element under jsdom, so tests can nest a canvas in it; a bare target otherwise.
  const container: EventTarget =
    typeof document === "undefined" ? new EventTarget() : document.createElement("div");
  const pans: [number, number][] = [];
  const center = { lng: 103.85, lat: 1.29 };
  let zoom = 15;
  // Plain equirectangular screen: 256 px per 360 degrees at zoom 0, origin at the centre.
  const pxPerDeg = (): number => (256 * 2 ** zoom) / 360;
  const find = (id: string): MockStyleLayer | undefined => layers.find((layer) => layer.id === id);
  const map = {
    getStyle: () => ({ version: 8, sources: {}, layers: layers.map((layer) => ({ ...layer })) }),
    getLayer: (id: string) => find(id),
    getPaintProperty: (id: string, name: string) => find(id)?.paint?.[name],
    getLayoutProperty: (id: string, name: string) => find(id)?.layout?.[name],
    getCanvas: () => canvas,
    getCanvasContainer: () => container,
    dragPan: makeHandler(),
    dragRotate: makeHandler(),
    doubleClickZoom: makeHandler(),
    boxZoom: makeHandler(),
    getLayersOrder: () => layers.map((layer) => layer.id),
    moveLayer: (id: string, beforeId?: string) => {
      const index = layers.findIndex((layer) => layer.id === id);
      const [layer] = index >= 0 ? layers.splice(index, 1) : [];
      if (!layer) throw new Error(`no layer ${id}`);
      const at = beforeId === undefined ? -1 : layers.findIndex((l) => l.id === beforeId);
      layers.splice(at >= 0 ? at : layers.length, 0, layer);
    },
    panBy: (offset: [number, number]) => {
      pans.push([offset[0], offset[1]]);
      return map;
    },
    pans,
    wipeStyle: () => {
      layers.length = 0;
      sourceData.clear();
      sourceTypes.clear();
    },
    getCenter: () => ({ ...center }),
    getZoom: () => zoom,
    setZoom: (z: number) => {
      zoom = z;
    },
    project: (p: { lng: number; lat: number }) => ({
      x: (p.lng - center.lng) * pxPerDeg(),
      y: (center.lat - p.lat) * pxPerDeg(),
    }),
    unproject: (p: [number, number] | { x: number; y: number }) => {
      const [x, y] = Array.isArray(p) ? p : [p.x, p.y];
      return { lng: center.lng + x / pxPerDeg(), lat: center.lat - y / pxPerDeg() };
    },
    setPaintProperty: (id: string, name: string, value: unknown) => {
      const layer = find(id);
      if (!layer) throw new Error(`no layer ${id}`);
      layer.paint = { ...layer.paint, [name]: value };
    },
    setLayoutProperty: (id: string, name: string, value: unknown) => {
      const layer = find(id);
      if (!layer) throw new Error(`no layer ${id}`);
      layer.layout = { ...layer.layout, [name]: value };
    },
    addSource: (id: string, spec: { type?: string; data?: unknown }) => {
      sourceData.set(id, spec.data);
      sourceTypes.set(id, spec.type);
    },
    getSource: (id: string) =>
      sourceData.has(id)
        ? {
            type: sourceTypes.get(id),
            setData: (data: unknown) => {
              sourceData.set(id, data);
            },
          }
        : undefined,
    removeSource: (id: string) => {
      sourceData.delete(id);
    },
    addLayer: (layer: MockStyleLayer, beforeId?: string) => {
      const index = beforeId === undefined ? -1 : layers.findIndex((l) => l.id === beforeId);
      layers.splice(index >= 0 ? index : layers.length, 0, { ...layer });
    },
    removeLayer: (id: string) => {
      const index = layers.findIndex((layer) => layer.id === id);
      if (index >= 0) layers.splice(index, 1);
    },
    on: (type: string, listener: Listener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return map;
    },
    off: (type: string, listener: Listener) => {
      const set = listeners.get(type);
      set?.delete(onceWrappers.get(listener) ?? listener);
      onceWrappers.delete(listener);
      return map;
    },
    once: (type: string, listener: Listener) => {
      const wrapped: Listener = (event) => {
        map.off(type, listener);
        listener(event);
      };
      onceWrappers.set(listener, wrapped);
      return map.on(type, wrapped);
    },
    listens: (type: string) => (listeners.get(type)?.size ?? 0) > 0,
    listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    emit: (type: string, event?: unknown) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    },
    sourceData,
  };
  return map as unknown as MockMap;
}

/**
 * Builds a host API with no layers and an empty map; override what a test needs.
 * @param overrides - Host members to replace.
 * @returns The mock host.
 */
export function makeMockApp(overrides: Partial<HostApp> = {}): HostApp {
  const map = makeMockMap();
  return {
    addMapControl: () => true,
    removeMapControl: () => undefined,
    listLayers: () => [],
    listLayerGroups: () => [],
    getLayerFeatures: () => [],
    getMap: () => map,
    ...overrides,
  };
}
