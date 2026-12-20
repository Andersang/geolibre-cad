import { describe, expect, it } from "vitest";
import { addEntities, upsertLayer } from "../../../src/core/draw/model";
import type { Drawing, NewEntity } from "../../../src/core/draw/types";
import { createDrawingStore } from "../../../src/core/draw/store";
import {
  clearSelectionOnReplace,
  createSelection,
  pickAt,
  pickWindow,
} from "../../../src/host/draw/selection";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { commandDrawing } from "../../helpers/fake-command-io";

/** A line, a circle and a vertical line: e1, e2, e3. */
const THREE: NewEntity[] = [
  { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [2, 0] },
  { type: "circle", layer: "0", style: BY_LAYER, c: [5, 0], r: 1 },
  { type: "line", layer: "0", style: BY_LAYER, a: [8, -1], b: [8, 1] },
];

/**
 * Builds a drawing holding entities, with the extra layers given.
 * @param items - The entities.
 * @param layers - Layers to add: locked or off.
 * @returns The drawing.
 */
function drawingOf(
  items: NewEntity[],
  layers: { name: string; on: boolean; locked: boolean }[] = [],
): Drawing {
  let d = commandDrawing();
  for (const l of layers) {
    d = upsertLayer(d, {
      ...l,
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
    });
  }
  return addEntities(d, items).drawing;
}

describe("pickWindow", () => {
  const d = drawingOf(THREE);

  it("takes only what lies fully inside a window dragged left to right", () => {
    expect(pickWindow(d, [-1, -2], [6.5, 2])).toEqual(["e1", "e2"]);
    expect(pickWindow(d, [-1, -2], [5, 2])).toEqual(["e1"]);
  });

  it("also takes what a crossing dragged right to left touches", () => {
    expect(pickWindow(d, [5, 2], [-1, -2])).toEqual(["e1", "e2"]);
    expect(pickWindow(d, [8.5, 0.5], [7.5, -0.5])).toEqual(["e3"]);
  });

  it("does not take a circle that only surrounds the crossing", () => {
    expect(pickWindow(d, [5.2, 0.2], [4.8, -0.2])).toEqual([]);
  });

  it("bounds text by an estimated box from its insertion point", () => {
    const text: NewEntity = {
      type: "text",
      layer: "0",
      style: BY_LAYER,
      at: [10, 0],
      height: 1,
      rotation: 0,
      text: "abcd",
    };
    const t = drawingOf([text]);
    // 0.6 × 1 × 4 characters = 2.4 wide, 1 high.
    expect(pickWindow(t, [9.9, -0.1], [12.5, 1.1])).toEqual(["e1"]);
    expect(pickWindow(t, [9.9, -0.1], [11, 1.1])).toEqual([]);
    expect(pickWindow(t, [11, 0.6], [10.5, 0.4])).toEqual(["e1"]);
    expect(pickWindow(t, [13, 0.6], [12.5, 0.4])).toEqual([]);
  });

  it("bounds a dimension by its defining points and text position", () => {
    const dim: NewEntity = {
      type: "dimension",
      layer: "0",
      style: BY_LAYER,
      dim: { kind: "aligned", p1: [0, 0], p2: [4, 0], at: [2, 1], text: null },
    };
    const t = drawingOf([dim]);
    expect(pickWindow(t, [-0.1, -0.1], [4.1, 1.1])).toEqual(["e1"]);
    expect(pickWindow(t, [-0.1, -0.1], [4.1, 0.9])).toEqual([]);
    expect(pickWindow(t, [4.1, 0.5], [3.9, -0.5])).toEqual(["e1"]);
  });

  it("never takes entities on locked or off layers", () => {
    const items = THREE.map((e, i) => ({ ...e, layer: ["0", "Locked", "Off"][i] ?? "0" }));
    const t = drawingOf(items, [
      { name: "Locked", on: true, locked: true },
      { name: "Off", on: false, locked: false },
    ]);
    expect(pickWindow(t, [20, 5], [-5, -5])).toEqual(["e1"]);
    expect(pickWindow(t, [-5, -5], [20, 5])).toEqual(["e1"]);
  });
});

