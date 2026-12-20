/**
 * The CAD drawing as GeoLibre layers: one plugin-painted layer per drawing layer, plus the locked
 * survey reference, in a "CAD" Layers-panel group. The plugin renders each one into MapLibre
 * itself (a GeoJSON source with line, fill and text style layers) and keeps GeoLibre's layer list
 * and visibility in step with the drawing in both directions.
 * @packageDocumentation
 */

import type { Feature, FeatureCollection } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { createProjector, resolveCrs, type Projector } from "../../core/crs/projector";
import { displayGeoJson } from "../../core/draw/convert/to-geojson";
import { DrawOpError } from "../../core/draw/errors";
import { removeLayer, shownLayers } from "../../core/draw/model";
import type { DrawingStore } from "../../core/draw/store";
import type { DrawEntity, DrawLayer, Drawing, ResolvedCrs } from "../../core/draw/types";
import type { Vec2 } from "../../core/types";
import type { HostApp, HostNativeLayerRegistration, HostNativePaintBridge } from "../app-types";
import {
  assignSlugs,
  CAD_LAYER_PREFIX,
  cadStyleLayers,
  decorate,
  ensureHatchPatternImages,
  hatchFillOpacity,
  mapIds,
  metresPerPixel,
  MIN_METRES_PER_PIXEL,
  REF_SLUG,
  slugify,
  styleFont,
  textSize,
} from "./layer-style";

/** Keeps the drawing's GeoLibre layers and their map rendering in step with the store. */
export interface CadLayerSync {
  /**
   * Brings registrations and map output up to date with a drawing (normally the store's).
   * @param d - The drawing to show.
   */
  sync(d: Drawing): void;
  /**
   * Tells whether GeoLibre shows the survey reference: `gcad-ref`'s own visibility flag in the
   * Layers panel, as last seen on a sync (a hidden group does not count, as for snapping to
   * GeoLibre's layers).
   * @returns `false` once the user hid it; `true` otherwise, also when GeoLibre cannot tell.
   */
  referenceVisible(): boolean;
  /** Unregisters every layer, removes the map output and stops listening. */
  dispose(): void;
}

/** Name of the Layers-panel group holding the CAD layers. */
const GROUP_NAME = "CAD";
/** Delay after the last `zoomend` before the drawing is re-tessellated, in milliseconds. */
const ZOOM_SETTLE_MS = 100;

/** One GeoLibre layer the sync shows: a drawing layer or the survey reference. */
interface Target {
  id: string;
  slug: string;
  name: string;
  /** The drawing layer, or `null` for the survey reference. */
  layer: DrawLayer | null;
}

/** A registration GeoLibre accepted and listed. */
interface Registered {
  name: string;
  /** The drawing layer's name, or `null` for the survey reference. */
  layerName: string | null;
  groupId: string | undefined;
}

/** What a source was last filled from; unchanged inputs skip `setData`. */
interface RenderKey {
  entities: readonly DrawEntity[];
  owner: unknown;
  dimStyle: unknown;
  crs: unknown;
  scale: number;
  view: number;
}

/** Whether two render keys describe the same source data. */
function sameKey(a: RenderKey | undefined, b: RenderKey): boolean {
  if (
    !a ||
    a.owner !== b.owner ||
    a.dimStyle !== b.dimStyle ||
    a.crs !== b.crs ||
    a.scale !== b.scale ||
    a.view !== b.view ||
    a.entities.length !== b.entities.length
  ) {
    return false;
  }
  return a.entities.every((e, i) => e === b.entities[i]);
}

/** Runs a host or map call, logging instead of throwing; returns whether it succeeded. */
function guarded(what: string, run: () => void): boolean {
  try {
    run();
    return true;
  } catch (error) {
    console.warn(`[GeoLibre CAD] ${what}:`, error);
    return false;
  }
}

