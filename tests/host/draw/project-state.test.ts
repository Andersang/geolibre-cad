import { afterEach, describe, expect, it, vi } from "vitest";
import { scaleAbout } from "../../../src/core/draw/geom/transform";
import { addEntities, emptyDrawing } from "../../../src/core/draw/model";
import { moveEntities } from "../../../src/core/draw/ops/basic";
import { serializeDrawing } from "../../../src/core/draw/serialize";
import { createDrawingStore } from "../../../src/core/draw/store";
import type { Drawing } from "../../../src/core/draw/types";
import {
  applyCadProjectState,
  droppedNotice,
  projectStateKey,
  getCadProjectState,
} from "../../../src/host/draw/project-state";
import { BY_LAYER, everyEntityDrawing } from "../../helpers/draw-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A drawing of two lines, e1 and e2. */
function twoLines(): Drawing {
  return addEntities({ ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } }, [
    { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [10, 0] },
    { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [0, 12.345] },
  ]).drawing;
}

/** The state of a drawing as read back from a project file. */
function saved(d: Drawing): unknown {
  return JSON.parse(JSON.stringify(getCadProjectState(createDrawingStore(d)))) as unknown;
}

describe("CAD project state", () => {
  it("round-trips the drawing through JSON", () => {
    const store1 = createDrawingStore(everyEntityDrawing());
    const store2 = createDrawingStore(emptyDrawing());
    expect(applyCadProjectState(store2, saved(everyEntityDrawing()))).toEqual({
      kind: "applied",
      dropped: 0,
    });
    expect(store2.get()).toEqual(store1.get());
    expect(store2.canUndo()).toBe(false);
  });

  it("clears the drawing for a project without one", () => {
    const store = createDrawingStore(everyEntityDrawing());
    expect(applyCadProjectState(store, undefined)).toEqual({ kind: "applied", dropped: 0 });
    expect(store.get()).toEqual(emptyDrawing());
  });

  it("reports garbage as unreadable, clears the drawing and warns", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const garbage of [null, 42, "x", {}, { drawing: { version: 2 } }]) {
      const store = createDrawingStore(everyEntityDrawing());
      const result = applyCadProjectState(store, garbage);
      expect(result.kind).toBe("unreadable");
      expect(store.get()).toEqual(emptyDrawing());
    }
    expect(warn).toHaveBeenCalledTimes(5);
  });

  it("keeps the undo history when the state equals the current drawing", () => {
    const store = createDrawingStore(emptyDrawing());
    store.apply(everyEntityDrawing(), "Load");
    const before = store.get();
    expect(applyCadProjectState(store, saved(before))).toEqual({ kind: "applied", dropped: 0 });
    expect(store.get()).toBe(before);
    expect(store.canUndo()).toBe(true);
  });

  it("leaves out only the objects that cannot be read (review repro: one overflowing line)", () => {
    const d = twoLines();
    // The core op itself does not refuse: only the store does. Build the bad state directly.
    const scaled = moveEntities(d, ["e1"], scaleAbout([0, 0], 1e308));
    const state = JSON.parse(JSON.stringify({ drawing: serializeDrawing(scaled) })) as unknown;
    const store = createDrawingStore(emptyDrawing());
    expect(applyCadProjectState(store, state)).toEqual({ kind: "applied", dropped: 1 });
    expect(store.get().entities.map((e) => e.id)).toEqual(["e2"]);
    expect(store.get().nextId).toBe(3);
  });

  it("leaves out unreadable survey objects too and counts them", () => {
    const raw = saved(everyEntityDrawing()) as {
      drawing: { entities: unknown[]; reference: { entities: { a?: unknown }[] } };
    };
    raw.drawing.entities[0] = { id: "e1", type: "line", layer: "nope" };
    const first = raw.drawing.reference.entities[0];
    if (first) first.a = [null, 0];
    const store = createDrawingStore(emptyDrawing());
    const result = applyCadProjectState(store, raw);
    expect(result).toEqual({ kind: "applied", dropped: 2 });
    expect(store.get().entities).toHaveLength(everyEntityDrawing().entities.length - 1);
  });

  it("words the notice about left-out objects", () => {
    expect(droppedNotice(0)).toBeNull();
    expect(droppedNotice(1)).toBe("1 object could not be read and was left out.");
    expect(droppedNotice(3)).toBe("3 objects could not be read and were left out.");
  });
});
describe("projectStateKey", () => {
  it("gives a state the same key as what it restores to, whatever its key order", () => {
    const d = everyEntityDrawing();
    const state = saved(d);
    const drawing = (state as { drawing: Record<string, unknown> }).drawing;
    const reordered = {
      drawing: Object.fromEntries(Object.entries(drawing).reverse()),
    };
    expect(projectStateKey(reordered)).toBe(projectStateKey(state));
    expect(projectStateKey(getCadProjectState(createDrawingStore(d)))).toBe(projectStateKey(state));
  });

  it("gives no state the key of an empty drawing", () => {
    expect(projectStateKey(undefined)).toBe(projectStateKey(saved(emptyDrawing())));
  });

  it("tells different drawings and unreadable states apart", () => {
    expect(projectStateKey(saved(twoLines()))).not.toBe(projectStateKey(saved(emptyDrawing())));
    expect(projectStateKey({ drawing: 1 })).not.toBe(projectStateKey({ drawing: 2 }));
    expect(projectStateKey({ drawing: 1 })).toBe(projectStateKey({ drawing: 1 }));
  });
});
