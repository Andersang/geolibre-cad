// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addEntities, emptyDrawing, upsertLayer } from "../../../src/core/draw/model";
import { DEFAULT_SNAP_SETTINGS, type SnapSettings } from "../../../src/core/draw/snap/snap";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { Drawing, DrawLayer, SurveyReference } from "../../../src/core/draw/types";
import type { HostApp } from "../../../src/host/app-types";
import type { Command, Controller, ControllerStatus } from "../../../src/host/draw/controller";
import { createSelection, type Selection } from "../../../src/host/draw/selection";
import { readDxf } from "../../../src/core/import/read-dxf";
import { mountDrawPanel } from "../../../src/ui/draw/draw-panel";
import { askSurveyPlacement } from "../../../src/ui/draw/import-dialog";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { lineGroups, minimalDxf } from "../../helpers/dxf-text";
import { makeMockApp, makeMockMap, type MockMap } from "../../helpers/mock-app";

const SVY21 = { kind: "epsg", code: 3414 } as const;
const VIEW: [number, number, number, number] = [103.84, 1.28, 103.86, 1.3];

/** A controller double that records calls and lets the test push statuses. */
interface FakeController extends Controller {
  running: boolean;
  push(change: Partial<ControllerStatus>): void;
  run: ReturnType<typeof vi.fn<(cmd: Command) => void>>;
  cancel: ReturnType<typeof vi.fn<() => void>>;
  submitText: ReturnType<typeof vi.fn<(text: string) => void>>;
  setOrtho: ReturnType<typeof vi.fn<(on: boolean) => void>>;
  setSnapSettings: ReturnType<typeof vi.fn<(s: SnapSettings) => void>>;
}

