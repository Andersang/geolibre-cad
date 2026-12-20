// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Projector } from "../../../src/core/crs/projector";
import { DrawOpError } from "../../../src/core/draw/errors";
import { addEntities, emptyDrawing } from "../../../src/core/draw/model";
import { DEFAULT_SNAP_SETTINGS, type SnapSource } from "../../../src/core/draw/snap/snap";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { Drawing, NewEntity } from "../../../src/core/draw/types";
import type { Vec2 } from "../../../src/core/types";
import type { HostApp } from "../../../src/host/app-types";
import {
  createController,
  type Command,
  type CommandInput,
  type CommandIO,
  type Controller,
  type ControllerStatus,
} from "../../../src/host/draw/controller";
import { createCopyCommand } from "../../../src/host/draw/commands/copy";
import { createLineCommand } from "../../../src/host/draw/commands/line";
import { createPolylineCommand } from "../../../src/host/draw/commands/polyline";
import { createDrawOverlay } from "../../../src/host/draw/overlay";
import { createSelection } from "../../../src/host/draw/selection";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { makeMockApp, makeMockMap, type MockMap } from "../../helpers/mock-app";

/** Drawing metres around the mock map's centre: 1 degree is 100 km in both axes. */
const projector: Projector = {
  forward: ([lng, lat]) => [(lng - 103.85) * 1e5, (lat - 1.29) * 1e5],
  inverse: ([x, y]) => [103.85 + x / 1e5, 1.29 + y / 1e5],
};

/** A drawing with a CRS and one line from [0,0] to [10,0]. */
function lineDrawing(): Drawing {
  const base: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
  const line: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [10, 0] };
  return addEntities(base, [line]).drawing;
}

/** What a recording command saw. */
interface Seen {
  points: Vec2[];
  inputs: CommandInput[];
  moves: Vec2[];
  cancelled: number;
  io: CommandIO | null;
}

/**
 * Builds a command that records every call and keeps running.
 * @param overrides - Members to replace.
 * @returns The command and its record.
 */
function recorder(overrides: Partial<Command> = {}): { cmd: Command; seen: Seen } {
  const seen: Seen = { points: [], inputs: [], moves: [], cancelled: 0, io: null };
  const cmd: Command = {
    name: "TEST",
    start(io) {
      seen.io = io;
      io.prompt("Pick a point", ["Close", "Undo"]);
      return "continue";
    },
    onPoint(p) {
      seen.points.push(p);
      return "continue";
    },
    onInput(input) {
      seen.inputs.push(input);
      return "continue";
    },
    onMove(p) {
      seen.moves.push(p);
    },
    cancel() {
      seen.cancelled += 1;
    },
    ...overrides,
  };
  return { cmd, seen };
}

let map: MockMap;
let currentMap: MockMap | null;
let app: HostApp;
let store: DrawingStore;
let extra: readonly SnapSource[];
let controller: Controller;
let statuses: ControllerStatus[];

/**
 * Builds a mouse event of the map at a drawing point.
 * @param p - The point in drawing metres.
 * @returns The event.
 */
function at(p: Vec2): { lngLat: { lng: number; lat: number }; point: { x: number; y: number } } {
  const [lng, lat] = projector.inverse(p);
  return { lngLat: { lng, lat }, point: map.project({ lng, lat }) };
}

/**
 * Presses a key on the window or on an element.
 * @param key - The key.
 * @param target - The element the key goes to.
 * @returns The event.
 */
