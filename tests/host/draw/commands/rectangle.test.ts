import { describe, expect, it } from "vitest";
import { closedArea } from "../../../../src/core/draw/geom/measure";
import { entitySegments } from "../../../../src/core/draw/geom/segments";
import { createRectangleCommand } from "../../../../src/host/draw/commands/rectangle";
import { runCommand } from "../../../helpers/fake-command-io";

describe("RECTANG", () => {
  it("draws a closed polyline of area 50 from a corner and @10,5", () => {
    const run = runCommand(createRectangleCommand());
    expect(run.prompt()).toBe("First corner");
    run.click([0, 0]);
    expect(run.prompt()).toBe("Other corner");
    run.type("@10,5");
    expect(run.commits.map((c) => c.label)).toEqual(["RECTANG"]);
    const [e] = run.drawing().entities;
    if (e?.type !== "polyline") throw new Error("no polyline");
    expect(e.closed).toBe(true);
    expect(closedArea(entitySegments(e))).toBe(50);
  });

  it("orders the corners counter-clockwise from the lower left", () => {
    const run = runCommand(createRectangleCommand());
    run.click([10, 5]);
    run.move([2, 1]);
    expect(run.preview()).toHaveLength(1);
    run.click([0, 0]);
    const [e] = run.drawing().entities;
    if (e?.type !== "polyline") throw new Error("no polyline");
    expect(e.vertices).toEqual([
      { p: [0, 0], bulge: 0 },
      { p: [10, 0], bulge: 0 },
      { p: [10, 5], bulge: 0 },
      { p: [0, 5], bulge: 0 },
    ]);
  });

  it("refuses a rectangle without area", () => {
    const run = runCommand(createRectangleCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    expect(run.prompt()).toBe("The rectangle has no area. Other corner");
    run.escape();
    expect(run.commits).toHaveLength(0);
  });
});
