// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProjector, resolveCrs } from "../src/core/crs/projector";
import { addEntities, emptyDrawing } from "../src/core/draw/model";
import { serializeDrawing } from "../src/core/draw/serialize";
import type { NewEntity } from "../src/core/draw/types";
import { defaultSettings, SETTINGS_STORAGE_KEY } from "../src/core/settings";
import type { HostApp, HostLayerSummary } from "../src/host/app-types";
import type {
  GeoLibreControl,
  GeoLibreRightPanelRegistration,
  GeoLibreToolbarMenu,
  GeoLibreToolbarMenuAction,
} from "../src/lib/geolibre/host-api";
import { plugin } from "../src/geolibre";
import { makeMockApp, makeMockMap } from "./helpers/mock-app";

vi.mock("../src/host/encode-image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/host/encode-image")>()),
  supportedImageFormats: () =>
    Promise.resolve({ png: true, jpeg: true, webp: true, webpLossless: true }),
}));

const LAYERS: HostLayerSummary[] = [
  { id: "roads", name: "Roads", type: "geojson", visible: true, opacity: 1 },
];

/** Elements with a class starting with `gce-`. */
function gceElements(): Element[] {
  return [...document.querySelectorAll("[class]")].filter((node) =>
    [...node.classList].some((c) => c.startsWith("gce-")),
  );
}

function host(overrides: Partial<HostApp> = {}): HostApp {
  return makeMockApp({
    listLayers: () => LAYERS,
    getLayerFeatures: () => [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [103.85, 1.29] },
        properties: {},
      },
    ],
    getViewBounds: () => [103.84, 1.28, 103.86, 1.3],
    ...overrides,
  });
}

beforeEach(() => {
  localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({ ...defaultSettings(), boundary: { kind: "view" } }),
  );
});

afterEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
});

