import { describe, expect, it } from "vitest";
import { near9 } from "../../../helpers/geom-assert";
import {
  arcSeg,
  entitySegments,
  paramOf,
  pointAt,
  segEnd,
  segMid,
  segmentsToPolyline,
  segStart,
  subSeg,
  type Seg,
} from "../../../../src/core/draw/geom/segments";
import { DrawOpError } from "../../../../src/core/draw/errors";
import type { DrawEntity, PolyVertex } from "../../../../src/core/draw/types";
import { BY_LAYER, everyEntityDrawing } from "../../../helpers/draw-fixtures";
import { mulberry32 } from "../../../helpers/prng";

const base = { id: "e1", layer: "0", style: BY_LAYER };

describe("entitySegments", () => {
  it("gives one segment per line, arc and circle and none for text or dimensions", () => {
    const counts = everyEntityDrawing().entities.map((e) => [e.type, entitySegments(e).length]);
    expect(counts).toContainEqual(["line", 1]);
    expect(counts).toContainEqual(["arc", 1]);
    expect(counts).toContainEqual(["circle", 1]);
    expect(counts).toContainEqual(["polyline", 3]);
    expect(counts).toContainEqual(["text", 0]);
    expect(counts).toContainEqual(["dimension", 0]);
  });

  it("turns a circle into one CCW arc from 0 to 2π", () => {
    const e: DrawEntity = { ...base, type: "circle", c: [1, 2], r: 3 };
    expect(entitySegments(e)).toEqual([
      { kind: "arc", c: [1, 2], r: 3, start: 0, end: 2 * Math.PI, ccw: true, a: [4, 2], b: [4, 2] },
    ]);
  });

  it("turns polyline bulges into arcs and closes closed polylines", () => {
    const e: DrawEntity = {
      ...base,
      type: "polyline",
      vertices: [
        { p: [0, 0], bulge: 1 },
        { p: [10, 0], bulge: 0 },
        { p: [10, 10], bulge: 0 },
      ],
      closed: true,
    };
    const segs = entitySegments(e);
    expect(segs.map((s) => s.kind)).toEqual(["arc", "line", "line"]);
    const last = segs[2];
    if (!last) throw new Error("missing segment");
    expect(near9(segEnd(last), [0, 0])).toBe(true);
  });
});

describe("arcSeg", () => {
  it("makes a full turn end exactly where it starts", () => {
    const full = arcSeg([3, 4], 2, 0, 2 * Math.PI, true);
    expect(full.b).toBe(full.a);
    const cwFull = arcSeg([597000, 6650000], 7, 1.3, 1.3 + 2 * Math.PI, false);
    expect(cwFull.b).toBe(cwFull.a);
  });
});

describe("pointAt and paramOf", () => {
  const line: Seg = { kind: "line", a: [0, 0], b: [10, 0] };
  const cw: Seg = arcSeg([0, 0], 2, Math.PI / 2, 0, false);

  it("walks segments by length", () => {
    expect(near9(pointAt(line, 0.25), [2.5, 0])).toBe(true);
    expect(near9(pointAt(cw, 0.5), [Math.SQRT2, Math.SQRT2])).toBe(true);
    expect(near9(segStart(cw), [0, 2])).toBe(true);
    expect(near9(segEnd(cw), [2, 0])).toBe(true);
    expect(near9(segMid(line), [5, 0])).toBe(true);
  });

  it("inverts pointAt", () => {
    for (const s of [line, cw]) {
      for (const t of [0, 0.1, 0.5, 0.9, 1]) {
        expect(Math.abs(paramOf(s, pointAt(s, t)) - t)).toBeLessThanOrEqual(1e-9);
      }
    }
  });
});

describe("segmentsToPolyline", () => {
  it("inverts entitySegments for an open and a closed polyline", () => {
    const vertices: PolyVertex[] = [
      { p: [0, 0], bulge: 0 },
      { p: [4, 0], bulge: 0.414213562373095 },
      { p: [4, 4], bulge: -1 },
    ];
    for (const closed of [false, true]) {
      const e: DrawEntity = { ...base, type: "polyline", vertices, closed };
      const back = segmentsToPolyline(entitySegments(e), closed);
      const expected: PolyVertex[] = closed
        ? vertices
        : [...vertices.slice(0, 2), { p: [4, 4], bulge: 0 }];
      expect(back).toHaveLength(expected.length);
      back.forEach((v, i) => {
        const want = expected[i];
        if (!want) throw new Error("missing vertex");
        expect(near9(v.p, want.p)).toBe(true);
        expect(Math.abs(v.bulge - want.bulge)).toBeLessThanOrEqual(1e-9);
      });
    }
  });

  it("round-trips closed bulged polylines at UTM coordinates exactly", () => {
    const rnd = mulberry32(597000);
    const e0 = 597000;
    const n0 = 6650000;
    for (let i = 0; i < 200; i++) {
      const vertices: PolyVertex[] = [
        { p: [e0 + rnd() * 100, n0 + rnd() * 100], bulge: 0.05 + rnd() * 2 },
        { p: [e0 + 150 + rnd() * 100, n0 + rnd() * 100], bulge: -(0.05 + rnd() * 2) },
        { p: [e0 + 100 + rnd() * 100, n0 + 150 + rnd() * 100], bulge: 0 },
      ];
      const e: DrawEntity = { ...base, type: "polyline", vertices, closed: true };
      const back = segmentsToPolyline(entitySegments(e), true);
      expect(back.map((v) => v.p)).toEqual(vertices.map((v) => v.p));
      back.forEach((v, k) => {
        expect(Math.abs(v.bulge - (vertices[k]?.bulge ?? NaN))).toBeLessThanOrEqual(1e-6);
      });
    }
  });

  it("splits a full circle into two half circles", () => {
    const segs = entitySegments({ ...base, type: "circle", c: [0, 0], r: 1 });
    const back = segmentsToPolyline(segs, true);
    expect(back).toHaveLength(2);
    expect(back.every((v) => Math.abs(v.bulge - 1) <= 1e-9)).toBe(true);
  });

  it("throws when the segments are not contiguous", () => {
    const segs: Seg[] = [
      { kind: "line", a: [0, 0], b: [1, 0] },
      { kind: "line", a: [1, 1e-5], b: [2, 0] },
    ];
    expect(() => segmentsToPolyline(segs, false)).toThrow(DrawOpError);
    const open: Seg[] = [
      { kind: "line", a: [0, 0], b: [1, 0] },
      { kind: "line", a: [1, 0], b: [2, 0] },
    ];
    expect(() => segmentsToPolyline(open, true)).toThrow(DrawOpError);
  });
});

describe("subSeg", () => {
  it("cuts a line and an arc between two of their points, keeping exact ends", () => {
    expect(subSeg({ kind: "line", a: [0, 0], b: [10, 0] }, [2, 0], [7, 0])).toEqual({
      kind: "line",
      a: [2, 0],
      b: [7, 0],
    });
    const arc = arcSeg([0, 0], 5, 0, Math.PI, true);
    const part = subSeg(arc, arc.a, [0, 5]);
    expect(part).toMatchObject({ kind: "arc", start: 0, a: arc.a, b: [0, 5], ccw: true });
    if (part.kind === "arc") expect(part.end).toBeCloseTo(Math.PI / 2, 15);
  });
});
