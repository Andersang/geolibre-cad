import type { FeatureCollection } from "geojson";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addEntities, emptyDrawing, removeLayer, upsertLayer } from "../../../src/core/draw/model";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { DrawLayer, Drawing, NewEntity } from "../../../src/core/draw/types";
import type {
  HostApp,
  HostLayerSummary,
  HostNativeLayerRegistration,
} from "../../../src/host/app-types";
import { createCadLayerSync, type CadLayerSync } from "../../../src/host/draw/layers";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { makeMockApp, makeMockMap, type MockMap } from "../../helpers/mock-app";

/** SVY21 (EPSG:3414) coordinates near the mock map's centre. */
const AT: [number, number] = [30000, 30000];

function layer(name: string, over: Partial<DrawLayer> = {}): DrawLayer {
  return {
    name,
    color: { aci: 1, trueColor: null },
    linetype: "Continuous",
    lineweight: 25,
    on: true,
    locked: false,
    ...over,
  };
}

function line(layerName: string, dx = 10): NewEntity {
  return { layer: layerName, style: BY_LAYER, type: "line", a: AT, b: [AT[0] + dx, AT[1]] };
}

function text(layerName: string): NewEntity {
  return {
    layer: layerName,
    style: BY_LAYER,
    type: "text",
    at: AT,
    height: 2,
    rotation: 0,
    text: "Hi",
  };
}

/** Layer "0" and "walls" (dashed, renamed from "Layer 1"), one line on each, in SVY21. */
function twoLayerDrawing(): Drawing {
  const d = upsertLayer(
    { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } },
    layer("walls", { linetype: "Dashed" }),
    "Layer 1",
  );
  return addEntities(d, [line("0"), line("walls")]).drawing;
}

/** {@link twoLayerDrawing} with a survey reference: layer A on, layer B off. */
function referenceDrawing(): Drawing {
  const refEntities = addEntities(emptyDrawing(), [line("A"), line("B", 20)]).drawing.entities;
  return {
    ...twoLayerDrawing(),
    reference: {
      fileName: "survey.dxf",
      crs: { kind: "epsg", code: 3414 },
      units: "m",
      placement: { kind: "as-is" },
      layers: [
        { name: "A", color: { aci: 3, trueColor: null }, on: true },
        { name: "B", color: { aci: 4, trueColor: null }, on: false },
      ],
      entities: refEntities,
      approximate: false,
      skipped: {},
    },
  };
}

/** A fake host keeping a layer list, as GeoLibre's store does. */
interface FakeHost {
  app: HostApp;
  map: MockMap;
  layers: (HostLayerSummary & { reg: HostNativeLayerRegistration })[];
  register: ReturnType<typeof vi.fn>;
  unregister: ReturnType<typeof vi.fn>;
  addLayerGroup: ReturnType<typeof vi.fn>;
  setLayerVisibility: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
  /** Layers-panel groups; the first one stands in for none created yet. */
  groups: { id: string; name: string }[];
  /** Reports the current layer list to `onLayersChanged` listeners. */
  notify: () => void;
  /** The user removes a layer in the Layers panel. */
  userRemove: (id: string) => void;
  /** The user toggles a layer's eye button; the host forwards it to the bridge. */
  userToggle: (id: string, visible: boolean) => void;
  reg: (id: string) => HostNativeLayerRegistration;
}