describe("pickWindow geometry", () => {
  it("bounds an arc by its exact extent, not its end points", () => {
    const arc: NewEntity = {
      type: "arc",
      layer: "0",
      style: BY_LAYER,
      c: [0, 0],
      r: 1,
      start: 0,
      end: Math.PI,
    };
    const d = drawingOf([arc]);
    expect(pickWindow(d, [-1.1, -0.1], [1.1, 0.5])).toEqual([]);
    expect(pickWindow(d, [-1.1, -0.1], [1.1, 1.1])).toEqual(["e1"]);
  });

  it("takes a polyline whose bulge passes through a crossing", () => {
    const bulged: NewEntity = {
      type: "polyline",
      layer: "0",
      style: BY_LAYER,
      vertices: [
        { p: [0, 0], bulge: 1 },
        { p: [2, 0], bulge: 0 },
      ],
      closed: false,
    };
    const d = drawingOf([bulged]);
    // The half circle bulges down to [1, -1].
    expect(pickWindow(d, [1.2, -0.9], [0.8, -1.1])).toEqual(["e1"]);
    expect(pickWindow(d, [1.2, -0.5], [0.8, -0.7])).toEqual([]);
  });

  it("takes locked layers when asked, never off layers", () => {
    const items = THREE.map((e, i) => ({ ...e, layer: ["0", "Locked", "Off"][i] ?? "0" }));
    const d = drawingOf(items, [
      { name: "Locked", on: true, locked: true },
      { name: "Off", on: false, locked: false },
    ]);
    expect(pickWindow(d, [20, 5], [-5, -5], { includeLocked: true })).toEqual(["e1", "e2"]);
    expect(pickAt(d, [5, 1], 0.5, { includeLocked: true })).toBe("e2");
    expect(pickAt(d, [8, 0], 0.5, { includeLocked: true })).toBeNull();
  });
});

describe("pickAt", () => {
  it("finds the nearest entity within the tolerance", () => {
    const d = drawingOf(THREE);
    expect(pickAt(d, [1, 0.1], 0.5)).toBe("e1");
    expect(pickAt(d, [5, 1.2], 0.5)).toBe("e2");
    expect(pickAt(d, [5, 0], 0.5)).toBeNull();
    expect(pickAt(d, [7.7, 0], 0.5)).toBe("e3");
  });

  it("never picks entities on locked or off layers", () => {
    const items = THREE.map((e, i) => ({ ...e, layer: ["0", "Locked", "Off"][i] ?? "0" }));
    const d = drawingOf(items, [
      { name: "Locked", on: true, locked: true },
      { name: "Off", on: false, locked: false },
    ]);
    expect(pickAt(d, [5, 1], 0.5)).toBeNull();
    expect(pickAt(d, [8, 0], 0.5)).toBeNull();
    expect(pickAt(d, [1, 0], 0.5)).toBe("e1");
  });

  it("picks text near its estimated box", () => {
    const text: NewEntity = {
      type: "text",
      layer: "0",
      style: BY_LAYER,
      at: [0, 0],
      height: 1,
      rotation: Math.PI / 2,
      text: "ab",
    };
    const d = drawingOf([text]);
    // Rotated a quarter turn: the box runs up the y axis, 1.2 long, to the left of x = 0.
    expect(pickAt(d, [-1, 1.2], 0.1)).toBe("e1");
    expect(pickAt(d, [1, 1.2], 0.1)).toBeNull();
  });
});

describe("createSelection", () => {
  it("keeps ids pure on read and notifies on set, clear and prune when ids leave the drawing", () => {
    let d = drawingOf(THREE);
    const sel = createSelection(() => d);
    const seen: (readonly string[])[] = [];
    const off = sel.subscribe((ids) => seen.push(ids));
    sel.set(["e3", "e1"]);
    expect(sel.ids()).toEqual(["e3", "e1"]);
    d = { ...d, entities: d.entities.filter((e) => e.id !== "e3") };
    // ids() is pure: does not mutate or notify on read.
    expect(sel.ids()).toEqual(["e3", "e1"]);
    sel.prune();
    expect(sel.ids()).toEqual(["e1"]);
    // Calling prune() again with nothing dropped does not notify.
    sel.prune();
    sel.clear();
    expect(sel.ids()).toEqual([]);
    off();
    sel.set(["e1"]);
    expect(seen).toEqual([["e3", "e1"], ["e1"], []]);
  });
});

describe("clearSelectionOnReplace", () => {
  it("empties the selection when another drawing is loaded, not on edits", () => {
    const store = createDrawingStore(drawingOf(THREE));
    const sel = createSelection(() => store.get());
    const stop = clearSelectionOnReplace(store, sel);
    sel.set(["e1"]);
    store.apply({ ...store.get() }, "Edit");
    expect(sel.ids()).toEqual(["e1"]);
    // The loaded drawing has an e1 too: it must not come up selected.
    store.replace(drawingOf(THREE));
    expect(sel.ids()).toEqual([]);
    stop();
    sel.set(["e1"]);
    store.replace(drawingOf(THREE));
    expect(sel.ids()).toEqual(["e1"]);
  });
});
