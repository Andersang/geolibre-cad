// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addEntities, emptyDrawing } from "../../../src/core/draw/model";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import { bindUndoKeys } from "../../../src/ui/draw/undo-keys";
import { BY_LAYER } from "../../helpers/draw-fixtures";

let store: DrawingStore;
let running: boolean;
let mapTool: string | null;
let panel: HTMLElement;
let mapBox: HTMLElement;
let outside: HTMLElement;
let unbind: () => void;

function press(
  target: HTMLElement,
  key = "z",
  opts: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = { ctrlKey: true },
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
  target.dispatchEvent(event);
  return event;
}

function count(): number {
  return store.get().entities.length;
}

/** Adds a control to the panel. */
function control(tag: "input" | "select" | "button", type?: string): HTMLElement {
  const node = document.createElement(tag);
  if (type && node instanceof HTMLInputElement) node.type = type;
  panel.append(node);
  return node;
}

function bind(): void {
  unbind = bindUndoKeys(
    store,
    { isRunning: () => running },
    {
      panels: () => [panel],
      mapBox: () => mapBox,
      mapToolActive: () => mapTool !== null,
    },
  );
}

beforeEach(() => {
  store = createDrawingStore(emptyDrawing());
  store.apply(
    addEntities(store.get(), [{ layer: "0", style: BY_LAYER, type: "circle", c: [0, 0], r: 1 }])
      .drawing,
    "Circle",
  );
  running = false;
  mapTool = null;
  panel = document.createElement("div");
  mapBox = document.createElement("div");
  outside = document.createElement("div");
  document.body.append(panel, mapBox, outside);
  bind();
});

afterEach(() => {
  unbind();
  document.body.replaceChildren();
});

describe("bindUndoKeys", () => {
  it("undoes and redoes from the panel's buttons, selects and checkboxes, and the map", () => {
    expect(press(control("button")).defaultPrevented).toBe(true);
    expect(count()).toBe(0);
    expect(press(control("select"), "y").defaultPrevented).toBe(true);
    expect(count()).toBe(1);
    press(control("input", "checkbox"));
    expect(count()).toBe(0);
    press(panel, "Z", { ctrlKey: true, shiftKey: true });
    expect(count()).toBe(1);
    press(mapBox, "z", { metaKey: true });
    expect(count()).toBe(0);
  });

  it("leaves the key to GeoLibre when the drawing has nothing to undo or redo", () => {
    expect(press(panel, "y").defaultPrevented).toBe(false);
    store = createDrawingStore(emptyDrawing());
    unbind();
    bind();
    expect(press(panel).defaultPrevented).toBe(false);
    expect(press(mapBox).defaultPrevented).toBe(false);
  });

  it("swallows the key while a command runs, undoing nothing", () => {
    running = true;
    expect(press(mapBox).defaultPrevented).toBe(true);
    expect(press(panel).defaultPrevented).toBe(true);
    expect(count()).toBe(1);
  });

  it("leaves map keys alone while a GeoLibre map tool is active", () => {
    mapTool = "geo-editor";
    expect(press(mapBox).defaultPrevented).toBe(false);
    expect(count()).toBe(1);
    press(panel);
    expect(count()).toBe(0);
  });

  it("leaves text entry to the browser, and the command line only while it holds text", () => {
    for (const type of ["text", "number", "color"]) {
      expect(press(control("input", type)).defaultPrevented).toBe(false);
    }
    expect(count()).toBe(1);
    const commandLine = control("input", "text") as HTMLInputElement;
    commandLine.dataset.gceCommandLine = "";
    commandLine.value = "@3,4";
    expect(press(commandLine).defaultPrevented).toBe(false);
    expect(count()).toBe(1);
    commandLine.value = "";
    expect(press(commandLine).defaultPrevented).toBe(true);
    expect(count()).toBe(0);
  });

  it("leaves keys outside the panel and the map alone, and stops once unbound", () => {
    expect(press(outside).defaultPrevented).toBe(false);
    expect(count()).toBe(1);
    unbind();
    press(panel);
    expect(count()).toBe(1);
  });
});