function fakeHost(map: MockMap | null = makeMockMap()): FakeHost {
  const layers: FakeHost["layers"] = [];
  const listeners = new Set<(ids: string[]) => void>();
  const notify = (): void => {
    const ids = layers.map((l) => l.id);
    for (const listener of [...listeners]) listener(ids);
  };
  const register = vi.fn((reg: HostNativeLayerRegistration) => {
    const existing = layers.find((l) => l.id === reg.id);
    if (existing) {
      existing.name = reg.name;
      existing.reg = reg;
      return;
    }
    layers.push({ id: reg.id, name: reg.name, type: "geojson", visible: true, opacity: 1, reg });
    notify();
  });
  const remove = (id: string): void => {
    const index = layers.findIndex((l) => l.id === id);
    if (index < 0) return;
    layers.splice(index, 1);
    notify();
  };
  const unregister = vi.fn(remove);
  const groups = [
    { id: "grp-1", name: "CAD", parentId: null, visible: true, opacity: 1, collapsed: false },
  ];
  const addLayerGroup = vi.fn(() => {
    const id = `grp-${String(addLayerGroup.mock.calls.length)}`;
    if (!groups.some((g) => g.id === id)) {
      groups.push({ id, name: "CAD", parentId: null, visible: true, opacity: 1, collapsed: false });
    }
    return id;
  });
  const setLayerVisibility = vi.fn((id: string, visible: boolean) => {
    const found = layers.find((l) => l.id === id);
    if (!found) throw new Error(`unknown layer ${id}`);
    found.visible = visible;
    found.reg.paintBridge?.setVisibility?.(visible);
  });
  const unsubscribe = vi.fn();
  const app = makeMockApp({
    getMap: () => map,
    listLayers: () =>
      layers.map(({ id, name, type, visible, opacity }) => ({
        id,
        name,
        type,
        visible,
        opacity,
      })),
    registerExternalNativeLayer: register,
    unregisterExternalNativeLayer: unregister,
    addLayerGroup,
    listLayerGroups: () => groups,
    setLayerVisibility,
    onLayersChanged: (callback) => {
      listeners.add(callback);
      return () => {
        unsubscribe();
        listeners.delete(callback);
      };
    },
  });
  return {
    app,
    map: map ?? makeMockMap(),
    layers,
    register,
    unregister,
    addLayerGroup,
    setLayerVisibility,
    unsubscribe,
    groups,
    notify,
    userRemove: remove,
    userToggle: (id, visible) => {
      const found = layers.find((l) => l.id === id);
      if (!found) throw new Error(`unknown layer ${id}`);
      found.visible = visible;
      found.reg.paintBridge?.setVisibility?.(visible);
    },
    reg: (id) => {
      const found = layers.find((l) => l.id === id);
      if (!found) throw new Error(`unknown layer ${id}`);
      return found.reg;
    },
  };
}

let active: CadLayerSync | null = null;

function start(host: FakeHost, d: Drawing, getScale: () => number = () => 500): DrawingStore {
  const store = createDrawingStore(d);
  active = createCadLayerSync(host.app, store, getScale);
  return store;
}

