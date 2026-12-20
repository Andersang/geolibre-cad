// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Projector } from "../../../src/core/crs/projector";
import { addEntities, emptyDrawing, upsertLayer } from "../../../src/core/draw/model";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { Drawing } from "../../../src/core/draw/types";
import { createController, type Controller } from "../../../src/host/draw/controller";
import { createSelection, type Selection } from "../../../src/host/draw/selection";
import { bindDeleteKey } from "../../../src/ui/draw/delete-key";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { makeMockApp, makeMockMap, type MockMap } from "../../helpers/mock-app";

const projector: Projector = {
  forward: ([lng, lat]) => [(lng - 103.85) * 1e5, (lat - 1.29) * 1e5],
  inverse: ([x, y]) => [103.85 + x / 1e5, 1.29 + y / 1e5],
};

/** A drawing with a CRS and three lines on "Layer 1". */
function threeLines(): Drawing {
  const base: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
  return addEntities(
    base,
    [0, 1, 2].map((y) => ({
      type: "line" as const,
      layer: "Layer 1",
      style: BY_LAYER,
      a: [0, y] as [number, number],
      b: [10, y] as [number, number],
    })),
  ).drawing;
}

let map: MockMap;
let store: DrawingStore;
let selection: Selection;
let controller: Controller;
let mapTool: boolean;
let panel: HTMLElement;
let mapBox: HTMLElement;
let outside: HTMLElement;
let unbind: () => void;

function press(target: Element, key = "Delete", opts: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
  target.dispatchEvent(event);
  return event;
}

function control(tag: "input" | "button" | "textarea", type?: string): HTMLElement {
  const node = document.createElement(tag);
  if (type && node instanceof HTMLInputElement) node.type = type;
  panel.append(node);
  return node;
}

function ids(): string[] {
  return store.get().entities.map((e) => e.id);
}

beforeEach(() => {
  map = makeMockMap();
  store = createDrawingStore(threeLines());
  selection = createSelection(() => store.get());
  controller = createController(makeMockApp({ getMap: () => map }), store, projector, () => []);
  mapTool = false;
  panel = document.createElement("div");
  mapBox = map.getCanvasContainer();
  outside = document.createElement("div");
  document.body.append(panel, mapBox, outside);
  unbind = bindDeleteKey(selection, controller, {
    panels: () => [panel],
    mapBox: () => mapBox,
    mapToolActive: () => mapTool,
  });
});

afterEach(() => {
  unbind();
  controller.dispose();
  document.body.replaceChildren();
});

describe("bindDeleteKey", () => {
  it("erases the selection from the map as one undo step ERASE and clears the selection", () => {
    selection.set(["e1", "e3"]);
    expect(press(mapBox).defaultPrevented).toBe(true);
    expect(ids()).toEqual(["e2"]);
    expect(selection.ids()).toEqual([]);
    expect(store.undoLabel()).toBe("ERASE");
    store.undo();
    expect(ids()).toEqual(["e1", "e2", "e3"]);
    expect(controller.isRunning()).toBe(false);
  });

  it("erases from the panel's buttons and checkboxes", () => {
    selection.set(["e1"]);
    press(control("button"));
    expect(ids()).toEqual(["e2", "e3"]);
    selection.set(["e2"]);
    press(control("input", "checkbox"));
    expect(ids()).toEqual(["e3"]);
  });

  it("does nothing with focus in a text field, a text area or the command line with text", () => {
    selection.set(["e1"]);
    for (const target of [control("input", "text"), control("textarea")]) {
      expect(press(target).defaultPrevented).toBe(false);
    }
    const commandLine = control("input", "text") as HTMLInputElement;
    commandLine.dataset.gceCommandLine = "";
    commandLine.value = "12";
    expect(press(commandLine).defaultPrevented).toBe(false);
    expect(ids()).toEqual(["e1", "e2", "e3"]);
    expect(selection.ids()).toEqual(["e1"]);
  });

  it("leaves the key alone without a selection, outside the panel and the map, or with modifiers", () => {
    expect(press(mapBox).defaultPrevented).toBe(false);
    selection.set(["e1"]);
    expect(press(outside).defaultPrevented).toBe(false);
    expect(press(mapBox, "Delete", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press(mapBox, "Backspace").defaultPrevented).toBe(false);
    expect(ids()).toEqual(["e1", "e2", "e3"]);
  });

  it("leaves map keys alone while a GeoLibre map tool is active", () => {
    selection.set(["e1"]);
    mapTool = true;
    expect(press(mapBox).defaultPrevented).toBe(false);
    expect(ids()).toEqual(["e1", "e2", "e3"]);
  });

  it("does nothing while a command runs", () => {
    selection.set(["e1"]);
    controller.run({
      name: "TEST",
      start: (io) => {
        io.prompt("Pick");
        return "continue";
      },
      onPoint: () => "continue",
      onInput: () => "continue",
    });
    expect(press(mapBox).defaultPrevented).toBe(false);
    expect(ids()).toEqual(["e1", "e2", "e3"]);
    expect(selection.ids()).toEqual(["e1"]);
  });

  it("keeps a selection on a locked layer and says why", () => {
    store.apply(
      upsertLayer(store.get(), {
        ...(store.get().layers.find((l) => l.name === "Layer 1") ?? fail()),
        locked: true,
      }),
      "Lock",
    );
    const prompts: string[] = [];
    controller.onStatus((s) => prompts.push(s.prompt));
    selection.set(["e1"]);
    press(mapBox);
    expect(ids()).toEqual(["e1", "e2", "e3"]);
    expect(prompts.at(-1)).toBe("The layer Layer 1 is locked.");
  });

  it("stops once unbound", () => {
    selection.set(["e1"]);
    unbind();
    expect(press(mapBox).defaultPrevented).toBe(false);
    expect(ids()).toEqual(["e1", "e2", "e3"]);
  });
});

function fail(): never {
  throw new Error("missing layer");
}