describe("plugin lifecycle", () => {
  it("removes everything it registered on deactivate", async () => {
    const map = makeMockMap();
    const baseline = map.listenerCount();
    let panel: GeoLibreRightPanelRegistration | undefined;
    const rendered: { cleanup?: () => void } = {};
    let menu: GeoLibreToolbarMenu | undefined;
    const unregisterPanel = vi.fn(() => rendered.cleanup?.());
    const unregisterMenu = vi.fn();
    const unsubscribeLayers = vi.fn();
    const registerExternalNativeLayer = vi.fn();
    const unregisterExternalNativeLayer = vi.fn();
    const openRightPanel = vi.fn(() => true);
    const app = host({
      getMap: () => map,
      registerRightPanel: (registration) => {
        panel = registration;
        return unregisterPanel;
      },
      openRightPanel,
      registerToolbarMenu: (registration) => {
        menu = registration;
        return unregisterMenu;
      },
      onLayersChanged: () => unsubscribeLayers,
      registerExternalNativeLayer,
      unregisterExternalNativeLayer,
    });

    await plugin.activate(app);
    expect(document.querySelectorAll("style[data-gce]")).toHaveLength(1);
    expect(panel).toMatchObject({ id: "gce-cad", title: "GeoLibre CAD" });
    expect(menu?.label).toBe("CAD");
    const open = menu?.items[0] as GeoLibreToolbarMenuAction;
    expect(open.label).toBe("Open CAD panel");
    open.onSelect();
    expect(openRightPanel).toHaveBeenCalledWith("gce-cad");

    const container = document.createElement("div");
    document.body.append(container);
    const cleanup = panel?.render(container);
    if (typeof cleanup === "function") rendered.cleanup = cleanup;
    expect(container.querySelector(".gce-panel")).not.toBeNull();
    expect(map.getLayer("gce-boundary-preview-line")).toBeDefined();
    expect(map.getSource("gce-boundary-preview")).toBeDefined();
    const mode = container.querySelector<HTMLSelectElement>('select[name="basePointMode"]');
    if (!mode) throw new Error("missing base point mode");
    mode.value = "pick";
    mode.dispatchEvent(new Event("change"));
    expect(map.listenerCount()).toBeGreaterThan(baseline);

    plugin.deactivate(app);
    expect(unregisterPanel).toHaveBeenCalledTimes(1);
    expect(unregisterMenu).toHaveBeenCalledTimes(1);
    // The panel, the CAD layer sync and the GeoLibre snap sources each follow GeoLibre's layers.
    expect(unsubscribeLayers).toHaveBeenCalledTimes(3);
    expect(registerExternalNativeLayer).toHaveBeenCalledWith(
      expect.objectContaining({ id: "gcad-layer-layer-1", paintMode: "plugin" }),
    );
    expect(unregisterExternalNativeLayer).toHaveBeenCalledWith("gcad-layer-layer-1");
    expect(map.listenerCount()).toBe(baseline);
    const style = map.getStyle();
    const own = (id: string): boolean => id.startsWith("gce-") || id.startsWith("gcad-");
    expect(style.layers.filter((layer) => own(layer.id))).toEqual([]);
    expect([...map.sourceData.keys()].filter(own)).toEqual([]);
    expect(gceElements()).toEqual([]);
    expect(document.querySelector("style[data-gce]")).toBeNull();
  });

  it("falls back to a map button and a floating panel without a right sidebar", async () => {
    let control: GeoLibreControl | undefined;
    const removeMapControl = vi.fn();
    const app = host({
      getMap: () => makeMockMap(),
      addMapControl: (c) => {
        control = c;
        return true;
      },
      removeMapControl,
    });

    await plugin.activate(app);
    const button = (control?.onAdd as (() => HTMLElement) | undefined)?.();
    if (!button) throw new Error("no control");
    document.body.append(button);
    button.querySelector("button")?.click();
    expect(document.querySelector(".gce-floating .gce-panel")).not.toBeNull();

    plugin.deactivate(app);
    expect(removeMapControl).toHaveBeenCalledWith(control);
    expect(gceElements()).toEqual([]);
  });

  it("saves the drawing with the project and restores it across activation", async () => {
    const saved = {
      drawing: serializeDrawing(
        addEntities(emptyDrawing(), [
          {
            layer: "0",
            style: { color: null, linetype: null, lineweight: null },
            type: "line",
            a: [0, 0],
            b: [1, 0],
          },
        ]).drawing,
      ),
    };
    expect(plugin.clearsStateOnProjectLoad).toBe(true);
    const app = host({ getMap: () => makeMockMap() });
    // GeoLibre restores plugin state before it activates the plugin.
    expect(plugin.applyProjectState?.(app, saved)).toBe(true);
    await plugin.activate(app);
    expect(plugin.getProjectState?.()).toEqual(saved);

    // A project without a drawing clears it.
    expect(plugin.applyProjectState?.(app, undefined)).toBe(true);
    expect(plugin.getProjectState?.()).toEqual({ drawing: serializeDrawing(emptyDrawing()) });

    expect(plugin.applyProjectState?.(app, saved)).toBe(true);
    plugin.deactivate(app);
    expect(plugin.getProjectState?.()).toEqual(saved);
    await plugin.activate(app);
    expect(plugin.getProjectState?.()).toEqual(saved);
    plugin.deactivate(app);
  });
  it("draws from the panel's Draw tab and undoes with Ctrl+Z there until deactivated", async () => {
    let panel: GeoLibreRightPanelRegistration | undefined;
    const map = makeMockMap();
    const mapBox = map.getCanvasContainer();
    document.body.append(mapBox);
    const app = host({
      getMap: () => map,
      registerRightPanel: (registration) => {
        panel = registration;
        return () => undefined;
      },
    });
    await plugin.activate(app);
    const container = document.createElement("div");
    document.body.append(container);
    const cleanup = panel?.render(container);
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Draw");
    const layerCount = (): number =>
      (plugin.getProjectState?.() as { drawing: { layers: unknown[] } }).drawing.layers.length;
    container.querySelector<HTMLButtonElement>('button[name="newLayer"]')?.click();
    expect(layerCount()).toBe(3);
    const undo = (target: Element): void => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    };
    undo(container.querySelector(".gce-draw") ?? container);
    expect(layerCount()).toBe(2);
    container.querySelector<HTMLButtonElement>('button[name="newLayer"]')?.click();
    // The map counts too.
    undo(mapBox);
    expect(layerCount()).toBe(2);
    container.querySelector<HTMLButtonElement>('button[name="newLayer"]')?.click();
    if (typeof cleanup === "function") cleanup();
    plugin.deactivate(app);
    undo(mapBox);
    expect(layerCount()).toBe(3);
  });

  it("selects by clicking the map only while the panel is open, and erases with Delete", async () => {
    let panel: GeoLibreRightPanelRegistration | undefined;
    const map = makeMockMap();
    map.setZoom(20);
    const mapBox = map.getCanvasContainer();
    document.body.append(mapBox);
    const svy21 = { kind: "epsg", code: 3414 } as const;
    const projector = createProjector(resolveCrs(svy21, [0, 0]));
    const mid = projector.forward([103.85, 1.29]);
    const line: NewEntity = {
      layer: "Layer 1",
      style: { color: null, linetype: null, lineweight: null },
      type: "line",
      a: [mid[0] - 5, mid[1]],
      b: [mid[0] + 5, mid[1]],
    };
    const drawing = addEntities({ ...emptyDrawing(), crs: svy21 }, [line]).drawing;
    const app = host({
      getMap: () => map,
      registerRightPanel: (registration) => {
        panel = registration;
        return () => undefined;
      },
    });
    plugin.applyProjectState?.(app, { drawing: serializeDrawing(drawing) });
    await plugin.activate(app);
    const entities = (): number =>
      (plugin.getProjectState?.() as { drawing: { entities: unknown[] } }).drawing.entities.length;
    const clickLine = (): void => {
      mapBox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      map.emit("click", {
        lngLat: { lng: 103.85, lat: 1.29 },
        point: map.project({ lng: 103.85, lat: 1.29 }),
        originalEvent: new MouseEvent("click"),
      });
    };
    const pressDelete = (): void => {
      mapBox.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
      );
    };
    // The panel is closed: a click selects nothing.
    clickLine();
    pressDelete();
    expect(entities()).toBe(1);
    const container = document.createElement("div");
    document.body.append(container);
    const cleanup = panel?.render(container);
    clickLine();
    pressDelete();
    expect(entities()).toBe(0);
    container.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(entities()).toBe(1);
    // Closed again: no more picking.
    if (typeof cleanup === "function") cleanup();
    clickLine();
    pressDelete();
    expect(entities()).toBe(1);
    plugin.deactivate(app);
  });

  it("clears the selection and its highlight when the panel closes, so Delete erases nothing", async () => {
    let panel: GeoLibreRightPanelRegistration | undefined;
    const map = makeMockMap();
    map.setZoom(20);
    const mapBox = map.getCanvasContainer();
    document.body.append(mapBox);
    const svy21 = { kind: "epsg", code: 3414 } as const;
    const projector = createProjector(resolveCrs(svy21, [0, 0]));
    const mid = projector.forward([103.85, 1.29]);
    const line: NewEntity = {
      layer: "Layer 1",
      style: { color: null, linetype: null, lineweight: null },
      type: "line",
      a: [mid[0] - 5, mid[1]],
      b: [mid[0] + 5, mid[1]],
    };
    const drawing = addEntities({ ...emptyDrawing(), crs: svy21 }, [line]).drawing;
    const app = host({
      getMap: () => map,
      registerRightPanel: (registration) => {
        panel = registration;
        return () => undefined;
      },
    });
    plugin.applyProjectState?.(app, { drawing: serializeDrawing(drawing) });
    await plugin.activate(app);
    const entities = (): number =>
      (plugin.getProjectState?.() as { drawing: { entities: unknown[] } }).drawing.entities.length;
    const highlighted = (): number =>
      (map.sourceData.get("gce-draw-selection") as { features: unknown[] } | undefined)?.features
        .length ?? 0;
    const pressDelete = (): void => {
      mapBox.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
      );
    };
    const open = (): (() => void) => {
      const container = document.createElement("div");
      document.body.append(container);
      const cleanup = panel?.render(container);
      return typeof cleanup === "function" ? cleanup : () => undefined;
    };
    const close = open();
    mapBox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    map.emit("click", {
      lngLat: { lng: 103.85, lat: 1.29 },
      point: map.project({ lng: 103.85, lat: 1.29 }),
      originalEvent: new MouseEvent("click"),
    });
    expect(highlighted()).toBeGreaterThan(0);
    close();
    expect(highlighted()).toBe(0);
    pressDelete();
    expect(entities()).toBe(1);
    // Opened again, the panel has nothing selected either.
    const closeAgain = open();
    pressDelete();
    expect(entities()).toBe(1);
    closeAgain();
    plugin.deactivate(app);
  });

  it("keeps a saved drawing it cannot read for the next save and says so in the panel", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let panel: GeoLibreRightPanelRegistration | undefined;
    const app = host({
      getMap: () => makeMockMap(),
      registerRightPanel: (registration) => {
        panel = registration;
        return () => undefined;
      },
    });
    const unreadable = { drawing: { version: 99, entities: ["kept as it is"] } };
    await plugin.activate(app);
    expect(plugin.applyProjectState?.(app, unreadable)).toBe(true);
    expect(plugin.getProjectState?.()).toEqual(unreadable);
    const container = document.createElement("div");
    document.body.append(container);
    const cleanup = panel?.render(container);
    const note = (): HTMLElement | null => container.querySelector(".gce-load-note");
    expect(note()?.hidden).toBe(false);
    expect(note()?.classList.contains("gce-error")).toBe(true);
    expect(note()?.textContent).toMatch(
      /^The saved drawing could not be read \(.*\)\. It stays in the project unchanged/,
    );
    // Deactivating and activating again keeps it too.
    if (typeof cleanup === "function") cleanup();
    plugin.deactivate(app);
    expect(plugin.getProjectState?.()).toEqual(unreadable);
    await plugin.activate(app);
    expect(plugin.getProjectState?.()).toEqual(unreadable);
    const again = document.createElement("div");
    document.body.append(again);
    const cleanupAgain = panel?.render(again);
    // Drawing replaces it.
    again.querySelector<HTMLButtonElement>('button[name="newLayer"]')?.click();
    const state = plugin.getProjectState?.() as { drawing: { layers: unknown[] } };
    expect(state.drawing.layers).toHaveLength(3);
    expect(again.querySelector(".gce-load-note")?.textContent).toMatch(
      /Saving the project now replaces it with this drawing\.$/,
    );
    if (typeof cleanupAgain === "function") cleanupAgain();
    plugin.deactivate(app);
    plugin.applyProjectState?.(app, undefined);
  });

  it("restores the readable objects of a damaged drawing and tells how many were left out", async () => {
    let panel: GeoLibreRightPanelRegistration | undefined;
    const app = host({
      getMap: () => makeMockMap(),
      registerRightPanel: (registration) => {
        panel = registration;
        return () => undefined;
      },
    });
    const style = { color: null, linetype: null, lineweight: null };
    const drawing = serializeDrawing(
      addEntities(emptyDrawing(), [
        { layer: "0", style, type: "line", a: [0, 0], b: [1, 0] },
        { layer: "0", style, type: "line", a: [0, 0], b: [0, 1] },
      ]).drawing,
    ) as { entities: { b: unknown }[] };
    const first = drawing.entities[0];
    if (first) first.b = [null, 0];
    plugin.applyProjectState?.(app, { drawing });
    await plugin.activate(app);
    const container = document.createElement("div");
    document.body.append(container);
    const cleanup = panel?.render(container);
    const state = plugin.getProjectState?.() as { drawing: { entities: { id: string }[] } };
    expect(state.drawing.entities.map((e) => e.id)).toEqual(["e2"]);
    const note = container.querySelector<HTMLElement>(".gce-load-note");
    expect(note?.hidden).toBe(false);
    expect(note?.textContent).toBe("1 object could not be read and was left out.");
    if (typeof cleanup === "function") cleanup();
    plugin.deactivate(app);
    plugin.applyProjectState?.(app, undefined);
  });
});

