import { describe, expect, it } from "vitest";
import { addEntities } from "../../../../src/core/draw/model";
import { createDrawingStore } from "../../../../src/core/draw/store";
import type { DrawEntity, Drawing, SurveyReference } from "../../../../src/core/draw/types";
import { createCopySurveyCommand } from "../../../../src/host/draw/commands/copy-survey";
import { createSelectCommand } from "../../../../src/host/draw/commands/select";
import { createSelection } from "../../../../src/host/draw/selection";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { commandDrawing, runCommand } from "../../../helpers/fake-command-io";

/** Two lines on layer 0: e1 along y = 0 and e2 along y = 10. */
function twoLines(): Drawing {
  return addEntities(commandDrawing(), [
    { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [10, 0] },
    { type: "line", layer: "0", style: BY_LAYER, a: [0, 10], b: [10, 10] },
  ]).drawing;
}

/** {@link twoLines} with a survey of a line on layer "A" (on) and a line on layer "B" (off). */
function withSurvey(): Drawing {
  const red = { color: { aci: 1, trueColor: null }, linetype: null, lineweight: null };
  const entities: DrawEntity[] = [
    { id: "r1", layer: "A", style: red, type: "line", a: [0, 20], b: [10, 20] },
    { id: "r2", layer: "B", style: red, type: "line", a: [0, 30], b: [10, 30] },
  ];
  const reference: SurveyReference = {
    fileName: "Survey",
    crs: { kind: "epsg", code: 3414 },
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
  return { ...twoLines(), reference };
}

describe("SELECT", () => {
  it("gathers objects in object mode and makes them the selection on Enter", () => {
    const d = twoLines();
    const selection = createSelection(() => d);
    const run = runCommand(createSelectCommand(selection), d, { pickTolerance: 0.5 });
    expect(run.prompt()).toBe("Select objects");
    run.click([5, 0.1]);
    expect(run.highlighted()).toEqual(["e1"]);
    expect(selection.ids()).toEqual([]);
    run.click([5, 9.9]);
    run.type("");
    expect(run.done()).toBe(true);
    expect(selection.ids()).toEqual(["e1", "e2"]);
    expect(run.commits).toEqual([]);
  });

  it("starts from the current selection, Shift removes, and Esc keeps the old selection", () => {
    const d = twoLines();
    const selection = createSelection(() => d);
    selection.set(["e1"]);
    const run = runCommand(createSelectCommand(selection), d, { pickTolerance: 0.5 });
    expect(run.highlighted()).toEqual(["e1"]);
    run.click([5, 0.1], { shift: true });
    expect(run.highlighted()).toEqual([]);
    run.escape();
    expect(selection.ids()).toEqual(["e1"]);
    expect(run.highlighted()).toEqual(["e1"]);
  });
});

describe("COPYSURVEY", () => {
  it("copies the picked survey objects onto the current layer in one undoable step", () => {
    const store = createDrawingStore(withSurvey());
    const run = runCommand(createCopySurveyCommand(), store.get(), { pickTolerance: 0.5, store });
    expect(run.prompt()).toBe("Select survey objects");
    run.click([5, 20.1]);
    expect(run.preview()).toHaveLength(1);
    // A window around everything adds nothing from the survey layer that is off.
    run.click([-1, -1]);
    run.click([11, 31]);
    expect(run.preview()).toHaveLength(1);
    run.type("");
    expect(run.done()).toBe(true);
    const added = store.get().entities.slice(2);
    expect(added).toMatchObject([{ type: "line", layer: "Layer 1", style: BY_LAYER, a: [0, 20] }]);
    expect(store.undoLabel()).toBe("Copy from survey");
  });

  it("ends at once when the survey is in another CRS than the drawing", () => {
    const d = withSurvey();
    const run = runCommand(createCopySurveyCommand(), {
      ...d,
      crs: { kind: "epsg", code: 32648 },
    });
    expect(run.done()).toBe(true);
    expect(run.prompt()).toBe("The survey is in a different coordinate system from the drawing.");
  });

  it("ends at once without a survey", () => {
    const run = runCommand(createCopySurveyCommand(), twoLines());
    expect(run.done()).toBe(true);
    expect(run.prompt()).toBe("There is no survey to copy from.");
  });
});
