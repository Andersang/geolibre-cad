// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Projector } from "../../../src/core/crs/projector";
import { addEntities, emptyDrawing, upsertLayer } from "../../../src/core/draw/model";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { Drawing, NewEntity } from "../../../src/core/draw/types";
import type { Vec2 } from "../../../src/core/types";
import type { HostApp } from "../../../src/host/app-types";
import { createController, type Command } from "../../../src/host/draw/controller";
import { bindPickFirst } from "../../../src/host/draw/pick-first";
import { createSelection, type Selection } from "../../../src/host/draw/selection";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { makeMockApp, makeMockMap, type MockMap } from "../../helpers/mock-app";

/** Drawing metres around the mock map's centre: 1 degree is 100 km in both axes. */
const projector: Projector = {
  forward: ([lng, lat]) => [(lng - 103.85) * 1e5, (lat - 1.29) * 1e5],
  inverse: ([x, y]) => [103.85 + x / 1e5, 1.29 + y / 1e5],
};

/** Metres per screen pixel of the mock map at zoom 20. */
const M_PER_PX = 1e5 / ((256 * 2 ** 20) / 360);

/**
 * A drawing with a CRS: a line [0,0]–[10,0] on "Layer 1", a line [0,20]–[10,20] on the off
 * layer "Off", a line [0,40]–[10,40] on the locked layer "Locked", and a survey line
 * [0,60]–[10,60].
 */
function sampleDrawing(): Drawing {
  let d: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
  for (const [name, on, locked] of [
    ["Off", false, false],
    ["Locked", true, true],
  ] as const) {
    d = upsertLayer(d, {
      name,
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on,
      locked,
    });
  }
  const line = (layer: string, y: number): NewEntity => ({
    type: "line",
    layer,
    style: BY_LAYER,
    a: [0, y],
    b: [10, y],
  });
  d = addEntities(d, [line("Layer 1", 0), line("Off", 20), line("Locked", 40)]).drawing;
  const survey = addEntities(emptyDrawing(), [line("0", 60)]).drawing.entities;
  return {
    ...d,
    reference: {
      fileName: "survey.dxf",
      crs: { kind: "custom", proj4: "+proj=utm +zone=48 +datum=WGS84", wkt: null },
      units: "m",
      placement: { kind: "as-is" },
      layers: [{ name: "0", color: { aci: 7, trueColor: null }, on: true }],
      entities: survey,
      approximate: false,
      skipped: {},
    },
  };
}

/** A map click at a drawing point, with the Shift state; records preventDefault calls. */
interface Click {
  lngLat: { lng: number; lat: number };
  point: { x: number; y: number };
  originalEvent: MouseEvent;
  preventDefault: () => void;
}

let map: MockMap;
let app: HostApp;
let store: DrawingStore;
let selection: Selection;
let running: boolean;
let mapTool: boolean;
let unbind: () => void;

/**
 * Clicks the map at a drawing point.
 * @param p - The point in drawing metres.
 * @param shiftKey - Whether Shift is held.
 * @returns The event passed to the map's listeners.
 */
function click(p: Vec2, shiftKey = false): Click {
  const [lng, lat] = projector.inverse(p);
  const event: Click = {
    lngLat: { lng, lat },
    point: map.project({ lng, lat }),
    originalEvent: new MouseEvent("click", { shiftKey, cancelable: true, bubbles: true }),
    preventDefault: vi.fn(),
  };
  map.emit("click", event);
  return event;
}

/** The id of the entity on a layer. */
function idOn(layer: string): string {
  const e = store.get().entities.find((x) => x.layer === layer);
  if (!e) throw new Error(`no entity on ${layer}`);
  return e.id;
}

beforeEach(() => {
  map = makeMockMap();
  map.setZoom(20);
  // Attached, so presses on the map reach the window's listeners.
  document.body.append(map.getCanvasContainer());
  app = makeMockApp({ getMap: () => map });
  store = createDrawingStore(sampleDrawing());
  selection = createSelection(() => store.get());
  running = false;
  mapTool = false;
  unbind = bindPickFirst(app, {
    store,
    selection,
    projector,
    isRunning: () => running,
    mapToolActive: () => mapTool,
  });
});

afterEach(() => {
  unbind();
  document.body.replaceChildren();
});

