// @vitest-environment jsdom
import type { Feature } from "geojson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import { SETTINGS_STORAGE_KEY } from "../../src/core/settings";
import type { BasePoint, Vec2 } from "../../src/core/types";
import type { HostApp, HostLayerSummary } from "../../src/host/app-types";
import type { SupportedImageFormats } from "../../src/host/encode-image";
import { mountPanel, type PanelDeps } from "../../src/ui/panel";
import { makeEvaluableMap, type EvaluableStyleLayer } from "../helpers/evaluable-map";
import { makeMockApp, makeMockMap } from "../helpers/mock-app";

const ALL_FORMATS: SupportedImageFormats = {
  png: true,
  jpeg: true,
  webp: true,
  webpLossless: true,
};

const polygon: Feature = {
  type: "Feature",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [103.85, 1.29],
        [103.851, 1.29],
        [103.851, 1.291],
        [103.85, 1.29],
      ],
    ],
  },
  properties: { name: "Lot 1", area: 12 },
};
const point: Feature = {
  type: "Feature",
  geometry: { type: "Point", coordinates: [103.8505, 1.2905] },
  properties: { species: "Rain tree" },
};
const line: Feature = {
  type: "Feature",
  geometry: {
    type: "LineString",
    coordinates: [
      [103.85, 1.29],
      [103.851, 1.291],
    ],
  },
  properties: {},
};

const LAYERS: HostLayerSummary[] = [
  { id: "parcels", name: "Parcels", type: "geojson", visible: true, opacity: 1 },
  { id: "trees", name: "Trees", type: "geojson", visible: true, opacity: 1 },
  { id: "hidden", name: "Hidden", type: "geojson", visible: false, opacity: 1 },
  { id: "tiles", name: "Tiles", type: "vector-tiles", visible: true, opacity: 1 },
  { id: "ortho", name: "Ortho", type: "cog", visible: true, opacity: 1 },
];
const FEATURES: Record<string, Feature[]> = { parcels: [polygon], trees: [point], hidden: [line] };
const VIEW: [number, number, number, number] = [103.84, 1.28, 103.86, 1.3];

function app(overrides: Partial<HostApp> = {}): HostApp {
  // One stable map per host, as GeoLibre returns the same map on every call.
  const map = makeMockMap([{ id: "carto", type: "raster" }]);
  return makeMockApp({
    listLayers: () => LAYERS,
    getLayerFeatures: (id) => FEATURES[id] ?? [],
    getViewBounds: () => VIEW,
    getMap: () => map,
    ...overrides,
  });
}

const DEPS: PanelDeps = { formats: () => Promise.resolve(ALL_FORMATS) };

let cleanups: (() => void)[] = [];

function mount(host: HostApp, deps: PanelDeps = DEPS): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const cleanup = mountPanel(container, host, deps);
  cleanups.push(() => {
    cleanup();
    container.remove();
  });
  return container;
}

function find<T extends Element>(root: ParentNode, selector: string, type: new () => T): T {
  const found = root.querySelector(selector);
  if (!(found instanceof type)) throw new Error(`missing ${selector}`);
  return found;
}

const q = (root: ParentNode, selector: string): HTMLElement => find(root, selector, HTMLElement);
const getInput = (root: ParentNode, selector: string): HTMLInputElement =>
  find(root, selector, HTMLInputElement);
const getSelect = (root: ParentNode, selector: string): HTMLSelectElement =>
  find(root, selector, HTMLSelectElement);
const getButton = (root: ParentNode, selector: string): HTMLButtonElement =>
  find(root, selector, HTMLButtonElement);

function change(control: HTMLElement, value: string | boolean): void {
  if (control instanceof HTMLInputElement && typeof value === "boolean") control.checked = value;
  else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) {
    control.value = String(value);
  } else throw new Error("not a form control");
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

function stored(): unknown {
  return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "null");
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.restoreAllMocks();
});

