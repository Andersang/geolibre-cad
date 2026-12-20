import { describe, expect, it } from "vitest";
import { createTextCommand } from "../../../../src/host/draw/commands/text";
import { runCommand } from "../../../helpers/fake-command-io";

describe("TEXT", () => {
  it("stores the typed string with the default height and a typed rotation", () => {
    const run = runCommand(createTextCommand(), undefined, { drawingScale: 500 });
    expect(run.prompt()).toBe("Start point of text");
    run.click([1, 2]);
    expect(run.prompt()).toBe("Height <1.250>");
    run.type("");
    expect(run.prompt()).toBe("Rotation angle <0>");
    run.type("30");
    expect(run.prompt()).toBe("Text");
    run.type(" Level 2, @ 3m ");
    expect(run.done()).toBe(true);
    expect(run.commits.map((c) => c.label)).toEqual(["TEXT"]);
    const [e] = run.drawing().entities;
    expect(e).toMatchObject({
      type: "text",
      at: [1, 2],
      height: 1.25,
      text: " Level 2, @ 3m ",
      layer: "Layer 1",
    });
    if (e?.type !== "text") throw new Error("no text");
    expect(Math.abs(e.rotation - Math.PI / 6)).toBeLessThan(1e-12);
  });

  it("takes the height and the rotation from points", () => {
    const run = runCommand(createTextCommand());
    run.click([1, 2]);
    run.click([1, 4]);
    run.click([1, 3]);
    run.type("A");
    expect(run.drawing().entities[0]).toMatchObject({ height: 2, rotation: Math.PI / 2 });
  });

  it("commits nothing for an empty string", () => {
    const run = runCommand(createTextCommand());
    run.click([1, 2]);
    run.type("2");
    run.type("");
    run.type("");
    expect(run.done()).toBe(true);
    expect(run.commits).toHaveLength(0);
  });

  it("refuses a height that is not positive", () => {
    const run = runCommand(createTextCommand());
    run.click([1, 2]);
    run.type("-1");
    expect(run.prompt()).toBe("The height must be positive. Height <1.250>");
  });
});
