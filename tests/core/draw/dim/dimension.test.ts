import { describe, expect, it } from "vitest";
import {
  dimensionDisplay,
  dimensionText,
  measureDimension,
} from "../../../../src/core/draw/dim/dimension";
import { DEFAULT_DIM_STYLE } from "../../../../src/core/draw/model";
import {
  applyToEntity,
  compose,
  mirrorAcross,
  rotationAbout,
  scaleAbout,
} from "../../../../src/core/draw/geom/transform";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import type { DimensionDef, DimStyle } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";

const TOL = 1e-9;
const style: DimStyle = { ...DEFAULT_DIM_STYLE, decimals: 4 };

/**
 * Asserts two points coincide.
 * @param a - The actual point.
 * @param b - The expected point.
 * @param tol - The tolerance in metres.
 */
function expectPt(a: Vec2 | undefined, b: Vec2, tol = TOL): void {
  expect(a).toBeDefined();
  expect(Math.abs((a?.[0] ?? NaN) - b[0])).toBeLessThanOrEqual(tol);
  expect(Math.abs((a?.[1] ?? NaN) - b[1])).toBeLessThanOrEqual(tol);
}

/**
 * Gives the length of a two-point line.
 * @param l - The line.
 * @returns Its length.
 */
function len(l: Vec2[] | undefined): number {
  const a = l?.[0] ?? [NaN, NaN];
  const b = l?.[1] ?? [NaN, NaN];
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

describe("measureDimension", () => {
  const aligned: DimensionDef = { kind: "aligned", p1: [0, 0], p2: [3, 4], at: [0, 5], text: null };

  it("measures aligned along p1 to p2", () => {
    expect(measureDimension(aligned)).toBeCloseTo(5, 9);
  });

  it("measures linear along its rotation", () => {
    const l = (rotation: number): DimensionDef => ({
      kind: "linear",
      p1: [0, 0],
      p2: [3, 4],
      at: [0, 5],
      rotation,
      text: null,
    });
    expect(measureDimension(l(0))).toBeCloseTo(3, 9);
    expect(measureDimension(l(Math.PI / 2))).toBeCloseTo(4, 9);
    expect(measureDimension(l(Math.PI / 4))).toBeCloseTo(7 / Math.SQRT2, 9);
  });

  it("measures the counter-clockwise sweep between the angular rays", () => {
    const a = (p1: Vec2, p2: Vec2): DimensionDef => ({
      kind: "angular",
      vertex: [0, 0],
      p1,
      p2,
      at: [2, 2],
      text: null,
    });
    expect(measureDimension(a([1, 0], [0, 1]))).toBeCloseTo(Math.PI / 2, 9);
    expect(measureDimension(a([0, 1], [1, 0]))).toBeCloseTo((3 * Math.PI) / 2, 9);
  });

  it("measures a radius as r and a diameter as 2r", () => {
    const r: DimensionDef = { kind: "radius", c: [1, 1], r: 7.5, angle: 0.3, text: null };
    expect(measureDimension(r)).toBe(7.5);
    expect(measureDimension({ ...r, kind: "diameter" })).toBe(15);
  });

  it("is precise at UTM coordinates", () => {
    const p1: Vec2 = [372000.123, 142500.456];
    const p2: Vec2 = [372003.123, 142504.456];
    const at: Vec2 = [372000, 142510];
    expect(measureDimension({ kind: "aligned", p1, p2, at, text: null })).toBeCloseTo(5, 6);
    expect(measureDimension({ kind: "linear", p1, p2, at, rotation: 0, text: null })).toBeCloseTo(
      3,
      6,
    );
  });
});

describe("dimensionText", () => {
  it("formats each kind", () => {
    const lin: DimensionDef = {
      kind: "linear",
      p1: [0, 0],
      p2: [12.345, 0],
      at: [0, 1],
      rotation: 0,
      text: null,
    };
    expect(dimensionText(lin, DEFAULT_DIM_STYLE)).toBe("12.345");
    const ang: DimensionDef = {
      kind: "angular",
      vertex: [0, 0],
      p1: [1, 0],
      p2: [0, 1],
      at: [2, 2],
      text: null,
    };
    expect(dimensionText(ang, style)).toBe("90.0000°");
    expect(dimensionText(ang, { ...style, decimals: 3 })).toBe("90.000°");
    const rad: DimensionDef = { kind: "radius", c: [0, 0], r: 7.5, angle: 0, text: null };
    expect(dimensionText(rad, DEFAULT_DIM_STYLE)).toBe("R7.500");
    expect(dimensionText({ ...rad, kind: "diameter" }, DEFAULT_DIM_STYLE)).toBe("Ø15.000");
  });

  it("shows an override as is", () => {
    const d: DimensionDef = { kind: "aligned", p1: [0, 0], p2: [3, 4], at: [0, 1], text: "EQ" };
    expect(dimensionText(d, DEFAULT_DIM_STYLE)).toBe("EQ");
  });
});

describe("dimensionDisplay", () => {
  it("scales paper millimetres by the drawing scale", () => {
    const d: DimensionDef = { kind: "aligned", p1: [0, 0], p2: [10, 0], at: [0, 3], text: null };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 500);
    expect(out.text.height).toBeCloseTo(1.25, 9);
    expect(out.text.value).toBe("10.000");
  });

  it("lays out a horizontal linear dimension", () => {
    const d: DimensionDef = {
      kind: "linear",
      p1: [0, 0],
      p2: [10, 2],
      at: [5, 5],
      rotation: 0,
      text: null,
    };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 500);
    expect(out.lines).toHaveLength(3);
    const [ext1, ext2, dimLine] = out.lines;
    // 1.25 mm * 0.5 = 0.625 m offset, 0.625 m beyond.
    expectPt(ext1?.[0], [0, 0.625]);
    expectPt(ext1?.[1], [0, 5.625]);
    expectPt(ext2?.[0], [10, 2.625]);
    expectPt(ext2?.[1], [10, 5.625]);
    expectPt(dimLine?.[0], [0, 5]);
    expectPt(dimLine?.[1], [10, 5]);
    expect(out.text.rotation).toBeCloseTo(0, 9);
    expectPt(out.text.at, [5, 5 + 0.625]);
  });

  it("draws arrows as triangles of the scaled length with tips on the extension lines", () => {
    const d: DimensionDef = { kind: "aligned", p1: [0, 0], p2: [10, 0], at: [0, 3], text: null };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 500);
    expect(out.arrows).toHaveLength(2);
    const [a1, a2] = out.arrows;
    expectPt(a1?.[0], [0, 3]);
    expectPt(a2?.[0], [10, 3]);
    expectPt(a1?.[1], [1.25, 3 + 1.25 / 6]);
    expectPt(a1?.[2], [1.25, 3 - 1.25 / 6]);
    expectPt(a2?.[1], [8.75, 3 - 1.25 / 6]);
    for (const tri of out.arrows) expect(tri).toHaveLength(3);
  });

  it("omits an extension line whose length is not positive", () => {
    const d: DimensionDef = { kind: "aligned", p1: [0, 0], p2: [10, 0], at: [0, 0.1], text: null };
    const out = dimensionDisplay(d, { ...DEFAULT_DIM_STYLE, extBeyond: 0 }, 1000);
    // offset 1.25 m exceeds the 0.1 m gap: both extension lines vanish.
    expect(out.lines).toHaveLength(1);
  });

  it("keeps text readable and puts it away from the measured points", () => {
    const d: DimensionDef = { kind: "aligned", p1: [10, 0], p2: [0, 0], at: [0, -3], text: null };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000);
    expect(out.text.rotation).toBeCloseTo(0, 9);
    expectPt(out.text.at, [5, -3 - 1.25]);
    const up: DimensionDef = { kind: "aligned", p1: [0, 0], p2: [0, 10], at: [3, 0], text: null };
    expect(dimensionDisplay(up, DEFAULT_DIM_STYLE, 1000).text.rotation).toBeCloseTo(Math.PI / 2, 9);
  });

  it("keeps the dimension line parallel for aligned with a perpendicular offset", () => {
    const d: DimensionDef = { kind: "aligned", p1: [0, 0], p2: [3, 4], at: [10, 0], text: null };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000);
    expect(out.lines).toHaveLength(3);
    const dimLine = out.lines[2];
    expect(len(dimLine)).toBeCloseTo(5, 9);
    // The line through (10,0) along (0.6,0.8), 8 m from the measured points.
    expectPt(dimLine?.[0], [6.4, -4.8]);
    expectPt(dimLine?.[1], [9.4, -0.8]);
  });

  it("is precise at UTM coordinates", () => {
    const p1: Vec2 = [372000, 142500];
    const d: DimensionDef = {
      kind: "aligned",
      p1,
      p2: [372003, 142504],
      at: [372000, 142510],
      text: null,
    };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000);
    expect(out.lines).toHaveLength(3);
    expect(len(out.lines[2])).toBeCloseTo(5, 6);
    expectPt(out.lines[0]?.[0], [372000 - 1.25 * 0.8, 142500 + 1.25 * 0.6], 1e-6);
  });

  it("draws an angular dimension as an arc with an arrow at each end", () => {
    const d: DimensionDef = {
      kind: "angular",
      vertex: [0, 0],
      p1: [4, 0],
      p2: [0, 4],
      at: [3, 0],
      text: null,
    };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000);
    expect(out.text.value).toBe("90.000°");
    expectPt(out.arrows[0]?.[0], [3, 0]);
    expectPt(out.arrows[1]?.[0], [0, 3]);
    expectPt(out.text.at, [4.25 * Math.SQRT1_2, 4.25 * Math.SQRT1_2]);
    const arc = out.lines.find((l) => l.length > 2);
    expect(arc).toBeDefined();
    for (const p of arc ?? []) expect(Math.hypot(p[0], p[1])).toBeCloseTo(3, 9);
    expectPt(arc?.[0], [3, 0]);
    expectPt(arc?.[arc.length - 1], [0, 3]);
  });

  it("draws radius and diameter dimensions", () => {
    const r: DimensionDef = { kind: "radius", c: [1, 1], r: 5, angle: Math.PI / 2, text: null };
    const rd = dimensionDisplay(r, DEFAULT_DIM_STYLE, 1000);
    expect(rd.lines).toHaveLength(1);
    expectPt(rd.lines[0]?.[0], [1, 1]);
    // Text just beyond the rim, shifted 1.25 m along the readable normal (-1, 0).
    expectPt(rd.text.at, [1 - 1.25, 1 + 5 + 2.5]);
    expectPt(rd.lines[0]?.[1], [1, 6]);
    expectPt(rd.arrows[0]?.[0], [1, 6]);
    expect(rd.text.value).toBe("R5.000");
    const dd = dimensionDisplay({ ...r, kind: "diameter" }, DEFAULT_DIM_STYLE, 1000);
    expect(dd.lines).toHaveLength(1);
    expectPt(dd.lines[0]?.[0], [1, -4]);
    expectPt(dd.lines[0]?.[1], [1, 6]);
    expect(dd.arrows).toHaveLength(2);
    expectPt(dd.arrows[0]?.[0], [1, -4]);
    expectPt(dd.arrows[1]?.[0], [1, 6]);
    expect(dd.text.value).toBe("Ø10.000");
  });

  it("offsets angular text outward from the arc, also for a reflex sweep", () => {
    for (const [p1, p2] of [
      [
        [4, 0],
        [0, 4],
      ],
      [
        [0, 4],
        [4, 0],
      ],
    ] as const) {
      const d: DimensionDef = { kind: "angular", vertex: [1, 1], p1, p2, at: [4, 1], text: null };
      const out = dimensionDisplay(
        { ...d, p1: [p1[0] + 1, p1[1] + 1], p2: [p2[0] + 1, p2[1] + 1] },
        DEFAULT_DIM_STYLE,
        1000,
      );
      const a1 = Math.atan2(p1[1], p1[0]);
      const sweep = measureDimension({ ...d, p1, p2, vertex: [0, 0] });
      const mid = a1 + sweep / 2;
      expectPt(out.text.at, [1 + 4.25 * Math.cos(mid), 1 + 4.25 * Math.sin(mid)]);
      expect(Math.abs(out.text.rotation)).toBeLessThanOrEqual(Math.PI / 2);
    }
  });

  it("draws angular extension lines inward and outward of the arc", () => {
    const d: DimensionDef = {
      kind: "angular",
      vertex: [0, 0],
      p1: [2, 0],
      p2: [0, 8],
      at: [5, 0],
      text: null,
    };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000);
    const straight = out.lines.filter((l) => l.length === 2);
    expect(straight).toHaveLength(2);
    // p1 inside the arc: 2 + 1.25 to 5 + 1.25 along +x.
    expectPt(straight[0]?.[0], [3.25, 0]);
    expectPt(straight[0]?.[1], [6.25, 0]);
    // p2 outside the arc: 8 - 1.25 to 5 - 1.25 along +y.
    expectPt(straight[1]?.[0], [0, 6.75]);
    expectPt(straight[1]?.[1], [0, 3.75]);
  });

  it("handles linear with the dimension line on the other side", () => {
    const d: DimensionDef = {
      kind: "linear",
      p1: [0, 0],
      p2: [10, 2],
      at: [5, -5],
      rotation: 0,
      text: null,
    };
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000);
    expect(out.lines).toHaveLength(3);
    expectPt(out.lines[0]?.[0], [0, -1.25]);
    expectPt(out.lines[0]?.[1], [0, -6.25]);
    expectPt(out.text.at, [5, -5 - 1.25]);
  });

  it("skips a zero-length dimension line and its arrows", () => {
    const d: DimensionDef = {
      kind: "linear",
      p1: [0, 0],
      p2: [0, 5],
      at: [2, 0],
      rotation: 0,
      text: null,
    };
    expect(measureDimension(d)).toBe(0);
    const out = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000);
    expect(out.arrows).toHaveLength(0);
    expect(out.lines.every((l) => len(l) > 1)).toBe(true);
    // p1 lies on the dimension line, so its extension line has no length and is omitted.
    expect(out.lines).toHaveLength(1);
    expect(out.text.value).toBe("0.000");
  });

  it("keeps text readable through a full turn of directions", () => {
    for (let i = 0; i < 72; i++) {
      const a = (i * Math.PI) / 36;
      const d: DimensionDef = {
        kind: "aligned",
        p1: [0, 0],
        p2: [10 * Math.cos(a), 10 * Math.sin(a)],
        at: [0, 0],
        text: null,
      };
      const r = dimensionDisplay(d, DEFAULT_DIM_STYLE, 1000).text.rotation;
      expect(r).toBeGreaterThan(-Math.PI / 2);
      expect(r).toBeLessThanOrEqual(Math.PI / 2);
    }
  });

  it("keeps measured values through mirror, rotate and scale", () => {
    const t = compose(
      compose(mirrorAcross([0, 0], [1, 1]), rotationAbout([1, 2], 0.7)),
      scaleAbout([3, 3], 2),
    );
    const base = { id: "e1", layer: "0", style: BY_LAYER };
    const check = (dim: DimensionDef, factor: number): void => {
      const out = applyToEntity({ ...base, type: "dimension", dim }, t);
      if (out.type !== "dimension") throw new Error("not a dimension");
      expect(measureDimension(out.dim)).toBeCloseTo(measureDimension(dim) * factor, 9);
    };
    check({ kind: "aligned", p1: [0, 0], p2: [3, 4], at: [0, 5], text: null }, 2);
    check({ kind: "angular", vertex: [0, 0], p1: [1, 0], p2: [0, 2], at: [2, 2], text: null }, 1);
    check({ kind: "radius", c: [1, 1], r: 7.5, angle: 0.3, text: null }, 2);
    check({ kind: "diameter", c: [1, 1], r: 7.5, angle: 0.3, text: null }, 2);
  });
});
