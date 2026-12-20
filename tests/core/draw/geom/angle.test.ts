import { describe, expect, it } from "vitest";
import { normAngle } from "../../../../src/core/draw/geom/angle";

describe("normAngle", () => {
  it("maps angles into [0, 2π)", () => {
    expect(normAngle(0)).toBe(0);
    expect(normAngle(-0.5)).toBeCloseTo(2 * Math.PI - 0.5, 12);
    expect(normAngle(7)).toBeCloseTo(7 - 2 * Math.PI, 12);
    expect(normAngle(2 * Math.PI)).toBe(0);
  });

  it("never returns exactly 2π for a tiny negative angle", () => {
    expect(normAngle(-1e-17)).toBe(0);
  });
});