function press(key: string, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

/** Whether each interaction handler the controller takes over is enabled. */
function handlersOn(m: MockMap): boolean[] {
  return [
    m.dragPan.isEnabled(),
    m.dragRotate.isEnabled(),
    m.doubleClickZoom.isEnabled(),
    m.boxZoom.isEnabled(),
  ];
}

/** The last status reported. */
function lastStatus(): ControllerStatus | undefined {
  return statuses[statuses.length - 1];
}

beforeEach(() => {
  vi.useFakeTimers();
  map = makeMockMap();
  map.setZoom(20);
  currentMap = map;
  app = makeMockApp({ getMap: () => currentMap });
  store = createDrawingStore(lineDrawing());
  extra = [];
  controller = createController(app, store, projector, () => extra);
  statuses = [];
  controller.onStatus((s) => {
    statuses.push(s);
  });
});

afterEach(() => {
  controller.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createController", () => {
  it("disables dragPan, dragRotate, doubleClickZoom and boxZoom while a command runs", () => {
    const { cmd } = recorder();
    controller.run(cmd);
    expect(controller.isRunning()).toBe(true);
    expect(handlersOn(map)).toEqual([false, false, false, false]);
    expect(lastStatus()?.prompt).toBe("Pick a point [Close/Undo]");
  });

  it("cancels on Esc, restores the handlers and leaves the store unchanged", () => {
    const before = store.get();
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("click", at([3, 4]));
    const esc = press("Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(controller.isRunning()).toBe(false);
    expect(seen.cancelled).toBe(1);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
    expect(store.get()).toBe(before);
    expect(store.canUndo()).toBe(false);
    expect(lastStatus()?.prompt).toBe("");
  });

  it("restores the handler states found before the command", () => {
    map.dragPan.disable();
    controller.run(recorder().cmd);
    controller.cancel();
    expect(handlersOn(map)).toEqual([false, true, true, true]);
  });

  it("passes the snapped point of a click near an endpoint to onPoint", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("click", at([10.3, 0.2]));
    expect(seen.points).toEqual([[10, 0]]);
    expect(lastStatus()?.snap?.kind).toBe("endpoint");
  });

  it("resolves typed relative polar input from the last point", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("click", at([0.2, -0.1]));
    expect(seen.points).toEqual([[0, 0]]);
    controller.submitText("@5<90");
    expect(seen.inputs).toEqual([{ kind: "point", p: [0, 5] }]);
    expect(seen.io?.lastPoint).toEqual([0, 5]);
  });

  it("never snaps or constrains typed coordinates", () => {
    controller.setSnapSettings({ ...DEFAULT_SNAP_SETTINGS, ortho: true });
    const { cmd, seen } = recorder();
    controller.run(cmd);
    controller.submitText("0,0");
    controller.submitText("10.3,0.2");
    expect(seen.inputs).toEqual([
      { kind: "point", p: [0, 0] },
      { kind: "point", p: [10.3, 0.2] },
    ]);
  });

  it("shows a parse error with the prompt and keeps the command running", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    controller.submitText("12m");
    expect(seen.inputs).toEqual([]);
    expect(controller.isRunning()).toBe(true);
    expect(lastStatus()?.prompt).toBe("Invalid input. Pick a point [Close/Undo]");
  });

  it("cancels and restores when getMap() returns null mid-command", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    currentMap = null;
    map.emit("click", at([1, 1]));
    expect(controller.isRunning()).toBe(false);
    expect(seen.points).toEqual([]);
    expect(seen.cancelled).toBe(1);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("cancels and restores when the map is removed", () => {
    controller.run(recorder().cmd);
    map.emit("remove");
    expect(controller.isRunning()).toBe(false);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("refuses to run without the 2D map", () => {
    currentMap = null;
    controller.run(recorder().cmd);
    expect(controller.isRunning()).toBe(false);
    expect(lastStatus()?.prompt).toBe("Drawing needs the 2D map view.");
  });

  it("refuses to run before the drawing has a coordinate system", () => {
    store.replace(emptyDrawing());
    const { cmd, seen } = recorder();
    controller.run(cmd);
    expect(controller.isRunning()).toBe(false);
    expect(seen.io).toBeNull();
    expect(handlersOn(map)).toEqual([true, true, true, true]);
    expect(lastStatus()?.prompt).toBe("Set the drawing coordinate system first.");
  });

  it("restores everything when disposed during a command", () => {
    const baseline = map.listenerCount();
    const { cmd, seen } = recorder({
      start(io) {
        io.preview([{ type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [5, 5] }]);
        return "continue";
      },
    });
    controller.run(cmd);
    map.emit("mousemove", at([10.2, 0.1]));
    vi.advanceTimersToNextFrame();
    expect(map.getStyle().layers.some((l) => l.id.startsWith("gce-draw-"))).toBe(true);
    controller.dispose();
    expect(seen.cancelled).toBe(1);
    expect(controller.isRunning()).toBe(false);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
    expect(map.listenerCount()).toBe(baseline);
    expect(map.getStyle().layers.filter((l) => l.id.startsWith("gce-draw-"))).toEqual([]);
    expect([...map.sourceData.keys()].filter((id) => id.startsWith("gce-draw-"))).toEqual([]);
    expect(press("Escape").defaultPrevented).toBe(false);
  });

  it("passes ortho-constrained points to onMove", () => {
    controller.setSnapSettings({ ...DEFAULT_SNAP_SETTINGS, ortho: true });
    const { cmd, seen } = recorder();
    controller.run(cmd);
    controller.submitText("0,20");
    map.emit("mousemove", at([5, 21]));
    vi.advanceTimersToNextFrame();
    expect(seen.moves).toHaveLength(1);
    const [x, y] = seen.moves[0] ?? [NaN, NaN];
    expect(x).toBeCloseTo(5, 6);
    expect(y).toBe(20);
    const status = lastStatus();
    expect(status?.length).toBeCloseTo(5, 6);
    expect(status?.angle).toBe(0);
  });

  it("toggles ortho with F8", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    controller.submitText("0,20");
    expect(press("F8").defaultPrevented).toBe(true);
    map.emit("mousemove", at([5, 21]));
    vi.advanceTimersToNextFrame();
    expect(seen.moves[0]?.[1]).toBe(20);
    press("F8");
    map.emit("mousemove", at([5, 21]));
    vi.advanceTimersToNextFrame();
    expect(seen.moves[1]?.[1]).toBeCloseTo(21, 6);
  });

  it("handles at most one mouse move per animation frame, the latest", () => {
    controller.setSnapSettings({ ...DEFAULT_SNAP_SETTINGS, polar: false });
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("mousemove", at([3, 30]));
    map.emit("mousemove", at([4, 30]));
    expect(seen.moves).toEqual([]);
    vi.advanceTimersToNextFrame();
    expect(seen.moves).toHaveLength(1);
    expect(seen.moves[0]?.[0]).toBeCloseTo(4, 6);
  });

  it("reports the cursor, length and angle from the last point", () => {
    controller.setSnapSettings({ ...DEFAULT_SNAP_SETTINGS, polar: false });
    controller.run(recorder().cmd);
    map.emit("mousemove", at([3, 30]));
    vi.advanceTimersToNextFrame();
    expect(lastStatus()?.length).toBeNull();
    expect(lastStatus()?.angle).toBeNull();
    controller.submitText("0,26");
    map.emit("mousemove", at([-3, 22]));
    vi.advanceTimersToNextFrame();
    const status = lastStatus();
    expect(status?.cursor?.[0]).toBeCloseTo(-3, 6);
    expect(status?.length).toBeCloseTo(5, 6);
    expect(status?.angle).toBeCloseTo(Math.atan2(-4, -3) + 2 * Math.PI, 6);
  });

  it("sends Enter and Space as empty input and ignores keys typed into fields", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    expect(press("Enter").defaultPrevented).toBe(true);
    press(" ");
    expect(seen.inputs).toEqual([{ kind: "empty" }, { kind: "empty" }]);
    const field = document.createElement("input");
    document.body.append(field);
    const typed = press("Escape", field);
    press("Enter", field);
    expect(typed.defaultPrevented).toBe(false);
    expect(controller.isRunning()).toBe(true);
    expect(seen.inputs).toHaveLength(2);
    field.remove();
  });

  it("leaves keys alone while no command runs", () => {
    expect(press("Escape").defaultPrevented).toBe(false);
    expect(press("Enter").defaultPrevented).toBe(false);
  });

  it("commits through the store and finishes on done", () => {
    const line: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [0, 5] };
    const { cmd } = recorder({
      onPoint(_p, io) {
        io.commit(addEntities(io.drawing, [line]).drawing, "Line");
        return "done";
      },
    });
    controller.run(cmd);
    map.emit("click", at([0.1, 0.1]));
    expect(controller.isRunning()).toBe(false);
    expect(store.undoLabel()).toBe("Line");
    expect(store.get().entities).toHaveLength(2);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("shows a DrawOpError with the prompt and keeps the command running", () => {
    const { cmd } = recorder({
      onPoint() {
        throw new DrawOpError("Nothing to trim there.");
      },
    });
    controller.run(cmd);
    map.emit("click", at([30, 30]));
    expect(controller.isRunning()).toBe(true);
    expect(lastStatus()?.prompt).toBe("Nothing to trim there. Pick a point [Close/Undo]");
  });

  it("cancels the command and logs other errors", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { cmd, seen } = recorder({
      onInput() {
        throw new Error("boom");
      },
    });
    controller.run(cmd);
    controller.submitText("1,1");
    expect(controller.isRunning()).toBe(false);
    expect(seen.cancelled).toBe(1);
    expect(error).toHaveBeenCalledOnce();
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("snaps to geometry added during the command and to extra snap sources", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("click", at([30.2, 30.1]));
    expect(seen.points[0]?.[0]).toBeCloseTo(30.2, 6);
    const line: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [30, 30], b: [40, 40] };
    store.apply(addEntities(store.get(), [line]).drawing, "Line");
    map.emit("click", at([30.2, 30.1]));
    expect(seen.points[1]).toEqual([30, 30]);
    extra = [{ id: "ref", segs: [{ kind: "line", a: [-50, -50], b: [-60, -50] }] }];
    map.emit("click", at([-50.2, -50.1]));
    expect(seen.points[2]).toEqual([-50, -50]);
  });

  it("ignores geometry on layers that are off when snapping", () => {
    store.replace({
      ...store.get(),
      layers: [{ ...(store.get().layers[0] ?? fail()), on: false }],
    });
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("click", at([10.3, 0.2]));
    expect(seen.points[0]?.[0]).toBeCloseTo(10.3, 6);
  });

  it("starts the new command after cancelling a running one", () => {
    const first = recorder();
    const second = recorder();
    controller.run(first.cmd);
    controller.run(second.cmd);
    expect(first.seen.cancelled).toBe(1);
    expect(controller.isRunning()).toBe(true);
    controller.cancel();
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("pans with the right button while left-button panning is off", () => {
    const { cmd } = recorder();
    controller.run(cmd);
    const container = map.getCanvasContainer();
    const down = new MouseEvent("mousedown", { button: 2, clientX: 100, clientY: 100 });
    container.dispatchEvent(down);
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 110, clientY: 95, buttons: 2 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 115, clientY: 95, buttons: 2 }));
    window.dispatchEvent(new MouseEvent("mouseup", { button: 2 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 200, clientY: 200, buttons: 2 }));
    expect(map.pans).toEqual([
      [-10, 5],
      [-5, 0],
    ]);
    const canvas = document.createElement("canvas");
    container.appendChild(canvas);
    const hostMenu = vi.fn();
    canvas.addEventListener("contextmenu", hostMenu);
    const menu = new MouseEvent("contextmenu", { cancelable: true, bubbles: true });
    canvas.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
    expect(hostMenu).not.toHaveBeenCalled();
    controller.cancel();
    container.dispatchEvent(new MouseEvent("mousedown", { button: 2, clientX: 0, clientY: 0 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 10, clientY: 10, buttons: 2 }));
    expect(map.pans).toHaveLength(2);
  });

  it("stops panning when the button was released outside the window", () => {
    controller.run(recorder().cmd);
    const container = map.getCanvasContainer();
    container.dispatchEvent(new MouseEvent("mousedown", { button: 2, clientX: 0, clientY: 0 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 4, clientY: 0, buttons: 2 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 9, clientY: 0, buttons: 0 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 20, clientY: 0, buttons: 2 }));
    expect(map.pans).toEqual([[-4, 0]]);
  });

  it("stops panning when the window loses focus", () => {
    controller.run(recorder().cmd);
    const container = map.getCanvasContainer();
    container.dispatchEvent(new MouseEvent("mousedown", { button: 2, clientX: 0, clientY: 0 }));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 20, clientY: 0, buttons: 2 }));
    expect(map.pans).toEqual([]);
  });

  it("pans with the middle button", () => {
    controller.run(recorder().cmd);
    const container = map.getCanvasContainer();
    const down = new MouseEvent("mousedown", {
      button: 1,
      clientX: 0,
      clientY: 0,
      cancelable: true,
    });
    container.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 0, clientY: 7, buttons: 4 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 0, clientY: 9, buttons: 2 }));
    expect(map.pans).toEqual([[0, -7]]);
  });

  it("draws the preview and the snap marker into its own gce-draw sources", () => {
    const { cmd } = recorder({
      onMove(p, io) {
        io.preview([{ type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: p }]);
      },
    });
    controller.run(cmd);
    map.emit("mousemove", at([10.2, 0.1]));
    vi.advanceTimersToNextFrame();
    const preview = map.sourceData.get("gce-draw-preview") as GeoJSON.FeatureCollection;
    expect(preview.features).toHaveLength(1);
    const snap = map.sourceData.get("gce-draw-snap") as GeoJSON.FeatureCollection;
    expect(snap.features.length).toBeGreaterThan(0);
    controller.cancel();
    expect((map.sourceData.get("gce-draw-preview") as GeoJSON.FeatureCollection).features).toEqual(
      [],
    );
    expect((map.sourceData.get("gce-draw-snap") as GeoJSON.FeatureCollection).features).toEqual([]);
  });

  it("keeps the command through a style change, redrawing the overlay and the handlers", () => {
    const { cmd, seen } = recorder({
      onMove(p, io) {
        io.preview([{ type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: p }]);
      },
    });
    controller.highlight(["e1"]);
    controller.run(cmd);
    map.emit("mousemove", at([10.2, 0.1]));
    vi.advanceTimersToNextFrame();
    const layers = map.getStyle().layers.map((l) => l.id);
    expect(layers[layers.length - 1]).toBe("gce-draw-snap-line");
    expect(layers.indexOf("gce-draw-preview-line")).toBeGreaterThan(
      layers.indexOf("gce-draw-selection-text"),
    );
    map.wipeStyle();
    map.dragPan.enable();
    map.emit("style.load");
    expect(controller.isRunning()).toBe(true);
    expect(seen.cancelled).toBe(0);
    expect(handlersOn(map)).toEqual([false, false, false, false]);
    expect(map.getStyle().layers.map((l) => l.id)).toEqual(layers);
    for (const id of ["gce-draw-selection", "gce-draw-preview", "gce-draw-snap"]) {
      const fc = map.sourceData.get(id) as GeoJSON.FeatureCollection;
      expect(fc.features.length).toBeGreaterThan(0);
    }
    controller.cancel();
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("refuses to run while a GeoLibre map tool owns the clicks", () => {
    let tool: "identify" | "geo-editor" | null = "identify";
    app = makeMockApp({ getMap: () => currentMap, getActiveMapTool: () => tool });
    const own = createController(app, store, projector, () => extra);
    const seenStatus: ControllerStatus[] = [];
    own.onStatus((s) => {
      seenStatus.push(s);
    });
    own.run(recorder().cmd);
    expect(own.isRunning()).toBe(false);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
    expect(seenStatus[seenStatus.length - 1]?.prompt).toBe(
      "Turn off GeoLibre's Identify tool to draw.",
    );
    tool = "geo-editor";
    own.run(recorder().cmd);
    expect(seenStatus[seenStatus.length - 1]?.prompt).toBe(
      "Turn off GeoLibre's Geo Editor tool to draw.",
    );
    tool = null;
    own.run(recorder().cmd);
    expect(own.isRunning()).toBe(true);
    own.dispose();
  });

  it("highlights entities while no command runs and follows drawing changes", () => {
    controller.highlight(["e1"]);
    const selected = (): GeoJSON.FeatureCollection =>
      map.sourceData.get("gce-draw-selection") as GeoJSON.FeatureCollection;
    expect(selected().features).toHaveLength(1);
    const moved = store
      .get()
      .entities.map((e) => (e.type === "line" ? { ...e, b: [20, 0] as Vec2 } : e));
    store.apply({ ...store.get(), entities: moved }, "Stretch");
    const coords = (selected().features[0]?.geometry as GeoJSON.LineString).coordinates;
    expect(coords[coords.length - 1]?.[0]).toBeCloseTo(projector.inverse([20, 0])[0], 9);
    controller.highlight([]);
    expect(selected().features).toEqual([]);
  });

  it("lets a command highlight, also from its cancel", () => {
    const selected = (): GeoJSON.FeatureCollection =>
      map.sourceData.get("gce-draw-selection") as GeoJSON.FeatureCollection;
    const { cmd, seen } = recorder({
      cancel(io) {
        io.highlight([]);
      },
    });
    controller.run(cmd);
    seen.io?.highlight(["e1"]);
    expect(selected().features).toHaveLength(1);
    controller.cancel();
    expect(selected().features).toEqual([]);
  });

  it("shows a default after the options and a note once in front of the prompt", () => {
    const { cmd } = recorder({
      start(io) {
        io.prompt("Erase source objects?", ["Yes", "No"], { default: "No", note: "Look." });
        return "continue";
      },
    });
    controller.run(cmd);
    expect(lastStatus()?.prompt).toBe("Look. Erase source objects? [Yes/No] <No>");
    controller.submitText("Y");
    expect(lastStatus()?.prompt).toBe("Erase source objects? [Yes/No] <No>");
  });

  it("keeps the prompt a command shows as it ends, and clears it otherwise", () => {
    const { cmd } = recorder({
      onInput(input, io) {
        if (input.kind === "keyword") io.prompt("Distance 5.000");
        return "done";
      },
    });
    controller.run(cmd);
    controller.submitText("X");
    expect(controller.isRunning()).toBe(false);
    expect(lastStatus()?.prompt).toBe("Distance 5.000");
    controller.run(cmd);
    controller.submitText("");
    expect(lastStatus()?.prompt).toBe("");
  });

  it("reports ortho in the status and sets it from F8 and setOrtho", () => {
    controller.run(recorder().cmd);
    expect(lastStatus()?.ortho).toBe(false);
    press("F8");
    expect(lastStatus()?.ortho).toBe(true);
    controller.setOrtho(false);
    expect(lastStatus()?.ortho).toBe(false);
    controller.cancel();
    controller.setOrtho(true);
    expect(lastStatus()?.ortho).toBe(true);
    controller.submitText("0,20");
    controller.run(recorder().cmd);
    expect(lastStatus()?.ortho).toBe(true);
  });

  it("carries the last point into the next command", () => {
    const first = recorder({
      onInput(input) {
        return input.kind === "point" ? "done" : "continue";
      },
    });
    controller.run(first.cmd);
    controller.submitText("3,4");
    expect(controller.isRunning()).toBe(false);
    const second = recorder();
    controller.run(second.cmd);
    expect(second.seen.io?.lastPoint).toEqual([3, 4]);
    controller.submitText("@");
    expect(second.seen.inputs).toEqual([{ kind: "point", p: [3, 4] }]);
  });

  it("does not constrain the first pick of a command from the previous command's point", () => {
    controller.setOrtho(true);
    controller.run(recorder().cmd);
    controller.submitText("0,20");
    controller.cancel();
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("mousemove", at([5, 23]));
    vi.advanceTimersToNextFrame();
    expect(seen.moves[0]?.[1]).toBeCloseTo(23, 6);
    expect(lastStatus()?.length).toBeNull();
  });

  it("forgets the last point when the drawing is replaced", () => {
    controller.run(recorder().cmd);
    controller.submitText("3,4");
    controller.cancel();
    store.replace(lineDrawing());
    const { cmd, seen } = recorder();
    controller.run(cmd);
    controller.submitText("@");
    expect(seen.inputs).toEqual([]);
    expect(lastStatus()?.prompt).toBe("No previous point. Pick a point [Close/Undo]");
  });
  it("lets a command move the base point (direct distance), then measures from it", () => {
    controller.setOrtho(true);
    let base: Vec2 | null = null;
    const { cmd, seen } = recorder({
      onPoint(p) {
        base = p;
        return "continue";
      },
      onInput(input, io) {
        seen.inputs.push(input);
        if (input.kind === "distance" && base) {
          const next: Vec2 = [base[0] + input.value, base[1]];
          io.setBasePoint(next);
          base = next;
        }
        return "continue";
      },
    });
    controller.run(cmd);
    map.emit("click", at([0.2, -0.1]));
    controller.submitText("5");
    expect(seen.io?.lastPoint).toEqual([5, 0]);
    map.emit("mousemove", at([8, 1]));
    vi.advanceTimersToNextFrame();
    expect(seen.moves[0]?.[1]).toBe(0);
    expect(lastStatus()?.length).toBeCloseTo(3, 6);
    controller.submitText("@0,3");
    expect(seen.inputs[seen.inputs.length - 1]).toEqual({ kind: "point", p: [5, 3] });
    seen.io?.setBasePoint(null);
    expect(seen.io?.lastPoint).toBeNull();
    map.emit("mousemove", at([8, 4]));
    vi.advanceTimersToNextFrame();
    expect(seen.moves[1]?.[1]).toBeCloseTo(4, 6);
    expect(lastStatus()?.length).toBeNull();
    controller.submitText("@");
    expect(lastStatus()?.prompt).toBe("No previous point. Pick a point [Close/Undo]");
  });

  it("passes raw, unsnapped picks in object mode without moving the base point", () => {
    controller.setOrtho(true);
    const infos: { p: Vec2; raw: Vec2; shift: boolean }[] = [];
    const { cmd, seen } = recorder({
      start(io) {
        seen.io = io;
        io.prompt("Select objects", [], { mode: "object" });
        return "continue";
      },
      onPoint(p, _io, info) {
        infos.push({ p, raw: info.raw, shift: info.shift });
        return "continue";
      },
    });
    controller.submitText("0,0");
    controller.run(cmd);
    controller.submitText("0,20");
    map.emit("mousemove", at([10.3, 0.2]));
    vi.advanceTimersToNextFrame();
    expect(seen.moves[0]?.[1]).toBeCloseTo(0.2, 6);
    expect(lastStatus()?.snap).toBeNull();
    const snap = map.sourceData.get("gce-draw-snap") as GeoJSON.FeatureCollection | undefined;
    expect(snap?.features ?? []).toEqual([]);
    map.emit("click", { ...at([10.3, 0.2]), originalEvent: { shiftKey: true } });
    expect(infos).toHaveLength(1);
    expect(infos[0]?.p[0]).toBeCloseTo(10.3, 6);
    expect(infos[0]?.p[1]).toBeCloseTo(0.2, 6);
    expect(infos[0]?.raw).toEqual(infos[0]?.p);
    expect(infos[0]?.shift).toBe(true);
    expect(seen.io?.lastPoint).toEqual([0, 20]);
  });

  it("passes the raw cursor and no shift with snapped picks in point mode", () => {
    const infos: { raw: Vec2; shift: boolean }[] = [];
    const { cmd, seen } = recorder({
      onPoint(p, _io, info) {
        seen.points.push(p);
        infos.push(info);
        return "continue";
      },
    });
    controller.run(cmd);
    map.emit("click", at([10.3, 0.2]));
    expect(seen.points).toEqual([[10, 0]]);
    expect(infos[0]?.raw[0]).toBeCloseTo(10.3, 6);
    expect(infos[0]?.shift).toBe(false);
  });

  it("cancels the command when a GeoLibre map tool becomes active", () => {
    let notify: ((tool: string | null) => void) | null = null;
    const unsubscribe = vi.fn();
    app = makeMockApp({
      getMap: () => currentMap,
      getActiveMapTool: () => null,
      onActiveMapToolChange: (fn) => {
        notify = fn;
        return unsubscribe;
      },
    });
    const own = createController(app, store, projector, () => extra);
    const seenStatus: ControllerStatus[] = [];
    own.onStatus((st) => {
      seenStatus.push(st);
    });
    const { cmd, seen } = recorder();
    own.run(cmd);
    (notify as ((tool: string | null) => void) | null)?.("feature-selection");
    expect(own.isRunning()).toBe(false);
    expect(seen.cancelled).toBe(1);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(seenStatus[seenStatus.length - 1]?.prompt).toBe(
      "Turn off GeoLibre's feature selection tool to draw.",
    );
    own.dispose();
  });

  it("cancels and restores the old map when getMap() returns a different map", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    currentMap = makeMockMap();
    controller.submitText("1,1");
    expect(controller.isRunning()).toBe(false);
    expect(seen.inputs).toEqual([]);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("leaves Space and F8 typed into fields, editable content and buttons alone", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    const field = document.createElement("input");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const inner = document.createElement("span");
    editable.append(inner);
    const button = document.createElement("button");
    document.body.append(field, editable, button);
    expect(press(" ", field).defaultPrevented).toBe(false);
    expect(press("F8", field).defaultPrevented).toBe(false);
    expect(press("Escape", inner).defaultPrevented).toBe(false);
    expect(press("Enter", inner).defaultPrevented).toBe(false);
    expect(press("Enter", button).defaultPrevented).toBe(false);
    expect(press(" ", button).defaultPrevented).toBe(false);
    expect(lastStatus()?.ortho).toBe(false);
    expect(seen.inputs).toEqual([]);
    expect(controller.isRunning()).toBe(true);
    field.remove();
    editable.remove();
    button.remove();
  });

  it("keeps running after a DrawOpError from start and cancels after any other error", () => {
    const failing = recorder({
      start() {
        throw new DrawOpError("Select a layer first.");
      },
    });
    controller.run(failing.cmd);
    expect(controller.isRunning()).toBe(true);
    expect(lastStatus()?.prompt).toBe("Select a layer first. TEST");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = recorder({
      start() {
        throw new Error("boom");
      },
    });
    controller.run(broken.cmd);
    expect(controller.isRunning()).toBe(false);
    expect(broken.seen.cancelled).toBe(1);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
  });

  it("ignores positions the projector cannot convert", () => {
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("click", { lngLat: { lng: Number.NaN, lat: 0 }, point: { x: 0, y: 0 } });
    expect(seen.points).toEqual([]);
    expect(controller.isRunning()).toBe(true);
  });

  it("stops snapping, with one warning, when the snap index cannot be built", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    extra = [{ id: "bad", segs: null as unknown as [] }];
    const { cmd, seen } = recorder();
    controller.run(cmd);
    map.emit("click", at([10.3, 0.2]));
    map.emit("click", at([10.3, 0.2]));
    expect(seen.points[0]?.[0]).toBeCloseTo(10.3, 6);
    expect(seen.points).toHaveLength(2);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does nothing once disposed", () => {
    controller.dispose();
    const { cmd, seen } = recorder();
    controller.run(cmd);
    controller.highlight(["e1"]);
    controller.setOrtho(true);
    controller.submitText("1,1");
    expect(controller.isRunning()).toBe(false);
    expect(seen.io).toBeNull();
    expect(handlersOn(map)).toEqual([true, true, true, true]);
    expect([...map.sourceData.keys()]).toEqual([]);
  });

  it("adds no overlay source for a part that never had content", () => {
    controller.highlight([]);
    controller.run(recorder().cmd);
    controller.cancel();
    expect([...map.sourceData.keys()]).toEqual([]);
  });

  it("refuses a digit-led keyword that the prompt does not offer", () => {
    const { cmd, seen } = recorder({
      start(io) {
        seen.io = io;
        io.prompt("Center point", ["3P", "2P"]);
        return "continue";
      },
    });
    controller.run(cmd);
    controller.submitText("5m");
    expect(seen.inputs).toEqual([]);
    expect(lastStatus()?.prompt).toBe("Invalid input. Center point [3P/2P]");
    controller.submitText("2p");
    expect(seen.inputs).toEqual([{ kind: "keyword", value: "2P" }]);
    controller.submitText("X");
    expect(seen.inputs[1]).toEqual({ kind: "keyword", value: "X" });
  });

  it("keeps a base point the command set while handling a click or a typed point", () => {
    const { cmd, seen } = recorder({
      onPoint(_p, io) {
        io.setBasePoint([100, 100]);
        return "continue";
      },
      onInput(input, io) {
        seen.inputs.push(input);
        io.setBasePoint([200, 200]);
        return "continue";
      },
    });
    controller.run(cmd);
    map.emit("click", at([3, 4]));
    expect(seen.io?.lastPoint).toEqual([100, 100]);
    controller.submitText("7,8");
    expect(seen.io?.lastPoint).toEqual([200, 200]);
  });

  it("gives the pick tolerance in metres at the cursor, 1 m before the cursor is known", () => {
    const { cmd, seen } = recorder({
      start(io) {
        seen.io = io;
        io.prompt("Select object", [], { mode: "object" });
        return "continue";
      },
    });
    controller.run(cmd);
    expect(seen.io?.pickTolerance).toBe(1);
    map.emit("mousemove", at([3, 4]));
    vi.advanceTimersToNextFrame();
    // 10 px at zoom 20 on the mock's equirectangular screen, 1 degree = 100 km.
    const expected = ((10 * 360) / (256 * 2 ** 20)) * 1e5;
    expect(seen.io?.pickTolerance).toBeCloseTo(expected, 6);
  });

  it("gives commands the drawing scale", () => {
    controller.dispose();
    controller = createController(
      app,
      store,
      projector,
      () => extra,
      () => 200,
    );
    const { cmd, seen } = recorder();
    controller.run(cmd);
    expect(seen.io?.drawingScale).toBe(200);
  });

  it("passes the raw typed text in text mode and ignores clicks there", () => {
    const { cmd, seen } = recorder({
      start(io) {
        seen.io = io;
        io.prompt("Text", [], { mode: "text" });
        return "continue";
      },
    });
    controller.run(cmd);
    map.emit("click", at([3, 4]));
    expect(seen.points).toEqual([]);
    controller.submitText(" 5m @1,2 ");
    expect(seen.inputs).toEqual([{ kind: "text", value: " 5m @1,2 " }]);
    press(" ");
    expect(seen.inputs).toHaveLength(1);
    press("Enter");
    expect(seen.inputs[1]).toEqual({ kind: "text", value: "" });
    expect(seen.io?.lastPoint).toBeNull();
  });

  it("reports the prompt mode in the status, and none while idle", () => {
    const { cmd } = recorder({
      start(io) {
        io.prompt("Text", [], { mode: "text" });
        return "continue";
      },
      onInput(_input, io) {
        io.prompt("Select objects", [], { mode: "object" });
        return "continue";
      },
    });
    expect(lastStatus()).toBeUndefined();
    controller.run(cmd);
    expect(lastStatus()?.mode).toBe("text");
    controller.submitText("A");
    expect(lastStatus()?.mode).toBe("object");
    controller.cancel();
    expect(lastStatus()?.mode).toBeNull();
    controller.run(recorder().cmd);
    expect(lastStatus()?.mode).toBe("point");
  });

  it("ends a command whose start says done and keeps its prompt", () => {
    const { cmd } = recorder({
      start(io) {
        io.prompt("The layer 0 is locked.");
        return "done";
      },
    });
    controller.run(cmd);
    expect(controller.isRunning()).toBe(false);
    expect(handlersOn(map)).toEqual([true, true, true, true]);
    expect(lastStatus()?.prompt).toBe("The layer 0 is locked.");
  });
});