afterEach(() => {
  active?.dispose();
  active = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function data(map: MockMap, source: string): FeatureCollection {
  const value = map.sourceData.get(source);
  if (!value) throw new Error(`no source ${source}`);
  return value as FeatureCollection;
}

function styleIds(map: MockMap): string[] {
  return map.getStyle().layers.map((l) => l.id);
}

describe("createCadLayerSync", () => {
  it("registers one plugin-painted GeoLibre layer per drawing layer in the CAD group", () => {
    const host = fakeHost();
    start(host, twoLayerDrawing());
    expect(host.addLayerGroup).toHaveBeenCalledTimes(1);
    expect(host.addLayerGroup.mock.calls[0]?.[0]).toBe("CAD");
    const regs = host.register.mock.calls.map((c) => c[0] as HostNativeLayerRegistration);
    expect(regs.map((r) => r.id)).toEqual(["gcad-layer-0", "gcad-layer-walls"]);
    for (const r of regs) {
      expect(r.paintMode).toBe("plugin");
      expect(r.groupId).toBe("grp-1");
    }
    expect(regs[1]).toMatchObject({
      name: "walls",
      nativeLayerIds: [
        "gcad-walls-hatch",
        "gcad-walls-hatch-pat",
        "gcad-walls-line",
        "gcad-walls-fill",
        "gcad-walls-text",
      ],
      sourceIds: ["gcad-walls"],
    });
    expect(styleIds(host.map)).toEqual([
      "gcad-0-hatch",
      "gcad-0-hatch-pat",
      "gcad-0-line",
      "gcad-0-fill",
      "gcad-0-text",
      "gcad-walls-hatch",
      "gcad-walls-hatch-pat",
      "gcad-walls-line",
      "gcad-walls-fill",
      "gcad-walls-text",
    ]);
    expect(data(host.map, "gcad-walls").features).toHaveLength(1);
  });

  it("styles lines from feature properties, with the dash pattern looked up by key", () => {
    const host = fakeHost();
    start(host, twoLayerDrawing());
    const feature = data(host.map, "gcad-walls").features[0];
    expect(feature?.properties).toMatchObject({ kind: "geom", dashKey: "4 2", color: "#ff0000" });
    const lineLayer = host.map.getLayer("gcad-walls-line") as unknown as {
      filter: unknown;
      paint: Record<string, unknown>;
    };
    expect(lineLayer.filter).toEqual(["==", ["get", "kind"], "geom"]);
    expect(lineLayer.paint["line-color"]).toEqual(["get", "color"]);
    const dash = lineLayer.paint["line-dasharray"] as unknown[];
    expect(dash[0]).toBe("match");
    expect(dash).toContain("4 2");
  });

  it("forwards GeoLibre's opacity to the line, fill and text layers", () => {
    const host = fakeHost();
    start(host, twoLayerDrawing());
    host.reg("gcad-layer-walls").paintBridge?.setOpacity?.(0.5);
    expect(host.map.getPaintProperty("gcad-walls-line", "line-opacity")).toBe(0.5);
    expect(host.map.getPaintProperty("gcad-walls-fill", "fill-opacity")).toBe(0.5);
    expect(host.map.getPaintProperty("gcad-walls-text", "text-opacity")).toBe(0.5);
    expect(host.map.getPaintProperty("gcad-0-line", "line-opacity")).toBe(1);
  });

  it("updates the source when an entity is added", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    const setData = vi.fn();
    const source = host.map.getSource("gcad-walls") as unknown as { setData: unknown };
    const getSource = host.map.getSource.bind(host.map);
    vi.spyOn(host.map, "getSource").mockImplementation((id: string) => {
      const found = getSource(id);
      if (id !== "gcad-walls" || !found) return found;
      return {
        ...found,
        setData: (fc: unknown) => {
          setData(fc);
          (source.setData as (v: unknown) => void)(fc);
        },
      } as unknown as ReturnType<MockMap["getSource"]>;
    });
    const next = addEntities(store.get(), [line("walls", 5)]);
    store.apply(next.drawing, "Line");
    expect(setData).toHaveBeenCalledTimes(1);
    const ids = data(host.map, "gcad-walls").features.map((f) => f.properties?.id as string);
    expect(ids).toContain(next.ids[0]);
  });

  it("unregisters a removed drawing layer and removes its map layers and source", () => {
    const host = fakeHost();
    const store = start(host, upsertLayer(twoLayerDrawing(), layer("doors")));
    store.apply(removeLayer(store.get(), "walls"), "Remove layer");
    expect(host.unregister).toHaveBeenCalledWith("gcad-layer-walls");
    expect(styleIds(host.map)).toEqual([
      "gcad-0-hatch",
      "gcad-0-hatch-pat",
      "gcad-0-line",
      "gcad-0-fill",
      "gcad-0-text",
      "gcad-doors-hatch",
      "gcad-doors-hatch-pat",
      "gcad-doors-line",
      "gcad-doors-fill",
      "gcad-doors-text",
    ]);
    expect(host.map.getSource("gcad-walls")).toBeUndefined();
    // The sync's own unregister is not mistaken for the user removing the layer.
    expect(store.undoLabel()).toBe("Remove layer");
  });

  it("removes the drawing layer, undoably, when the user removes it in GeoLibre", () => {
    const host = fakeHost();
    const store = start(host, upsertLayer(twoLayerDrawing(), layer("doors")));
    host.userRemove("gcad-layer-walls");
    expect(store.get().layers.map((l) => l.name)).toEqual(["0", "doors"]);
    expect(store.get().entities.every((e) => e.layer === "0")).toBe(true);
    expect(store.get().currentLayer).toBe("doors");
    expect(store.canUndo()).toBe(true);
    store.undo();
    // The fake host lists a layer registered again last.
    expect(host.layers.map((l) => l.id)).toEqual([
      "gcad-layer-0",
      "gcad-layer-doors",
      "gcad-layer-walls",
    ]);
  });

  it("re-registers the only drawable layer when the user removes it", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    const before = store.get();
    host.userRemove("gcad-layer-walls");
    expect(store.get()).toBe(before);
    expect(store.canUndo()).toBe(false);
    expect(host.layers.map((l) => l.id)).toContain("gcad-layer-walls");
    expect(host.map.getLayer("gcad-walls-line")).toBeDefined();
  });

  it("shows layer 0 as a GeoLibre layer only while it holds objects", () => {
    const host = fakeHost();
    const store = start(host, { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } });
    expect(host.layers.map((l) => l.id)).toEqual(["gcad-layer-layer-1"]);
    expect(host.map.getSource("gcad-0")).toBeUndefined();
    const added = addEntities(store.get(), [line("0")]);
    store.apply(added.drawing, "Line");
    expect(host.layers.map((l) => l.id)).toEqual(["gcad-layer-layer-1", "gcad-layer-0"]);
    store.undo();
    expect(host.layers.map((l) => l.id)).toEqual(["gcad-layer-layer-1"]);
    expect(host.map.getSource("gcad-0")).toBeUndefined();
    // The sync's own unregister is not mistaken for the user removing the layer.
    expect(store.canRedo()).toBe(true);
  });

  it("re-registers layer 0 when the user removes it", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    const before = store.get();
    host.userRemove("gcad-layer-0");
    expect(store.get()).toBe(before);
    expect(host.layers.map((l) => l.id)).toContain("gcad-layer-0");
    expect(host.map.getLayer("gcad-0-line")).toBeDefined();
  });

  it("keeps the drawing layer's on flag in step with GeoLibre's visibility", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    host.userToggle("gcad-layer-walls", false);
    expect(store.get().layers.find((l) => l.name === "walls")?.on).toBe(false);
    expect(store.canUndo()).toBe(false);
    expect(data(host.map, "gcad-walls").features).toEqual([]);

    const d = store.get();
    store.apply(upsertLayer(d, layer("walls", { linetype: "Dashed", on: true })), "Layer on");
    expect(host.setLayerVisibility).toHaveBeenLastCalledWith("gcad-layer-walls", true);
    expect(host.layers.find((l) => l.id === "gcad-layer-walls")?.visible).toBe(true);
    expect(data(host.map, "gcad-walls").features).toHaveLength(1);
  });

  it("keeps undo and redo across a visibility toggle in GeoLibre", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    const edited = addEntities(store.get(), [line("walls", 5)]);
    store.apply(edited.drawing, "Line");
    host.userToggle("gcad-layer-walls", false);
    expect(store.undoLabel()).toBe("Line");
    expect(store.undo()).toBe(true);
    expect(store.get().entities.map((e) => e.id)).not.toContain(edited.ids[0]);
    expect(store.get().layers.find((l) => l.name === "walls")?.on).toBe(false);
    expect(store.canUndo()).toBe(false);
    expect(store.canRedo()).toBe(true);
    // Undo does not fight GeoLibre: the layer stays hidden there too.
    expect(host.layers.find((l) => l.id === "gcad-layer-walls")?.visible).toBe(false);
    expect(store.redo()).toBe(true);
    expect(store.get().layers.find((l) => l.name === "walls")?.on).toBe(false);
  });

  it("ignores a hidden group: only the layer's own visibility counts", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    // The host forwards the effective (group-folded) visibility; the layer's own flag stays on.
    host.reg("gcad-layer-walls").paintBridge?.setVisibility?.(false);
    expect(store.get().layers.find((l) => l.name === "walls")?.on).toBe(true);
  });

  it("hides a newly registered layer that is off in the drawing", () => {
    const host = fakeHost();
    const d = twoLayerDrawing();
    start(host, { ...d, layers: d.layers.map((l) => ({ ...l, on: l.name !== "walls" })) });
    expect(host.setLayerVisibility).toHaveBeenCalledWith("gcad-layer-walls", false);
  });

  it("re-tessellates and resizes text once zooming settles", () => {
    vi.useFakeTimers();
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    store.apply(addEntities(store.get(), [text("walls")]).drawing, "Text");
    const sizeAt15 = host.map.getLayoutProperty("gcad-walls-text", "text-size") as unknown[];
    expect(sizeAt15[0]).toBe("*");
    host.map.setZoom(16);
    host.map.emit("zoomend");
    host.map.emit("zoomend");
    // Re-tessellation waits for the zoom gestures to settle.
    expect(host.map.getLayoutProperty("gcad-walls-text", "text-size")).toEqual(sizeAt15);
    vi.advanceTimersByTime(100);
    const sizeAt16 = host.map.getLayoutProperty("gcad-walls-text", "text-size") as unknown[];
    expect(Number(sizeAt16[2]) / Number(sizeAt15[2])).toBeCloseTo(2, 3);
  });

  it("gives every layer a unique slug", () => {
    const host = fakeHost();
    let d: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
    for (const name of ["Walls & Doors", "walls-doors", "!!!", "ref"])
      d = upsertLayer(d, layer(name));
    start(host, d);
    expect(host.layers.map((l) => l.id)).toEqual([
      "gcad-layer-layer-1",
      "gcad-layer-walls-doors",
      "gcad-layer-walls-doors-2",
      "gcad-layer-layer",
      "gcad-layer-ref-2",
    ]);
  });

  it("keeps the registration of a renamed layer", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    const walls = store.get().layers[1];
    if (!walls) throw new Error("no walls");
    store.apply(upsertLayer(store.get(), { ...walls, name: "Outer walls" }, "walls"), "Rename");
    expect(host.layers.map((l) => [l.id, l.name])).toEqual([
      ["gcad-layer-0", "0"],
      ["gcad-layer-walls", "Outer walls"],
    ]);
    expect(host.unregister).not.toHaveBeenCalled();
    expect(data(host.map, "gcad-walls").features).toHaveLength(1);
  });

  it("shows the survey reference's visible layers as the gcad-ref layer", () => {
    const host = fakeHost();
    const d = referenceDrawing();
    const refEntities = d.reference?.entities ?? [];
    start(host, d);
    expect(host.layers[0]?.id).toBe("gcad-ref");
    expect(host.reg("gcad-ref")).toMatchObject({
      paintMode: "plugin",
      groupId: "grp-1",
      nativeLayerIds: [
        "gcad-ref-hatch",
        "gcad-ref-hatch-pat",
        "gcad-ref-line",
        "gcad-ref-fill",
        "gcad-ref-text",
      ],
    });
    const features = data(host.map, "gcad-ref").features;
    expect(features.map((f) => f.properties?.entity as unknown)).toEqual([refEntities[0]?.id]);
  });

  it("creates the CAD group again when it is gone, for example after a project load", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    host.groups.splice(0);
    store.apply(addEntities(store.get(), [line("walls", 3)]).drawing, "Line");
    expect(host.addLayerGroup).toHaveBeenCalledTimes(2);
    expect(host.reg("gcad-layer-0").groupId).toBe("grp-2");
    expect(host.reg("gcad-layer-walls").groupId).toBe("grp-2");
  });

  it("draws everything again after a style change wiped the map", () => {
    const host = fakeHost();
    start(host, referenceDrawing());
    host.userToggle("gcad-layer-walls", false);
    const registrations = host.register.mock.calls.length;
    for (const id of styleIds(host.map)) host.map.removeLayer(id);
    for (const id of [...host.map.sourceData.keys()]) host.map.removeSource(id);
    host.map.emit("style.load");
    expect(styleIds(host.map)).toHaveLength(15);
    expect(data(host.map, "gcad-ref").features).toHaveLength(1);
    // Registering every layer again makes GeoLibre re-apply visibility and order.
    expect(host.register.mock.calls.length - registrations).toBe(3);
    expect(host.layers.find((l) => l.id === "gcad-layer-walls")?.visible).toBe(false);
    expect(host.map.getLayoutProperty("gcad-walls-line", "visibility")).toBe("none");
    expect(host.map.getLayoutProperty("gcad-0-line", "visibility")).toBe("visible");
  });

  it("hides the style layers of a hidden CAD group when drawing them again", () => {
    const host = fakeHost();
    start(host, twoLayerDrawing());
    const group = host.groups[0] as { visible?: boolean };
    group.visible = false;
    for (const id of styleIds(host.map)) host.map.removeLayer(id);
    host.map.emit("style.load");
    expect(host.map.getLayoutProperty("gcad-0-line", "visibility")).toBe("none");
  });

  it("never takes a host without registerExternalNativeLayer for a user removal", () => {
    const host = fakeHost();
    delete (host.app as { registerExternalNativeLayer?: unknown }).registerExternalNativeLayer;
    const store = start(host, twoLayerDrawing());
    const before = store.get();
    host.notify();
    expect(store.get()).toBe(before);
    expect(store.canUndo()).toBe(false);
  });

  it("never takes a failed registration for a user removal", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = fakeHost();
    const registerOk = host.register.getMockImplementation() as
      ((reg: HostNativeLayerRegistration) => void) | undefined;
    host.register.mockImplementation((reg: HostNativeLayerRegistration) => {
      if (reg.id === "gcad-layer-walls") throw new Error("boom");
      registerOk?.(reg);
    });
    const store = start(host, twoLayerDrawing());
    const before = store.get();
    host.notify();
    expect(store.get()).toBe(before);
    expect(store.canUndo()).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("keeps a layer the user hid while the CAD group was hidden", () => {
    const host = fakeHost();
    const store = start(host, twoLayerDrawing());
    // A hidden group: the host forwards the effective visibility, false, for every layer.
    for (const l of host.layers) l.reg.paintBridge?.setVisibility?.(false);
    // Hiding walls itself changes nothing effective, so the bridge is not called.
    const walls = host.layers.find((l) => l.id === "gcad-layer-walls");
    if (!walls) throw new Error("no walls");
    walls.visible = false;
    store.apply(addEntities(store.get(), [line("0", 1)]).drawing, "Line");
    expect(walls.visible).toBe(false);
    expect(store.get().layers.find((l) => l.name === "walls")?.on).toBe(false);
    expect(store.undoLabel()).toBe("Line");
  });

  it("removes the survey reference, undoably, when the user removes gcad-ref", () => {
    const host = fakeHost();
    const store = start(host, referenceDrawing());
    host.userRemove("gcad-ref");
    expect(store.get().reference).toBeNull();
    expect(store.undoLabel()).toBe("Remove reference");
    expect(host.map.getSource("gcad-ref")).toBeUndefined();
    store.undo();
    expect(store.get().reference?.fileName).toBe("survey.dxf");
    expect(host.layers.map((l) => l.id)).toContain("gcad-ref");
  });

  it("leaves the survey reference's visibility to GeoLibre", () => {
    const host = fakeHost();
    const store = start(host, referenceDrawing());
    const before = store.get();
    host.userToggle("gcad-ref", false);
    expect(store.get()).toBe(before);
    store.apply(addEntities(store.get(), [line("walls", 2)]).drawing, "Line");
    expect(host.setLayerVisibility).not.toHaveBeenCalledWith("gcad-ref", expect.anything());
    expect(host.layers.find((l) => l.id === "gcad-ref")?.visible).toBe(false);
    host.userToggle("gcad-ref", true);
    expect(host.layers.find((l) => l.id === "gcad-ref")?.visible).toBe(true);
  });

  it("tells whether GeoLibre shows the survey reference, by its own visibility", () => {
    const host = fakeHost();
    start(host, referenceDrawing());
    expect(active?.referenceVisible()).toBe(true);
    host.userToggle("gcad-ref", false);
    expect(active?.referenceVisible()).toBe(false);
    host.userToggle("gcad-ref", true);
    expect(active?.referenceVisible()).toBe(true);
  });

  it("reads the drawing scale once per sync and redraws when it changes", () => {
    const host = fakeHost();
    let scale = 500;
    const getScale = vi.fn(() => scale);
    const d = twoLayerDrawing();
    const dim = addEntities(d, [
      {
        layer: "walls",
        style: BY_LAYER,
        type: "dimension",
        dim: {
          kind: "aligned",
          p1: AT,
          p2: [AT[0] + 10, AT[1]],
          at: [AT[0] + 5, AT[1] + 2],
          text: null,
        },
      },
    ]).drawing;
    start(host, dim, getScale);
    expect(getScale).toHaveBeenCalledTimes(1);
    const sizeOf = (): unknown =>
      data(host.map, "gcad-walls").features.find((f) => f.properties?.kind === "text")?.properties
        ?.sizeM as unknown;
    const before = sizeOf();
    scale = 1000;
    active?.sync(dim);
    expect(getScale).toHaveBeenCalledTimes(2);
    expect(sizeOf()).toBe(2 * Number(before));
  });

  it("keeps registrations but skips rendering without a map", () => {
    const host = fakeHost(null);
    const store = start(host, twoLayerDrawing());
    expect(host.layers.map((l) => l.id)).toEqual(["gcad-layer-0", "gcad-layer-walls"]);
    store.apply(addEntities(store.get(), [line("walls", 3)]).drawing, "Line");
    expect(host.layers).toHaveLength(2);
  });

  it("unregisters every layer and removes its map output on dispose", () => {
    const host = fakeHost();
    const baseline = host.map.listenerCount();
    start(host, twoLayerDrawing());
    expect(host.map.listenerCount()).toBeGreaterThan(baseline);
    active?.dispose();
    active = null;
    expect(host.unregister.mock.calls.map((c) => c[0] as string).sort()).toEqual([
      "gcad-layer-0",
      "gcad-layer-walls",
    ]);
    expect(host.layers).toEqual([]);
    expect(styleIds(host.map)).toEqual([]);
    expect([...host.map.sourceData.keys()]).toEqual([]);
    expect(host.map.listenerCount()).toBe(baseline);
    expect(host.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