describe("mountPanel layers", () => {
  it("shows a row per vector layer, ticked when visible", () => {
    const root = mount(app());
    const include = (id: string): HTMLInputElement =>
      getInput(root, `[data-gce-layer="${id}"] input[name="include"]`);
    expect(include("parcels").checked).toBe(true);
    expect(include("trees").checked).toBe(true);
    expect(include("hidden").checked).toBe(false);
  });

  it("greys a vector-tile layer with its reason", () => {
    const root = mount(app());
    const row = q(root, '[data-gce-layer="tiles"]');
    expect(row.classList.contains("gce-disabled")).toBe(true);
    expect(row.textContent).toContain("vector-tiles layers can't be exported yet");
    expect(row.querySelector("input")?.disabled ?? true).toBe(true);
  });

  it("offers the point mode only for the layer with points", () => {
    const root = mount(app());
    expect(root.querySelector('[data-gce-layer="trees"] select[name="pointMode"]')).not.toBeNull();
    expect(root.querySelector('[data-gce-layer="parcels"] select[name="pointMode"]')).toBeNull();
    expect(root.querySelector('[data-gce-layer="hidden"] select[name="pointMode"]')).toBeNull();
  });

  it("offers Map colours, ticked, only for a layer with data-driven colours", () => {
    const styleLayers: EvaluableStyleLayer[] = [
      {
        id: "layer-parcels-fill",
        type: "fill",
        paint: {
          "fill-color": ["step", ["to-number", ["get", "area"], 0], "#440154", 10, "#fde725"],
        },
      },
      { id: "layer-trees-circle", type: "circle", paint: { "circle-color": "#00ff00" } },
    ];
    // The panel's mock map, with style layers that evaluate like MapLibre's.
    const evaluable = makeEvaluableMap(styleLayers);
    const map = Object.assign(makeMockMap(styleLayers), {
      getLayer: (id: string) => evaluable.getLayer(id),
    });
    const root = mount(app({ getMap: () => map }));
    const tick = getInput(root, '[data-gce-layer="parcels"] input[name="keepMapColours"]');
    expect(tick.checked).toBe(true);
    expect(tick.closest("label")?.textContent).toBe("Map colours");
    expect(root.querySelector('[data-gce-layer="trees"] input[name="keepMapColours"]')).toBeNull();
    change(tick, false);
    expect(stored()).toMatchObject({ layers: { parcels: { keepMapColours: false } } });
  });

  it("offers 3D, ticked, only for a layer with a visible extrusion", () => {
    const styleLayers = [
      {
        id: "layer-parcels-extrusion",
        type: "fill-extrusion",
        paint: { "fill-extrusion-height": ["get", "area"] },
      },
      {
        id: "layer-trees-extrusion",
        type: "fill-extrusion",
        paint: { "fill-extrusion-height": 3 },
        layout: { visibility: "none" },
      },
    ];
    const root = mount(app({ getMap: () => makeMockMap(styleLayers) }));
    const tick = getInput(root, '[data-gce-layer="parcels"] input[name="export3d"]');
    expect(tick.checked).toBe(true);
    expect(tick.closest("label")?.textContent).toBe("3D");
    expect(root.querySelector('[data-gce-layer="trees"] input[name="export3d"]')).toBeNull();
    change(tick, false);
    expect(stored()).toMatchObject({ layers: { parcels: { export3d: false } } });
  });

  it("offers the layer's fields as label fields and saves the choice", () => {
    const root = mount(app());
    const select = getSelect(root, '[data-gce-layer="parcels"] select[name="labelField"]');
    expect([...select.options].map((o) => o.value)).toEqual(["", "name", "area"]);
    change(select, "name");
    expect(stored()).toMatchObject({ layers: { parcels: { labelField: "name" } } });
  });

  it("offers only numeric fields for Height from field and saves the choice", () => {
    const root = mount(app());
    const select = getSelect(root, '[data-gce-layer="parcels"] select[name="heightField"]');
    expect([...select.options].map((o) => o.value)).toEqual(["", "area"]);
    change(select, "area");
    expect(stored()).toMatchObject({ layers: { parcels: { heightField: "area" } } });
  });

  it("starts the basemap unticked and visible rasters ticked", () => {
    const root = mount(app());
    expect(getInput(root, '[data-gce-image="ortho"] input[name="include"]').checked).toBe(true);
    expect(getInput(root, '[data-gce-image="__basemap__"] input[name="include"]').checked).toBe(
      false,
    );
  });
});

