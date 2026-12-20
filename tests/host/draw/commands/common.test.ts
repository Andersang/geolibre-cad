import { describe, expect, it } from "vitest";
import { addEntities, upsertLayer } from "../../../../src/core/draw/model";
import type { NewEntity } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { createArcCommand } from "../../../../src/host/draw/commands/arc";
import { createCircleCommand } from "../../../../src/host/draw/commands/circle";
import {
  createDimAlignedCommand,
  createDimAngularCommand,
  createDimDiameterCommand,
  createDimLinearCommand,
  createDimRadiusCommand,
} from "../../../../src/host/draw/commands/dimension";
import { createLineCommand } from "../../../../src/host/draw/commands/line";
import { createPolylineCommand } from "../../../../src/host/draw/commands/polyline";
import { createRectangleCommand } from "../../../../src/host/draw/commands/rectangle";
import { createTextCommand } from "../../../../src/host/draw/commands/text";
import type { Command } from "../../../../src/host/draw/controller";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { commandDrawing, runCommand } from "../../../helpers/fake-command-io";

const factories: [string, () => Command][] = [
  ["LINE", createLineCommand],
  ["PLINE", createPolylineCommand],
  ["ARC", createArcCommand],
  ["CIRCLE", createCircleCommand],
  ["RECTANG", createRectangleCommand],
  ["TEXT", createTextCommand],
  ["DIMLINEAR", createDimLinearCommand],
  ["DIMALIGNED", createDimAlignedCommand],
  ["DIMANGULAR", createDimAngularCommand],
  ["DIMRADIUS", createDimRadiusCommand],
  ["DIMDIAMETER", createDimDiameterCommand],
];

/** Inputs that complete each command: clicks and typed lines. */
const SCRIPTS: Record<string, (Vec2 | string)[]> = {
  LINE: [[0, 0], [4, 3], ""],
  PLINE: [[0, 0], [4, 3], ""],
  ARC: [
    [0, 0],
    [4, 3],
    [8, 0],
  ],
  CIRCLE: [
    [0, 0],
    [4, 3],
  ],
  RECTANG: [
    [0, 0],
    [4, 3],
  ],
  TEXT: [[0, 0], "", "", "A"],
  DIMLINEAR: [
    [0, 0],
    [4, 3],
    [4, 7],
  ],
  DIMALIGNED: [
    [0, 0],
    [4, 3],
    [4, 7],
  ],
  DIMANGULAR: ["", [0, 0], [4, 3], [8, 0], [4, 7]],
  DIMRADIUS: [
    [5, 0],
    [4, 7],
  ],
  DIMDIAMETER: [
    [5, 0],
    [4, 7],
  ],
};

describe("every draw and dimension command", () => {
  it.each(factories)("%s ends at once on a locked current layer", (name, create) => {
    const locked = upsertLayer(commandDrawing(), {
      name: "Walls",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: true,
    });
    const cmd = create();
    expect(cmd.name).toBe(name);
    const run = runCommand(cmd, { ...locked, currentLayer: "Walls" });
    expect(run.done()).toBe(true);
    expect(run.prompt()).toBe("The layer Walls is locked.");
    expect(run.commits).toHaveLength(0);
  });

  it.each(factories)("%s commits nothing when cancelled after a first point", (_name, create) => {
    const run = runCommand(create());
    run.click([0, 0]);
    if (!run.done()) run.escape();
    expect(run.commits).toHaveLength(0);
  });

  it.each(factories)("%s puts new entities on the current layer", (name, create) => {
    let d = upsertLayer(commandDrawing(), {
      name: "Walls",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: false,
    });
    const circle: NewEntity = { type: "circle", layer: "0", style: BY_LAYER, c: [0, 0], r: 5 };
    d = addEntities(d, [circle]).drawing;
    const run = runCommand(create(), { ...d, currentLayer: "Walls" });
    for (const step of SCRIPTS[name] ?? []) {
      if (typeof step === "string") run.type(step);
      else run.click(step);
    }
    expect(run.done()).toBe(true);
    expect(run.commits).toHaveLength(1);
    const added = run.drawing().entities.slice(1);
    expect(added.length).toBeGreaterThan(0);
    for (const e of added) {
      expect(e.layer).toBe("Walls");
      expect(e.style).toEqual(BY_LAYER);
    }
  });
});