function fakeController(): FakeController {
  const listeners = new Set<(s: ControllerStatus) => void>();
  let snapSettings: SnapSettings = DEFAULT_SNAP_SETTINGS;
  let status: ControllerStatus = {
    prompt: "",
    cursor: null,
    length: null,
    angle: null,
    snap: null,
    ortho: false,
    mode: null,
  };
  const fake: FakeController = {
    running: false,
    push(change) {
      status = { ...status, ...change };
      for (const fn of listeners) fn(status);
    },
    run: vi.fn<(cmd: Command) => void>(),
    cancel: vi.fn<() => void>(),
    isRunning: () => fake.running,
    submitText: vi.fn<(text: string) => void>(),
    getSnapSettings: () => snapSettings,
    setSnapSettings: vi.fn<(s: SnapSettings) => void>((s) => {
      snapSettings = s;
    }),
    setOrtho: vi.fn<(on: boolean) => void>(),
    highlight: vi.fn(),
    setGrips: vi.fn(),
    note: vi.fn<(text: string) => void>(),
    onStatus(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose: vi.fn(),
  };
  return fake;
}

const WALLS: DrawLayer = {
  name: "walls",
  color: { aci: 3, trueColor: null },
  linetype: "Continuous",
  lineweight: 25,
  on: true,
  locked: false,
};

/**
 * An SVY21 drawing with layers "0" and "walls" (the new drawing's "Layer 1" renamed); a line on
 * 0 (red) and a circle on walls.
 */
function drawingWithObjects(): Drawing {
  let d: Drawing = { ...emptyDrawing(), crs: SVY21 };
  d = upsertLayer(d, WALLS, "Layer 1");
  return addEntities(d, [
    {
      layer: "0",
      style: { ...BY_LAYER, color: { aci: 1, trueColor: null } },
      type: "line",
      a: [0, 0],
      b: [3, 4],
    },
    { layer: "walls", style: BY_LAYER, type: "circle", c: [0, 0], r: 2 },
  ]).drawing;
}

let cleanups: (() => void)[] = [];
let map: MockMap | null;
let controller: FakeController;
let store: DrawingStore;
let selection: Selection;

function host(overrides: Partial<HostApp> = {}): HostApp {
  return makeMockApp({ getMap: () => map, getViewBounds: () => VIEW, ...overrides });
}

/** Unmount functions by container, for tests that unmount early. */
const unmounts = new Map<HTMLElement, () => void>();

function mount(
  app: HostApp = host(),
  initial: Drawing = emptyDrawing(),
  commands?: Map<string, Command>,
): HTMLElement {
  store = createDrawingStore(initial);
  selection = createSelection(() => store.get());
  const container = document.createElement("div");
  document.body.append(container);
  const cleanup = mountDrawPanel(container, {
    app,
    store,
    controller,
    selection,
    ...(commands ? { commands } : {}),
  });
  let done = false;
  const unmount = (): void => {
    if (done) return;
    done = true;
    cleanup();
    container.remove();
  };
  cleanups.push(unmount);
  unmounts.set(container, unmount);
  return container;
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

function key(target: HTMLElement, k: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function type(input: HTMLInputElement, text: string, k = "Enter"): KeyboardEvent {
  input.value = text;
  return key(input, k);
}

function tool(root: HTMLElement, name: string): HTMLButtonElement {
  return q(root, `button[data-gce-tool="${name}"]`, HTMLButtonElement);
}

beforeEach(() => {
  localStorage.clear();
  map = makeMockMap();
  controller = fakeController();
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("tool palette", () => {
  it("groups the tools, named and titled as the commands", () => {
    const root = mount();
    const legends = [...root.querySelectorAll(".gce-palette legend")].map((l) => l.textContent);
    expect(legends).toEqual(["Draw", "Modify", "Dimension", "Inquiry"]);
    const line = tool(root, "LINE");
    expect(line.textContent).toBe("LINE");
    expect(line.title).toBe("LINE");
    expect(line.type).toBe("button");
    for (const name of ["PLINE", "OFFSET", "TRIM", "DIMLINEAR", "DIST", "AREA", "ID"]) {
      expect(tool(root, name).textContent).toBe(name);
    }
  });

  it("runs a LINE command when LINE is clicked", () => {
    controller.run.mockImplementation(() => {
      controller.running = true;
    });
    const root = mount(host(), drawingWithObjects());
    tool(root, "LINE").click();
    expect(controller.run).toHaveBeenCalledTimes(1);
    expect(controller.run.mock.calls[0]?.[0].name).toBe("LINE");
    expect(document.activeElement).toBe(root.querySelector('input[name="command"]'));
  });

  it("keeps one command instance per name for the panel's lifetime", () => {
    const root = mount(host(), drawingWithObjects());
    tool(root, "OFFSET").click();
    tool(root, "LINE").click();
    tool(root, "OFFSET").click();
    const runs = controller.run.mock.calls.map((call) => call[0]);
    expect(runs[0]?.name).toBe("OFFSET");
    expect(runs[2]).toBe(runs[0]);
  });

  it("creates a fresh command for each run of a command that remembers nothing", () => {
    const root = mount(host(), drawingWithObjects());
    for (const name of ["LINE", "LINE", "PLINE", "PLINE", "DIMALIGNED", "DIMALIGNED"]) {
      tool(root, name).click();
    }
    const runs = controller.run.mock.calls.map((call) => call[0]);
    expect(runs[1]).not.toBe(runs[0]);
    expect(runs[3]).not.toBe(runs[2]);
    expect(runs[5]).not.toBe(runs[4]);
  });

  it("keeps FILLET and CHAMFER, which remember their radius and distances", () => {
    const root = mount(host(), drawingWithObjects());
    for (const name of ["FILLET", "CHAMFER", "FILLET", "CHAMFER"]) tool(root, name).click();
    const runs = controller.run.mock.calls.map((call) => call[0]);
    expect(runs[2]).toBe(runs[0]);
    expect(runs[3]).toBe(runs[1]);
  });

  it("keeps the command instances it is given across remounts (the plugin's lifetime)", () => {
    const commands = new Map<string, Command>();
    const first = mount(host(), drawingWithObjects(), commands);
    tool(first, "OFFSET").click();
    unmounts.get(first)?.();
    const second = mount(host(), drawingWithObjects(), commands);
    tool(second, "OFFSET").click();
    const runs = controller.run.mock.calls.map((call) => call[0]);
    expect(runs[1]).toBe(runs[0]);
  });

  it("sets no drawing CRS while a GeoLibre map tool will refuse the command", () => {
    const root = mount(host({ getActiveMapTool: () => "identify" }));
    tool(root, "LINE").click();
    expect(store.get().crs).toBeNull();
    expect(store.canUndo()).toBe(false);
    expect(controller.run).toHaveBeenCalledTimes(1);
  });

  it("sets the drawing CRS to the export CRS resolution before the first command", () => {
    const root = mount();
    expect(q(root, 'select[name="drawingCrs"]', HTMLSelectElement).value).toBe("epsg:32648");
    expect(store.get().crs).toBeNull();
    tool(root, "LINE").click();
    expect(store.get().crs).toEqual({ kind: "epsg", code: 32648 });
    expect(store.undoLabel()).toBe("Set drawing CRS");
    expect(controller.run).toHaveBeenCalledTimes(1);
  });

  it("proposes the project CRS when it is a projected catalogue CRS", () => {
    const root = mount(host({ getMapCrs: () => ({ id: "EPSG:3414", code: "EPSG:3414" }) }));
    expect(q(root, 'select[name="drawingCrs"]', HTMLSelectElement).value).toBe("epsg:3414");
    tool(root, "LINE").click();
    expect(store.get().crs).toEqual(SVY21);
    expect(store.undoLabel()).toBe("Set drawing CRS");
  });

  it.each([
    ["Web Mercator", { id: "EPSG:3857", code: "EPSG:3857" }],
    ["a geographic CRS", { id: "EPSG:4326", code: "EPSG:4326" }],
    ["a code outside the catalogue", { id: "iau", code: "IAU_2015:49900" }],
    ["no project CRS", null],
  ])("keeps the existing proposal for %s", (_name, mapCrs) => {
    const root = mount(host({ getMapCrs: () => mapCrs }));
    expect(q(root, 'select[name="drawingCrs"]', HTMLSelectElement).value).toBe("epsg:32648");
  });

  it("follows the project CRS while the drawing has none, and stops listening on unmount", () => {
    const hook: { fire: () => void } = { fire: () => undefined };
    const unsubscribe = vi.fn();
    let code = "EPSG:3414";
    const root = mount(
      host({
        getMapCrs: () => ({ id: code, code }),
        onMapCrsChange: (fn) => {
          hook.fire = () => {
            fn({ id: code, code });
          };
          return unsubscribe;
        },
      }),
    );
    const picker = q(root, 'select[name="drawingCrs"]', HTMLSelectElement);
    expect(picker.value).toBe("epsg:3414");
    code = "EPSG:32648";
    hook.fire();
    expect(picker.value).toBe("epsg:32648");
    expect(store.get().crs).toBeNull();
    unmounts.get(root)?.();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("never changes a drawing CRS that is already set", () => {
    const hook: { fire: () => void } = { fire: () => undefined };
    let code = "EPSG:3414";
    const root = mount(
      host({
        getMapCrs: () => ({ id: code, code }),
        onMapCrsChange: (fn) => {
          hook.fire = () => {
            fn({ id: code, code });
          };
          return () => undefined;
        },
      }),
      { ...emptyDrawing(), crs: { kind: "epsg", code: 32648 } },
    );
    code = "EPSG:3414";
    hook.fire();
    expect(store.get().crs).toEqual({ kind: "epsg", code: 32648 });
    expect(q(root, 'select[name="drawingCrs"]', HTMLSelectElement).value).toBe("epsg:32648");
  });

  it("disables the drawing tools without the 2D map and enables them when it returns", () => {
    map = null;
    const root = mount();
    expect(tool(root, "LINE").disabled).toBe(true);
    expect(tool(root, "ERASE").disabled).toBe(true);
    expect(q(root, 'input[name="command"]', HTMLInputElement).disabled).toBe(true);
    const note = q(root, ".gce-map-note");
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("Drawing needs the 2D map view.");
    expect(tool(root, "LINE").title).toBe("Drawing needs the 2D map view.");

    map = makeMockMap();
    root.querySelector(".gce-draw")?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(tool(root, "LINE").disabled).toBe(false);
    expect(note.hidden).toBe(true);
  });

  it("re-checks the map on an interval while mounted", () => {
    vi.useFakeTimers();
    map = null;
    const root = mount();
    expect(tool(root, "LINE").disabled).toBe(true);
    map = makeMockMap();
    vi.advanceTimersByTime(1000);
    expect(tool(root, "LINE").disabled).toBe(false);
  });
});

describe("drawing CRS", () => {
  it("changes the CRS of an empty drawing as an undoable step", () => {
    const root = mount();
    change(q(root, 'select[name="drawingCrs"]', HTMLSelectElement), "epsg:3414");
    expect(store.get().crs).toEqual(SVY21);
    expect(store.undoLabel()).toBe("Set drawing CRS");
  });

  it("keeps the picker's options, and the focused layer name, when the drawing changes", () => {
    const root = mount(host(), drawingWithObjects());
    const picker = q(root, 'select[name="drawingCrs"]', HTMLSelectElement);
    const option = picker.options[0];
    const name = q(root, '[data-gce-draw-layer="walls"] input[name="layerName"]', HTMLInputElement);
    name.focus();
    name.value = "partitions";
    name.dispatchEvent(new Event("change", { bubbles: true }));
    expect(store.get().layers.map((l) => l.name)).toEqual(["0", "partitions"]);
    expect(picker.options[0]).toBe(option);
    expect(name.isConnected).toBe(true);
    expect(document.activeElement).toBe(name);
    expect(name.closest("[data-gce-draw-layer]")?.getAttribute("data-gce-draw-layer")).toBe(
      "partitions",
    );
  });

  it("fixes the CRS once the drawing has objects", () => {
    const root = mount(host(), drawingWithObjects());
    const picker = q(root, 'select[name="drawingCrs"]', HTMLSelectElement);
    expect(picker.disabled).toBe(true);
    expect(picker.value).toBe("epsg:3414");
    expect(q(root, ".gce-drawing-crs-note").textContent).toBe("Fixed: the drawing has objects.");
  });

  it("disables the picker while a survey is loaded, saying why", () => {
    const reference: SurveyReference = {
      fileName: "Survey",
      crs: SVY21,
      units: "m",
      placement: { kind: "as-is" },
      layers: [{ name: "A", color: { aci: 1, trueColor: null }, on: true }],
      entities: [],
      approximate: false,
      skipped: {},
    };
    const root = mount(host(), { ...emptyDrawing(), crs: SVY21, reference });
    const picker = q(root, 'select[name="drawingCrs"]', HTMLSelectElement);
    const reason = "Remove the survey to change the coordinate system.";
    expect(picker.disabled).toBe(true);
    expect(picker.title).toBe(reason);
    expect(q(root, ".gce-drawing-crs-note").textContent).toBe(reason);
    store.apply({ ...store.get(), reference: null }, "Remove survey");
    expect(picker.disabled).toBe(false);
  });

  it("disables the picker as soon as an entity is added", () => {
    const root = mount(host(), { ...emptyDrawing(), crs: SVY21 });
    const picker = q(root, 'select[name="drawingCrs"]', HTMLSelectElement);
    expect(picker.disabled).toBe(false);
    store.apply(
      addEntities(store.get(), [{ layer: "0", style: BY_LAYER, type: "circle", c: [0, 0], r: 1 }])
        .drawing,
      "Circle",
    );
    expect(picker.disabled).toBe(true);
  });
});

describe("command line", () => {
  it("submits typed text on Enter, and Enter alone as an empty input", () => {
    controller.running = true;
    const root = mount(host(), drawingWithObjects());
    const input = q(root, 'input[name="command"]', HTMLInputElement);
    const enter = type(input, "@5<90");
    expect(enter.defaultPrevented).toBe(true);
    expect(controller.submitText).toHaveBeenLastCalledWith("@5<90");
    expect(input.value).toBe("");
    type(input, "");
    expect(controller.submitText).toHaveBeenLastCalledWith("");
  });

  it("submits on Space except at a text prompt", () => {
    controller.running = true;
    const root = mount(host(), drawingWithObjects());
    const input = q(root, 'input[name="command"]', HTMLInputElement);
    controller.push({ prompt: "Specify radius", mode: "point" });
    type(input, "2", " ");
    expect(controller.submitText).toHaveBeenLastCalledWith("2");
    controller.push({ prompt: "Text", mode: "text" });
    const space = type(input, "Room", " ");
    expect(space.defaultPrevented).toBe(false);
    expect(controller.submitText).toHaveBeenCalledTimes(1);
  });

  it("cancels on Esc and toggles ortho on F8", () => {
    controller.running = true;
    const root = mount(host(), drawingWithObjects());
    const input = q(root, 'input[name="command"]', HTMLInputElement);
    key(input, "Escape");
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    key(input, "F8");
    expect(controller.setOrtho).toHaveBeenLastCalledWith(true);
    controller.push({ ortho: true });
    key(input, "F8");
    expect(controller.setOrtho).toHaveBeenLastCalledWith(false);
  });

  it("recalls earlier lines with Up and Down", () => {
    controller.running = true;
    const root = mount(host(), drawingWithObjects());
    const input = q(root, 'input[name="command"]', HTMLInputElement);
    type(input, "0,0");
    type(input, "@3,4");
    key(input, "ArrowUp");
    expect(input.value).toBe("@3,4");
    key(input, "ArrowUp");
    expect(input.value).toBe("0,0");
    key(input, "ArrowDown");
    expect(input.value).toBe("@3,4");
    key(input, "ArrowDown");
    expect(input.value).toBe("");
  });

  it("starts a command typed by name while none runs, and repeats it on Enter", () => {
    const root = mount(host(), drawingWithObjects());
    const input = q(root, 'input[name="command"]', HTMLInputElement);
    type(input, "circle");
    expect(controller.run.mock.calls[0]?.[0].name).toBe("CIRCLE");
    type(input, "");
    expect(controller.run.mock.calls[1]?.[0].name).toBe("CIRCLE");
    expect(controller.submitText).not.toHaveBeenCalled();
  });

  it("rewrites the live prompt only when it changes", async () => {
    const root = mount(host(), drawingWithObjects());
    const prompt = q(root, ".gce-command-prompt");
    controller.push({ prompt: "Specify first point" });
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(prompt, { childList: true, characterData: true, subtree: true });
    controller.push({ prompt: "Specify first point", cursor: [1, 2] });
    await Promise.resolve();
    expect(changes).toHaveLength(0);
    controller.push({ prompt: "Specify next point" });
    await Promise.resolve();
    expect(changes.length).toBeGreaterThan(0);
    observer.disconnect();
  });

  it("shows the prompt live and the cursor, length, angle, snap and ortho", () => {
    const root = mount(host(), drawingWithObjects());
    const prompt = q(root, ".gce-command-prompt");
    expect(prompt.getAttribute("aria-live")).toBe("polite");
    controller.push({
      prompt: "Specify next point [Close/Undo]",
      cursor: [372000.12345, 142000.5],
      length: 5,
      angle: Math.PI / 2,
      snap: { kind: "endpoint", p: [372000.12345, 142000.5], sourceId: "e1" },
      ortho: true,
      mode: "point",
    });
    expect(prompt.textContent).toBe("Specify next point [Close/Undo]");
    const status = q(root, ".gce-command-status").textContent;
    expect(status).toContain("X 372000.123");
    expect(status).toContain("Y 142000.500");
    expect(status).toContain("Length 5.000");
    expect(status).toContain("Angle 90.0000°");
    expect(status).toContain("Endpoint");
    expect(status).toContain("ORTHO");
  });
});

describe("snap bar", () => {
  it("offers 8 snaps, ortho and polar, and passes changes to the controller", () => {
    const root = mount(host(), drawingWithObjects());
    const snaps = root.querySelectorAll<HTMLInputElement>('input[name="snap"]');
    expect(snaps).toHaveLength(8);
    change(q(root, 'input[name="snap"][value="nearest"]', HTMLInputElement), true);
    change(q(root, 'input[name="polarIncrement"]', HTMLInputElement), "45");
    const calls = controller.setSnapSettings.mock.calls;
    const last = calls[calls.length - 1]?.[0];
    expect(last?.enabled.nearest).toBe(true);
    expect(last?.polarIncrement).toBeCloseTo(Math.PI / 4, 12);
    change(q(root, 'input[name="ortho"]', HTMLInputElement), true);
    expect(controller.setOrtho).toHaveBeenLastCalledWith(true);
    controller.push({ ortho: false });
    expect(q(root, 'input[name="ortho"]', HTMLInputElement).checked).toBe(false);
  });
});

describe("layer manager", () => {
  const row = (root: HTMLElement, name: string): HTMLElement =>
    q(root, `[data-gce-draw-layer="${name}"]`);

  it("applies a new ACI colour as an undoable layer change", () => {
    const root = mount(host(), drawingWithObjects());
    q(row(root, "walls"), 'button[name="layerColor"]', HTMLButtonElement).click();
    const picker = q(root, ".gce-color-picker");
    expect(picker.querySelectorAll('button[name="aci"]')).toHaveLength(255);
    q(picker, 'button[name="aci"][value="1"]', HTMLButtonElement).click();
    const walls = (): DrawLayer | undefined => store.get().layers.find((l) => l.name === "walls");
    expect(walls()?.color).toEqual({ aci: 1, trueColor: null });
    expect(store.canUndo()).toBe(true);
    store.undo();
    expect(walls()?.color).toEqual({ aci: 3, trueColor: null });
  });

  it("takes a true colour", () => {
    const root = mount(host(), drawingWithObjects());
    q(row(root, "walls"), 'button[name="layerColor"]', HTMLButtonElement).click();
    change(q(root, '.gce-color-picker input[name="trueColor"]', HTMLInputElement), "#ff8000");
    const walls = store.get().layers.find((l) => l.name === "walls");
    expect(walls?.color.trueColor).toBe(0xff8000);
  });

  it("changes the linetype, lineweight, on/off, lock and current layer", () => {
    const root = mount(host(), drawingWithObjects());
    const r = row(root, "walls");
    const weights = [...q(r, 'select[name="layerLineweight"]', HTMLSelectElement).options].map(
      (o) => o.value,
    );
    expect(weights).toContain("-3");
    expect(weights).toContain("211");
    expect(weights).toHaveLength(25);
    change(q(r, 'select[name="layerLinetype"]', HTMLSelectElement), "Dashed");
    change(q(row(root, "walls"), 'select[name="layerLineweight"]', HTMLSelectElement), "50");
    change(q(row(root, "walls"), 'input[name="layerOn"]', HTMLInputElement), false);
    change(q(row(root, "walls"), 'input[name="layerLocked"]', HTMLInputElement), true);
    change(q(row(root, "walls"), 'input[name="currentLayer"]', HTMLInputElement), true);
    const d = store.get();
    expect(d.layers.find((l) => l.name === "walls")).toMatchObject({
      linetype: "Dashed",
      lineweight: 50,
      on: false,
      locked: true,
    });
    expect(d.currentLayer).toBe("walls");
  });

  it("renames a layer, refusing a name in use and layer 0", () => {
    const root = mount(host(), drawingWithObjects());
    change(q(row(root, "walls"), 'input[name="layerName"]', HTMLInputElement), "0");
    expect(q(root, ".gce-draw-message").textContent).toBe("A layer with that name already exists.");
    expect(store.get().layers.map((l) => l.name)).toEqual(["0", "walls"]);
    change(q(row(root, "walls"), 'input[name="layerName"]', HTMLInputElement), "partitions");
    expect(store.get().layers.map((l) => l.name)).toEqual(["0", "partitions"]);
    expect(store.get().entities[1]?.layer).toBe("partitions");
    const zero = row(root, "0");
    expect(q(zero, 'input[name="layerName"]', HTMLInputElement).disabled).toBe(true);
    const del = q(zero, 'button[name="deleteLayer"]', HTMLButtonElement);
    expect(del.disabled).toBe(true);
    expect(del.title).toBe('Layer "0" cannot be renamed, deleted or made current.');
    const current = q(zero, 'input[name="currentLayer"]', HTMLInputElement);
    expect(current.disabled).toBe(true);
    expect(current.title).toBe('Layer "0" cannot be renamed, deleted or made current.');
  });

  it("hides an empty layer 0 and shows it while it holds objects", () => {
    const root = mount(host(), { ...emptyDrawing(), crs: SVY21 });
    const shown = (): string[] =>
      [...root.querySelectorAll<HTMLElement>("[data-gce-draw-layer]")].map(
        (r) => r.dataset.gceDrawLayer ?? "",
      );
    expect(shown()).toEqual(["Layer 1"]);
    expect(q(row(root, "Layer 1"), 'input[name="currentLayer"]', HTMLInputElement).checked).toBe(
      true,
    );
    const line = { style: BY_LAYER, type: "line" as const, a: [0, 0] as const, b: [1, 0] as const };
    store.apply(
      addEntities(store.get(), [
        { ...line, layer: "Layer 1", a: [0, 0], b: [1, 0] },
        { ...line, layer: "0", a: [0, 0], b: [1, 0] },
      ]).drawing,
      "Line",
    );
    expect(shown()).toEqual(["0", "Layer 1"]);
    store.undo();
    expect(shown()).toEqual(["Layer 1"]);
  });

  it("refuses to delete the only drawable layer", () => {
    const root = mount(host(), drawingWithObjects());
    q(row(root, "walls"), 'button[name="deleteLayer"]', HTMLButtonElement).click();
    expect(q(root, ".gce-draw-message").textContent).toBe("A drawing needs at least one layer.");
    expect(q(root, ".gce-confirm").hidden).toBe(true);
    expect(store.get().layers.map((l) => l.name)).toEqual(["0", "walls"]);
  });

  it("adds a layer with a free name", () => {
    const root = mount(host(), drawingWithObjects());
    q(root, 'button[name="newLayer"]', HTMLButtonElement).click();
    q(root, 'button[name="newLayer"]', HTMLButtonElement).click();
    expect(store.get().layers.map((l) => l.name)).toEqual(["0", "walls", "Layer 1", "Layer 2"]);
  });

  it("asks before deleting a layer with objects", () => {
    const root = mount(host(), upsertLayer(drawingWithObjects(), { ...WALLS, name: "doors" }));
    q(row(root, "walls"), 'button[name="deleteLayer"]', HTMLButtonElement).click();
    const confirm = q(root, ".gce-confirm");
    expect(confirm.textContent).toContain("Delete layer walls and its 1 objects?");
    q(confirm, 'button[name="cancelDelete"]', HTMLButtonElement).click();
    expect(store.get().layers).toHaveLength(3);
    q(row(root, "walls"), 'button[name="deleteLayer"]', HTMLButtonElement).click();
    q(root, '.gce-confirm button[name="confirmDelete"]', HTMLButtonElement).click();
    expect(store.get().layers.map((l) => l.name)).toEqual(["0", "doors"]);
    expect(store.get().currentLayer).toBe("doors");
    expect(store.get().entities).toHaveLength(1);
    expect(store.canUndo()).toBe(true);
  });
});

describe("properties", () => {
  it("shows (varies) for mixed values and applies a change to every selected object", () => {
    const root = mount(host(), drawingWithObjects());
    const props = q(root, ".gce-properties");
    expect(props.textContent).toContain("Nothing selected.");
    selection.set(["e1", "e2"]);
    expect(q(props, 'select[name="propLayer"]', HTMLSelectElement).value).toBe("");
    expect(
      q(props, 'select[name="propLayer"]', HTMLSelectElement).selectedOptions[0]?.textContent,
    ).toBe("(varies)");
    expect(q(props, 'button[name="propColor"]').textContent).toBe("(varies)");
    change(q(props, 'select[name="propLinetype"]', HTMLSelectElement), "Dashed");
    expect(store.get().entities.map((e) => e.style.linetype)).toEqual(["Dashed", "Dashed"]);
    expect(store.undoLabel()).toBe("Change properties");
    change(q(props, 'select[name="propLayer"]', HTMLSelectElement), "walls");
    expect(store.get().entities.map((e) => e.layer)).toEqual(["walls", "walls"]);
  });

  it("shows the length of a line and the radius and area of a circle", () => {
    const root = mount(host(), drawingWithObjects());
    selection.set(["e1"]);
    const props = q(root, ".gce-properties");
    expect(props.textContent).toContain("Length 5.000");
    expect(q(props, 'button[name="propColor"]').textContent).toBe("ACI 1");
    selection.set(["e2"]);
    expect(props.textContent).toContain("Radius 2.000");
    expect(props.textContent).toContain("Area 12.566");
    expect(q(props, 'button[name="propColor"]').textContent).toBe("ByLayer");
  });

  it("lists layer 0 as a target layer only while it holds objects", () => {
    const options = (root: HTMLElement): string[] =>
      [...q(root, 'select[name="propLayer"]', HTMLSelectElement).options].map((o) => o.value);
    const d = drawingWithObjects();
    const withZero = mount(host(), d);
    selection.set(["e2"]);
    expect(options(withZero)).toEqual(["0", "walls"]);
    const without = mount(host(), { ...d, entities: d.entities.filter((e) => e.layer !== "0") });
    selection.set(["e2"]);
    expect(options(without)).toEqual(["walls"]);
  });

  it("shows a refusal from a locked layer", () => {
    const d = drawingWithObjects();
    const root = mount(host(), upsertLayer(d, { ...WALLS, locked: true }));
    selection.set(["e2"]);
    change(q(root, 'select[name="propLinetype"]', HTMLSelectElement), "Dashed");
    expect(q(root, ".gce-draw-message").textContent).toBe("The layer walls is locked.");
  });
});

/** Two lines on layers A and B in SVY21 metres, `$INSUNITS` metres. */
const TWO_LINES = minimalDxf(
  [
    ...lineGroups([30000, 30000], [30010, 30000], "A"),
    ...lineGroups([30000, 30000], [30000, 30010], "B"),
  ],
  6,
);

describe("survey", () => {
  it("defaults the file CRS to the project CRS while the drawing has none", async () => {
    const importTextFile = vi.fn(() => Promise.resolve(TWO_LINES));
    const root = mount(
      host({ importTextFile, getMapCrs: () => ({ id: "EPSG:32648", code: "EPSG:32648" }) }),
    );
    q(root, 'button[name="importSurvey"]', HTMLButtonElement).click();
    const dialog = await vi.waitFor(() => q(root, ".gce-import-dialog"));
    expect(q(dialog, 'select[name="importCrs"]', HTMLSelectElement).value).toBe("epsg:32648");
  });

  it("defaults the file CRS to the drawing CRS when it is set", async () => {
    const importTextFile = vi.fn(() => Promise.resolve(TWO_LINES));
    const root = mount(
      host({ importTextFile, getMapCrs: () => ({ id: "EPSG:32648", code: "EPSG:32648" }) }),
      { ...emptyDrawing(), crs: SVY21 },
    );
    q(root, 'button[name="importSurvey"]', HTMLButtonElement).click();
    const dialog = await vi.waitFor(() => q(root, ".gce-import-dialog"));
    expect(q(dialog, 'select[name="importCrs"]', HTMLSelectElement).value).toBe("epsg:3414");
  });

  it("imports through the dialog with the chosen name, CRS and units", async () => {
    const importTextFile = vi.fn(() => Promise.resolve(TWO_LINES));
    const root = mount(host({ importTextFile }));
    q(root, 'button[name="importSurvey"]', HTMLButtonElement).click();
    const dialog = await vi.waitFor(() => q(root, ".gce-import-dialog"));
    expect(q(dialog, 'input[name="importName"]', HTMLInputElement).value).toBe("Survey");
    expect(q(dialog, 'select[name="importUnits"]', HTMLSelectElement).value).toBe("m");
    expect(q(dialog, 'select[name="importCrs"]', HTMLSelectElement).value).toBe("epsg:32648");
    change(q(dialog, 'select[name="importCrs"]', HTMLSelectElement), "epsg:3414");
    change(q(dialog, 'input[name="importName"]', HTMLInputElement), "Lot 12");
    q(dialog, 'button[name="importOk"]', HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(store.get().reference?.fileName).toBe("Lot 12");
    });
    expect(store.get().crs).toEqual(SVY21);
    expect(q(root, ".gce-survey-result").textContent).toBe("Imported 2 objects.");
    expect(root.querySelector(".gce-import-dialog")).toBeNull();
    const layers = root.querySelectorAll<HTMLInputElement>('input[name="surveyLayer"]');
    expect([...layers].map((l) => l.value)).toEqual(["A", "B"]);
    change(q(root, 'input[name="surveyLayer"][value="B"]', HTMLInputElement), false);
    expect(store.get().reference?.layers.find((l) => l.name === "B")?.on).toBe(false);
    q(root, 'button[name="removeSurvey"]', HTMLButtonElement).click();
    expect(store.get().reference).toBeNull();
  });

  it("places a local survey at a typed easting, northing and rotation", async () => {
    const importTextFile = vi.fn(() => Promise.resolve(minimalDxf(lineGroups([0, 0], [10, 0]))));
    const root = mount(host({ importTextFile }), { ...emptyDrawing(), crs: SVY21 });
    q(root, 'button[name="importSurvey"]', HTMLButtonElement).click();
    const dialog = await vi.waitFor(() => q(root, ".gce-import-dialog"));
    change(q(dialog, 'select[name="importPlacement"]', HTMLSelectElement), "local");
    change(q(dialog, 'input[name="importEasting"]', HTMLInputElement), "30000");
    change(q(dialog, 'input[name="importNorthing"]', HTMLInputElement), "30000");
    change(q(dialog, 'input[name="importRotation"]', HTMLInputElement), "90");
    q(dialog, 'button[name="importOk"]', HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(store.get().reference?.placement).toEqual({
        kind: "local",
        easting: 30000,
        northing: 30000,
        rotationDeg: 90,
      });
    });
  });

  it("answers an open dialog with cancel when the panel goes away", async () => {
    const importTextFile = vi.fn(() => Promise.resolve(TWO_LINES));
    const root = mount(host({ importTextFile }));
    q(root, 'button[name="importSurvey"]', HTMLButtonElement).click();
    const dialog = await vi.waitFor(() => q(root, ".gce-import-dialog"));
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    q(dialog, 'input[name="importName"]', HTMLInputElement).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    window.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
    expect(root.querySelector(".gce-import-dialog")).toBeNull();
  });

  it("resolves the dialog with null when its signal aborts", async () => {
    const host = document.createElement("div");
    const abort = new AbortController();
    const answer = askSurveyPlacement(host, readDxf(TWO_LINES), {
      crs: SVY21,
      siteLngLat: [103.85, 1.29],
      signal: abort.signal,
    });
    expect(host.querySelector(".gce-import-dialog")).not.toBeNull();
    abort.abort();
    await expect(answer).resolves.toBeNull();
    expect(host.querySelector(".gce-import-dialog")).toBeNull();
  });

  it("shows why a file cannot be imported", async () => {
    const importTextFile = vi.fn(() => Promise.resolve("not a dxf"));
    const root = mount(host({ importTextFile }));
    q(root, 'button[name="importSurvey"]', HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(q(root, ".gce-survey-result").textContent).toBe("This file is not a DXF.");
    });
    expect(store.get().reference).toBeNull();
  });

  it("greys import without a file picker in the host", () => {
    const root = mount(host());
    const button = q(root, 'button[name="importSurvey"]', HTMLButtonElement);
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("This GeoLibre version cannot open files.");
  });

  it("starts the survey copy command once there is a survey", () => {
    const root = mount(host(), drawingWithObjects());
    const copy = q(root, 'button[name="copySurvey"]', HTMLButtonElement);
    expect(copy.disabled).toBe(true);
    const reference: SurveyReference = {
      fileName: "Survey",
      crs: SVY21,
      units: "m",
      placement: { kind: "as-is" },
      layers: [],
      entities: [],
      approximate: false,
      skipped: {},
    };
    store.apply({ ...store.get(), reference }, "Import survey");
    copy.click();
    expect(controller.run.mock.calls[0]?.[0].name).toBe("COPYSURVEY");
  });
});

describe("copy actions", () => {
  const layers = [
    { id: "parcels", name: "Parcels", type: "geojson", visible: true, opacity: 1 },
    { id: "empty", name: "Empty", type: "geojson", visible: true, opacity: 1 },
    { id: "gcad-layer-0", name: "0", type: "external-native", visible: true, opacity: 1 },
    { id: "gce-boundary", name: "Boundary", type: "geojson", visible: true, opacity: 1 },
  ];
  const parcel = {
    type: "Feature" as const,
    geometry: {
      type: "LineString" as const,
      coordinates: [
        [103.85, 1.29],
        [103.851, 1.291],
      ],
    },
    properties: {},
  };
  const app = (overrides: Partial<HostApp> = {}): HostApp =>
    host({
      listLayers: () => layers,
      getLayerFeatures: (id) => (id === "parcels" ? [parcel] : []),
      ...overrides,
    });

  it("lists the GeoLibre vector layers and copies their features", () => {
    const root = mount(app(), drawingWithObjects());
    const select = q(root, 'select[name="copyLayer"]', HTMLSelectElement);
    expect([...select.options].map((o) => o.value)).toEqual(["parcels", "empty"]);
    expect(
      q(root, 'input[name="copyWhich"][value="selected"]', HTMLElement).closest("label")?.hidden,
    ).toBe(true);
    q(root, 'button[name="copyFeatures"]', HTMLButtonElement).click();
    expect(store.get().entities).toHaveLength(3);
    expect(q(root, ".gce-draw-message").textContent).toBe("Copied 1 objects.");
    change(select, "empty");
    q(root, 'button[name="copyFeatures"]', HTMLButtonElement).click();
    expect(q(root, ".gce-draw-message").textContent).toBe("That layer has no features to copy.");
  });

  it("copies GeoLibre's selected features of that layer", () => {
    const getSelectedFeatures = vi.fn(() => [parcel]);
    const root = mount(
      app({ getSelectedFeatures, getSelectedLayerId: () => "parcels" }),
      drawingWithObjects(),
    );
    change(q(root, 'input[name="copyWhich"][value="selected"]', HTMLInputElement), true);
    q(root, 'button[name="copyFeatures"]', HTMLButtonElement).click();
    expect(store.get().entities).toHaveLength(3);
  });

  it("offers the shown drawing layers by name as copy sources", () => {
    const sources = (root: HTMLElement): [string, string][] =>
      [...q(root, 'select[name="copyOutSource"]', HTMLSelectElement).options].map((o) => [
        o.value,
        o.text,
      ]);
    const fresh = mount(app(), { ...emptyDrawing(), crs: SVY21 });
    expect(sources(fresh)).toEqual([
      ["selection", "Selected objects"],
      ["layer:Layer 1", "Layer 1"],
    ]);
    const withZero = mount(app(), drawingWithObjects());
    expect(sources(withZero)).toEqual([
      ["selection", "Selected objects"],
      ["layer:0", "0"],
      ["layer:walls", "walls"],
    ]);
  });

  it("shows any failure of a copy", () => {
    const addGeoJsonLayer = vi.fn((): string => {
      throw new Error("boom");
    });
    const root = mount(app({ addGeoJsonLayer }), drawingWithObjects());
    change(q(root, 'select[name="copyOutSource"]', HTMLSelectElement), "layer:walls");
    q(root, 'button[name="copyOut"]', HTMLButtonElement).click();
    expect(q(root, ".gce-draw-message").textContent).toBe("Could not copy: boom");
  });

  it("copies drawing objects to a new GeoLibre layer at the drawing scale", () => {
    const addGeoJsonLayer = vi.fn(() => "new-layer");
    const root = mount(app({ addGeoJsonLayer }), drawingWithObjects());
    change(q(root, 'select[name="copyOutSource"]', HTMLSelectElement), "layer:walls");
    change(q(root, 'input[name="copyOutName"]', HTMLInputElement), "Walls");
    q(root, 'button[name="copyOut"]', HTMLButtonElement).click();
    expect(addGeoJsonLayer).toHaveBeenCalledWith(
      "Walls",
      expect.objectContaining({ type: "FeatureCollection" }),
    );
    expect(q(root, ".gce-draw-message").textContent).toBe('Added the GeoLibre layer "Walls".');
  });
});