describe("mountPanel images", () => {
  it("hides the quality for PNG", () => {
    const root = mount(app());
    const row = q(root, '[data-gce-image="ortho"]');
    change(q(row, 'select[name="format"]'), "jpeg");
    const quality = (): HTMLElement => q(row, 'input[name="quality"]');
    expect(quality().closest<HTMLElement>(".gce-field")?.hidden).toBe(false);
    change(q(row, 'select[name="format"]'), "png");
    expect(quality().closest<HTMLElement>(".gce-field")?.hidden).toBe(true);
  });

  it("shows the live size and blocks Export on an oversize image until confirmed", () => {
    const root = mount(app());
    const row = q(root, '[data-gce-image="ortho"]');
    const exportButton = getButton(root, 'button[name="export"]');
    expect(q(row, ".gce-size").textContent).toMatch(/\d+ × \d+ px, ~/);
    expect(exportButton.disabled).toBe(false);

    change(q(row, 'input[name="metersPerPixel"]'), "0.001");
    const confirm = getInput(row, 'input[name="confirmOversize"]');
    expect(confirm.closest<HTMLElement>(".gce-oversize")?.hidden).toBe(false);
    expect(exportButton.disabled).toBe(true);
    change(confirm, true);
    expect(exportButton.disabled).toBe(false);
  });

  it("keeps Include usable and explains why on the globe", () => {
    const root = mount(app({ getMapProjection: () => "globe" }));
    const row = q(root, '[data-gce-image="ortho"]');
    expect(getInput(row, 'input[name="include"]').disabled).toBe(false);
    expect(getSelect(row, 'select[name="format"]').disabled).toBe(true);
    expect(root.textContent).toContain("Images can't be captured on the globe");
    change(getInput(row, 'input[name="include"]'), false);
    expect(stored()).toMatchObject({ images: { ortho: { include: false } } });
  });

  it("notes that AutoCAD can't attach WebP", () => {
    const root = mount(app());
    const row = q(root, '[data-gce-image="ortho"]');
    change(q(row, 'select[name="format"]'), "webp");
    expect(row.textContent).toContain("AutoCAD can't attach WebP");
  });
});

