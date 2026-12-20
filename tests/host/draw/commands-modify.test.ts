import { describe, expect, it } from "vitest";
import { addEntities, upsertLayer } from "../../../src/core/draw/model";
import { createDrawingStore } from "../../../src/core/draw/store";
import type { DrawEntity, Drawing, NewEntity } from "../../../src/core/draw/types";
import type { Vec2 } from "../../../src/core/types";
import { createAreaCommand } from "../../../src/host/draw/commands/area";
import { createChamferCommand } from "../../../src/host/draw/commands/chamfer";
import { createCopyCommand } from "../../../src/host/draw/commands/copy";
import { createDistCommand } from "../../../src/host/draw/commands/dist";
import { createEraseCommand } from "../../../src/host/draw/commands/erase";
import { createExplodeCommand } from "../../../src/host/draw/commands/explode";
import { createExtendCommand } from "../../../src/host/draw/commands/extend";
import { createFilletCommand } from "../../../src/host/draw/commands/fillet";
import { createIdCommand } from "../../../src/host/draw/commands/id";
import { createIntersectCommand } from "../../../src/host/draw/commands/intersect";
import { createJoinCommand } from "../../../src/host/draw/commands/join";
import { createMirrorCommand } from "../../../src/host/draw/commands/mirror";
import { createMoveCommand } from "../../../src/host/draw/commands/move";
import { createOffsetCommand } from "../../../src/host/draw/commands/offset";
import { createRotateCommand } from "../../../src/host/draw/commands/rotate";
import { createScaleCommand } from "../../../src/host/draw/commands/scale";
import { createSubtractCommand } from "../../../src/host/draw/commands/subtract";
import { createTrimCommand } from "../../../src/host/draw/commands/trim";
import { createUnionCommand } from "../../../src/host/draw/commands/union";
import { createSelection, type Selection } from "../../../src/host/draw/selection";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { commandDrawing, runCommand, type FakeRun } from "../../helpers/fake-command-io";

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
 * Builds a closed axis-aligned square polyline on layer 0.
 * @param x - The left edge.
 * @param y - The bottom edge.
 * @param s - The side.
 * @returns The entity.
 */
