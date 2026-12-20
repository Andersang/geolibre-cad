import { describe, expect, it } from "vitest";
import { near9 } from "../../../helpers/geom-assert";
import { normAngle } from "../../../../src/core/draw/geom/angle";
import {
  applyToEntity,
  applyToPoint,
  compose,
  mirrorAcross,
  rotationAbout,
  scaleAbout,
  translation,
  type Similarity,
} from "../../../../src/core/draw/geom/transform";
import { DrawOpError } from "../../../../src/core/draw/errors";
import type { DrawEntity } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { mulberry32 } from "../../../helpers/prng";

const base = { id: "e1", layer: "0", style: BY_LAYER };
const arc: DrawEntity = { ...base, type: "arc", c: [3, 1], r: 2, start: 0.3, end: 2.1 };

/** Angular distance on the circle. */
function angleDiff(a: number, b: number): number {
  const d = normAngle(a - b);
  return Math.min(d, 2 * Math.PI - d);
}

describe("basic similarities", () => {
  it("moves points as expected", () => {
    expect(near9(applyToPoint([1, 2], translation(3, -1)), [4, 1])).toBe(true);
    expect(near9(applyToPoint([2, 1], rotationAbout([1, 1], Math.PI / 2)), [1, 2])).toBe(true);
    expect(near9(applyToPoint([2, 3], scaleAbout([1, 1], 2)), [3, 5])).toBe(true);
    expect(near9(applyToPoint([3, 0], mirrorAcross([0, 0], [1, 1])), [0, 3])).toBe(true);
    expect(near9(applyToPoint([2, 5], mirrorAcross([0, 1], [4, 1])), [2, -3])).toBe(true);
  });

  it("rejects a zero-length mirror line and a zero scale", () => {
    expect(() => mirrorAcross([1, 1], [1, 1])).toThrow(DrawOpError);
    expect(() => scaleAbout([0, 0], 0)).toThrow(DrawOpError);
  });
});