describe("bindPickFirst", () => {
  it("selects the object within the pick aperture of a click, 3 px from a line", () => {
    const event = click([5, 3 * M_PER_PX]);
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.originalEvent.defaultPrevented).toBe(false);
  });

  it("leaves a click 12 px from every object alone, clearing the selection", () => {
    selection.set([idOn("Layer 1")]);
    const event = click([5, 12 * M_PER_PX]);
    expect(selection.ids()).toEqual([]);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.originalEvent.defaultPrevented).toBe(false);
  });

  it("adds and removes with Shift, and keeps the selection on a Shift click that hits nothing", () => {
    store.apply(
      addEntities(store.get(), [
        { type: "circle", layer: "Layer 1", style: BY_LAYER, c: [30, 0], r: 2 },
      ]).drawing,
      "CIRCLE",
    );
    const circle = store.get().entities.find((e) => e.type === "circle")?.id;
    click([5, 0]);
    click([32, 0], true);
    expect(selection.ids()).toEqual([idOn("Layer 1"), circle]);
    click([5, 0], true);
    expect(selection.ids()).toEqual([circle]);
    click([50, 50], true);
    expect(selection.ids()).toEqual([circle]);
    click([5, 0]);
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
  });

  it("takes a Shift+click that box zoom cancelled, but not a cancel by Esc", () => {
    const cancel = (originalEvent: Event): void => {
      map.getCanvasContainer().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      map.emit("boxzoomcancel", { originalEvent });
    };
    const up = (p: Vec2): MouseEvent => {
      const [lng, lat] = projector.inverse(p);
      const at = map.project({ lng, lat });
      return new MouseEvent("mouseup", { shiftKey: true, clientX: at.x, clientY: at.y });
    };
    click([5, 0]);
    cancel(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
    cancel(up([5, 0]));
    expect(selection.ids()).toEqual([]);
    cancel(up([5, 0]));
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
    running = true;
    cancel(up([5, 0]));
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
  });

  it("highlights through the selection's listeners", () => {
    const seen: (readonly string[])[] = [];
    selection.subscribe((ids) => seen.push(ids));
    click([5, 0]);
    expect(seen).toEqual([[idOn("Layer 1")]]);
  });

  it("does nothing while a GeoLibre map tool is active", () => {
    selection.set([idOn("Layer 1")]);
    mapTool = true;
    click([50, 50]);
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
    selection.clear();
    click([5, 0]);
    expect(selection.ids()).toEqual([]);
  });

  it("does nothing while a command runs", () => {
    running = true;
    click([5, 0]);
    expect(selection.ids()).toEqual([]);
  });

  it("leaves the click of a press made while a command ran to the command", () => {
    running = true;
    map.getCanvasContainer().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    running = false;
    click([5, 0]);
    expect(selection.ids()).toEqual([]);
    click([5, 0]);
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
  });

  it("does not pick objects on off or locked layers, nor the survey reference", () => {
    for (const y of [20, 40, 60]) {
      click([5, y]);
      expect(selection.ids()).toEqual([]);
    }
  });

  it("stops listening when unbound", () => {
    const before = map.listenerCount();
    unbind();
    expect(map.listenerCount()).toBeLessThan(before);
    click([5, 0]);
    expect(selection.ids()).toEqual([]);
  });

  it("follows a map GeoLibre replaced, attaching on the next press", () => {
    const next = makeMockMap();
    next.setZoom(20);
    map.emit("remove");
    const old = map;
    map = next;
    app.getMap = () => next;
    document.body.append(next.getCanvasContainer());
    next.getCanvasContainer().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    click([5, 0]);
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
    expect(old.listenerCount()).toBe(0);
  });
});

describe("bindPickFirst with the controller", () => {
  it("gives a running command the click, and picks again once it ends", () => {
    const controller = createController(app, store, projector, () => []);
    const points: Vec2[] = [];
    const cmd: Command = {
      name: "TEST",
      start: (io) => {
        io.prompt("Pick");
        return "continue";
      },
      onPoint: (p) => {
        points.push(p);
        return "done";
      },
      onInput: () => "continue",
    };
    unbind();
    unbind = bindPickFirst(app, {
      store,
      selection,
      projector,
      isRunning: () => controller.isRunning(),
      mapToolActive: () => false,
    });
    controller.run(cmd);
    map.getCanvasContainer().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    click([5, 0]);
    expect(points).toHaveLength(1);
    expect(controller.isRunning()).toBe(false);
    expect(selection.ids()).toEqual([]);
    map.getCanvasContainer().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    click([5, 0]);
    expect(selection.ids()).toEqual([idOn("Layer 1")]);
    controller.dispose();
  });
});