/**
 * Shows the drawing in the store as GeoLibre layers and keeps them in step.
 *
 * Registration: one GeoLibre layer per drawing layer (`gcad-layer-<slug>`; layer "0" only while
 * it holds objects, see `shownLayers`) and, when the drawing has a survey reference, `gcad-ref`
 * (its layers that are on), with `paintMode: "plugin"` and a paint bridge, in the "CAD" group
 * (`addLayerGroup` is called once, and again only when the group is gone, as after a project
 * load). A registration counts only once GeoLibre accepted it and
 * lists the id. Layers of a reopened project that the drawing lacks are unregistered.
 *
 * Rendering: a GeoJSON source and line, fill and text style layers per layer, refreshed on store
 * changes (the drawing scale is read once per sync) and re-tessellated once zooming settles
 * (chord tolerance: the metres per pixel at the view centre, at least 0.1 mm). After a map style
 * change (`style.load`, which wipes every plugin source and layer) everything is drawn and
 * registered again, so GeoLibre re-applies visibility and order. GeoLibre's opacity reaches the
 * style layers through the bridge. Without a map the registrations are kept and rendering is
 * skipped.
 *
 * Visibility: a drawing layer's own visibility in GeoLibre and its `on` flag follow each other.
 * A change in GeoLibre (noticed through the bridge or on the next sync, also while a hidden group
 * keeps the effective visibility unchanged) sets `on` through `store.setUntracked`, so undo and
 * redo keep both edits and visibility; a change of `on` in the drawing calls
 * `setLayerVisibility`. The reference's visibility belongs to GeoLibre alone; the sync only
 * records it ({@link CadLayerSync.referenceVisible}), so snapping can leave a hidden survey out.
 *
 * Removal: a drawing layer the user removes in GeoLibre is removed from the drawing (undoable),
 * except layer "0" and the drawing's last other layer, which `removeLayer` refuses: GeoLibre
 * only reports a removal after the fact, so those are registered again; removing `gcad-ref` in
 * the Layers panel removes the survey reference from the drawing (undoable).
 * @param app - The GeoLibre host API.
 * @param store - The drawing store; the sync follows it until disposed.
 * @param getDrawingScale - Reads the drawing scale denominator, for dimension sizes.
 * @returns The sync; call `dispose` on deactivate.
 * @throws Never throws; failing host or map calls are logged.
 */
