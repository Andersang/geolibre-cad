// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addEntities, emptyDrawing } from "../../../src/core/draw/model";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { Drawing, SurveyReference } from "../../../src/core/draw/types";
import { SETTINGS_STORAGE_KEY } from "../../../src/core/settings";
import type { HostApp, HostLayerSummary } from "../../../src/host/app-types";
import { createController } from "../../../src/host/draw/controller";
import { createSelection } from "../../../src/host/draw/selection";
import { mountPanel, type PanelDeps } from "../../../src/ui/panel";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { makeMockApp, makeMockMap } from "../../helpers/mock-app";

const LAYERS: HostLayerSummary[] = [
  { id: "trees", name: "Trees", type: "geojson", visible: true, opacity: 1 },
];
const TREE = {
  type: "Feature" as const,
  geometry: { type: "Point" as const, coordinates: [103.8505, 1.2905] },
  properties: {},
};

function app(): HostApp {
  const map = makeMockMap();
  return makeMockApp({
    listLayers: () => LAYERS,
    getLayerFeatures: () => [TREE],
    getViewBounds: () => [103.84, 1.28, 103.86, 1.3],
    getMap: () => map,
  });
}

const REFERENCE: SurveyReference = {
  fileName: "Survey",
  crs: { kind: "epsg", code: 3414 },
  units: "m",
  placement: { kind: "as-is" },
  layers: [{ name: "A", color: { aci: 1, trueColor: null }, on: true }],
  entities: [],
  approximate: false,
  skipped: {},
};

/** An SVY21 drawing with one circle. */
function circleDrawing(): Drawing {
  return addEntities({ ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } }, [
    { layer: "0", style: BY_LAYER, type: "circle", c: [30000, 30000], r: 1 },
  ]).drawing;
}

let cleanups: (() => void)[] = [];

function mount(
  host: HostApp,
  store: DrawingStore,
  extra: Partial<PanelDeps> = {},
): { root: HTMLElement; onDrawingScaleChange: ReturnType<typeof vi.fn> } {
  const container = document.createElement("div");
  document.body.append(container);
  const controller = createController(
    host,
    store,
    { forward: (p) => p, inverse: (p) => p },
    () => [],
  );
  const onDrawingScaleChange = vi.fn();
  const cleanup = mountPanel(container, host, {
    formats: () => Promise.resolve({ png: true, jpeg: true, webp: true, webpLossless: true }),
    draw: {
      store,
      controller,
      selection: createSelection(() => store.get()),
      onDrawingScaleChange,
    },
    ...extra,
  });
  cleanups.push(() => {
    cleanup();
    controller.dispose();
    container.remove();
  });
  return { root: container, onDrawingScaleChange };
}

function q(root: ParentNode, selector: string): HTMLElement;
function q<T extends Element>(root: ParentNode, selector: string, type: new () => T): T;
function q(root: ParentNode, selector: string, type: new () => Element = HTMLElement): Element {
  const found = root.querySelector(selector);
  if (!(found instanceof type)) throw new Error(`missing ${selector}`);
  return found;
}

function change(control: HTMLInputElement | HTMLSelectElement, value: string | boolean): void {
  if (control instanceof HTMLInputElement && typeof value === "boolean") control.checked = value;
  else control.value = String(value);
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.restoreAllMocks();
});

describe("panel tabs", () => {
  it("renders a Draw and an Export tab and switches between them", () => {
    const { root } = mount(app(), createDrawingStore(emptyDrawing()));
    const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["Draw", "Export"]);
    const [draw, exp] = tabs;
    if (!draw || !exp) throw new Error("missing tabs");
    const panelOf = (tab: HTMLElement): HTMLElement =>
      q(root, `#${tab.getAttribute("aria-controls") ?? ""}`);
    expect(draw.getAttribute("aria-selected")).toBe("true");
    expect(panelOf(draw).hidden).toBe(false);
    expect(panelOf(exp).hidden).toBe(true);
    expect(panelOf(draw).querySelector('button[data-gce-tool="LINE"]')).not.toBeNull();
    expect(panelOf(exp).querySelector('button[name="export"]')).not.toBeNull();

    exp.click();
    expect(exp.getAttribute("aria-selected")).toBe("true");
    expect(draw.getAttribute("aria-selected")).toBe("false");
    expect(panelOf(draw).hidden).toBe(true);
    expect(panelOf(exp).hidden).toBe(false);
  });

  it("moves between tabs with the arrow keys", () => {
    const { root } = mount(app(), createDrawingStore(emptyDrawing()));
    const draw = q(root, 'button[name="tabDraw"]', HTMLButtonElement);
    draw.focus();
    draw.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const exp = q(root, 'button[name="tabExport"]', HTMLButtonElement);
    expect(exp.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(exp);
  });
});