describe("a project load or disposal during a command", () => {
  it("ends LINE without committing when the drawing is replaced (review repro)", () => {
    controller.run(createLineCommand());
    controller.submitText("0,0");
    controller.submitText("10,0");
    // Another project is opened while LINE runs.
    const loaded: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 32648 } };
    store.replace(loaded);
    expect(controller.isRunning()).toBe(false);
    expect(lastStatus()?.prompt).toBe("");
    controller.submitText("");
    expect(store.get()).toBe(loaded);
    expect(store.canUndo()).toBe(false);
  });

  it("ends COPY without committing its placed copies when the drawing is replaced", () => {
    const sel = createSelection(() => store.get());
    sel.set(["e1"]);
    controller.run(createCopyCommand(sel));
    controller.submitText("0,0");
    controller.submitText("0,5");
    const loaded: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
    store.replace(loaded);
    expect(controller.isRunning()).toBe(false);
    expect(store.get()).toBe(loaded);
  });

  it("clears the highlight when the drawing is replaced", () => {
    const selected = (): GeoJSON.FeatureCollection =>
      map.sourceData.get("gce-draw-selection") as GeoJSON.FeatureCollection;
    controller.highlight(["e1"]);
    expect(selected().features).toHaveLength(1);
    // The loaded project has an entity e1 too: it must not come up highlighted.
    store.replace(lineDrawing());
    expect(selected().features).toEqual([]);
  });

  it("commits nothing of LINE when disposed", () => {
    controller.run(createLineCommand());
    controller.submitText("0,0");
    controller.submitText("10,0");
    const before = store.get();
    controller.dispose();
    expect(store.get()).toBe(before);
  });

  it("keeps LINE's segments on Esc and when another command starts, as one LINE step", () => {
    controller.run(createLineCommand());
    controller.submitText("0,0");
    controller.submitText("10,0");
    controller.submitText("10,10");
    press("Escape");
    expect(controller.isRunning()).toBe(false);
    expect(store.get().entities).toHaveLength(3);
    expect(store.undoLabel()).toBe("LINE");
    controller.run(createPolylineCommand());
    controller.submitText("0,0");
    controller.submitText("0,10");
    controller.run(createLineCommand());
    expect(store.get().entities).toHaveLength(4);
    expect(store.undoLabel()).toBe("PLINE");
  });
});

