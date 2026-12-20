import { describe, expect, it } from "vitest";
import { DrawOpError } from "../../../src/core/draw/errors";
import { areaPerimeter, distance } from "../../../src/core/draw/inquiry";
import type { DrawEntity } from "../../../src/core/draw/types";
import { BY_LAYER } from "../../helpers/draw-fixtures";

const base = { id: "e1", layer: "0", style: BY_LAYER };

describe("distance", () => {
  it("measures the straight distance", () => {
    expect(distance([0, 0], [3, 4])).toBe(5);
  });
});

describe("areaPerimeter", () => {
  it("measures a circle", () => {
    const c: DrawEntity = { ...base, type: "circle", c: [5, 5], r: 1 };
    const out = areaPerimeter(c);
    expect(out.area).toBeCloseTo(Math.PI, 9);
    expect(out.perimeter).toBeCloseTo(2 * Math.PI, 9);
  });

  it("measures a closed polyline whatever its winding", () => {
    const sq = (vs: [number, number][]): DrawEntity => ({
      ...base,
      type: "polyline",
      closed: true,
      vertices: vs.map(([x, y]) => ({ p: [x, y], bulge: 0 })),
    });
    const ccw = areaPerimeter(
      sq([
        [0, 0],
        [4, 0],
        [4, 3],
        [0, 3],
      ]),
    );
    expect(ccw.area).toBeCloseTo(12, 9);
    expect(ccw.perimeter).toBeCloseTo(14, 9);
    const cw = areaPerimeter(
      sq([
        [0, 0],
        [0, 3],
        [4, 3],
        [4, 0],
      ]),
    );
    expect(cw.area).toBeCloseTo(12, 9);
  });

  it("includes bulges", () => {
    // Two vertices joined by two semicircles form a circle of diameter 2.
    const e: DrawEntity = {
      ...base,
      type: "polyline",
      closed: true,
      vertices: [
        { p: [0, 0], bulge: 1 },
        { p: [2, 0], bulge: 1 },
      ],
    };
    const out = areaPerimeter(e);
    expect(out.area).toBeCloseTo(Math.PI, 9);
    expect(out.perimeter).toBeCloseTo(2 * Math.PI, 9);
  });

  it("measures a hatch subtracting hole areas and adding hole perimeters", () => {
    const h: DrawEntity = {
      ...base,
      type: "hatch",
      pattern: "ANSI31",
      scale: 1,
      angle: 0,
      loops: [
        [
          { p: [0, 0], bulge: 0 },
          { p: [10, 0], bulge: 0 },
          { p: [10, 10], bulge: 0 },
          { p: [0, 10], bulge: 0 },
        ],
        [
          { p: [2, 2], bulge: 0 },
          { p: [2, 4], bulge: 0 },
          { p: [4, 4], bulge: 0 },
          { p: [4, 2], bulge: 0 },
        ],
      ],
    };
    const out = areaPerimeter(h);
    expect(out.area).toBeCloseTo(96, 9);
    expect(out.perimeter).toBeCloseTo(48, 9);
  });

  it("refuses anything else", () => {
    const open: DrawEntity = {
      ...base,
      type: "polyline",
      closed: false,
      vertices: [
        { p: [0, 0], bulge: 0 },
        { p: [1, 0], bulge: 0 },
      ],
    };
    expect(() => areaPerimeter(open)).toThrow(DrawOpError);
    const others: DrawEntity[] = [
      { ...base, type: "arc", c: [0, 0], r: 1, start: 0, end: 1 },
      { ...base, type: "text", at: [0, 0], height: 1, rotation: 0, text: "t" },
      {
        ...base,
        type: "dimension",
        dim: { kind: "radius", c: [0, 0], r: 1, angle: 0, text: null },
      },
    ];
    for (const o of others) expect(() => areaPerimeter(o)).toThrow(DrawOpError);
    expect(() => areaPerimeter({ ...base, type: "line", a: [0, 0], b: [1, 1] })).toThrow(
      "Area needs a closed polyline, circle or hatch.",
    );
  });
});