describe("applyToEntity", () => {
  it("rotates arc angles", () => {
    const out = applyToEntity(arc, rotationAbout([0, 0], Math.PI / 2));
    if (out.type !== "arc") throw new Error("expected an arc");
    expect(near9(out.c, [-1, 3])).toBe(true);
    expect(angleDiff(out.start, 0.3 + Math.PI / 2)).toBeLessThanOrEqual(1e-9);
    expect(angleDiff(out.end, 2.1 + Math.PI / 2)).toBeLessThanOrEqual(1e-9);
  });

  it("swaps arc start and end when mirroring", () => {
    const out = applyToEntity(arc, mirrorAcross([0, 0], [1, 0]));
    if (out.type !== "arc") throw new Error("expected an arc");
    expect(near9(out.c, [3, -1])).toBe(true);
    expect(angleDiff(out.start, 2 * Math.PI - 2.1)).toBeLessThanOrEqual(1e-9);
    expect(angleDiff(out.end, 2 * Math.PI - 0.3)).toBeLessThanOrEqual(1e-9);
  });

  it("negates bulges when mirroring", () => {
    const pl: DrawEntity = {
      ...base,
      type: "polyline",
      vertices: [
        { p: [0, 0], bulge: 0.5 },
        { p: [2, 0], bulge: 0 },
      ],
      closed: false,
    };
    const out = applyToEntity(pl, mirrorAcross([0, 0], [0, 1]));
    if (out.type !== "polyline") throw new Error("expected a polyline");
    expect(out.vertices.map((v) => v.bulge)).toEqual([-0.5, 0]);
    expect(near9(out.vertices[1]?.p ?? [0, 0], [-2, 0])).toBe(true);
  });

  it("scales radii and text height", () => {
    const k = scaleAbout([0, 0], 2);
    const out = applyToEntity(arc, k);
    if (out.type !== "arc") throw new Error("expected an arc");
    expect(out.r).toBeCloseTo(4, 12);
    const text = applyToEntity(
      { ...base, type: "text", at: [1, 1], height: 2.5, rotation: 0.5, text: "a" },
      k,
    );
    if (text.type !== "text") throw new Error("expected text");
    expect(text.height).toBeCloseTo(5, 12);
    expect(near9(text.at, [2, 2])).toBe(true);
    expect(text.rotation).toBeCloseTo(0.5, 12);
  });

  it("transforms every dimension point", () => {
    const t = translation(10, 20);
    const out = applyToEntity(
      {
        ...base,
        type: "dimension",
        dim: { kind: "angular", vertex: [0, 0], p1: [5, 0], p2: [0, 5], at: [3, 3], text: null },
      },
      t,
    );
    expect(out).toMatchObject({
      dim: { kind: "angular", vertex: [10, 20], p1: [15, 20], p2: [10, 25], at: [13, 23] },
    });
    const rad = applyToEntity(
      {
        ...base,
        type: "dimension",
        dim: { kind: "radius", c: [0, 0], r: 5, angle: 0.7, text: null },
      },
      scaleAbout([0, 0], 3),
    );
    expect(rad).toMatchObject({ dim: { kind: "radius", r: 15 } });
  });

  it("keeps mirrored text readable", () => {
    const text = (rotation: number): DrawEntity => ({
      ...base,
      type: "text",
      at: [2, 3],
      height: 1,
      rotation,
      text: "a",
    });
    const rotationOf = (e: DrawEntity): number => {
      if (e.type !== "text") throw new Error("expected text");
      return e.rotation;
    };
    const vertical = applyToEntity(text(0), mirrorAcross([0, 0], [0, 1]));
    expect(angleDiff(rotationOf(vertical), 0)).toBeLessThanOrEqual(1e-9);
    if (vertical.type !== "text") throw new Error("expected text");
    expect(near9(vertical.at, [-2, 3])).toBe(true);
    const horizontal = applyToEntity(text(0), mirrorAcross([0, 0], [1, 0]));
    expect(angleDiff(rotationOf(horizontal), 0)).toBeLessThanOrEqual(1e-9);
    // Reflects to exactly π/2 in theory; rounding must not flip it upside down.
    const line60 = mirrorAcross([0, 0], [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)]);
    const upright = applyToEntity(text(Math.PI / 6), line60);
    expect(angleDiff(rotationOf(upright), Math.PI / 2)).toBeLessThanOrEqual(1e-9);
    const tilted = applyToEntity(text(Math.PI / 6), mirrorAcross([0, 0], [1, 0]));
    expect(angleDiff(rotationOf(tilted), (11 * Math.PI) / 6)).toBeLessThanOrEqual(1e-9);
  });

  it("rotates and reflects a linear dimension's rotation", () => {
    const linear: DrawEntity = {
      ...base,
      type: "dimension",
      dim: { kind: "linear", p1: [0, 0], p2: [10, 0], at: [5, 2], rotation: 0, text: null },
    };
    const rotationOf = (e: DrawEntity): number => {
      if (e.type !== "dimension" || e.dim.kind !== "linear") throw new Error("expected linear");
      return e.dim.rotation;
    };
    const rotated = applyToEntity(linear, rotationAbout([0, 0], Math.PI / 6));
    expect(angleDiff(rotationOf(rotated), Math.PI / 6)).toBeLessThanOrEqual(1e-9);
    const angled = { ...linear, dim: { ...linear.dim, rotation: 0.3 } } as DrawEntity;
    const mirrored = applyToEntity(angled, mirrorAcross([0, 0], [1, 1]));
    expect(angleDiff(rotationOf(mirrored), Math.PI / 2 - 0.3)).toBeLessThanOrEqual(1e-9);
  });

  it("swaps an angular dimension's legs when mirroring", () => {
    const out = applyToEntity(
      {
        ...base,
        type: "dimension",
        dim: { kind: "angular", vertex: [0, 0], p1: [5, 0], p2: [0, 5], at: [3, 3], text: null },
      },
      mirrorAcross([0, 0], [1, 0]),
    );
    if (out.type !== "dimension" || out.dim.kind !== "angular") throw new Error("expected angular");
    expect(near9(out.dim.p1, [0, -5])).toBe(true);
    expect(near9(out.dim.p2, [5, 0])).toBe(true);
    expect(near9(out.dim.at, [3, -3])).toBe(true);
  });

  it("keeps the id, layer and style", () => {
    const out = applyToEntity(arc, translation(1, 1));
    expect(out.id).toBe("e1");
    expect(out.layer).toBe("0");
    expect(out.style).toBe(BY_LAYER);
  });
});

describe("compose", () => {
  it("equals sequential application on random points", () => {
    const rnd = mulberry32(20261220);
    const pick = (): Vec2 => [rnd() * 200 - 100, rnd() * 200 - 100];
    const makers: (() => Similarity)[] = [
      () => translation(rnd() * 50 - 25, rnd() * 50 - 25),
      () => rotationAbout(pick(), rnd() * 7 - 3.5),
      () => scaleAbout(pick(), 0.1 + rnd() * 3),
      () => mirrorAcross(pick(), pick()),
    ];
    for (let i = 0; i < 100; i++) {
      const first = makers[Math.floor(rnd() * 4)]?.();
      const then = makers[Math.floor(rnd() * 4)]?.();
      if (!first || !then) throw new Error("missing transform");
      const p = pick();
      const seq = applyToPoint(applyToPoint(p, first), then);
      expect(near9(applyToPoint(p, compose(first, then)), seq)).toBe(true);
    }
  });
});