describe("createDrawOverlay", () => {
  it("moves its layers back on top when a layer was added above them", () => {
    const overlay = createDrawOverlay(app, projector, () => 500);
    overlay.setSelection(store.get().entities, store.get());
    map.addLayer({ id: "host-layer", type: "line", source: "host" });
    overlay.setSnap({ kind: "endpoint", p: [0, 0], sourceId: "e1" });
    const ids = map.getStyle().layers.map((l) => l.id);
    expect(ids[0]).toBe("host-layer");
    expect(ids.slice(1).every((id) => id.startsWith("gce-draw-"))).toBe(true);
    overlay.dispose();
  });

  it("re-tessellates the highlight and resizes its text once zooming settles", () => {
    const overlay = createDrawOverlay(app, projector, () => 500);
    const base: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
    const added = addEntities(base, [
      { type: "circle", layer: "0", style: BY_LAYER, c: [0, 0], r: 5 },
      { type: "text", layer: "0", style: BY_LAYER, at: [0, 0], height: 2, rotation: 0, text: "A" },
    ]).drawing;
    overlay.setSelection(added.entities, added);
    const vertices = (): number => {
      const fc = map.sourceData.get("gce-draw-selection") as GeoJSON.FeatureCollection;
      const line = fc.features.find((f) => f.geometry.type === "LineString");
      return (line?.geometry as GeoJSON.LineString | undefined)?.coordinates.length ?? 0;
    };
    const size = (): unknown => map.getLayoutProperty("gce-draw-selection-text", "text-size");
    const before = { n: vertices(), size: JSON.stringify(size()) };
    map.setZoom(23);
    map.emit("zoomend");
    expect(vertices()).toBe(before.n);
    vi.advanceTimersByTime(100);
    expect(vertices()).toBeGreaterThan(before.n);
    expect(JSON.stringify(size())).not.toBe(before.size);
    overlay.dispose();
    expect(map.listenerCount()).toBe(0);
  });

  it("draws the selection again after a style change wiped the map", () => {
    const overlay = createDrawOverlay(app, projector, () => 500);
    overlay.setSelection(store.get().entities, store.get());
    const ids = map.getStyle().layers.map((l) => l.id);
    expect(ids.filter((id) => id.startsWith("gce-draw-selection"))).not.toEqual([]);
    map.wipeStyle();
    map.emit("style.load");
    expect(map.getStyle().layers.map((l) => l.id)).toEqual(ids);
    const data = map.sourceData.get("gce-draw-selection") as GeoJSON.FeatureCollection;
    expect(data.features).toHaveLength(1);
    overlay.dispose();
    expect(map.getStyle().layers).toEqual([]);
    expect(map.sourceData.size).toBe(0);
    expect(map.listenerCount()).toBe(0);
  });

  it("draws a different marker for each snap kind", () => {
    const overlay = createDrawOverlay(app, projector, () => 500);
    const shapes = new Set<string>();
    const kinds = [
      "endpoint",
      "midpoint",
      "center",
      "quadrant",
      "intersection",
      "perpendicular",
      "tangent",
      "nearest",
    ] as const;
    for (const kind of kinds) {
      overlay.setSnap({ kind, p: [0, 0], sourceId: "e1" });
      shapes.add(JSON.stringify(map.sourceData.get("gce-draw-snap")));
    }
    expect(shapes.size).toBe(kinds.length);
    overlay.setSnap(null);
    expect((map.sourceData.get("gce-draw-snap") as GeoJSON.FeatureCollection).features).toEqual([]);
    overlay.dispose();
  });
});

/** Fails a test from inside an expression. */
function fail(): never {
  throw new Error("missing fixture");
}

describe("Controller.note", () => {
  it("shows a note in front of the running command's prompt until the next input", () => {
    const { cmd } = recorder();
    controller.run(cmd);
    controller.note("GeoLibre layers are too large to snap to.");
    expect(lastStatus()?.prompt).toBe(
      "GeoLibre layers are too large to snap to. Pick a point [Close/Undo]",
    );
    controller.submitText("1,1");
    expect(lastStatus()?.prompt).toBe("Pick a point [Close/Undo]");
  });

  it("does nothing while no command runs", () => {
    const before = statuses.length;
    controller.note("Ignored.");
    expect(statuses.length).toBe(before);
  });
});