describe("mountPanel settings and preview", () => {
  it("restores identical settings from a saved settings file", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("x"),
    );
    const first = mount(app({ saveBinaryFile }));
    change(q(first, '[data-gce-layer="trees"] input[name="metadata"]'), true);
    change(q(first, 'select[name="boundary"]'), "view");
    change(q(first, 'select[name="units"]'), "mm");
    getButton(first, 'button[name="saveSettings"]').click();
    await vi.waitFor(() => {
      expect(saveBinaryFile).toHaveBeenCalledTimes(1);
    });
    const [name, data, options] = saveBinaryFile.mock.calls[0] ?? [];
    expect(name).toMatch(/\.json$/);
    expect(options).toEqual({
      description: "JSON",
      extensions: ["json"],
      mimeType: "application/json",
      promptName: true,
    });
    const savedText = new TextDecoder().decode(data as Uint8Array);
    const saved = JSON.parse(savedText) as unknown;
    expect(saved).toEqual(stored());

    for (const cleanup of cleanups) cleanup();
    cleanups = [];
    localStorage.clear();

    const second = mount(app());
    expect(stored()).not.toEqual(saved);
    const input = getInput(second, 'input[name="loadSettings"]');
    Object.defineProperty(input, "files", {
      value: [new File([savedText], "settings.json", { type: "application/json" })],
    });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => {
      expect(stored()).toEqual(saved);
    });
    expect(getSelect(second, 'select[name="units"]').value).toBe("mm");
  });

  it("previews the boundary on the map with a ring matching it, without registering it", () => {
    const registerExternalNativeLayer = vi.fn();
    const map = makeMockMap();
    const root = mount(app({ getMap: () => map, registerExternalNativeLayer }));
    change(getSelect(root, 'select[name="boundary"]'), "view");
    expect(map.getLayer("gce-boundary-preview-line")).toMatchObject({
      type: "line",
      source: "gce-boundary-preview",
    });
    const data = map.sourceData.get("gce-boundary-preview") as
      { features: { geometry: { type: string; coordinates: number[][][][] } }[] } | undefined;
    const geometry = data?.features[0]?.geometry;
    expect(geometry?.type).toBe("MultiPolygon");
    const ring = geometry?.coordinates[0]?.[0] ?? [];
    const [w, s, e, n] = VIEW;
    for (const corner of [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
    ]) {
      const near = ring.some(
        (p) =>
          Math.abs((p[0] ?? 0) - (corner[0] ?? 0)) < 1e-6 &&
          Math.abs((p[1] ?? 0) - (corner[1] ?? 0)) < 1e-6,
      );
      expect(near).toBe(true);
    }
    expect(registerExternalNativeLayer).not.toHaveBeenCalled();

    // A basemap switch drops plugin layers; the preview is drawn again on styledata.
    map.removeLayer("gce-boundary-preview-line");
    map.emit("styledata");
    expect(map.getLayer("gce-boundary-preview-line")).toBeDefined();

    change(getSelect(root, 'select[name="boundary"]'), "extent");
    expect(map.getLayer("gce-boundary-preview-line")).toBeUndefined();
    expect(map.getSource("gce-boundary-preview")).toBeUndefined();
  });

  it("follows the view after the map moves when the boundary is the current view", () => {
    vi.useFakeTimers();
    try {
      let view: [number, number, number, number] = VIEW;
      const map = makeMockMap();
      const root = mount(app({ getMap: () => map, getViewBounds: () => view }));
      change(getSelect(root, 'select[name="boundary"]'), "view");
      const before = JSON.stringify(map.sourceData.get("gce-boundary-preview"));
      view = [103.9, 1.3, 103.92, 1.32];
      map.emit("moveend");
      map.emit("moveend");
      expect(JSON.stringify(map.sourceData.get("gce-boundary-preview"))).toBe(before);
      vi.advanceTimersByTime(150);
      expect(JSON.stringify(map.sourceData.get("gce-boundary-preview"))).not.toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the auto-UTM zone it chose", () => {
    const root = mount(app());
    expect(q(root, ".gce-crs-note").textContent).toContain("EPSG:32648");
  });

  it("renders terrain mesh rows with mode/smoothing note and no vector controls", () => {
    const heights = new Float32Array([10, 12, 11, 13]);
    const bytes = new Uint8Array(heights.length * 4);
    const view = new DataView(bytes.buffer);
    heights.forEach((v, i) => {
      view.setFloat32(i * 4, v, true);
    });
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    const meshFeature: GeoJSON.Feature = {
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [103.84, 1.29, 10],
            [103.85, 1.29, 12],
            [103.85, 1.3, 13],
            [103.84, 1.3, 11],
            [103.84, 1.29, 10],
          ],
        ],
      },
      properties: {
        __got_terrain_mesh: 1,
        __got_cols: 2,
        __got_rows: 2,
        __got_origin_x: 370000,
        __got_origin_y: 142000,
        __got_spacing_m: 30,
        __got_crs_proj4: "+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs",
        __got_crs_code: 32648,
        __got_mode: "plinth",
        __got_plinth_base_m: null,
        __got_grid_smooth_m: 0,
        __got_mesh_smooth_passes: 2,
        __got_smoothed: true,
        __got_heights_b64: btoa(bin),
      },
    };
    const root = mount(
      app({
        listLayers: () => [
          {
            id: "mesh1",
            name: "Terrain mesh (COP30, 30m, plinth, smoothed)",
            type: "geojson",
            visible: true,
            opacity: 1,
          },
        ],
        getLayerFeatures: () => [meshFeature],
      }),
    );
    const row = q(root, '[data-gce-layer="mesh1"]');
    expect(row.textContent).toContain("3D terrain mesh · solid plinth, smoothed");
    expect(row.querySelector('select[name="labelField"]')).toBeNull();
    expect(row.querySelector('select[name="heightField"]')).toBeNull();
  });

  it("offers no geographic CRS and migrates a stored EPSG:4326 to Auto-UTM", () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ version: 1, crs: { kind: "epsg", code: 4326 } }),
    );
    const root = mount(app());
    const values = [...getSelect(root, 'select[name="crs"]').options].map((o) => o.value);
    expect(values).not.toContain("epsg:4326");
    expect(values).toContain("epsg:3857");
    expect(getSelect(root, 'select[name="crs"]').value).toBe("auto-utm");
    expect(stored()).toMatchObject({ crs: { kind: "auto-utm" } });
  });

  it("warns about Web Mercator's scale error at the site latitude", () => {
    const root = mount(app({ getViewBounds: () => [5, 51.9, 5.02, 52.1] }));
    change(getInput(root, '[data-gce-image="ortho"] input[name="include"]'), false);
    change(getSelect(root, 'select[name="boundary"]'), "view");
    expect(q(root, ".gce-crs-warning").hidden).toBe(true);
    change(getSelect(root, 'select[name="crs"]'), "epsg:3857");
    const warning = q(root, ".gce-crs-warning");
    expect(warning.hidden).toBe(false);
    expect(warning.textContent).toBe(
      "Web Mercator distorts scale: about 1.62× at this latitude. " +
        "Choose a local projected CRS for CAD.",
    );
    expect(getButton(root, 'button[name="export"]').disabled).toBe(false);
  });

  it("blocks Export for a custom CRS in degrees or feet", () => {
    const root = mount(app());
    change(getSelect(root, 'select[name="crs"]'), "custom");
    const exportButton = getButton(root, 'button[name="export"]');
    for (const proj4 of ["+proj=longlat +datum=WGS84", "+proj=utm +zone=48 +units=us-ft"]) {
      const text = find(root, 'textarea[name="customProj4"]', HTMLTextAreaElement);
      text.value = proj4;
      text.dispatchEvent(new Event("change"));
      expect(q(root, ".gce-context-error").textContent).toBe(
        "This CRS uses degrees or non-metre units. Choose a projected CRS in metres.",
      );
      expect(exportButton.disabled).toBe(true);
    }
  });

  it("reconciles when the host's layers change", () => {
    let changed: ((ids: string[]) => void) | undefined;
    const layers = [...LAYERS];
    const host = app({
      listLayers: () => layers,
      onLayersChanged: (callback) => {
        changed = callback;
        return () => {
          changed = undefined;
        };
      },
    });
    const root = mount(host);
    layers.splice(1, 1);
    changed?.(layers.map((l) => l.id));
    expect(root.querySelector('[data-gce-layer="trees"]')).toBeNull();
    expect(stored()).not.toHaveProperty("layers.trees");
  });
});

