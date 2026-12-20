import { describe, expect, it } from "vitest";
import type { DrawEntity } from "../../../../src/core/draw/types";
import { createCircleCommand } from "../../../../src/host/draw/commands/circle";
import { runCommand } from "../../../helpers/fake-command-io";

/** The one circle a run committed. */
function circle(entities: readonly DrawEntity[]): Extract<DrawEntity, { type: "circle" }> {
  const [e] = entities;
  if (e?.type !== "circle" || entities.length !== 1) throw new Error("no single circle");
  return e;
}

describe("CIRCLE", () => {
  it("draws a circle from its centre and a typed radius", () => {
    const run = runCommand(createCircleCommand());
    expect(run.prompt()).toBe("Center point or [3P/2P]");
    run.click([0, 0]);
    expect(run.prompt()).toBe("Radius or [Diameter]");
    run.type("7.5");
    expect(run.commits.map((c) => c.label)).toEqual(["CIRCLE"]);
    expect(circle(run.drawing().entities)).toMatchObject({ c: [0, 0], r: 7.5 });
  });

  it("takes the radius from a picked point", () => {
    const run = runCommand(createCircleCommand());
    run.click([0, 0]);
    run.move([3, 4]);
    expect(run.preview()).toMatchObject([{ type: "circle", r: 5 }]);
    run.click([3, 4]);
    expect(circle(run.drawing().entities).r).toBe(5);
  });

  it("takes a diameter after D", () => {
    const run = runCommand(createCircleCommand());
    run.click([0, 0]);
    run.type("D");
    expect(run.prompt()).toBe("Diameter");
    run.type("10");
    expect(circle(run.drawing().entities).r).toBe(5);
  });

  it("draws from two diameter end points with 2P", () => {
    const run = runCommand(createCircleCommand());
    run.type("2P");
    run.click([0, 0]);
    run.click([4, 0]);
    expect(circle(run.drawing().entities)).toMatchObject({ c: [2, 0], r: 2 });
  });

  it("draws through three points with 3P", () => {
    const run = runCommand(createCircleCommand());
    run.type("3p");
    run.click([1, 0]);
    run.click([0, 1]);
    run.click([-1, 0]);
    const c = circle(run.drawing().entities);
    expect(Math.abs(c.r - 1)).toBeLessThan(1e-12);
    expect(Math.hypot(c.c[0], c.c[1])).toBeLessThan(1e-12);
  });

  it("refuses a radius that is not positive and keywords it does not offer", () => {
    const run = runCommand(createCircleCommand());
    run.type("5M");
    expect(run.prompt()).toBe("Invalid input. Center point or [3P/2P]");
    run.click([0, 0]);
    run.type("0");
    expect(run.prompt()).toBe("The radius must be positive. Radius or [Diameter]");
    run.escape();
    expect(run.commits).toHaveLength(0);
  });
});
