import { describe, expect, it } from "vitest";
import type { DrawEntity, NewEntity } from "../../../../src/core/draw/types";
import { createLineCommand } from "../../../../src/host/draw/commands/line";
import { runCommand } from "../../../helpers/fake-command-io";

/** The end points of the lines among entities, as `[ax, ay, bx, by]`. */
function lines(entities: readonly (DrawEntity | NewEntity)[]): number[][] {
  return entities.flatMap((e) => (e.type === "line" ? [[e.a[0], e.a[1], e.b[0], e.b[1]]] : []));
}

describe("LINE", () => {
  it("draws a line of exactly 12.5 m at 30 degrees from a typed polar entry", () => {
    const run = runCommand(createLineCommand());
    expect(run.prompt()).toBe("First point");
    run.click([0, 0]);
    expect(run.prompt()).toBe("Next point or [Undo]");
    run.type("@12.5<30");
    run.type("");
    expect(run.done()).toBe(true);
    expect(run.commits).toHaveLength(1);
    expect(run.commits[0]?.label).toBe("LINE");
    const [line] = run.drawing().entities;
    if (line?.type !== "line") throw new Error("no line");
    const dx = line.b[0] - line.a[0];
    const dy = line.b[1] - line.a[1];
    expect(Math.abs(Math.hypot(dx, dy) - 12.5)).toBeLessThan(1e-12);
    expect(Math.abs(Math.atan2(dy, dx) - Math.PI / 6)).toBeLessThan(1e-12);
    expect(line.layer).toBe("Layer 1");
    expect(line.style).toEqual({ color: null, linetype: null, lineweight: null });
  });

  it("continues from the last point until Enter and commits all segments as one step", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([10, 10]);
    expect(run.commits).toHaveLength(0);
    run.type("");
    expect(run.commits).toHaveLength(1);
    expect(lines(run.drawing().entities)).toEqual([
      [0, 0, 10, 0],
      [10, 0, 10, 10],
    ]);
  });

  it("closes back to the first point with C once there are two segments", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.type("C");
    expect(run.prompt()).toBe("Invalid input. Next point or [Undo]");
    run.click([10, 10]);
    expect(run.prompt()).toBe("Next point or [Undo/Close]");
    run.type("close");
    expect(run.done()).toBe(true);
    expect(lines(run.drawing().entities)).toEqual([
      [0, 0, 10, 0],
      [10, 0, 10, 10],
      [10, 10, 0, 0],
    ]);
    expect(run.commits).toHaveLength(1);
  });

  it("undoes the last segment with U and moves the base point back", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([10, 10]);
    run.type("U");
    expect(run.io.lastPoint).toEqual([10, 0]);
    run.type("@0,-5");
    run.type("");
    expect(lines(run.drawing().entities)).toEqual([
      [0, 0, 10, 0],
      [10, 0, 10, -5],
    ]);
  });

  it("takes a bare number as a distance towards the cursor", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.type("10");
    expect(run.prompt()).toBe("Move the cursor to show the direction. Next point or [Undo]");
    run.move([3, 4]);
    run.type("10");
    expect(run.io.lastPoint).toEqual([6, 8]);
    run.type("");
    expect(lines(run.drawing().entities)).toEqual([[0, 0, 6, 8]]);
  });

  it("previews the next segment on every move", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.move([10, 5]);
    const preview = run.preview();
    expect(lines(preview)).toEqual([
      [0, 0, 10, 0],
      [10, 0, 10, 5],
    ]);
  });

  it("names unknown options and keeps the prompt", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.type("Q");
    expect(run.prompt()).toBe("Unknown option Q. Next point or [Undo]");
    expect(run.done()).toBe(false);
  });

  it("keeps the segments drawn so far on Esc, as one LINE step (ruling R-F2)", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([10, 10]);
    run.escape();
    expect(run.commits.map((c) => c.label)).toEqual(["LINE"]);
    expect(lines(run.drawing().entities)).toEqual([
      [0, 0, 10, 0],
      [10, 0, 10, 10],
    ]);
    const single = runCommand(createLineCommand());
    single.click([0, 0]);
    single.escape();
    expect(single.commits).toHaveLength(0);
  });

  it("takes a direct distance along the ortho-constrained cursor", () => {
    const run = runCommand(createLineCommand(), undefined, { ortho: true });
    run.click([0, 0]);
    run.move([8, 1]);
    run.type("5");
    expect(run.io.lastPoint).toEqual([5, 0]);
  });

  it("ignores a point equal to the previous one", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.click([0, 0]);
    expect(run.prompt()).toBe("Pick a different point. Next point or [Undo]");
  });

  it("closes without a zero-length segment when the last point is the first", () => {
    const run = runCommand(createLineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([10, 10]);
    run.click([0, 0]);
    run.type("C");
    expect(run.done()).toBe(true);
    expect(lines(run.drawing().entities)).toEqual([
      [0, 0, 10, 0],
      [10, 0, 10, 10],
      [10, 10, 0, 0],
    ]);
  });

  it("refuses a direct distance that leads to coordinates that are too large", () => {
    const run = runCommand(createLineCommand());
    run.click([1e308, 0]);
    run.move([1.5e308, 0]);
    run.type("1e308");
    expect(run.prompt()).toBe(
      "The result has coordinates that are too large. Next point or [Undo]",
    );
    run.type("");
    expect(run.commits).toHaveLength(0);
  });
});