describe("mountPanel base point and export", () => {
  it("picks the base point on the map and cancels with Escape", () => {
    const map = makeMockMap();
    const root = mount(app({ getMap: () => map }));
    const mode = getSelect(root, 'select[name="basePointMode"]');
    change(mode, "pick");
    getButton(root, 'button[name="pick"]').click();
    expect(map.getCanvas().style.cursor).toBe("crosshair");
    expect(map.listens("click")).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(map.listens("click")).toBe(false);
    expect(map.getCanvas().style.cursor).toBe("");

    getButton(root, 'button[name="pick"]').click();
    map.emit("click", { lngLat: { lng: 103.85, lat: 1.29 } });
    expect(map.listens("click")).toBe(false);
    expect(stored()).toMatchObject({ basePoint: { kind: "point" } });
  });

  it("blocks Export when the CRS changes after the base point was set", () => {
    const map = makeMockMap();
    const root = mount(app({ getMap: () => map }));
    change(getSelect(root, 'select[name="basePointMode"]'), "pick");
    map.emit("click", { lngLat: { lng: 103.85, lat: 1.29 } });
    const exportButton = getButton(root, 'button[name="export"]');
    expect(exportButton.disabled).toBe(false);

    change(getSelect(root, 'select[name="crs"]'), "epsg:3414");
    expect(q(root, ".gce-basepoint-stale").textContent).toContain("Base point is in EPSG:32648");
    expect(exportButton.disabled).toBe(true);

    change(getSelect(root, 'select[name="basePointMode"]'), "pick");
    map.emit("click", { lngLat: { lng: 103.85, lat: 1.29 } });
    expect(q(root, ".gce-basepoint-stale").hidden).toBe(true);
    expect(exportButton.disabled).toBe(false);
  });

  it("keeps blocking Export after a remount when the base point is in an older CRS", () => {
    const map = makeMockMap();
    const host = app({ getMap: () => map });
    const first = mount(host);
    change(getSelect(first, 'select[name="basePointMode"]'), "pick");
    map.emit("click", { lngLat: { lng: 103.85, lat: 1.29 } });
    expect(stored()).toMatchObject({ basePoint: { kind: "point", crsKey: "EPSG:32648" } });
    change(getSelect(first, 'select[name="crs"]'), "epsg:3414");
    for (const cleanup of cleanups) cleanup();
    cleanups = [];

    const second = mount(host);
    expect(q(second, ".gce-basepoint-stale").hidden).toBe(false);
    expect(q(second, ".gce-basepoint-stale").textContent).toContain(
      "Base point is in EPSG:32648, but the CRS is now EPSG:3414",
    );
    expect(getButton(second, 'button[name="export"]').disabled).toBe(true);
    expect(stored()).toMatchObject({ basePoint: { crsKey: "EPSG:32648" } });
  });

  it("adopts the resolved CRS for a stored base point without one", () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        basePoint: { kind: "point", easting: 372000, northing: 142600, rotationDeg: 0 },
      }),
    );
    const root = mount(app());
    expect(q(root, ".gce-basepoint-stale").hidden).toBe(true);
    expect(stored()).toMatchObject({ basePoint: { crsKey: "EPSG:32648" } });
  });

  it("squares the drawing to the sheet with Use frame rotation, leaving the sheet in place", () => {
    const map = makeMockMap();
    const root = mount(app({ getMap: () => map }));
    change(getSelect(root, 'select[name="basePointMode"]'), "pick");
    map.emit("click", { lngLat: { lng: 103.85, lat: 1.29 } });
    change(getSelect(root, 'select[name="boundary"]'), "paper");
    change(getInput(root, 'input[name="paperRotation"]'), "30");
    const sheet = (): Vec2[] => {
      const data = map.sourceData.get("gce-boundary-preview") as
        { features: { geometry: { coordinates: number[][][][] } }[] } | undefined;
      const ring = data?.features[0]?.geometry.coordinates[0]?.[0] ?? [];
      return ring.map((p): Vec2 => [p[0] ?? NaN, p[1] ?? NaN]);
    };
    const expectSameSheet = (actual: Vec2[], expected: Vec2[]): void => {
      expect(actual).toHaveLength(expected.length);
      actual.forEach((p, i) => {
        expect(p[0]).toBeCloseTo(expected[i]?.[0] ?? NaN, 9);
        expect(p[1]).toBeCloseTo(expected[i]?.[1] ?? NaN, 9);
      });
    };
    const before = sheet();
    expect(before.length).toBeGreaterThanOrEqual(5);

    getButton(root, 'button[name="useFrameRotation"]').click();
    const { basePoint } = stored() as { basePoint: BasePoint };
    expect(basePoint).toMatchObject({ kind: "point", rotationDeg: -30 });
    expectSameSheet(sheet(), before);

    // The SHEET ring is axis-aligned in the drawing's local coordinates.
    const utm = EPSG_CATALOG.find((d) => d.code === 32648);
    if (!utm) throw new Error("missing 32648");
    const frame = createLocalFrame(utm, "m", basePoint);
    const local = sheet().map((p) => frame.toLocal(p));
    for (let i = 0; i + 1 < local.length; i++) {
      const a = local[i] ?? [0, 0];
      const b = local[i + 1] ?? [0, 0];
      expect(Math.min(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))).toBeLessThan(1e-3);
    }

    // Editing the base rotation does not move the sheet on the map.
    change(getInput(root, 'input[name="rotation"]'), "10");
    expectSameSheet(sheet(), before);
  });

  it("turns Export into Cancel while running and shows warnings", async () => {
    let finish: (value: { saved: boolean; fileName: string; warnings: string[] }) => void = () =>
      undefined;
    let signal: AbortSignal | undefined;
    const runExport = vi.fn<NonNullable<PanelDeps["runExport"]>>((_app, _settings, deps) => {
      signal = deps?.signal;
      return new Promise((resolve) => (finish = resolve));
    });
    const root = mount(app(), { ...DEPS, runExport });
    const button = getButton(root, 'button[name="export"]');
    button.click();
    expect(button.textContent).toBe("Cancel");
    finish({ saved: true, fileName: "site_2026-12-19.zip", warnings: ["Skipped 1 features"] });
    await vi.waitFor(() => {
      expect(button.textContent).toBe("Export…");
    });
    expect(q(root, ".gce-result").textContent).toContain("site_2026-12-19.zip");
    expect(q(root, ".gce-warnings").textContent).toContain("Skipped 1 features");

    button.click();
    button.click();
    expect(signal?.aborted).toBe(true);
  });

  it("aborts a running export when unmounted", () => {
    let signal: AbortSignal | undefined;
    const runExport = vi.fn<NonNullable<PanelDeps["runExport"]>>((_app, _settings, deps) => {
      signal = deps?.signal;
      return new Promise(() => undefined);
    });
    const root = mount(app(), { ...DEPS, runExport });
    getButton(root, 'button[name="export"]').click();
    for (const cleanup of cleanups) cleanup();
    cleanups = [];
    expect(signal?.aborted).toBe(true);
    expect(root.querySelector(".gce-root")).toBeNull();
  });
});

