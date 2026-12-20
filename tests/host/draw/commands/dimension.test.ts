import { describe, expect, it } from "vitest";
import { measureDimension } from "../../../../src/core/draw/dim/dimension";
import { addEntities, upsertLayer } from "../../../../src/core/draw/model";
import type { DimensionDef, Drawing, NewEntity } from "../../../../src/core/draw/types";
import {
  createDimAlignedCommand,
  createDimAngularCommand,
  createDimDiameterCommand,
  createDimLinearCommand,
  createDimRadiusCommand,
} from "../../../../src/host/draw/commands/dimension";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { commandDrawing, runCommand, type FakeRun } from "../../../helpers/fake-command-io";

/** A drawing holding the given entities on layer 0. */
function withEntities(items: NewEntity[]): Drawing {
  return addEntities(commandDrawing(), items).drawing;
}

/** The dimension a run added last. */
function lastDim(run: FakeRun): DimensionDef {
  const e = run.drawing().entities.at(-1);
  if (e?.type !== "dimension") throw new Error("no dimension");
  return e.dim;
}

const line345: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [3, 4] };

describe("DIMALIGNED", () => {
  it("measures exactly 5 between the points of a 3-4-5 line", () => {
    const run = runCommand(createDimAlignedCommand());
    expect(run.prompt()).toBe("First extension line origin or <select object>");
    run.click([0, 0]);
    run.click([3, 4]);
    expect(run.prompt()).toBe("Dimension line location");
    run.move([-4, 3]);
    expect(run.preview()).toHaveLength(1);
    run.click([-4, 3]);
    expect(run.commits.map((c) => c.label)).toEqual(["DIMALIGNED"]);
    const dim = lastDim(run);
    expect(dim).toEqual({ kind: "aligned", p1: [0, 0], p2: [3, 4], at: [-4, 3], text: null });
    expect(measureDimension(dim)).toBe(5);
  });

  it("measures a picked line", () => {
    const run = runCommand(createDimAlignedCommand(), withEntities([line345]));
    run.type("");
    expect(run.prompt()).toBe("Select object");
    run.click([1.6, 2.1]);
    run.click([-4, 3]);
    expect(measureDimension(lastDim(run))).toBe(5);
    expect(run.commits).toHaveLength(1);
  });

  it("says when nothing is found and when the object is not a line", () => {
    const circle: NewEntity = { type: "circle", layer: "0", style: BY_LAYER, c: [20, 0], r: 2 };
    const run = runCommand(createDimAlignedCommand(), withEntities([line345, circle]));
    run.type("");
    run.click([10, 10]);
    expect(run.prompt()).toBe("Nothing found there. Select object");
    run.click([22, 0]);
    expect(run.prompt()).toBe("Select a line or a straight polyline segment. Select object");
  });
});

describe("picking on a locked layer", () => {
  it("measures an object on a locked layer and adds the dimension on the current layer", () => {
    const d = upsertLayer(commandDrawing(), {
      name: "Locked",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: true,
    });
    const run = runCommand(
      createDimAlignedCommand(),
      addEntities(d, [{ ...line345, layer: "Locked" }]).drawing,
    );
    run.type("");
    run.click([1.5, 2]);
    run.click([-4, 3]);
    expect(measureDimension(lastDim(run))).toBe(5);
    expect(run.drawing().entities.at(-1)?.layer).toBe("Layer 1");
  });
});

describe("DIMLINEAR", () => {
  it("chooses horizontal or vertical from where the dimension line goes", () => {
    const above = runCommand(createDimLinearCommand());
    above.click([0, 0]);
    above.click([10, 5]);
    expect(above.prompt()).toBe("Dimension line location or [Horizontal/Vertical/Rotated]");
    above.click([5, 10]);
    expect(lastDim(above)).toMatchObject({ kind: "linear", rotation: 0, at: [5, 10] });
    expect(measureDimension(lastDim(above))).toBe(10);
    const right = runCommand(createDimLinearCommand());
    right.click([0, 0]);
    right.click([10, 5]);
    right.click([15, 2]);
    expect(lastDim(right)).toMatchObject({ rotation: Math.PI / 2 });
    expect(measureDimension(lastDim(right))).toBeCloseTo(5, 12);
  });

  it("forces the direction with V, H or R", () => {
    const vertical = runCommand(createDimLinearCommand());
    vertical.click([0, 0]);
    vertical.click([10, 5]);
    vertical.type("V");
    vertical.click([5, 10]);
    expect(lastDim(vertical)).toMatchObject({ rotation: Math.PI / 2 });
    const rotated = runCommand(createDimLinearCommand());
    rotated.click([0, 0]);
    rotated.click([10, 5]);
    rotated.type("R");
    expect(rotated.prompt()).toBe("Dimension line angle");
    rotated.type("30");
    rotated.click([5, 10]);
    const dim = lastDim(rotated);
    if (dim.kind !== "linear") throw new Error("not linear");
    expect(Math.abs(dim.rotation - Math.PI / 6)).toBeLessThan(1e-12);
    expect(rotated.commits.map((c) => c.label)).toEqual(["DIMLINEAR"]);
  });
});

