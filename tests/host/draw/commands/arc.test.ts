import { describe, expect, it } from "vitest";
import type { DrawEntity } from "../../../../src/core/draw/types";
import { createArcCommand } from "../../../../src/host/draw/commands/arc";
import { runCommand } from "../../../helpers/fake-command-io";

/** The one arc a run committed. */
function arc(entities: readonly DrawEntity[]): Extract<DrawEntity, { type: "arc" }> {
  const [e] = entities;
  if (e?.type !== "arc" || entities.length !== 1) throw new Error("no single arc");
  return e;
}

describe("ARC", () => {
  it("draws a 3-point arc through [1,0], [0,1] and [-1,0] with radius 1", () => {
    const run = runCommand(createArcCommand());
    expect(run.prompt()).toBe("Start point of arc");
    run.click([1, 0]);
    expect(run.prompt()).toBe("Second point of arc or [Center/Radius]");
    run.click([0, 1]);
    run.click([-1, 0]);
    expect(run.done()).toBe(true);
    expect(run.commits.map((c) => c.label)).toEqual(["ARC"]);
    const a = arc(run.drawing().entities);
    expect(Math.abs(a.r - 1)).toBeLessThan(1e-12);
    expect(Math.hypot(a.c[0], a.c[1])).toBeLessThan(1e-12);
    expect(Math.abs(a.start)).toBeLessThan(1e-12);
    expect(Math.abs(a.end - Math.PI)).toBeLessThan(1e-12);
  });

  it("stores a clockwise 3-point arc counter-clockwise", () => {
    const run = runCommand(createArcCommand());
    run.click([-1, 0]);
    run.click([0, 1]);
    run.click([1, 0]);
    const a = arc(run.drawing().entities);
    expect(Math.abs(a.start)).toBeLessThan(1e-12);
    expect(Math.abs(a.end - Math.PI)).toBeLessThan(1e-12);
  });

  it("refuses three points on one line and asks again", () => {
    const run = runCommand(createArcCommand());
    run.click([0, 0]);
    run.click([1, 0]);
    run.click([2, 0]);
    expect(run.prompt()).toBe("The three points are on one line. End point of arc");
    expect(run.done()).toBe(false);
    run.click([1, -1]);
    expect(run.commits).toHaveLength(1);
  });

  it("draws start, centre, end counter-clockwise with C", () => {
    const run = runCommand(createArcCommand());
    run.click([1, 0]);
    run.type("C");
    expect(run.prompt()).toBe("Center point of arc");
    run.click([0, 0]);
    run.click([0, 2]);
    const a = arc(run.drawing().entities);
    expect(a.r).toBe(1);
    expect(a.start).toBe(0);
    expect(a.end).toBe(Math.PI / 2);
  });

  it("draws start, end, radius with R: positive for the minor arc, negative for the major", () => {
    const minor = runCommand(createArcCommand());
    minor.click([1, 0]);
    minor.type("R");
    minor.click([0, 1]);
    expect(minor.prompt()).toBe("Radius of arc");
    minor.type("1");
    const a = arc(minor.drawing().entities);
    expect(Math.hypot(a.c[0], a.c[1])).toBeLessThan(1e-12);
    expect(Math.abs(a.start)).toBeLessThan(1e-12);
    expect(Math.abs(a.end - Math.PI / 2)).toBeLessThan(1e-12);
    const major = runCommand(createArcCommand());
    major.click([1, 0]);
    major.type("R");
    major.click([0, 1]);
    major.type("-1");
    const b = arc(major.drawing().entities);
    expect(Math.hypot(b.c[0] - 1, b.c[1] - 1)).toBeLessThan(1e-12);
    expect(Math.abs(b.start - (3 * Math.PI) / 2)).toBeLessThan(1e-12);
    expect(Math.abs(b.end - Math.PI)).toBeLessThan(1e-12);
  });

  it("refuses a radius shorter than half the chord", () => {
    const run = runCommand(createArcCommand());
    run.click([0, 0]);
    run.type("R");
    run.click([4, 0]);
    run.type("1");
    expect(run.prompt()).toBe("The radius is too small for these points. Radius of arc");
  });

  it("commits nothing when cancelled", () => {
    const run = runCommand(createArcCommand());
    run.click([1, 0]);
    run.click([0, 1]);
    run.move([-1, 0]);
    expect(run.preview()).toHaveLength(1);
    run.escape();
    expect(run.commits).toHaveLength(0);
  });

  it("refuses a centre arc whose end lies on the start's ray", () => {
    const run = runCommand(createArcCommand());
    run.click([1, 0]);
    run.type("C");
    run.click([0, 0]);
    run.click([2, 0]);
    expect(run.prompt()).toBe("The arc has no length. End point of arc");
    expect(run.done()).toBe(false);
    expect(run.commits).toHaveLength(0);
  });

  it("asks for three different points", () => {
    const run = runCommand(createArcCommand());
    run.click([1, 0]);
    run.click([1, 0]);
    expect(run.prompt()).toBe("Pick a different point. Second point of arc or [Center/Radius]");
    run.click([0, 1]);
    run.click([1, 0]);
    expect(run.prompt()).toBe("Pick three different points. End point of arc");
  });
});