export function createCadLayerSync(
  app: HostApp,
  store: DrawingStore,
  getDrawingScale: () => number,
): CadLayerSync {
  const registered = new Map<string, Registered>();
  /** Ids whose registration GeoLibre accepted, listed or not: all are unregistered on dispose. */
  const accepted = new Set<string>();
  /** Bridges by GeoLibre id, reused across registrations. */
  const bridges = new Map<string, HostNativePaintBridge>();
  /** The current targets by GeoLibre id, for the bridge callbacks. */
  const current = new Map<string, Target>();
  /** The own visibility flag last seen in GeoLibre or set there, by GeoLibre id. */
  const lastOwn = new Map<string, boolean>();
  const rendered = new Map<string, RenderKey>();
  const lastPxPerM = new Map<string, number>();
  const opacity = new Map<string, number>();
  const projectors = new Map<string, Projector | null>();
  const views = new Map<string, { chordTol: number; pxPerM: number }>();
  let prevNames: readonly string[] = [];
  let prevSlugs: ReadonlyMap<string, string> = new Map();
  let groupId: string | undefined;
  let groupRequested = false;
  let viewGeneration = 0;
  let attachedMap: MapLibreMap | null = null;
  let font: string[] | null = null;
  let forceRegister = false;
  let zoomTimer: ReturnType<typeof setTimeout> | undefined;
  let syncing = false;
  let again = false;
  let disposed = false;

  const getMap = (): MapLibreMap | null => {
    try {
      return app.getMap?.() ?? null;
    } catch {
      return null;
    }
  };

  const projectorFor = (crs: ResolvedCrs): Projector | null => {
    const key = JSON.stringify(crs);
    if (!projectors.has(key)) {
      let projector: Projector | null = null;
      guarded("Cannot project the drawing CRS", () => {
        projector = createProjector(resolveCrs(crs, [0, 0]));
      });
      projectors.set(key, projector);
    }
    return projectors.get(key) ?? null;
  };

  const viewFor = (map: MapLibreMap, crs: ResolvedCrs, projector: Projector) => {
    const key = JSON.stringify(crs);
    let view = views.get(key);
    if (!view) {
      let mpp = MIN_METRES_PER_PIXEL;
      guarded("Cannot measure the view", () => {
        mpp = metresPerPixel(map, projector);
      });
      view = { chordTol: mpp, pxPerM: 1 / mpp };
      views.set(key, view);
    }
    return view;
  };

  /** The host's own visibility flag of every layer, by id; `null` when it cannot be read. */
  const hostLayers = (): Map<string, boolean> | null => {
    if (!app.listLayers) return null;
    try {
      return new Map(app.listLayers().map((s) => [s.id, s.visible]));
    } catch (error) {
      console.warn("[GeoLibre CAD] Cannot list layers:", error);
      return null;
    }
  };

  /** Whether the CAD group and its parents are shown; `true` when GeoLibre cannot tell. */
  const groupVisible = (): boolean => {
    if (groupId === undefined) return true;
    try {
      const groups = new Map((app.listLayerGroups?.() ?? []).map((g) => [g.id, g]));
      const seen = new Set<string>();
      let group = groups.get(groupId);
      while (group && !seen.has(group.id)) {
        seen.add(group.id);
        if (!group.visible) return false;
        group = group.parentId === null ? undefined : groups.get(group.parentId);
      }
      return true;
    } catch {
      return true;
    }
  };

  /** Sets `on` of drawing layers everywhere in the store's history, recording nothing. */
  const adoptVisibility = (changes: ReadonlyMap<string, boolean>): void => {
    store.setUntracked((snapshot) => ({
      ...snapshot,
      layers: snapshot.layers.map((l) => {
        const on = changes.get(l.name);
        return on === undefined || on === l.on ? l : { ...l, on };
      }),
    }));
  };

  const onVisibility = (id: string, effective: boolean): void => {
    if (disposed) return;
    // The effective value folds in the groups; the layer's own flag is read on the sync.
    if (app.listLayers) {
      sync(store.get());
      return;
    }
    const layerName = current.get(id)?.layer?.name;
    const layer = store.get().layers.find((l) => l.name === layerName);
    if (layer && layer.on !== effective) adoptVisibility(new Map([[layer.name, effective]]));
  };

  const setOpacity = (id: string, value: number): void => {
    const target = current.get(id);
    if (!target || disposed) return;
    opacity.set(target.slug, value);
    const map = getMap();
    if (!map) return;
    const ids = mapIds(target.slug);
    const props: [
      string,
      "line-opacity" | "fill-opacity" | "text-opacity",
      number | ReturnType<typeof hatchFillOpacity>,
    ][] = [
      [ids.hatch, "fill-opacity", hatchFillOpacity(value)],
      [ids.hatchPat, "fill-opacity", 0.75 * value],
      [ids.line, "line-opacity", value],
      [ids.fill, "fill-opacity", value],
      [ids.text, "text-opacity", value],
    ];
    for (const [layerId, prop, paintValue] of props) {
      guarded("Cannot set opacity", () => {
        if (map.getLayer(layerId)) map.setPaintProperty(layerId, prop, paintValue);
      });
    }
  };

  const bridgeFor = (id: string): HostNativePaintBridge => {
    let bridge = bridges.get(id);
    if (!bridge) {
      bridge = {
        setOpacity: (value) => {
          setOpacity(id, value);
        },
        setVisibility: (visible) => {
          onVisibility(id, visible);
        },
      };
      bridges.set(id, bridge);
    }
    return bridge;
  };

  const removeMapOutput = (map: MapLibreMap, slug: string): void => {
    const ids = mapIds(slug);
    lastPxPerM.delete(slug);
    guarded("Cannot remove CAD map layers", () => {
      for (const layerId of [ids.hatch, ids.hatchPat, ids.line, ids.fill, ids.text]) {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
      }
      if (map.getSource(ids.source)) map.removeSource(ids.source);
    });
  };

  /** Builds the GeoJSON of a target and the key it was built from. */
  const buildData = (
    map: MapLibreMap,
    d: Drawing,
    target: Target,
    scale: number,
  ): { key: RenderKey; data: FeatureCollection; pxPerM: number } => {
    const ref = d.reference;
    const crs = target.layer ? d.crs : (ref?.crs ?? null);
    const entities: DrawEntity[] = [];
    const source = target.layer ? d.entities : (ref?.entities ?? []);
    for (const e of source) {
      if (!target.layer || e.layer === target.layer.name) entities.push(e);
    }
    const key: RenderKey = {
      entities,
      owner: target.layer ?? ref,
      dimStyle: d.dimStyle,
      crs,
      scale,
      view: viewGeneration,
    };
    const empty: FeatureCollection = { type: "FeatureCollection", features: [] };
    const projector = crs ? projectorFor(crs) : null;
    if (!crs || !projector) return { key, data: empty, pxPerM: 1 };
    const view = viewFor(map, crs, projector);
    const toLngLat = (p: Vec2): Vec2 => projector.inverse(p);
    const textIds = new Set(entities.filter((e) => e.type === "text").map((e) => e.id));
    if (target.layer) {
      const sub: Drawing = { ...d, entities };
      const fc = displayGeoJson(sub, target.layer.name, toLngLat, view.chordTol, scale);
      return { key, data: decorate(fc, textIds), pxPerM: view.pxPerM };
    }
    const features: Feature[] = [];
    if (ref) {
      const layers: DrawLayer[] = ref.layers.map((l) => ({
        name: l.name,
        color: l.color,
        linetype: "Continuous",
        lineweight: -3,
        on: l.on,
        locked: true,
      }));
      const sub: Drawing = { ...d, crs, layers, entities };
      for (const l of layers) {
        const fc = displayGeoJson(sub, l.name, toLngLat, view.chordTol, scale);
        for (const f of fc.features) features.push(f);
      }
    }
    const fc: FeatureCollection = { type: "FeatureCollection", features };
    return { key, data: decorate(fc, textIds), pxPerM: view.pxPerM };
  };

  /**
   * Creates or refreshes the source and style layers of a target. New style layers start with
   * the visibility GeoLibre shows (own flag and groups); GeoLibre owns it afterwards.
   */
  const render = (
    map: MapLibreMap,
    d: Drawing,
    target: Target,
    scale: number,
    own: ReadonlyMap<string, boolean> | null,
  ): void => {
    const ids = mapIds(target.slug);
    ensureHatchPatternImages(map);
    const { key, data, pxPerM } = buildData(map, d, target, scale);
    const existing = map.getSource<GeoJSONSource>(ids.source);
    if (!existing) {
      map.addSource(ids.source, { type: "geojson", data });
    } else if (!sameKey(rendered.get(target.slug), key)) {
      void existing.setData(data);
    }
    rendered.set(target.slug, key);
    font ??= styleFont(map);
    const visible = (own?.get(target.id) ?? target.layer?.on ?? true) && groupVisible();
    const op = opacity.get(target.slug) ?? 1;
    let addedLayer = false;
    for (const spec of cadStyleLayers(ids, op, font, pxPerM, visible)) {
      if (!map.getLayer(spec.id)) {
        map.addLayer(spec);
        addedLayer = true;
      }
    }
    if (addedLayer || lastPxPerM.get(target.slug) !== pxPerM) {
      map.setLayoutProperty(ids.text, "text-size", textSize(pxPerM));
      lastPxPerM.set(target.slug, pxPerM);
    }
  };

  const onZoomEnd = (): void => {
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => {
      zoomTimer = undefined;
      if (disposed) return;
      views.clear();
      viewGeneration += 1;
      sync(store.get());
    }, ZOOM_SETTLE_MS);
  };

  const onStyleLoad = (): void => {
    if (disposed) return;
    // The new style holds none of the plugin's sources and layers, and maybe other fonts.
    font = null;
    rendered.clear();
    lastPxPerM.clear();
    views.clear();
    viewGeneration += 1;
    forceRegister = true;
    sync(store.get());
  };

  const attach = (map: MapLibreMap | null): void => {
    if (map === attachedMap) return;
    if (attachedMap) {
      attachedMap.off("zoomend", onZoomEnd);
      attachedMap.off("style.load", onStyleLoad);
    }
    attachedMap = map;
    font = null;
    if (map) {
      map.on("zoomend", onZoomEnd);
      map.on("style.load", onStyleLoad);
    }
  };

  const targetsOf = (d: Drawing): Target[] => {
    const slugs = assignSlugs(d.layers, prevNames, prevSlugs);
    prevNames = d.layers.map((l) => l.name);
    prevSlugs = slugs;
    const targets: Target[] = [];
    if (d.reference) {
      targets.push({
        id: `${CAD_LAYER_PREFIX}${REF_SLUG}`,
        slug: REF_SLUG,
        name: `Survey reference: ${d.reference.fileName}`,
        layer: null,
      });
    }
    for (const layer of shownLayers(d)) {
      const slug = slugs.get(layer.name) ?? slugify(layer.name);
      targets.push({ id: `${CAD_LAYER_PREFIX}layer-${slug}`, slug, name: layer.name, layer });
    }
    return targets;
  };

  /** Registers a target unless GeoLibre already holds it unchanged; records it once listed. */
  const register = (target: Target, force: boolean): void => {
    const id = target.id;
    const layerName = target.layer?.name ?? null;
    const known = registered.get(id);
    if (
      !force &&
      known?.name === target.name &&
      known.layerName === layerName &&
      known.groupId === groupId
    ) {
      return;
    }
    const registerLayer = app.registerExternalNativeLayer;
    if (!registerLayer) return;
    const ids = mapIds(target.slug);
    const registration: HostNativeLayerRegistration = {
      id,
      name: target.name,
      nativeLayerIds: [ids.hatch, ids.hatchPat, ids.line, ids.fill, ids.text],
      sourceIds: [ids.source],
      paintMode: "plugin",
      paintBridge: bridgeFor(id),
      metadata: { geolibreCad: target.layer ? "layer" : "reference" },
    };
    if (groupId !== undefined) registration.groupId = groupId;
    const ok = guarded("Cannot register a CAD layer", () => {
      registerLayer(registration);
    });
    if (!ok) return;
    accepted.add(id);
    // Only a layer GeoLibre lists can later be missed as removed by the user.
    if (hostLayers()?.has(id) === false) return;
    registered.set(id, { name: target.name, layerName, groupId });
  };

  const unregister = (id: string): void => {
    registered.delete(id);
    accepted.delete(id);
    lastOwn.delete(id);
    guarded("Cannot unregister a CAD layer", () => {
      app.unregisterExternalNativeLayer?.(id);
    });
  };

  /** Whether GeoLibre still has a layer group; `true` when it cannot tell. */
  const groupExists = (id: string): boolean => {
    try {
      const groups = app.listLayerGroups?.();
      return groups === undefined || groups.some((g) => g.id === id);
    } catch {
      return true;
    }
  };

  /**
   * Brings the drawing layers' `on` flags and GeoLibre's own visibility flags together. A flag
   * GeoLibre changed since it was last seen wins; otherwise the drawing's flag is pushed.
   */
  const syncVisibility = (targets: readonly Target[]): void => {
    const own = hostLayers();
    if (!own) return;
    const adopted = new Map<string, boolean>();
    for (const target of targets) {
      const layer = target.layer;
      const hostOwn = own.get(target.id);
      if (hostOwn === undefined || !registered.has(target.id)) continue;
      // The reference's visibility belongs to GeoLibre: record it, never push it.
      if (!layer) {
        lastOwn.set(target.id, hostOwn);
        continue;
      }
      const last = lastOwn.get(target.id);
      lastOwn.set(target.id, hostOwn);
      if (last !== undefined && hostOwn !== last) {
        if (hostOwn !== layer.on) adopted.set(layer.name, hostOwn);
      } else if (hostOwn !== layer.on) {
        const on = layer.on;
        const setVisibility = app.setLayerVisibility;
        const pushed =
          setVisibility !== undefined &&
          guarded("Cannot set CAD layer visibility", () => {
            setVisibility(target.id, on);
          });
        if (pushed) lastOwn.set(target.id, on);
      }
    }
    if (adopted.size > 0) adoptVisibility(adopted);
  };

  const runSync = (d: Drawing): void => {
    if (disposed) return;
    const force = forceRegister;
    forceRegister = false;
    const map = getMap();
    attach(map);
    const scale = getDrawingScale();
    const targets = targetsOf(d);
    current.clear();
    for (const target of targets) current.set(target.id, target);
    const wanted = new Set(current.keys());
    const slugs = new Set(targets.map((t) => t.slug));

    // A project load (or the user) can delete the group; then it is created again.
    if (groupId !== undefined && !groupExists(groupId)) {
      groupId = undefined;
      groupRequested = false;
    }
    if (!groupRequested && app.addLayerGroup) {
      groupRequested = true;
      guarded("Cannot create the CAD layer group", () => {
        groupId = app.addLayerGroup?.(GROUP_NAME, [...wanted]);
      });
    }

    for (const id of [...registered.keys()]) {
      if (!wanted.has(id)) unregister(id);
    }
    // Layers of a reopened project that the drawing no longer has.
    for (const id of hostLayers()?.keys() ?? []) {
      if (id.startsWith(CAD_LAYER_PREFIX) && !wanted.has(id)) unregister(id);
    }
    for (const slug of [...rendered.keys()]) {
      if (slugs.has(slug)) continue;
      rendered.delete(slug);
      opacity.delete(slug);
      if (map) removeMapOutput(map, slug);
    }

    // Map output first, so GeoLibre finds the style layers when it syncs the registration.
    const own = map ? hostLayers() : null;
    for (const target of targets) {
      if (map) {
        guarded("Cannot draw a CAD layer", () => {
          render(map, d, target, scale, own);
        });
      }
      register(target, force);
    }
    syncVisibility(targets);
  };

  const sync = (d: Drawing): void => {
    if (disposed) return;
    if (syncing) {
      again = true;
      return;
    }
    syncing = true;
    try {
      runSync(d);
      while (again) {
        again = false;
        runSync(store.get());
      }
    } finally {
      syncing = false;
      again = false;
    }
  };

  const onLayersChanged = (layerIds: string[]): void => {
    if (disposed) return;
    const present = new Set(layerIds);
    const gone = [...registered].filter(([id]) => !present.has(id));
    if (gone.length === 0) return;
    const d = store.get();
    let next = d;
    const names: string[] = [];
    for (const [id, reg] of gone) {
      registered.delete(id);
      lastOwn.delete(id);
      if (reg.layerName === null) {
        next = { ...next, reference: null };
        names.push("reference");
      } else if (next.layers.some((l) => l.name === reg.layerName)) {
        try {
          next = removeLayer(next, reg.layerName);
          names.push(`layer "${reg.layerName}"`);
        } catch (error) {
          // Layer "0" or the last drawable layer: the sync below registers it again.
          if (!(error instanceof DrawOpError)) throw error;
        }
      }
    }
    if (next === d) {
      sync(d);
      return;
    }
    store.apply(next, names.length === 1 ? `Remove ${names.join("")}` : "Remove CAD layers");
  };

  const unsubscribeStore = store.subscribe((d) => {
    sync(d);
  });
  let unsubscribeLayers: (() => void) | undefined;
  guarded("Cannot follow GeoLibre's layers", () => {
    unsubscribeLayers = app.onLayersChanged?.(onLayersChanged);
  });

  sync(store.get());

  return {
    sync,
    referenceVisible: () => lastOwn.get(`${CAD_LAYER_PREFIX}${REF_SLUG}`) ?? true,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(zoomTimer);
      unsubscribeStore();
      guarded("Cannot stop following GeoLibre's layers", () => unsubscribeLayers?.());
      const map = attachedMap ?? getMap();
      attach(null);
      for (const id of [...accepted]) unregister(id);
      if (map) for (const slug of rendered.keys()) removeMapOutput(map, slug);
      rendered.clear();
      if (groupId !== undefined) {
        const id = groupId;
        guarded("Cannot remove the CAD layer group", () => app.removeLayerGroup?.(id));
      }
    },
  };
}