describe("DIMANGULAR", () => {
  const x: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [10, 0] };
  const y: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [0, 10] };

  it("measures between two picked lines in the sector holding the arc location", () => {
    const run = runCommand(createDimAngularCommand(), withEntities([x, y]));
    expect(run.prompt()).toBe("Select first line or <specify vertex>");
    run.click([5, 0.1]);
    expect(run.prompt()).toBe("Select second line");
    run.click([0.1, 5]);
    expect(run.prompt()).toBe("Arc location");
    run.click([3, 3]);
    const dim = lastDim(run);
    expect(dim).toMatchObject({ kind: "angular", vertex: [0, 0], p1: [10, 0], p2: [0, 10] });
    expect(measureDimension(dim)).toBe(Math.PI / 2);
    expect(run.commits.map((c) => c.label)).toEqual(["DIMANGULAR"]);
    const other = runCommand(createDimAngularCommand(), withEntities([x, y]));
    other.click([5, 0.1]);
    other.click([0.1, 5]);
    other.click([-3, 3]);
    const sideways = lastDim(other);
    if (sideways.kind !== "angular") throw new Error("not angular");
    expect(sideways.p1).toEqual([0, 10]);
    expect(sideways.p2[0]).toBeCloseTo(-3 * Math.SQRT2, 12);
    expect(sideways.p2[1]).toBe(0);
    expect(measureDimension(lastDim(other))).toBeCloseTo(Math.PI / 2, 12);
  });

  it("measures the two lower sectors, wrapping past east", () => {
    const left = runCommand(createDimAngularCommand(), withEntities([x, y]));
    left.click([5, 0.1]);
    left.click([0.1, 5]);
    left.click([-3, -3]);
    const a = lastDim(left);
    if (a.kind !== "angular") throw new Error("not angular");
    expect(a.p1[0]).toBeCloseTo(-3 * Math.SQRT2, 12);
    expect(a.p2[1]).toBeCloseTo(-3 * Math.SQRT2, 12);
    expect(measureDimension(a)).toBeCloseTo(Math.PI / 2, 12);
    const right = runCommand(createDimAngularCommand(), withEntities([x, y]));
    right.click([5, 0.1]);
    right.click([0.1, 5]);
    right.click([3, -3]);
    const b = lastDim(right);
    if (b.kind !== "angular") throw new Error("not angular");
    expect(b.p1[1]).toBeCloseTo(-3 * Math.SQRT2, 12);
    expect(b.p2).toEqual([10, 0]);
    expect(measureDimension(b)).toBeCloseTo(Math.PI / 2, 12);
  });

  it("refuses parallel lines", () => {
    const z: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 5], b: [10, 5] };
    const run = runCommand(createDimAngularCommand(), withEntities([x, z]));
    run.click([5, 0]);
    run.click([5, 5]);
    expect(run.prompt()).toBe("The lines are parallel. Select second line");
  });

  it("measures from the vertex for the second point and refuses a zero angle", () => {
    const run = runCommand(createDimAngularCommand());
    run.type("");
    run.click([0, 0]);
    run.click([1, 0]);
    expect(run.io.lastPoint).toEqual([0, 0]);
    run.click([2, 0]);
    expect(run.prompt()).toBe("The angle is zero. Second angle end point");
  });

  it("measures from a vertex and two points, taking the side of the arc location", () => {
    const run = runCommand(createDimAngularCommand());
    run.type("");
    expect(run.prompt()).toBe("Angle vertex");
    run.click([0, 0]);
    run.click([1, 0]);
    run.click([0, 1]);
    run.click([-1, -1]);
    const dim = lastDim(run);
    expect(dim).toMatchObject({ vertex: [0, 0], p1: [0, 1], p2: [1, 0], at: [-1, -1] });
    expect(measureDimension(dim)).toBeCloseTo((3 * Math.PI) / 2, 12);
  });
});

describe("DIMRADIUS and DIMDIAMETER", () => {
  const circle: NewEntity = { type: "circle", layer: "0", style: BY_LAYER, c: [0, 0], r: 5 };

  it("dimensions a picked circle towards the location", () => {
    const run = runCommand(createDimRadiusCommand(), withEntities([circle, line345]));
    expect(run.prompt()).toBe("Select arc or circle");
    run.click([0, 5.2]);
    expect(run.prompt()).toBe("Dimension line location");
    run.click([6, 8]);
    const dim = lastDim(run);
    expect(dim).toMatchObject({ kind: "radius", c: [0, 0], r: 5, text: null });
    if (dim.kind !== "radius") throw new Error("not radius");
    expect(dim.angle).toBe(Math.atan2(8, 6));
    expect(run.commits.map((c) => c.label)).toEqual(["DIMRADIUS"]);
    const d = runCommand(createDimDiameterCommand(), withEntities([circle]));
    d.click([5.1, 0]);
    d.click([-1, -1]);
    expect(measureDimension(lastDim(d))).toBe(10);
    const dd = lastDim(d);
    if (dd.kind !== "diameter") throw new Error("not diameter");
    expect(dd.angle).toBeCloseTo((5 * Math.PI) / 4, 12);
    expect(d.commits.map((c) => c.label)).toEqual(["DIMDIAMETER"]);
  });

  it("dimensions an arc segment of a polyline", () => {
    const pl: NewEntity = {
      type: "polyline",
      layer: "0",
      style: BY_LAYER,
      vertices: [
        { p: [0, 0], bulge: 1 },
        { p: [10, 0], bulge: 0 },
      ],
      closed: false,
    };
    const run = runCommand(createDimRadiusCommand(), withEntities([pl]));
    run.click([5, -5.1]);
    run.click([5, -9]);
    const dim = lastDim(run);
    if (dim.kind !== "radius") throw new Error("not radius");
    expect(Math.abs(dim.r - 5)).toBeLessThan(1e-12);
    expect(Math.hypot(dim.c[0] - 5, dim.c[1])).toBeLessThan(1e-12);
  });

  it("refuses a line", () => {
    const run = runCommand(createDimRadiusCommand(), withEntities([line345]));
    run.click([1.5, 2]);
    expect(run.prompt()).toBe("Select an arc or a circle. Select arc or circle");
  });
});
