import { describe, expect, it } from "vitest";
import { DrawOpError } from "../../../src/core/draw/errors";
import {
  addEntities,
  emptyDrawing,
  normaliseCurrentLayer,
  removeLayer,
  replaceEntities,
  setCurrentLayer,
  shownLayers,
  upsertLayer,
} from "../../../src/core/draw/model";
import type { DrawLayer, Drawing, NewEntity } from "../../../src/core/draw/types";
import { BY_LAYER } from "../../helpers/draw-fixtures";

const line = (layer = "0"): NewEntity => ({
  layer,
  style: BY_LAYER,
  type: "line",
  a: [0, 0],
  b: [1, 1],
});
const layer = (name: string): DrawLayer => ({
  name,
  color: { aci: 1, trueColor: null },
  linetype: "Continuous",
  lineweight: 25,
  on: true,
  locked: false,
});

const locked = (name: string): DrawLayer => ({ ...layer(name), locked: true });

const defaultLayer = (name: string): DrawLayer => ({
  name,
  color: { aci: 7, trueColor: null },
  linetype: "Continuous",
  lineweight: -3,
  on: true,
  locked: false,
});

describe("emptyDrawing", () => {
  it("has layer 0 and a current Layer 1", () => {
    const d = emptyDrawing();
    expect(d.layers).toEqual([defaultLayer("0"), defaultLayer("Layer 1")]);
    expect(d.currentLayer).toBe("Layer 1");
    expect(d.crs).toBeNull();
    expect(d.nextId).toBe(1);
  });
});

describe("entities", () => {
  it("assigns sequential ids without mutating the input", () => {
    const d0 = emptyDrawing();
    const { drawing, ids } = addEntities(d0, [line(), line()]);
    expect(ids).toEqual(["e1", "e2"]);
    expect(drawing.nextId).toBe(3);
    expect(d0.entities).toHaveLength(0);
    expect(d0.nextId).toBe(1);
  });

  it("replaces entities with fresh ids", () => {
    const d = addEntities(emptyDrawing(), [line(), line()]).drawing;
    const r = replaceEntities(d, ["e1"], [line()]);
    expect(r.ids).toEqual(["e3"]);
    expect(r.drawing.entities.map((e) => e.id)).toEqual(["e2", "e3"]);
  });
});

describe("layers", () => {
  it("refuses to remove layer 0", () => {
    expect(() => removeLayer(emptyDrawing(), "0")).toThrow(DrawOpError);
  });

  it("removes a layer with its entities, the first remaining drawable layer becoming current", () => {
    let d = upsertLayer(emptyDrawing(), layer("A"));
    d = addEntities(d, [line("A"), line("0")]).drawing;
    const r = removeLayer({ ...d, currentLayer: "A" }, "A");
    expect(r.layers.map((l) => l.name)).toEqual(["0", "Layer 1"]);
    expect(r.entities.map((e) => e.layer)).toEqual(["0"]);
    expect(r.currentLayer).toBe("Layer 1");
  });

  it("makes the first unlocked drawable layer current when the current layer is removed", () => {
    const d: Drawing = {
      ...emptyDrawing(),
      layers: [defaultLayer("0"), locked("A"), layer("B"), layer("C")],
      currentLayer: "C",
    };
    expect(removeLayer(d, "C").currentLayer).toBe("B");
  });

  it("falls back to the first drawable layer when every remaining one is locked", () => {
    const d: Drawing = {
      ...emptyDrawing(),
      layers: [defaultLayer("0"), locked("A"), locked("B"), layer("C")],
      currentLayer: "C",
    };
    expect(removeLayer(d, "C").currentLayer).toBe("A");
  });

  it("refuses to remove the only drawable layer", () => {
    const d = addEntities(emptyDrawing(), [line("0")]).drawing;
    expect(() => removeLayer(d, "Layer 1")).toThrow("A drawing needs at least one layer.");
  });

  it("moves entities when a layer is renamed", () => {
    let d = upsertLayer(emptyDrawing(), layer("A"));
    d = addEntities(d, [line("A")]).drawing;
    const r = upsertLayer(d, layer("B"), "A");
    expect(r.layers.map((l) => l.name)).toEqual(["0", "Layer 1", "B"]);
    expect(r.entities[0]?.layer).toBe("B");
  });

  it("rejects renaming onto an existing layer or renaming layer 0", () => {
    const d = upsertLayer(emptyDrawing(), layer("A"));
    expect(() => upsertLayer(d, layer("0"), "A")).toThrow(DrawOpError);
    expect(() => upsertLayer(d, layer("Z"), "0")).toThrow(DrawOpError);
  });

  it("never makes layer 0 current through a layer edit", () => {
    const d = upsertLayer(emptyDrawing(), layer("Layer 1"));
    expect(d.currentLayer).toBe("Layer 1");
    expect(() => upsertLayer(d, layer("0"), "Layer 1")).toThrow(DrawOpError);
    expect(upsertLayer(d, layer("0")).currentLayer).toBe("Layer 1");
  });
});

describe("current layer", () => {
  it("sets a drawable layer current and refuses layer 0 and unknown layers", () => {
    const d = upsertLayer(emptyDrawing(), layer("A"));
    expect(setCurrentLayer(d, "A").currentLayer).toBe("A");
    expect(() => setCurrentLayer(d, "0")).toThrow('Layer "0" cannot be the current layer.');
    expect(() => setCurrentLayer(d, "nope")).toThrow('Layer "nope" does not exist.');
  });

  it("adds Layer 1 and makes it current when layer 0 is current", () => {
    const d = { ...emptyDrawing(), layers: [defaultLayer("0")], currentLayer: "0" };
    const r = normaliseCurrentLayer(d);
    expect(r.layers).toEqual([defaultLayer("0"), defaultLayer("Layer 1")]);
    expect(r.currentLayer).toBe("Layer 1");
  });

  it("makes an existing Layer 1 current rather than adding another", () => {
    const d = { ...upsertLayer(emptyDrawing(), layer("A")), currentLayer: "0" };
    const r = normaliseCurrentLayer(d);
    expect(r.layers.map((l) => l.name)).toEqual(["0", "Layer 1", "A"]);
    expect(r.layers[1]).toEqual(defaultLayer("Layer 1"));
    expect(r.currentLayer).toBe("Layer 1");
  });

  it("makes the first unlocked drawable layer current when Layer 1 is locked", () => {
    const d: Drawing = {
      ...emptyDrawing(),
      layers: [defaultLayer("0"), locked("Layer 1"), locked("A"), layer("B")],
      currentLayer: "0",
    };
    const r = normaliseCurrentLayer(d);
    expect(r.layers).toBe(d.layers);
    expect(r.currentLayer).toBe("B");
  });

  it("keeps the first drawable layer current when every drawable layer is locked", () => {
    const d: Drawing = {
      ...emptyDrawing(),
      layers: [defaultLayer("0"), locked("A"), locked("Layer 1")],
      currentLayer: "0",
    };
    expect(normaliseCurrentLayer(d).currentLayer).toBe("A");
  });

  it("returns a drawing whose current layer is drawable unchanged", () => {
    const d = emptyDrawing();
    expect(normaliseCurrentLayer(d)).toBe(d);
  });
});

describe("shownLayers", () => {
  it("leaves out layer 0 while it holds no objects", () => {
    const d = emptyDrawing();
    expect(shownLayers(d).map((l) => l.name)).toEqual(["Layer 1"]);
    const withZero = addEntities(d, [line("0")]).drawing;
    expect(shownLayers(withZero).map((l) => l.name)).toEqual(["0", "Layer 1"]);
  });
});