describe("GeoLibre's replay of stale project state (basemap or map CRS change)", () => {
  /** The plugin's drawing layers, as saved. */
  const layerCount = (): number =>
    (plugin.getProjectState?.() as { drawing: { layers: unknown[] } }).drawing.layers.length;

  /** Activates the plugin with its panel rendered; returns the panel's container. */
  async function activateWithPanel(app: HostApp): Promise<HTMLElement> {
    await plugin.activate(app);
    const container = document.createElement("div");
    document.body.append(container);
    rendered.panel?.render(container);
    return container;
  }

  /** Adds a drawing layer from the panel: a change with an undo step. */
  function draw(container: HTMLElement): void {
    container.querySelector<HTMLButtonElement>('button[name="newLayer"]')?.click();
  }

  /** Presses Ctrl+Z in the Draw tab. */
  function undo(container: HTMLElement): void {
    (container.querySelector(".gce-draw") ?? container).dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }),
    );
  }

  const rendered: { panel?: GeoLibreRightPanelRegistration } = {};
  let app: HostApp;
  beforeEach(() => {
    app = host({
      getMap: () => makeMockMap(),
      registerRightPanel: (registration) => {
        rendered.panel = registration;
        return () => undefined;
      },
    });
    // A real load of a project without a drawing, with the plugin off.
    plugin.deactivate(app);
    plugin.applyProjectState?.(app, undefined);
  });
  afterEach(() => {
    plugin.deactivate(app);
    plugin.applyProjectState?.(app, undefined);
  });

  it("leaves the drawing and undo alone when the state stored at activation comes back", async () => {
    const container = await activateWithPanel(app);
    // GeoLibre snapshots the plugin's state when the user turns it on.
    const storedAtToggle = JSON.parse(JSON.stringify(plugin.getProjectState?.())) as unknown;
    draw(container);
    expect(layerCount()).toBe(3);
    expect(plugin.applyProjectState?.(app, storedAtToggle)).toBe(false);
    expect(layerCount()).toBe(3);
    undo(container);
    expect(layerCount()).toBe(2);
  });

  it("leaves the drawing alone when the loaded project's state comes back, and loads another", async () => {
    const loaded = { drawing: serializeDrawing(emptyDrawing()) };
    const other = {
      drawing: serializeDrawing({ ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } }),
    };
    plugin.applyProjectState?.(app, loaded);
    const container = await activateWithPanel(app);
    draw(container);
    expect(plugin.applyProjectState?.(app, JSON.parse(JSON.stringify(loaded)))).toBe(false);
    expect(layerCount()).toBe(3);
    // A different state is a real project load: it replaces the drawing and its undo.
    expect(plugin.applyProjectState?.(app, other)).toBe(true);
    expect(plugin.getProjectState?.()).toEqual(other);
    undo(container);
    expect(plugin.getProjectState?.()).toEqual(other);
    // Opening the first project again loads it.
    expect(plugin.applyProjectState?.(app, loaded)).toBe(true);
    expect(plugin.getProjectState?.()).toEqual(loaded);
  });

  it("moves an earlier drawing off layer 0 once, and ignores the replay of its stored state", async () => {
    const zero = {
      name: "0",
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: false,
    };
    // A project saved before Layer 1: layer "0" current, one object on it.
    const stored = {
      drawing: {
        version: 1,
        crs: null,
        layers: [zero],
        currentLayer: "0",
        entities: [
          {
            id: "e1",
            layer: "0",
            style: { color: null, linetype: null, lineweight: null },
            type: "line",
            a: [0, 0],
            b: [1, 1],
          },
        ],
        dimStyle: {
          textHeight: 2.5,
          arrowSize: 2.5,
          extOffset: 1.25,
          extBeyond: 1.25,
          decimals: 3,
        },
        nextId: 2,
        reference: null,
      },
    };
    const saved = (): { layers: { name: string }[]; currentLayer: string; entities: unknown[] } =>
      (
        plugin.getProjectState?.() as {
          drawing: { layers: { name: string }[]; currentLayer: string; entities: unknown[] };
        }
      ).drawing;
    expect(plugin.applyProjectState?.(app, JSON.parse(JSON.stringify(stored)))).toBe(true);
    const container = await activateWithPanel(app);
    expect(saved().currentLayer).toBe("Layer 1");
    expect(saved().layers.map((l) => l.name)).toEqual(["0", "Layer 1"]);
    draw(container);
    expect(layerCount()).toBe(3);
    // GeoLibre replays the raw stored state: the same drawing, so it is ignored.
    expect(plugin.applyProjectState?.(app, JSON.parse(JSON.stringify(stored)))).toBe(false);
    expect(layerCount()).toBe(3);
    expect(saved().entities).toHaveLength(1);
    // The migration is no undo step: undo stops at the loaded drawing with Layer 1 current.
    undo(container);
    undo(container);
    expect(saved().layers.map((l) => l.name)).toEqual(["0", "Layer 1"]);
    expect(saved().currentLayer).toBe("Layer 1");
    expect(saved().entities).toHaveLength(1);
  });

  it("keeps the drawing when the map is replaced and GeoLibre restarts the plugin", async () => {
    const loaded = { drawing: serializeDrawing(emptyDrawing()) };
    plugin.applyProjectState?.(app, loaded);
    const container = await activateWithPanel(app);
    draw(container);
    // A new map: GeoLibre deactivates, replays the stale state, activates again.
    plugin.deactivate(app);
    expect(plugin.applyProjectState?.(app, loaded)).toBe(false);
    const again = await activateWithPanel(app);
    expect(layerCount()).toBe(3);
    draw(again);
    expect(plugin.applyProjectState?.(app, loaded)).toBe(false);
    expect(layerCount()).toBe(4);
  });

  it("clears the drawing for a new project that turns the plugin off", async () => {
    const container = await activateWithPanel(app);
    draw(container);
    // New project: GeoLibre deactivates the plugin first, then applies no state.
    plugin.deactivate(app);
    expect(plugin.applyProjectState?.(app, undefined)).toBe(true);
    await activateWithPanel(app);
    expect(layerCount()).toBe(2);
  });
});