describe("export of the drawing", () => {
  it("passes the live drawing and the Drawing ticks to the export", async () => {
    const store = createDrawingStore(circleDrawing());
    const runExport = vi.fn<NonNullable<PanelDeps["runExport"]>>(() =>
      Promise.resolve({ saved: true, fileName: "x.zip", warnings: [] }),
    );
    const { root } = mount(app(), store, { runExport });
    const row = q(root, "[data-gce-drawing]");
    const include = q(row, 'input[name="drawingInclude"]', HTMLInputElement);
    const reference = q(row, 'input[name="drawingReference"]', HTMLInputElement);
    expect(include.checked).toBe(true);
    expect(reference.disabled).toBe(true);
    expect(reference.closest("label")?.textContent).toBe("Survey reference (XREF-)");

    store.apply({ ...store.get(), reference: REFERENCE }, "Import survey");
    q(root, 'button[name="tabExport"]', HTMLButtonElement).click();
    expect(reference.disabled).toBe(false);
    change(reference, true);
    q(root, 'button[name="export"]', HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(runExport).toHaveBeenCalledTimes(1);
    });
    const [, settings, deps] = runExport.mock.calls[0] ?? [];
    expect(settings?.drawing).toEqual({ include: true, reference: true });
    expect(deps?.drawing).toBe(store.get());
  });

  it("counts the drawing as something to export", () => {
    const store = createDrawingStore(circleDrawing());
    const { root } = mount(app(), store);
    change(q(root, '[data-gce-layer="trees"] input[name="include"]', HTMLInputElement), false);
    expect(q(root, 'button[name="export"]', HTMLButtonElement).disabled).toBe(false);
    change(q(root, 'input[name="drawingInclude"]', HTMLInputElement), false);
    expect(q(root, 'button[name="export"]', HTMLButtonElement).disabled).toBe(true);
  });

  it("defaults the export CRS to the drawing CRS and notes a difference", () => {
    const store = createDrawingStore(circleDrawing());
    const { root } = mount(app(), store);
    const crs = q(root, 'select[name="crs"]', HTMLSelectElement);
    expect(crs.value).toBe("epsg:3414");
    const note = q(root, ".gce-arc-note");
    expect(note.hidden).toBe(true);
    change(crs, "epsg:32648");
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe(
      "Arcs will be converted to segments because the export CRS differs from the drawing CRS.",
    );
    // The user's choice stands when the panel opens again.
    for (const cleanup of cleanups) cleanup();
    cleanups = [];
    const again = mount(app(), store).root;
    expect(q(again, 'select[name="crs"]', HTMLSelectElement).value).toBe("epsg:32648");
  });

  it("defaults the export CRS once even when storage refuses to save", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const store = createDrawingStore(circleDrawing());
    const { root } = mount(app(), store);
    expect(q(root, 'select[name="crs"]', HTMLSelectElement).value).toBe("epsg:3414");
    change(q(root, 'select[name="crs"]', HTMLSelectElement), "epsg:32648");
    expect(q(root, 'select[name="crs"]', HTMLSelectElement).value).toBe("epsg:32648");
  });

  it("tells the drawing when the drawing scale changes", () => {
    const store = createDrawingStore(circleDrawing());
    const { root, onDrawingScaleChange } = mount(app(), store);
    change(q(root, 'input[name="drawingScale"]', HTMLInputElement), "200");
    expect(onDrawingScaleChange).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}")).toMatchObject({
      drawingScale: 200,
    });
    change(q(root, 'select[name="units"]', HTMLSelectElement), "mm");
    expect(onDrawingScaleChange).toHaveBeenCalledTimes(1);
  });
});