function square(x: number, y: number, s: number): NewEntity {
  const corners: Vec2[] = [
    [x, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
  ];
  return {
    type: "polyline",
    layer: "0",
    style: BY_LAYER,
    vertices: corners.map((p) => ({ p, bulge: 0 })),
    closed: true,
  };
}

/**
 * Builds a drawing holding the entities (ids e1, e2, …).
 * @param items - The entities.
 * @returns The drawing.
 */
function withEntities(items: NewEntity[]): Drawing {
  return addEntities(commandDrawing(), items).drawing;
}

/**
 * Builds a selection over a run's drawing, preset to ids.
 * @param getDrawing - The drawing source.
 * @param ids - The preselected ids.
 * @returns The selection.
 */
function selectionOf(getDrawing: () => Drawing, ids: string[] = []): Selection {
  const sel = createSelection(getDrawing);
  sel.set(ids);
  return sel;
}

/**
 * Runs a command that needs a selection, with the selection following the run's drawing.
 * @param make - Creates the command.
 * @param d - The starting drawing.
 * @param ids - The preselected ids.
 * @returns The run and the selection.
 */
function runWithSelection(
  make: (sel: Selection) => Parameters<typeof runCommand>[0],
  d: Drawing,
  ids: string[] = [],
): { run: FakeRun; sel: Selection } {
  let current: () => Drawing = () => d;
  const sel = selectionOf(() => current(), ids);
  const run = runCommand(make(sel), d);
  current = () => run.drawing();
  return { run, sel };
}

/**
 * Finds an entity by id.
 * @param d - The drawing.
 * @param id - The id.
 * @returns The entity.
 */
function entity(d: Drawing, id: string): DrawEntity {
  const e = d.entities.find((x) => x.id === id);
  if (!e) throw new Error(`no ${id}`);
  return e;
}

/**
 * Gives the end points of a line entity.
 * @param e - The entity.
 * @returns Its end points.
 */
function ends(e: DrawEntity | undefined): [Vec2, Vec2] {
  if (e?.type !== "line") throw new Error("not a line");
  return [e.a, e.b];
}

describe("select objects", () => {
  it("adds clicked entities, selects by window, removes with Shift and ends on an empty Enter", () => {
    const d = withEntities([line([0, 0], [2, 0]), line([0, 5], [2, 5])]);
    const { run } = runWithSelection(createMoveCommand, d);
    expect(run.prompt()).toBe("Select objects");
    run.click([1, 0]);
    expect(run.highlighted()).toEqual(["e1"]);
    run.click([-1, 4]);
    expect(run.prompt()).toBe("Opposite corner");
    run.move([3, 6]);
    expect(run.preview()).toHaveLength(1);
    run.click([3, 6]);
    expect(run.highlighted()).toEqual(["e1", "e2"]);
    expect(run.preview()).toEqual([]);
    expect(run.prompt()).toBe("Select objects");
    run.click([1, 0], { shift: true });
    run.click([1, 5], { shift: true });
    expect(run.highlighted()).toEqual([]);
    run.type("");
    expect(run.done()).toBe(true);
    expect(run.commits).toEqual([]);
  });
});

describe("MOVE", () => {
  it("moves the selection from base [0,0] by @10,0 and clears the selection", () => {
    const d = withEntities([line([0, 0], [2, 0])]);
    const { run, sel } = runWithSelection(createMoveCommand, d);
    run.click([1, 0]);
    run.type("");
    expect(run.prompt()).toBe("Base point");
    run.type("0,0");
    expect(run.prompt()).toBe("Second point");
    run.move([5, 0]);
    expect(run.preview()).toHaveLength(1);
    run.type("@10,0");
    expect(run.commits.map((c) => c.label)).toEqual(["MOVE"]);
    expect(ends(entity(run.drawing(), "e1"))).toEqual([
      [10, 0],
      [12, 0],
    ]);
    expect(run.done()).toBe(true);
    expect(sel.ids()).toEqual([]);
    expect(run.highlighted()).toEqual([]);
  });

  it("uses the current selection and refuses a locked layer", () => {
    let d = upsertLayer(commandDrawing(), {
      name: "L",
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: true,
    });
    d = addEntities(d, [{ ...line([0, 0], [2, 0]), layer: "L" }]).drawing;
    const { run } = runWithSelection(createMoveCommand, d, ["e1"]);
    expect(run.prompt()).toBe("The layer L is locked.");
    expect(run.done()).toBe(true);
    expect(run.commits).toEqual([]);
  });
});

describe("COPY", () => {
  it("places copies at every second point and commits them once", () => {
    const d = withEntities([line([0, 0], [2, 0])]);
    const { run } = runWithSelection(createCopyCommand, d, ["e1"]);
    run.type("0,0");
    run.type("5,0");
    run.type("10,0");
    expect(run.commits).toEqual([]);
    run.type("");
    expect(run.commits.map((c) => c.label)).toEqual(["COPY"]);
    expect(run.drawing().entities.map((e) => ends(e)[0])).toEqual([
      [0, 0],
      [5, 0],
      [10, 0],
    ]);
  });
});

describe("ROTATE", () => {
  it("rotates by a typed angle of 90 degrees", () => {
    const d = withEntities([line([0, 0], [2, 0])]);
    const { run } = runWithSelection(createRotateCommand, d, ["e1"]);
    run.type("0,0");
    expect(run.prompt()).toBe("Rotation angle");
    run.type("90");
    expect(run.commits.map((c) => c.label)).toEqual(["ROTATE"]);
    const [a, b] = ends(entity(run.drawing(), "e1"));
    expect(a[0]).toBeCloseTo(0, 9);
    expect(a[1]).toBeCloseTo(0, 9);
    expect(b[0]).toBeCloseTo(0, 9);
    expect(b[1]).toBeCloseTo(2, 9);
  });
});

describe("SCALE", () => {
  it("refuses a factor that is not positive and scales by a typed factor", () => {
    const d = withEntities([line([0, 0], [2, 0])]);
    const { run } = runWithSelection(createScaleCommand, d, ["e1"]);
    run.type("0,0");
    run.type("0");
    expect(run.prompt()).toBe("The scale factor must be greater than zero. Scale factor");
    run.type("2");
    expect(ends(entity(run.drawing(), "e1"))).toEqual([
      [0, 0],
      [4, 0],
    ]);
    expect(run.commits.map((c) => c.label)).toEqual(["SCALE"]);
  });
});

describe("SCALE into coordinates that are too large", () => {
  it("refuses the result and leaves the drawing unchanged (review repro: factor 1e308)", () => {
    const d = withEntities([line([0, 0], [10, 0]), line([0, 0], [0, 12.345])]);
    const store = createDrawingStore(d);
    const sel = selectionOf(() => store.get(), ["e1"]);
    const run = runCommand(createScaleCommand(sel), d, { store });
    run.type("0,0");
    run.type("1e308");
    expect(run.prompt()).toBe("The result has coordinates that are too large. Scale factor");
    expect(store.get()).toBe(d);
    expect(store.canUndo()).toBe(false);
    run.type("2");
    expect(ends(entity(store.get(), "e1"))).toEqual([
      [0, 0],
      [20, 0],
    ]);
  });
});

describe("MIRROR", () => {
  it("keeps the source on Enter and erases it on Yes", () => {
    const d = withEntities([line([0, 1], [2, 1])]);
    const keep = runWithSelection(createMirrorCommand, d, ["e1"]).run;
    keep.type("0,0");
    keep.type("1,0");
    expect(keep.prompt()).toBe("Erase source objects? [Yes/No] <No>");
    keep.type("");
    expect(keep.commits.map((c) => c.label)).toEqual(["MIRROR"]);
    expect(keep.drawing().entities).toHaveLength(2);
    expect(ends(keep.drawing().entities[1])).toEqual([
      [0, -1],
      [2, -1],
    ]);
    const erase = runWithSelection(createMirrorCommand, d, ["e1"]).run;
    erase.type("0,0");
    erase.type("1,0");
    erase.type("Y");
    expect(erase.drawing().entities).toHaveLength(1);
    expect(ends(erase.drawing().entities[0])).toEqual([
      [0, -1],
      [2, -1],
    ]);
  });
});

describe("OFFSET", () => {
  it("offsets a picked line by exactly 2 to the picked side, one undo step each", () => {
    const initial = withEntities([line([0, 0], [10, 0])]);
    const store = createDrawingStore(initial);
    const run = runCommand(createOffsetCommand(), initial, { store });
    expect(run.prompt()).toBe("Offset distance or [Through] <Through>");
    run.type("2");
    expect(run.prompt()).toBe("Select object to offset");
    run.click([5, 0.1]);
    expect(run.prompt()).toBe("Side to offset");
    run.click([5, 3]);
    expect(run.commits.map((c) => c.label)).toEqual(["OFFSET"]);
    expect(ends(entity(run.drawing(), "e2"))).toEqual([
      [0, 2],
      [10, 2],
    ]);
    expect(run.prompt()).toBe("Select object to offset");
    run.click([5, 2]);
    run.click([5, 3]);
    expect(run.commits).toHaveLength(2);
    run.type("");
    expect(run.done()).toBe(true);
    store.undo();
    store.undo();
    expect(store.get()).toEqual(initial);
  });

  it("remembers the distance and offsets through a point", () => {
    const d = withEntities([line([0, 0], [10, 0])]);
    const make = createOffsetCommand;
    const first = runCommand(make(), d);
    first.type("T");
    expect(first.prompt()).toBe("Select object to offset");
    first.click([5, 0]);
    expect(first.prompt()).toBe("Through point");
    first.click([5, 3]);
    expect(ends(entity(first.drawing(), "e2"))).toEqual([
      [0, 3],
      [10, 3],
    ]);
    const shared = make();
    const a = runCommand(shared, d);
    a.type("1.5");
    a.type("");
    const b = runCommand(shared, d);
    expect(b.prompt()).toBe("Offset distance or [Through] <1.500>");
  });

  it("says nothing was found and keeps prompting", () => {
    const run = runCommand(createOffsetCommand(), withEntities([line([0, 0], [10, 0])]));
    run.type("1");
    run.click([5, 5]);
    expect(run.prompt()).toBe("Nothing found there. Select object to offset");
    expect(run.done()).toBe(false);
  });
});

describe("TRIM", () => {
  it("keeps prompting after a trim and says when there is nothing to trim", () => {
    const d = withEntities([line([0, 0], [10, 0]), line([5, -5], [5, 5]), line([20, 0], [30, 0])]);
    const run = runCommand(createTrimCommand(createSelection(() => d)), d);
    expect(run.prompt()).toBe("Select cutting edges");
    run.type("");
    expect(run.prompt()).toBe("Select object to trim");
    run.click([8, 0]);
    expect(run.commits.map((c) => c.label)).toEqual(["TRIM"]);
    expect(ends(entity(run.drawing(), "e1"))).toEqual([
      [0, 0],
      [5, 0],
    ]);
    expect(run.prompt()).toBe("Select object to trim");
    run.click([25, 0]);
    expect(run.prompt()).toBe("Nothing to trim there. Select object to trim");
    expect(run.done()).toBe(false);
    run.type("");
    expect(run.done()).toBe(true);
  });

  it("trims only at the selected cutting edges", () => {
    const d = withEntities([line([0, 0], [10, 0]), line([5, -5], [5, 5]), line([2, -5], [2, 5])]);
    const run = runCommand(createTrimCommand(createSelection(() => d)), d);
    run.click([2, 3]);
    run.type("");
    run.click([3, 0]);
    expect(ends(entity(run.drawing(), "e1"))).toEqual([
      [0, 0],
      [2, 0],
    ]);
  });
});

describe("EXTEND", () => {
  it("extends a picked line to the boundary", () => {
    const d = withEntities([line([0, 0], [4, 0]), line([10, -5], [10, 5])]);
    const run = runCommand(createExtendCommand(createSelection(() => d)), d);
    run.type("");
    expect(run.prompt()).toBe("Select object to extend");
    run.click([3, 0]);
    expect(run.commits.map((c) => c.label)).toEqual(["EXTEND"]);
    expect(ends(entity(run.drawing(), "e1"))).toEqual([
      [0, 0],
      [10, 0],
    ]);
  });
});

describe("FILLET", () => {
  it("sets the radius with R and fillets two lines", () => {
    const d = withEntities([line([1, 0], [10, 0]), line([0, 1], [0, 10])]);
    const run = runCommand(createFilletCommand(), d);
    expect(run.prompt()).toBe("Select first object or [Radius]");
    run.type("R");
    expect(run.prompt()).toBe("Fillet radius <0.000>");
    run.type("2");
    expect(run.prompt()).toBe("Select first object or [Radius]");
    run.click([5, 0]);
    expect(run.prompt()).toBe("Select second object");
    run.click([0, 5]);
    expect(run.commits.map((c) => c.label)).toEqual(["FILLET"]);
    expect(run.done()).toBe(true);
    const arc = run.drawing().entities.find((e) => e.type === "arc");
    expect(arc?.type === "arc" && arc.r).toBeCloseTo(2, 9);
    expect(arc?.type === "arc" && arc.c[0]).toBeCloseTo(2, 9);
    expect(arc?.type === "arc" && arc.c[1]).toBeCloseTo(2, 9);
  });

  it("ends with the message when the fillet does not fit", () => {
    const d = withEntities([line([0, 0], [10, 0]), line([0, 1], [10, 1])]);
    const run = runCommand(createFilletCommand(), d);
    run.click([5, 0]);
    run.click([5, 1]);
    expect(run.prompt()).toBe("Parallel lines cannot be filleted.");
    expect(run.done()).toBe(true);
  });
});

describe("CHAMFER", () => {
  it("sets the distances with D and chamfers two lines", () => {
    const d = withEntities([line([0, 0], [10, 0]), line([0, 0], [0, 10])]);
    const run = runCommand(createChamferCommand(), d);
    expect(run.prompt()).toBe("Select first line or [Distance]");
    run.type("D");
    expect(run.prompt()).toBe("First chamfer distance <0.000>");
    run.type("1");
    expect(run.prompt()).toBe("Second chamfer distance <1.000>");
    run.type("");
    run.click([5, 0]);
    expect(run.prompt()).toBe("Select second line");
    run.click([0, 5]);
    expect(run.commits.map((c) => c.label)).toEqual(["CHAMFER"]);
    const cut = run.drawing().entities.find((e) => e.id === "e3");
    const [a, b] = ends(cut);
    const pts = [a, b].map((p) => p.map((v) => Math.round(v * 1e9) / 1e9));
    expect(pts).toEqual(
      expect.arrayContaining([
        [1, 0],
        [0, 1],
      ]),
    );
  });
});

describe("JOIN, EXPLODE and ERASE", () => {
  it("joins lines that meet end to end", () => {
    const d = withEntities([line([0, 0], [2, 0]), line([2, 0], [2, 2])]);
    const { run } = runWithSelection(createJoinCommand, d, ["e1", "e2"]);
    expect(run.commits.map((c) => c.label)).toEqual(["JOIN"]);
    expect(run.drawing().entities.map((e) => e.type)).toEqual(["polyline"]);
    expect(run.done()).toBe(true);
  });

  it("explodes a polyline into lines", () => {
    const { run } = runWithSelection(createExplodeCommand, withEntities([square(0, 0, 1)]), ["e1"]);
    expect(run.commits.map((c) => c.label)).toEqual(["EXPLODE"]);
    expect(run.drawing().entities.map((e) => e.type)).toEqual(["line", "line", "line", "line"]);
  });

  it("erases the selected objects after selecting them", () => {
    const d = withEntities([line([0, 0], [2, 0]), line([0, 5], [2, 5])]);
    const { run, sel } = runWithSelection(createEraseCommand, d);
    run.click([1, 0]);
    run.type("");
    expect(run.commits.map((c) => c.label)).toEqual(["ERASE"]);
    expect(run.drawing().entities.map((e) => e.id)).toEqual(["e2"]);
    expect(sel.ids()).toEqual([]);
  });
});

describe("UNION, SUBTRACT and INTERSECT", () => {
  const twoSquares = (): Drawing => withEntities([square(0, 0, 2), square(1, 1, 2)]);

  it("unions the selected shapes", () => {
    const { run } = runWithSelection(createUnionCommand, twoSquares(), ["e1", "e2"]);
    expect(run.commits.map((c) => c.label)).toEqual(["UNION"]);
    expect(run.drawing().entities).toHaveLength(1);
  });

  it("asks for at least two objects", () => {
    const { run } = runWithSelection(createIntersectCommand, twoSquares());
    run.click([0, 1]);
    run.type("");
    expect(run.prompt()).toBe("Select at least two objects. Select objects");
    run.click([3, 2]);
    run.type("");
    expect(run.commits.map((c) => c.label)).toEqual(["INTERSECT"]);
    expect(run.drawing().entities).toHaveLength(1);
  });

  it("subtracts the second set from the first", () => {
    const { run } = runWithSelection(createSubtractCommand, twoSquares());
    expect(run.prompt()).toBe("Select objects to subtract from");
    run.click([0, 1]);
    run.type("");
    expect(run.prompt()).toBe("Select objects to subtract");
    run.click([3, 2]);
    run.type("");
    expect(run.commits.map((c) => c.label)).toEqual(["SUBTRACT"]);
    expect(run.drawing().entities).toHaveLength(1);
  });
});

describe("DIST, AREA and ID", () => {
  it("shows the distance between two points", () => {
    const run = runCommand(createDistCommand());
    expect(run.prompt()).toBe("First point");
    run.type("0,0");
    expect(run.prompt()).toBe("Second point");
    run.type("3,4");
    expect(run.prompt()).toBe("Distance 5.000");
    expect(run.done()).toBe(true);
    expect(run.commits).toEqual([]);
  });

  it("shows the area and perimeter of a circle", () => {
    const circle: NewEntity = { type: "circle", layer: "0", style: BY_LAYER, c: [0, 0], r: 1 };
    const run = runCommand(createAreaCommand(), withEntities([circle]));
    run.type("");
    expect(run.prompt()).toBe("Select object");
    run.click([1, 0]);
    expect(run.prompt()).toBe("Area 3.142, perimeter 6.283");
    expect(run.done()).toBe(true);
    expect(run.commits).toEqual([]);
  });

  it("shows the coordinates of a point", () => {
    const run = runCommand(createIdCommand());
    expect(run.prompt()).toBe("Point");
    run.type("3.5,-2");
    expect(run.prompt()).toBe("X 3.500, Y -2.000");
    expect(run.done()).toBe(true);
  });

  it("shows coordinates with the dimension style's decimals", () => {
    const d = commandDrawing();
    const run = runCommand(createIdCommand(), { ...d, dimStyle: { ...d.dimStyle, decimals: 1 } });
    run.type("3.54,-2");
    expect(run.prompt()).toBe("X 3.5, Y -2.0");
  });
});

describe("fix round 1", () => {
  it("keeps cutting with the pieces of a trimmed cutting edge", () => {
    const d = withEntities([
      line([0, 0], [10, 0]),
      line([5, -5], [5, 5]),
      line([8, -5], [8, 5]),
      line([2, -5], [2, 5]),
    ]);
    const store = createDrawingStore(d);
    const sel = createSelection(() => store.get());
    const run = runCommand(createTrimCommand(sel), d, { store });
    run.click([1, 0]);
    run.click([5, 3]);
    run.click([8, 3]);
    run.type("");
    run.click([6.5, 0]);
    expect(run.drawing().entities.some((e) => e.id === "e1")).toBe(false);
    run.click([2, 4]);
    expect(run.prompt()).toBe("Select object to trim");
    expect(ends(entity(run.drawing(), "e4"))).toEqual([
      [2, -5],
      [2, 0],
    ]);
    expect(run.highlighted()).toHaveLength(4);
    expect(run.highlighted()).not.toContain("e1");
  });

  it("takes cutting edges on locked layers", () => {
    let d = upsertLayer(commandDrawing(), {
      name: "L",
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: true,
    });
    d = addEntities(d, [line([0, 0], [10, 0]), { ...line([5, -5], [5, 5]), layer: "L" }]).drawing;
    const run = runCommand(createTrimCommand(createSelection(() => d)), d);
    run.click([5, 3]);
    expect(run.highlighted()).toEqual(["e2"]);
    run.type("");
    run.click([8, 0]);
    expect(ends(entity(run.drawing(), "e1"))).toEqual([
      [0, 0],
      [5, 0],
    ]);
  });

  it("keeps the copies already placed when COPY is cancelled", () => {
    const d = withEntities([line([0, 0], [2, 0])]);
    const { run, sel } = runWithSelection(createCopyCommand, d, ["e1"]);
    run.type("0,0");
    run.type("5,0");
    run.escape();
    expect(run.commits.map((c) => c.label)).toEqual(["COPY"]);
    expect(run.drawing().entities).toHaveLength(2);
    expect(sel.ids()).toEqual([]);
  });

  it("restores the selection highlight and clears the preview on Esc", () => {
    const d = withEntities([line([0, 0], [2, 0]), line([0, 5], [2, 5])]);
    const { run } = runWithSelection(createMoveCommand, d, ["e1"]);
    run.type("0,0");
    run.move([3, 0]);
    expect(run.preview()).toHaveLength(1);
    run.escape();
    expect(run.preview()).toEqual([]);
    expect(run.highlighted()).toEqual(["e1"]);
    const gather = runWithSelection(createEraseCommand, d).run;
    gather.click([1, 5]);
    expect(gather.highlighted()).toEqual(["e2"]);
    gather.escape();
    expect(gather.highlighted()).toEqual([]);
    expect(gather.commits).toEqual([]);
  });

  it("moves and copies by a direct distance towards the cursor", () => {
    const d = withEntities([line([0, 0], [2, 0])]);
    const moved = runWithSelection(createMoveCommand, d, ["e1"]).run;
    moved.type("0,0");
    moved.move([0, 7]);
    moved.type("3");
    expect(ends(entity(moved.drawing(), "e1"))).toEqual([
      [0, 3],
      [2, 3],
    ]);
    const copied = runWithSelection(createCopyCommand, d, ["e1"]).run;
    copied.type("0,0");
    copied.move([7, 0]);
    copied.type("4");
    copied.type("");
    expect(ends(copied.drawing().entities[1])).toEqual([
      [4, 0],
      [6, 0],
    ]);
  });

  it("rotates by the direction to a picked point", () => {
    const d = withEntities([line([0, 0], [2, 0])]);
    const { run } = runWithSelection(createRotateCommand, d, ["e1"]);
    run.click([0, 0]);
    run.click([-3, 0]);
    const [, b] = ends(entity(run.drawing(), "e1"));
    expect(b[0]).toBeCloseTo(-2, 9);
    expect(b[1]).toBeCloseTo(0, 9);
  });

  it("notes rounded corners once, in front of the next prompt", () => {
    const hook: NewEntity = {
      type: "polyline",
      layer: "0",
      style: BY_LAYER,
      closed: false,
      vertices: [
        { p: [0, 0], bulge: 0 },
        { p: [10, 0], bulge: -1 },
        { p: [14, 0], bulge: 0 },
      ],
    };
    const run = runCommand(createOffsetCommand(), withEntities([hook]));
    run.type("1.5");
    run.click([5, 0]);
    run.click([5, -5]);
    expect(run.commits).toHaveLength(1);
    expect(run.prompt()).toMatch(/^Some corners were rounded \(\d+\)\. Select object to offset$/);
    run.click([50, 50]);
    expect(run.prompt()).toBe("Nothing found there. Select object to offset");
  });
});
