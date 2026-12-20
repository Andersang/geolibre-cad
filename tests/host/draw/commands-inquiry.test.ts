import { describe, expect, it } from "vitest";
import { addEntities } from "../../../src/core/draw/model";
import type { Drawing, NewEntity } from "../../../src/core/draw/types";
import type { Vec2 } from "../../../src/core/types";
import { createAreaCommand } from "../../../src/host/draw/commands/area";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { commandDrawing, runCommand } from "../../helpers/fake-command-io";

const FIRST = "Specify first corner point or [Object] <Object>";

/**
 * Builds a line on layer 0.
 * @param a - The start.
 * @param b - The end.
 * @returns The entity.
 */
function line(a: Vec2, b: Vec2): NewEntity {
  return { type: "line", layer: "0", style: BY_LAYER, a, b };
}

/**
 * Builds a drawing holding the entities (ids e1, e2, …).
 * @param items - The entities.
 * @returns The drawing.
 */
function withEntities(items: NewEntity[]): Drawing {
  return addEntities(commandDrawing(), items).drawing;
}

describe("AREA by points", () => {
  it("asks for the first corner point or Object", () => {
    expect(runCommand(createAreaCommand()).prompt()).toBe(FIRST);
  });

  it("measures the polygon of typed points when Enter ends it", () => {
    const run = runCommand(createAreaCommand());
    run.type("0,0");
    run.type("4,0");
    expect(run.prompt()).not.toContain("Area");
    run.type("4,3");
    expect(run.prompt()).toContain("Area 6.000, perimeter 12.000");
    expect(run.done()).toBe(false);
    run.type("");
    expect(run.prompt()).toBe("Area 6.000, perimeter 12.000");
    expect(run.done()).toBe(true);
    expect(run.commits).toEqual([]);
  });

  it("takes clicked points and updates the running area", () => {
    const run = runCommand(createAreaCommand());
    run.click([0, 0]);
    run.click([4, 0]);
    run.click([4, 3]);
    run.click([0, 3]);
    expect(run.prompt()).toContain("Area 12.000, perimeter 14.000");
    run.type("");
    expect(run.prompt()).toBe("Area 12.000, perimeter 14.000");
  });

  it("needs at least three points", () => {
    const run = runCommand(createAreaCommand());
    run.type("0,0");
    run.type("4,0");
    run.type("");
    expect(run.prompt()).toMatch(/^Pick at least three points\. /);
    expect(run.done()).toBe(false);
  });
});

describe("AREA by object", () => {
  it("measures a rectangle drawn as four lines", () => {
    const d = withEntities([
      line([0, 0], [5, 0]),
      line([5, 0], [5, 2]),
      line([0, 2], [5, 2]),
      line([0, 2], [0, 0]),
    ]);
    const run = runCommand(createAreaCommand(), d);
    run.type("");
    expect(run.prompt()).toBe("Select object");
    run.click([2.5, 2]);
    expect(run.prompt()).toBe("Area 10.000, perimeter 14.000");
    expect(run.done()).toBe(true);
    expect(run.commits).toEqual([]);
  });

  it("measures a D shape of lines and an arc exactly", () => {
    const d = withEntities([
      line([0, 0], [4, 0]),
      line([0, 0], [0, 4]),
      line([4, 4], [0, 4]),
      {
        type: "arc",
        layer: "0",
        style: BY_LAYER,
        c: [4, 2],
        r: 2,
        start: -Math.PI / 2,
        end: Math.PI / 2,
      },
    ]);
    const run = runCommand(createAreaCommand(), d);
    run.type("O");
    run.click([6, 2]);
    const area = (16 + 2 * Math.PI).toFixed(3);
    const perimeter = (12 + 2 * Math.PI).toFixed(3);
    expect(run.prompt()).toBe(`Area ${area}, perimeter ${perimeter}`);
  });

  it("measures a rectangle of lines on a locked layer", () => {
    const d = withEntities([
      line([0, 0], [5, 0]),
      line([5, 0], [5, 2]),
      line([0, 2], [5, 2]),
      line([0, 2], [0, 0]),
    ]);
    const locked = { ...d, layers: d.layers.map((l) => ({ ...l, locked: true })) };
    const run = runCommand(createAreaCommand(), locked);
    run.type("");
    run.click([2.5, 2]);
    expect(run.prompt()).toBe("Area 10.000, perimeter 14.000");
  });

  it("measures a rectangle with a line drawn twice", () => {
    const d = withEntities([
      line([0, 0], [5, 0]),
      line([5, 0], [5, 2]),
      line([0, 2], [5, 2]),
      line([0, 2], [0, 0]),
      line([5, 2], [5, 0]),
    ]);
    const run = runCommand(createAreaCommand(), d);
    run.type("");
    run.click([2.5, 2]);
    expect(run.prompt()).toBe("Area 10.000, perimeter 14.000");
  });

  it("refuses two rooms sharing a wall as ambiguous", () => {
    const d = withEntities([
      line([0, 0], [5, 0]),
      line([5, 0], [5, 2]),
      line([0, 2], [5, 2]),
      line([0, 2], [0, 0]),
      line([5, 0], [9, 0]),
      line([9, 0], [9, 2]),
      line([9, 2], [5, 2]),
    ]);
    const run = runCommand(createAreaCommand(), d);
    run.type("");
    run.click([0, 1]);
    expect(run.prompt()).toBe(
      "Several objects meet at one corner, so the shape is ambiguous. " +
        "Use AREA with corner points instead. Select object",
    );
    expect(run.done()).toBe(false);
  });

  it("does not pick objects on layers that are off", () => {
    const d = withEntities([{ type: "circle", layer: "0", style: BY_LAYER, c: [0, 0], r: 1 }]);
    const off = { ...d, layers: d.layers.map((l) => ({ ...l, on: false })) };
    const run = runCommand(createAreaCommand(), off);
    run.type("");
    run.click([1, 0]);
    expect(run.prompt()).toBe("Nothing found there. Select object");
  });

  it("refuses an open chain", () => {
    const d = withEntities([line([0, 0], [5, 0]), line([5, 0], [5, 2])]);
    const run = runCommand(createAreaCommand(), d);
    run.type("Object");
    run.click([2, 0]);
    expect(run.prompt()).toBe("The objects do not form a closed shape. Select object");
    expect(run.done()).toBe(false);
  });

  it("measures a closed polyline and a circle as before", () => {
    const d = withEntities([
      { type: "circle", layer: "0", style: BY_LAYER, c: [0, 0], r: 1 },
      {
        type: "polyline",
        layer: "0",
        style: BY_LAYER,
        vertices: [
          { p: [10, 0], bulge: 0 },
          { p: [14, 0], bulge: 0 },
          { p: [14, 3], bulge: 0 },
        ],
        closed: true,
      },
    ]);
    const circle = runCommand(createAreaCommand(), d);
    circle.type("");
    circle.click([1, 0]);
    expect(circle.prompt()).toBe("Area 3.142, perimeter 6.283");
    const polyline = runCommand(createAreaCommand(), d);
    polyline.type("");
    polyline.click([12, 0]);
    expect(polyline.prompt()).toBe("Area 6.000, perimeter 12.000");
    expect([...circle.commits, ...polyline.commits]).toEqual([]);
  });
});
