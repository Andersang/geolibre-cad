import { describe, expect, it } from "vitest";
import { formatAngle, formatLength, parseInput } from "../../../../src/core/draw/input/parse";

describe("parseInput", () => {
  it("parses an absolute point exactly at projected scale", () => {
    expect(parseInput("372000.125,142500.875", null)).toEqual({
      kind: "point",
      p: [372000.125, 142500.875],
    });
    expect(parseInput("372000.5,142500.25", null)).toEqual({
      kind: "point",
      p: [372000.5, 142500.25],
    });
  });

  it("treats a comma as the coordinate separator, never a decimal mark", () => {
    expect(parseInput("3,5", null)).toEqual({ kind: "point", p: [3, 5] });
  });

  it("resolves relative points against the last point", () => {
    expect(parseInput("@3,4", [1, 1])).toEqual({ kind: "point", p: [4, 5] });
    expect(parseInput("@-3.5,+2", [10, 10])).toEqual({ kind: "point", p: [6.5, 12] });
  });

  it("tolerates spaces and signs", () => {
    expect(parseInput(" @ 3 , 4 ", [1, 1])).toEqual({ kind: "point", p: [4, 5] });
    expect(parseInput("  -3.5 , +2 ", null)).toEqual({ kind: "point", p: [-3.5, 2] });
  });

  it("resolves polar points with degrees in and metres out", () => {
    const up = parseInput("@5<90", [0, 0]);
    expect(up.kind).toBe("point");
    if (up.kind === "point") {
      expect(up.p[0]).toBeCloseTo(0, 12);
      expect(up.p[1]).toBeCloseTo(5, 12);
    }
    const down = parseInput("@5<-90", [0, 0]);
    expect(down.kind).toBe("point");
    if (down.kind === "point") {
      expect(down.p[0]).toBeCloseTo(0, 12);
      expect(down.p[1]).toBeCloseTo(-5, 12);
    }
  });

  it("parses a bare number as a distance", () => {
    expect(parseInput("12.5", null)).toEqual({ kind: "distance", value: 12.5 });
    expect(parseInput("-3.5", null)).toEqual({ kind: "distance", value: -3.5 });
    expect(parseInput("+2", null)).toEqual({ kind: "distance", value: 2 });
    expect(parseInput(" .5 ", null)).toEqual({ kind: "distance", value: 0.5 });
  });

  it("parses <deg as an angle in radians", () => {
    const r = parseInput("<45", null);
    expect(r.kind).toBe("angle");
    if (r.kind === "angle") {
      expect(r.value).toBeCloseTo(Math.PI / 4, 12);
    }
  });

  it("upper-cases keywords", () => {
    expect(parseInput("c", null)).toEqual({ kind: "keyword", value: "C" });
    expect(parseInput(" undo ", null)).toEqual({ kind: "keyword", value: "UNDO" });
    expect(parseInput("Arc", null)).toEqual({ kind: "keyword", value: "ARC" });
  });

  it("returns empty for Enter", () => {
    expect(parseInput("", null)).toEqual({ kind: "empty" });
    expect(parseInput("   ", null)).toEqual({ kind: "empty" });
  });

  it("errors on relative input without a previous point", () => {
    expect(parseInput("@3,4", null)).toEqual({ kind: "error", message: "No previous point." });
    expect(parseInput("@5<90", null)).toEqual({ kind: "error", message: "No previous point." });
  });

  it("errors on non-numeric and non-finite values", () => {
    const bad = { kind: "error", message: "Invalid input." };
    expect(parseInput("1e400,0", null)).toEqual(bad);
    expect(parseInput("12m", null)).toEqual(bad);
    expect(parseInput("3,x", null)).toEqual(bad);
    expect(parseInput("<abc", null)).toEqual(bad);
    expect(parseInput("@3", [0, 0])).toEqual(bad);
    expect(parseInput("1,2,3", null)).toEqual(bad);
  });
});

