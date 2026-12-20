import { describe, expect, it, vi } from "vitest";
import { DrawOpError } from "../../../src/core/draw/errors";
import { addEntities, emptyDrawing } from "../../../src/core/draw/model";
import { createDrawingStore } from "../../../src/core/draw/store";
import type { Drawing, SurveyReference } from "../../../src/core/draw/types";

const state = (n: number): Drawing => ({ ...emptyDrawing(), nextId: n });

describe("createDrawingStore", () => {
  it("undoes and redoes applied states", () => {
    const store = createDrawingStore(state(1));
    store.apply(state(2), "two");
    store.apply(state(3), "three");
    store.apply(state(4), "four");
    expect(store.undoLabel()).toBe("four");
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.get().nextId).toBe(2);
    expect(store.redo()).toBe(true);
    expect(store.get().nextId).toBe(3);
    expect(store.canRedo()).toBe(true);
  });

  it("clears redo when applying after an undo", () => {
    const store = createDrawingStore(state(1));
    store.apply(state(2), "two");
    store.undo();
    store.apply(state(9), "nine");
    expect(store.canRedo()).toBe(false);
    expect(store.redo()).toBe(false);
  });

  it("limits history", () => {
    const store = createDrawingStore(state(1), 2);
    store.apply(state(2), "a");
    store.apply(state(3), "b");
    store.apply(state(4), "c");
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(false);
    expect(store.get().nextId).toBe(2);
  });

  it("notifies subscribers once per change and stops after unsubscribe", () => {
    const store = createDrawingStore(state(1));
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.apply(state(2), "a");
    store.undo();
    store.redo();
    store.replace(state(7));
    expect(listener).toHaveBeenCalledTimes(4);
    off();
    store.apply(state(8), "b");
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it("tells subscribers what kind of change happened", () => {
    const store = createDrawingStore(state(1));
    const kinds: string[] = [];
    store.subscribe((_d, change) => {
      kinds.push(change);
    });
    store.apply(state(2), "a");
    store.undo();
    store.redo();
    store.setUntracked((d) => d);
    store.replace(state(7));
    expect(kinds).toEqual(["apply", "undo", "redo", "untracked", "replace"]);
  });

  it("does not notify when undo or redo is a no-op", () => {
    const store = createDrawingStore(state(1));
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("resets history on replace", () => {
    const store = createDrawingStore(state(1));
    store.apply(state(2), "a");
    store.replace(state(5));
    expect(store.canUndo()).toBe(false);
    expect(store.canRedo()).toBe(false);
    expect(store.undoLabel()).toBeNull();
    expect(store.get().nextId).toBe(5);
  });

  it("applies an untracked update to the drawing and every snapshot, recording nothing", () => {
    const store = createDrawingStore(state(1));
    store.apply(state(2), "two");
    store.apply(state(3), "three");
    store.undo();
    const listener = vi.fn();
    store.subscribe(listener);
    const mark = (d: Drawing): Drawing => ({ ...d, currentLayer: "x" });
    store.setUntracked(mark);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).toMatchObject({ nextId: 2, currentLayer: "x" });
    expect(store.undoLabel()).toBe("two");
    expect(store.canRedo()).toBe(true);
    store.undo();
    expect(store.get()).toMatchObject({ nextId: 1, currentLayer: "x" });
    store.redo();
    store.redo();
    expect(store.get()).toMatchObject({ nextId: 3, currentLayer: "x" });
    expect(store.canRedo()).toBe(false);
  });

  it("refuses a change that puts coordinates that are not finite into the drawing", () => {
    const style = { color: null, linetype: null, lineweight: null };
    const start = addEntities(emptyDrawing(), [
      { type: "line", layer: "0", style, a: [0, 0], b: [10, 0] },
    ]).drawing;
    const store = createDrawingStore(start);
    const listener = vi.fn();
    store.subscribe(listener);
    const huge = addEntities(start, [
      { type: "line", layer: "0", style, a: [0, 0], b: [Infinity, 0] },
    ]).drawing;
    expect(() => {
      store.apply(huge, "LINE");
    }).toThrow(new DrawOpError("The result has coordinates that are too large."));
    const nan = addEntities(start, [{ type: "circle", layer: "0", style, c: [NaN, 0], r: 1 }]);
    expect(() => {
      store.apply(nan.drawing, "CIRCLE");
    }).toThrow(DrawOpError);
    expect(store.get()).toBe(start);
    expect(store.canUndo()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("refuses a survey reference with coordinates that are not finite", () => {
    const style = { color: null, linetype: null, lineweight: null };
    const store = createDrawingStore(emptyDrawing());
    const reference: SurveyReference = {
      fileName: "s.dxf",
      crs: { kind: "epsg", code: 3414 },
      units: "m",
      placement: { kind: "as-is" },
      layers: [{ name: "0", color: { aci: 7, trueColor: null }, on: true }],
      entities: [{ id: "e1", type: "line", layer: "0", style, a: [0, 0], b: [1, NaN] }],
      approximate: false,
      skipped: {},
    };
    expect(() => {
      store.apply({ ...emptyDrawing(), reference }, "Import survey");
    }).toThrow(DrawOpError);
    expect(store.canUndo()).toBe(false);
  });

  it("checks only what changed, so finite edits of a drawing still apply", () => {
    const style = { color: null, linetype: null, lineweight: null };
    const d = addEntities(emptyDrawing(), [
      { type: "line", layer: "0", style, a: [0, 0], b: [1e300, 0] },
    ]).drawing;
    const store = createDrawingStore(d);
    store.apply({ ...d, currentLayer: "0" }, "Same");
    expect(store.canUndo()).toBe(true);
  });
});