describe("mountPanel empty export (I6)", () => {
  it("disables Export with a reason when nothing is ticked", () => {
    const root = mount(app());
    const exportButton = getButton(root, 'button[name="export"]');
    expect(exportButton.disabled).toBe(false);
    for (const id of ["parcels", "trees"]) {
      change(getInput(root, `[data-gce-layer="${id}"] input[name="include"]`), false);
    }
    expect(exportButton.disabled).toBe(true);
    expect(root.querySelector(".gce-empty-note")?.textContent).toBe(
      "Tick a layer or an image to export.",
    );
    change(getInput(root, '[data-gce-layer="trees"] input[name="include"]'), true);
    expect(exportButton.disabled).toBe(false);
    expect(root.querySelector<HTMLElement>(".gce-empty-note")?.hidden).toBe(true);
  });

  it("disables Export when the DXF file is unticked and no image is ticked", () => {
    const root = mount(app());
    const exportButton = getButton(root, 'button[name="export"]');
    const ortho = getInput(root, '[data-gce-image="ortho"] input[name="include"]');
    change(ortho, false);
    change(getInput(root, 'input[name="dxf"]'), false);
    expect(exportButton.disabled).toBe(true);
    expect(root.querySelector(".gce-empty-note")?.textContent).toBe(
      "Tick the DXF file or an image to export.",
    );
    change(ortho, true);
    expect(exportButton.disabled).toBe(false);
  });

  it("does not count an image the map cannot capture", () => {
    const root = mount(app({ getMapProjection: () => "globe" }));
    const exportButton = getButton(root, 'button[name="export"]');
    change(getInput(root, '[data-gce-image="ortho"] input[name="include"]'), true);
    change(getInput(root, 'input[name="dxf"]'), false);
    expect(exportButton.disabled).toBe(true);
  });
});
