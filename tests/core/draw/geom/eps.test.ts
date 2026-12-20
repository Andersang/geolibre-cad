import { describe, expect, it } from "vitest";
import { EPS, near, nearPt } from "../../../../src/core/draw/geom/eps";

describe("eps", () => {
  it("uses a 1e-6 m tolerance", () => {
    expect(EPS).toBe(1e-6);
  });

  it("compares numbers within the tolerance", () => {
    expect(near(1, 1 + 5e-7)).toBe(true);
    expect(near(1, 1 + 2e-6)).toBe(false);
    expect(near(1, 1.05, 0.1)).toBe(true);
  });

  it("compares points by distance", () => {
    expect(nearPt([0, 0], [6e-7, 6e-7])).toBe(true);
    expect(nearPt([0, 0], [8e-7, 8e-7])).toBe(false);
    expect(nearPt([0, 0], [3, 4], 5)).toBe(true);
  });
});
