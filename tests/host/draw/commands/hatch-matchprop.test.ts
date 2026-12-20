import { describe, expect, it } from "vitest";
import { addEntities, upsertLayer } from "../../../../src/core/draw/model";
import type { Drawing, NewEntity } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { createAreaCommand } from "../../../../src/host/draw/commands/area";
import { createDimRadiusCommand } from "../../../../src/host/draw/commands/dim-radial";
import { createDistCommand } from "../../../../src/host/draw/commands/dist";
import { createHatchCommand } from "../../../../src/host/draw/commands/hatch";
import { createMatchPropCommand } from "../../../../src/host/draw/commands/matchprop";
import { createMirrorCommand } from "../../../../src/host/draw/commands/mirror";
import { createSelection } from "../../../../src/host/draw/selection";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { commandDrawing, runCommand } from "../../../helpers/fake-command-io";

function rect(x: number, y: number, w: number, h: number, layer = "0"): NewEntity {
  const corners: Vec2[] = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  return {
    type: "polyline",
    layer,
    style: BY_LAYER,
    closed: true,
    vertices: corners.map((p) => ({ p, bulge: 0 })),
  };
}

describe("HATCH command", () => {
  it("switches pattern keyword, commits hatch, and remembers last pattern across runs", () => {
    const d = addEntities(commandDrawing(), [rect(0, 0, 10, 10), rect(20, 0, 10, 10)]).drawing;
    let cur = d;
    const sel = createSelection(() => cur);
    const cmd = createHatchCommand(sel);
    const run1 = runCommand(cmd, cur);
    run1.type("NET");
    run1.click([5, 0]);
    run1.type("");
    expect(run1.done()).toBe(true);
    cur = run1.drawing();
    const h1 = cur.entities.find((e) => e.type === "hatch");
    expect(h1?.type === "hatch" ? h1.pattern : null).toBe("NET");

    // Second run with pre-selected boundary remembers NET.
    sel.set(["e2"]);
    const run2 = runCommand(cmd, cur);
    expect(run2.prompt()).toContain("<NET>");
    run2.type("");
    expect(run2.done()).toBe(true);
    const hatches = run2.drawing().entities.filter((e) => e.type === "hatch");
    expect(hatches).toHaveLength(2);
    expect(hatches[1]?.pattern).toBe("NET");
  });
});

describe("MATCHPROP command", () => {
  it("copies layer, style, and hatch pattern/scale/angle; allows locked source and refuses locked target", () => {
    let d: Drawing = upsertLayer(commandDrawing(), {
      name: "Src",
      color: { aci: 1, trueColor: null },
      linetype: "Dashed",
      lineweight: 35,
      on: true,
      locked: true,
    });
    d = upsertLayer(d, {
      name: "LockedDst",
      color: { aci: 2, trueColor: null },
      linetype: "Continuous",
      lineweight: 18,
      on: true,
      locked: true,
    });
    d = addEntities(d, [
      {
        layer: "Src",
        style: { color: { aci: 3, trueColor: null }, linetype: "Center", lineweight: 50 },
        type: "hatch",
        pattern: "ANSI37",
        scale: 2.5,
        angle: 0.4,
        loops: [
          [
            { p: [0, 0], bulge: 0 },
            { p: [4, 0], bulge: 0 },
            { p: [4, 4], bulge: 0 },
            { p: [0, 4], bulge: 0 },
          ],
        ],
      },
      {
        layer: "0",
        style: BY_LAYER,
        type: "hatch",
        pattern: "SOLID",
        scale: 1,
        angle: 0,
        loops: [
          [
            { p: [10, 0], bulge: 0 },
            { p: [14, 0], bulge: 0 },
            { p: [14, 4], bulge: 0 },
            { p: [10, 4], bulge: 0 },
          ],
        ],
      },
      rect(20, 0, 4, 4, "LockedDst"),
    ]).drawing;

    const sel = createSelection(() => d);
    const okRun = runCommand(createMatchPropCommand(sel), d);
    okRun.click([2, 0]); // locked source hatch
    okRun.click([12, 0]); // target hatch
    okRun.type("");
    expect(okRun.done()).toBe(true);
    const dst = okRun.drawing().entities[1];
    expect(dst?.layer).toBe("Src");
    expect(dst?.style.lineweight).toBe(50);
    expect(dst?.type === "hatch" ? dst.pattern : null).toBe("ANSI37");
    expect(dst?.type === "hatch" ? dst.scale : null).toBe(2.5);
    expect(dst?.type === "hatch" ? dst.angle : null).toBeCloseTo(0.4, 9);

    const failRun = runCommand(createMatchPropCommand(sel), d);
    failRun.click([2, 0]);
    failRun.click([22, 0]); // locked destination
    failRun.type("");
    expect(failRun.done()).toBe(true);
    expect(failRun.prompt()).toContain("LockedDst is locked");
  });
});

describe("direct-distance entry across commands", () => {
  it("supports direct distance in DIST, MIRROR, AREA, and DIMRADIUS", () => {
    const dist = runCommand(createDistCommand(), commandDrawing());
    dist.click([0, 0]);
    dist.move([10, 0]);
    dist.type("7.5");
    expect(dist.done()).toBe(true);
    expect(dist.prompt()).toContain("Distance 7.500");

    const dLine = addEntities(commandDrawing(), [
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [0, 4] },
    ]).drawing;
    const mirror = runCommand(createMirrorCommand(createSelection(() => dLine)), dLine);
    mirror.click([0, 2]);
    mirror.type("");
    mirror.click([5, 0]);
    mirror.move([5, 10]);
    mirror.type("4");
    mirror.type("No");
    expect(mirror.done()).toBe(true);
    expect(mirror.drawing().entities).toHaveLength(2);

    const area = runCommand(createAreaCommand(), commandDrawing());
    area.click([0, 0]);
    area.move([10, 0]);
    area.type("4");
    area.move([4, 10]);
    area.type("3");
    area.type("");
    expect(area.done()).toBe(true);
    expect(area.prompt()).toContain("Area 6.000");

    const dCircle = addEntities(commandDrawing(), [
      { layer: "0", style: BY_LAYER, type: "circle", c: [0, 0], r: 5 },
    ]).drawing;
    const dimR = runCommand(createDimRadiusCommand(), dCircle);
    dimR.click([5, 0]);
    dimR.move([0, 10]);
    dimR.type("8");
    expect(dimR.done()).toBe(true);
    const dim = dimR.drawing().entities.find((e) => e.type === "dimension");
    expect(
      dim?.type === "dimension" && dim.dim.kind === "radius" ? dim.dim.angle : null,
    ).toBeCloseTo(Math.PI / 2, 6);
  });
});
