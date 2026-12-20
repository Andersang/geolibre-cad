import { describe, expect, it } from "vitest";
import { emptyDrawing } from "../../../src/core/draw/model";
import { createDrawingStore } from "../../../src/core/draw/store";
import type { DrawEntity, Drawing, SurveyReference } from "../../../src/core/draw/types";
import { createReferenceSnapSources } from "../../../src/host/draw/reference-snap";
import { BY_LAYER } from "../../helpers/draw-fixtures";

const SVY21 = { kind: "epsg", code: 3414 } as const;

/** An SVY21 drawing with a survey of one line on layer A (on) and one on layer B (off). */
function withSurvey(): Drawing {
  const entities: DrawEntity[] = [
    { id: "r1", layer: "A", style: BY_LAYER, type: "line", a: [0, 20], b: [10, 20] },
    { id: "r2", layer: "B", style: BY_LAYER, type: "line", a: [0, 30], b: [10, 30] },
  ];
  const reference: SurveyReference = {
    fileName: "Survey",
    crs: SVY21,
    units: "m",
    placement: { kind: "as-is" },
    layers: [
      { name: "A", color: { aci: 1, trueColor: null }, on: true },
      { name: "B", color: { aci: 2, trueColor: null }, on: false },
    ],
    entities,
    approximate: false,
    skipped: {},
  };
  return { ...emptyDrawing(), crs: SVY21, reference };
}

describe("createReferenceSnapSources", () => {
  it("gives the survey objects on layers that are on, the same array while unchanged", () => {
    const store = createDrawingStore(withSurvey());
    const sources = createReferenceSnapSources(store, () => true);
    const first = sources();
    expect(first.map((s) => s.id)).toEqual(["ref:0"]);
    expect(sources()).toBe(first);
  });

  it("gives nothing while the survey is hidden in GeoLibre's Layers panel", () => {
    const store = createDrawingStore(withSurvey());
    let shown = true;
    const sources = createReferenceSnapSources(store, () => shown);
    expect(sources()).toHaveLength(1);
    shown = false;
    expect(sources()).toEqual([]);
    shown = true;
    expect(sources()).toHaveLength(1);
  });

  it("gives nothing while the survey is in another CRS than the drawing", () => {
    const store = createDrawingStore({ ...withSurvey(), crs: { kind: "epsg", code: 32648 } });
    const sources = createReferenceSnapSources(store, () => true);
    expect(sources()).toEqual([]);
    store.apply({ ...store.get(), crs: SVY21 }, "Set drawing CRS");
    expect(sources().map((s) => s.id)).toEqual(["ref:0"]);
  });
});
