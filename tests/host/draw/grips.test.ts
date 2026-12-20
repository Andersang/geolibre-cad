// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Projector } from "../../../src/core/crs/projector";
import { DrawOpError } from "../../../src/core/draw/errors";
import { addEntities, emptyDrawing, upsertLayer } from "../../../src/core/draw/model";
import { entityGripPoints, moveEntityVertices } from "../../../src/core/draw/ops/basic";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { DrawEntity, Drawing } from "../../../src/core/draw/types";
import type { Vec2 } from "../../../src/core/types";
import type { HostApp } from "../../../src/host/app-types";
import { createController, type Command, type Controller } from "../../../src/host/draw/controller";
import { bindGrips, collectGrips, type GripsBinding } from "../../../src/host/draw/grips";
import { bindPickFirst } from "../../../src/host/draw/pick-first";
import { createSelection, type Selection } from "../../../src/host/draw/selection";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { makeMockApp, makeMockMap, type MockMap } from "../../helpers/mock-app";

const projector: Projector = {
  forward: ([lng, lat]) => [(lng - 103.85) * 1e5, (lat - 1.29) * 1e5],
  inverse: ([x, y]) => [103.85 + x / 1e5, 1.29 + y / 1e5],
};

function makeDrawing(): Drawing {
  let d: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
  d = upsertLayer(d, {
    name: "Locked",
    color: { aci: 7, trueColor: null },
    linetype: "Continuous",
    lineweight: -3,
    on: true,
    locked: true,
  });
  d = addEntities(d, [
    { type: "line", layer: "Layer 1", style: BY_LAYER, a: [0, 0], b: [10, 0] },
    { type: "line", layer: "Layer 1", style: BY_LAYER, a: [10, 0], b: [10, 10] },
    {
      type: "polyline",
      layer: "Layer 1",
      style: BY_LAYER,
      closed: true,
      vertices: [
        { p: [20, 0], bulge: 0 },
        { p: [30, 0], bulge: 0.5 },
        { p: [30, 10], bulge: 0 },
      ],
    },
    { type: "circle", layer: "Layer 1", style: BY_LAYER, c: [50, 0], r: 5 },
    { type: "line", layer: "Locked", style: BY_LAYER, a: [0, 20], b: [10, 20] },
  ]).drawing;
  return d;
}

function requireEntity(d: Drawing, index: number): DrawEntity {
  const e = d.entities[index];
  if (!e) throw new Error(`missing entity at ${String(index)}`);
  return e;
}

describe("entityGripPoints & moveEntityVertices", () => {
  it("exposes endpoints for lines, vertices for polylines, and nothing for circles", () => {
    const d = makeDrawing();
    const line1 = requireEntity(d, 0);
    const poly = requireEntity(d, 2);
    const circle = requireEntity(d, 3);
    expect(entityGripPoints(line1)).toEqual([
      [0, 0],
      [10, 0],
    ]);
    expect(entityGripPoints(poly)).toEqual([
      [20, 0],
      [30, 0],
      [30, 10],
    ]);
    expect(entityGripPoints(circle)).toEqual([]);
  });

  it("moves a line endpoint while keeping id, layer and style", () => {
    const d = makeDrawing();
    const line1 = requireEntity(d, 0) as Extract<DrawEntity, { type: "line" }>;
    const next = moveEntityVertices(d, [{ id: line1.id, index: 1 }], [12, 4]);
    const moved = requireEntity(next, 0) as Extract<DrawEntity, { type: "line" }>;
    expect(moved.id).toBe(line1.id);
    expect(moved.layer).toBe(line1.layer);
    expect(moved.a).toEqual([0, 0]);
    expect(moved.b).toEqual([12, 4]);
  });

  it("moves coincident vertices across two lines together", () => {
    const d = makeDrawing();
    const line1 = requireEntity(d, 0);
    const line2 = requireEntity(d, 1);
    const next = moveEntityVertices(
      d,
      [
        { id: line1.id, index: 1 },
        { id: line2.id, index: 0 },
      ],
      [15, 5],
    );
    expect((requireEntity(next, 0) as Extract<DrawEntity, { type: "line" }>).b).toEqual([15, 5]);
    expect((requireEntity(next, 1) as Extract<DrawEntity, { type: "line" }>).a).toEqual([15, 5]);
  });

  it("moves a polyline vertex while preserving bulge and closed state", () => {
    const d = makeDrawing();
    const poly = requireEntity(d, 2) as Extract<DrawEntity, { type: "polyline" }>;
    const next = moveEntityVertices(d, [{ id: poly.id, index: 1 }], [32, -2]);
    const moved = requireEntity(next, 2) as Extract<DrawEntity, { type: "polyline" }>;
    expect(moved.closed).toBe(true);
    expect(moved.vertices).toEqual([
      { p: [20, 0], bulge: 0 },
      { p: [32, -2], bulge: 0.5 },
      { p: [30, 10], bulge: 0 },
    ]);
  });

  it("refuses locked layers and zero-length collapses", () => {
    const d = makeDrawing();
    const line1 = requireEntity(d, 0);
    const poly = requireEntity(d, 2);
    const locked = requireEntity(d, 4);
    expect(() => moveEntityVertices(d, [{ id: locked.id, index: 0 }], [5, 25])).toThrow(
      DrawOpError,
    );
    expect(() => moveEntityVertices(d, [{ id: line1.id, index: 0 }], [10, 0])).toThrow(DrawOpError);
    expect(() => moveEntityVertices(d, [{ id: poly.id, index: 0 }], [30, 0])).toThrow(DrawOpError);
  });

  it("collectGrips deduplicates shared corners and skips locked layers and circles", () => {
    const d = makeDrawing();
    const collected = collectGrips(
      d,
      d.entities.map((e) => e.id),
    );
    expect(collected.points).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [20, 0],
      [30, 0],
      [30, 10],
    ]);
    expect(collected.refs.filter((r) => r.p[0] === 10 && r.p[1] === 0)).toHaveLength(2);
  });
});