describe("parseInput, AutoCAD forms", () => {
  it("parses an unprefixed polar entry from the origin, ignoring the last point", () => {
    expect(parseInput("5<90", null)).toEqual({ kind: "point", p: [0, 5] });
    expect(parseInput(" 5 < 180 ", [3, 3])).toEqual({ kind: "point", p: [-5, 0] });
    const slanted = parseInput("2<30", [7, 7]);
    expect(slanted.kind).toBe("point");
    if (slanted.kind === "point") {
      expect(slanted.p[0]).toBeCloseTo(Math.sqrt(3), 12);
      expect(slanted.p[1]).toBeCloseTo(1, 12);
    }
  });

  it("gives exact results for polar angles that are multiples of 90 degrees", () => {
    expect(parseInput("@5<90", [0, 0])).toEqual({ kind: "point", p: [0, 5] });
    expect(parseInput("@5<-90", [0, 0])).toEqual({ kind: "point", p: [0, -5] });
    expect(parseInput("@5<180", [1, 1])).toEqual({ kind: "point", p: [-4, 1] });
    expect(parseInput("@5<270", [0, 0])).toEqual({ kind: "point", p: [0, -5] });
    expect(parseInput("@2<450", [0, 0])).toEqual({ kind: "point", p: [0, 2] });
    expect(parseInput("@-5<0", [0, 0])).toEqual({ kind: "point", p: [-5, 0] });
    expect(parseInput("@5<90", [372000.5, 142500.25])).toEqual({
      kind: "point",
      p: [372000.5, 142505.25],
    });
  });

  it("takes a bare @ as the last point", () => {
    expect(parseInput("@", [2, 3])).toEqual({ kind: "point", p: [2, 3] });
    expect(parseInput(" @ ", [2, 3])).toEqual({ kind: "point", p: [2, 3] });
    expect(parseInput("@", null)).toEqual({ kind: "error", message: "No previous point." });
  });

  it("asks for @ in front when it appears elsewhere", () => {
    const misplaced = { kind: "error", message: "Use @ for relative entry." };
    expect(parseInput("3,4@", [0, 0])).toEqual(misplaced);
    expect(parseInput("5<90@", [0, 0])).toEqual(misplaced);
    expect(parseInput("3@4", [0, 0])).toEqual(misplaced);
  });

  it("rejects malformed polar entries", () => {
    const bad = { kind: "error", message: "Invalid input." };
    expect(parseInput("5<", null)).toEqual(bad);
    expect(parseInput("5<x", null)).toEqual(bad);
    expect(parseInput("5<1<2", null)).toEqual(bad);
    expect(parseInput("@5<", [0, 0])).toEqual(bad);
  });
});

describe("parseInput, review fixes", () => {
  it("accepts digit-led option keywords such as 2P and 3P", () => {
    expect(parseInput("2P", null)).toEqual({ kind: "keyword", value: "2P" });
    expect(parseInput("3p", null)).toEqual({ kind: "keyword", value: "3P" });
    expect(parseInput("TTR", null)).toEqual({ kind: "keyword", value: "TTR" });
    expect(parseInput("12m", null)).toEqual({ kind: "error", message: "Invalid input." });
    expect(parseInput("2", null)).toEqual({ kind: "distance", value: 2 });
  });

  it("never returns -0 in a point", () => {
    const r = parseInput("-0,5", null);
    expect(r.kind).toBe("point");
    if (r.kind === "point") expect(Object.is(r.p[0], -0)).toBe(false);
    const rel = parseInput("@-0,5", [-0, 0]);
    expect(rel.kind).toBe("point");
    if (rel.kind === "point") expect(Object.is(rel.p[0], -0)).toBe(false);
  });

  it("reads the Unicode minus sign as a minus", () => {
    expect(parseInput("\u22125,3", null)).toEqual({ kind: "point", p: [-5, 3] });
    expect(parseInput("@\u22122,0", [1, 1])).toEqual({ kind: "point", p: [-1, 1] });
    expect(parseInput("\u22122.5", null)).toEqual({ kind: "distance", value: -2.5 });
  });
});

describe("formatLength", () => {
  it("fixes the decimals", () => {
    expect(formatLength(12.5, 3)).toBe("12.500");
    expect(formatLength(-0.0001, 3)).toBe("0.000");
  });
});

describe("formatAngle", () => {
  it("converts radians to degrees with a degree sign", () => {
    expect(formatAngle(Math.PI / 6, 4)).toBe("30.0000°");
    expect(formatAngle(-1e-12, 4)).toBe("0.0000°");
  });
});

describe("parseInput, coordinates that overflow", () => {
  it("refuses a relative entry whose point is not finite", () => {
    const message = "The result has coordinates that are too large.";
    expect(parseInput("@1e308,0", [1e308, 0])).toEqual({ kind: "error", message });
    expect(parseInput("@1e308<0", [1e308, 5])).toEqual({ kind: "error", message });
  });
});