describe("bindGrips", () => {
  let map: MockMap;
  let app: HostApp;
  let store: DrawingStore;
  let selection: Selection;
  let controller: Controller;
  let grips: GripsBinding;
  let unbindPick: () => void;
  let mapTool = false;

  const clientOf = (p: Vec2): { clientX: number; clientY: number } => {
    const [lng, lat] = projector.inverse(p);
    const pt = map.project({ lng, lat });
    return { clientX: pt.x, clientY: pt.y };
  };

  const fireMapEvent = (type: "click" | "mousemove", p: Vec2): void => {
    const [lng, lat] = projector.inverse(p);
    map.emit(type, {
      lngLat: { lng, lat },
      point: map.project({ lng, lat }),
      originalEvent: new MouseEvent(type, { cancelable: true, bubbles: true }),
      preventDefault: vi.fn(),
    });
  };

  const gripsData = (): GeoJSON.FeatureCollection | undefined =>
    map.sourceData.get("gce-draw-grips") as GeoJSON.FeatureCollection | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    map = makeMockMap();
    map.setZoom(20);
    document.body.append(map.getCanvasContainer());
    app = makeMockApp({ getMap: () => map });
    store = createDrawingStore(makeDrawing());
    selection = createSelection(() => store.get());
    controller = createController(app, store, projector, () => []);
    mapTool = false;
    grips = bindGrips(app, {
      store,
      selection,
      controller,
      projector,
      mapToolActive: () => mapTool,
    });
    unbindPick = bindPickFirst(app, {
      store,
      selection,
      projector,
      isRunning: () => controller.isRunning() || grips.ownsClick(),
      mapToolActive: () => mapTool,
    });
  });

  afterEach(() => {
    unbindPick();
    grips.dispose();
    controller.dispose();
    map.getCanvasContainer().remove();
    vi.useRealTimers();
  });

  it("shows grips on selected lines and polylines and updates hover cursor", () => {
    const line1 = requireEntity(store.get(), 0);
    const locked = requireEntity(store.get(), 4);
    selection.set([line1.id, locked.id]);
    expect(gripsData()?.features).toHaveLength(2);
    expect(map.getLayer("gce-draw-grips-circle")).toBeDefined();

    const box = map.getCanvasContainer();
    const at = clientOf([10, 0]);
    box.dispatchEvent(new MouseEvent("mousemove", { ...at, bubbles: true }));
    expect(map.getCanvas().style.cursor).toBe("move");

    const away = clientOf([50, 50]);
    box.dispatchEvent(new MouseEvent("mousemove", { ...away, bubbles: true }));
    expect(map.getCanvas().style.cursor).toBe("");
  });

  it("drags a shared corner grip across two lines as one undo step and keeps selection", () => {
    const line1 = requireEntity(store.get(), 0);
    const line2 = requireEntity(store.get(), 1);
    selection.set([line1.id, line2.id]);

    const box = map.getCanvasContainer();
    const start = clientOf([10, 0]);
    const end = clientOf([14, 3]);

    box.dispatchEvent(
      new MouseEvent("mousedown", { ...start, button: 0, bubbles: true, cancelable: true }),
    );
    expect(controller.isRunning()).toBe(true);
    window.dispatchEvent(new MouseEvent("mousemove", { ...end, buttons: 1, bubbles: true }));
    fireMapEvent("mousemove", [14, 3]);
    vi.runOnlyPendingTimers();
    window.dispatchEvent(new MouseEvent("mouseup", { ...end, button: 0, bubbles: true }));
    vi.runOnlyPendingTimers();

    expect(controller.isRunning()).toBe(false);
    const moved1 = requireEntity(store.get(), 0) as Extract<DrawEntity, { type: "line" }>;
    const moved2 = requireEntity(store.get(), 1) as Extract<DrawEntity, { type: "line" }>;
    expect(moved1.b[0]).toBeCloseTo(14, 6);
    expect(moved1.b[1]).toBeCloseTo(3, 6);
    expect(moved2.a[0]).toBeCloseTo(14, 6);
    expect(moved2.a[1]).toBeCloseTo(3, 6);
    expect(selection.ids()).toEqual([line1.id, line2.id]);

    store.undo();
    expect((requireEntity(store.get(), 0) as Extract<DrawEntity, { type: "line" }>).b).toEqual([
      10, 0,
    ]);
    expect((requireEntity(store.get(), 1) as Extract<DrawEntity, { type: "line" }>).a).toEqual([
      10, 0,
    ]);
  });

  it("supports click-move-click and ignores the initial click from pressing the grip", () => {
    const poly = requireEntity(store.get(), 2);
    selection.set([poly.id]);

    const box = map.getCanvasContainer();
    const start = clientOf([30, 0]);

    box.dispatchEvent(
      new MouseEvent("mousedown", { ...start, button: 0, bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(new MouseEvent("mouseup", { ...start, button: 0, bubbles: true }));
    fireMapEvent("click", [30, 0]);
    vi.runOnlyPendingTimers();

    expect(controller.isRunning()).toBe(true);
    expect(
      (requireEntity(store.get(), 2) as Extract<DrawEntity, { type: "polyline" }>).vertices[1]?.p,
    ).toEqual([30, 0]);

    fireMapEvent("click", [35, -4]);
    expect(controller.isRunning()).toBe(false);
    const moved = requireEntity(store.get(), 2) as Extract<DrawEntity, { type: "polyline" }>;
    expect(moved.vertices[1]?.p[0]).toBeCloseTo(35, 6);
    expect(moved.vertices[1]?.p[1]).toBeCloseTo(-4, 6);
    expect(moved.vertices[1]?.bulge).toBe(0.5);
  });

  it("supports typed relative coordinates and Esc cancel", () => {
    const line1 = requireEntity(store.get(), 0);
    selection.set([line1.id]);

    const box = map.getCanvasContainer();
    const start = clientOf([0, 0]);

    box.dispatchEvent(
      new MouseEvent("mousedown", { ...start, button: 0, bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(new MouseEvent("mouseup", { ...start, button: 0, bubbles: true }));
    vi.runOnlyPendingTimers();

    controller.submitText("@-2,5");
    expect((requireEntity(store.get(), 0) as Extract<DrawEntity, { type: "line" }>).a).toEqual([
      -2, 5,
    ]);

    const nextStart = clientOf([-2, 5]);
    box.dispatchEvent(
      new MouseEvent("mousedown", { ...nextStart, button: 0, bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(new MouseEvent("mouseup", { ...nextStart, button: 0, bubbles: true }));
    vi.runOnlyPendingTimers();

    controller.cancel();
    expect((requireEntity(store.get(), 0) as Extract<DrawEntity, { type: "line" }>).a).toEqual([
      -2, 5,
    ]);
  });

  it("hides grips while another drawing command runs and restores them when done", () => {
    const line1 = requireEntity(store.get(), 0);
    selection.set([line1.id]);
    expect(gripsData()?.features).toHaveLength(2);

    const idleCmd: Command = {
      name: "DUMMY",
      start(io) {
        io.prompt("Pick");
        return "continue";
      },
      onPoint: () => "done",
      onInput: () => "done",
    };
    controller.run(idleCmd);
    expect(gripsData()?.features).toEqual([]);

    controller.cancel();
    expect(gripsData()?.features).toHaveLength(2);
  });
});
