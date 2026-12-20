import { describe, expect, it } from "vitest";
import { DrawOpError } from "../../../../src/core/draw/errors";
import { nearPt } from "../../../../src/core/draw/geom/eps";
import { entitySegments } from "../../../../src/core/draw/geom/segments";
import { addEntities, emptyDrawing, upsertLayer } from "../../../../src/core/draw/model";
import { chamfer, fillet } from "../../../../src/core/draw/ops/fillet";
import type { DrawEntity, Drawing, NewEntity, PolyVertex } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { near9 } from "../../../helpers/geom-assert";

const TAN_PI_8 = Math.tan(Math.PI / 8);

function line(a: Vec2, b: Vec2, layer = "0"): NewEntity {
  return { layer, style: BY_LAYER, type: "line", a, b };
}

function arc(c: Vec2, r: number, start: number, end: number): NewEntity {
  return { layer: "0", style: BY_LAYER, type: "arc", c, r, start, end };
}

function poly(points: Vec2[], closed: boolean): NewEntity {
  const vertices: PolyVertex[] = points.map((p) => ({ p, bulge: 0 }));
  return { layer: "0", style: BY_LAYER, type: "polyline", vertices, closed };
}

function build(items: NewEntity[]): { drawing: Drawing; ids: string[] } {
  let d = emptyDrawing();
  for (const [name, locked] of [
    ["A", false],
    ["L", true],
  ] as const) {
    d = upsertLayer(d, {
      name,
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked,
    });
  }
  return addEntities(d, items);
}

function byId(d: Drawing, id: string | undefined): DrawEntity {
  const e = d.entities.find((x) => x.id === id);
  if (!e) throw new Error(`missing ${String(id)}`);
  return e;
}

function added(before: Drawing, after: Drawing): DrawEntity[] {
  const old = new Set(before.entities.map((e) => e.id));
  return after.entities.filter((e) => !old.has(e.id));
}

function ends(e: DrawEntity): [Vec2, Vec2] {
  const s = entitySegments(e)[0];
  if (!s) throw new Error("no segment");
  return [s.a, s.b];
}

function expectLine(e: DrawEntity, a: Vec2, b: Vec2, near = near9): void {
  expect(e.type).toBe("line");
  const [p, q] = ends(e);
  expect(near(p, a), `start ${String(p)}`).toBe(true);
  expect(near(q, b), `end ${String(q)}`).toBe(true);
}

function expectEnds(e: DrawEntity, p: Vec2, q: Vec2, near = near9): void {
  const [a, b] = ends(e);
  const same = near(a, p) && near(b, q);
  const swapped = near(a, q) && near(b, p);
  expect(same || swapped, `ends ${String(a)} / ${String(b)}`).toBe(true);
}

function expectError(fn: () => unknown, message: string): void {
  expect(fn).toThrow(DrawOpError);
  expect(fn).toThrow(message);
}

function expectVertices(e: DrawEntity, want: [Vec2, number][]): void {
  if (e.type !== "polyline") throw new Error("not a polyline");
  expect(e.vertices).toHaveLength(want.length);
  e.vertices.forEach((v, i) => {
    const [p, bulge] = want[i] ?? [[NaN, NaN], NaN];
    expect(near9(v.p, p), `vertex ${String(i)} ${String(v.p)}`).toBe(true);
    expect(v.bulge).toBeCloseTo(bulge, 12);
  });
}

describe("fillet", () => {
  it("rounds two perpendicular lines with a tangent arc and trims them to it", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0], "A"), line([0, 0], [0, 10])]);
    const [h = "", v = ""] = ids;
    const out = fillet(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, 5] }, 2);
    expectLine(byId(out, h), [2, 0], [10, 0]);
    expectLine(byId(out, v), [0, 2], [0, 10]);
    const [round] = added(drawing, out);
    if (round?.type !== "arc") throw new Error("expected an arc");
    expect(near9(round.c, [2, 2])).toBe(true);
    expect(round.r).toBeCloseTo(2, 12);
    expect(round.layer).toBe("A");
    expectEnds(round, [2, 0], [0, 2]);
  });

  it("keeps the parts of crossing lines on the picked side of the corner", () => {
    const { drawing, ids } = build([line([-10, 0], [10, 0]), line([0, -10], [0, 10])]);
    const [h = "", v = ""] = ids;
    const out = fillet(drawing, { id: h, pick: [-5, 0] }, { id: v, pick: [0, -5] }, 1);
    expectLine(byId(out, h), [-10, 0], [-1, 0]);
    expectLine(byId(out, v), [0, -10], [0, -1]);
    const [round] = added(drawing, out);
    if (round?.type !== "arc") throw new Error("expected an arc");
    expect(near9(round.c, [-1, -1])).toBe(true);
  });

  it("keeps the picked side even when the pick lies between the corner and the tangent point", () => {
    const { drawing, ids } = build([line([-10, 0], [10, 0]), line([0, -10], [0, 10])]);
    const [h = "", v = ""] = ids;
    const out = fillet(drawing, { id: h, pick: [1, 0] }, { id: v, pick: [0, 5] }, 2);
    expectLine(byId(out, h), [2, 0], [10, 0]);
    expectLine(byId(out, v), [0, 2], [0, 10]);
  });

  it("puts the arc in the quadrant of the picks, whichever object is picked first", () => {
    for (const sx of [1, -1]) {
      for (const sy of [1, -1]) {
        const { drawing, ids } = build([line([-10, 0], [10, 0]), line([0, -10], [0, 10])]);
        const [h = "", v = ""] = ids;
        const ph: Vec2 = [5 * sx, 0];
        const pv: Vec2 = [0, 5 * sy];
        for (const out of [
          fillet(drawing, { id: h, pick: ph }, { id: v, pick: pv }, 1),
          fillet(drawing, { id: v, pick: pv }, { id: h, pick: ph }, 1),
        ]) {
          const [round] = added(drawing, out);
          if (round?.type !== "arc") throw new Error("expected an arc");
          expect(near9(round.c, [sx, sy])).toBe(true);
          expectEnds(byId(out, h), [sx, 0], [10 * sx, 0]);
          expectEnds(byId(out, v), [0, sy], [0, 10 * sy]);
        }
      }
    }
  });

  it("refuses parallel lines", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([0, 5], [10, 5])]);
    const [a = "", b = ""] = ids;
    expectError(
      () => fillet(drawing, { id: a, pick: [5, 0] }, { id: b, pick: [5, 5] }, 1),
      "Parallel lines cannot be filleted.",
    );
  });

  it("extends two lines that do not meet to their corner with radius 0", () => {
    const { drawing, ids } = build([line([0, 0], [5, 0]), line([8, 2], [8, 10])]);
    const [h = "", v = ""] = ids;
    const out = fillet(drawing, { id: h, pick: [2, 0] }, { id: v, pick: [8, 6] }, 0);
    expect(out.entities).toHaveLength(2);
    expectLine(byId(out, h), [0, 0], [8, 0]);
    expectLine(byId(out, v), [8, 0], [8, 10]);
  });

  it("trims crossing lines to their corner with radius 0, keeping the picked sides", () => {
    const { drawing, ids } = build([line([-10, 0], [10, 0]), line([0, -10], [0, 10])]);
    const [h = "", v = ""] = ids;
    const out = fillet(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, -5] }, 0);
    expectLine(byId(out, h), [0, 0], [10, 0]);
    expectLine(byId(out, v), [0, -10], [0, 0]);
  });

  it("refuses a radius too large for a segment", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([0, 0], [0, 1])]);
    const [h = "", v = ""] = ids;
    expectError(
      () => fillet(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, 0.5] }, 2),
      "The radius is too large for these objects.",
    );
  });

  it("refuses a negative radius", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([0, 0], [0, 10])]);
    const [h = "", v = ""] = ids;
    expectError(
      () => fillet(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, 5] }, -1),
      "The radius cannot be negative.",
    );
  });

  it("fillets a line and an arc with an arc tangent to both", () => {
    const { drawing, ids } = build([line([-10, 0], [10, 0]), arc([0, 5], 3, Math.PI, 0)]);
    const [l = "", a = ""] = ids;
    const pick: Vec2 = [3 * Math.cos(6), 5 + 3 * Math.sin(6)];
    const out = fillet(drawing, { id: l, pick: [8, 0] }, { id: a, pick }, 2);
    expectLine(byId(out, l), [4, 0], [10, 0]);
    const kept = byId(out, a);
    if (kept.type !== "arc") throw new Error("expected an arc");
    expect(near9(kept.c, [0, 5])).toBe(true);
    expect(kept.start).toBeCloseTo(2 * Math.PI - Math.atan2(0.6, 0.8), 12);
    expect(kept.end).toBeCloseTo(0, 12);
    expectEnds(kept, [2.4, 3.2], [3, 5]);
    const [round] = added(drawing, out);
    if (round?.type !== "arc") throw new Error("expected an arc");
    expect(near9(round.c, [4, 2])).toBe(true);
    expect(round.r).toBeCloseTo(2, 12);
    expectEnds(round, [4, 0], [2.4, 3.2]);
  });

  it("fillets the concave corner between a chord line and the inside of an arc", () => {
    const { drawing, ids } = build([line([-10, 4], [10, 4]), arc([0, 0], 6, 0, Math.PI)]);
    const [l = "", a = ""] = ids;
    const pick: Vec2 = [6 * Math.cos(1.2), 6 * Math.sin(1.2)];
    const out = fillet(drawing, { id: l, pick: [1, 4] }, { id: a, pick }, 0.5);
    const x = Math.sqrt(10);
    const tb: Vec2 = [(6 / 5.5) * x, (6 / 5.5) * 4.5];
    expectLine(byId(out, l), [-10, 4], [x, 4]);
    const kept = byId(out, a);
    if (kept.type !== "arc") throw new Error("expected an arc");
    expect(kept.start).toBeCloseTo(Math.atan2(4.5, x), 12);
    expect(kept.end).toBeCloseTo(Math.PI, 12);
    expectEnds(kept, tb, [-6, 0]);
    const [round] = added(drawing, out);
    if (round?.type !== "arc") throw new Error("expected an arc");
    expect(near9(round.c, [x, 4.5])).toBe(true);
    expect(round.r).toBeCloseTo(0.5, 12);
    expectEnds(round, [x, 4], tb);
  });

  it("fillets two arcs with an arc tangent to both", () => {
    const { drawing, ids } = build([arc([0, 0], 3, 0, Math.PI), arc([10, 0], 3, 0, Math.PI)]);
    const [a = "", b = ""] = ids;
    const out = fillet(drawing, { id: a, pick: [0, 3] }, { id: b, pick: [10, 3] }, 4);
    const y = (3 * Math.sqrt(24)) / 7;
    const ta: Vec2 = [15 / 7, y];
    const tb: Vec2 = [55 / 7, y];
    expectEnds(byId(out, a), ta, [-3, 0]);
    expectEnds(byId(out, b), [13, 0], tb);
    const [round] = added(drawing, out);
    if (round?.type !== "arc") throw new Error("expected an arc");
    expect(near9(round.c, [5, Math.sqrt(24)])).toBe(true);
    expect(round.r).toBeCloseTo(4, 12);
    expectEnds(round, ta, tb);
  });

  it("fillets two neighbouring segments of an open polyline in place", () => {
    const { drawing, ids } = build([
      poly(
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        false,
      ),
    ]);
    const [p = ""] = ids;
    const out = fillet(drawing, { id: p, pick: [5, 0] }, { id: p, pick: [10, 5] }, 2);
    expect(out.entities).toHaveLength(1);
    expectVertices(byId(out, p), [
      [[0, 0], 0],
      [[8, 0], TAN_PI_8],
      [[10, 2], 0],
      [[10, 10], 0],
    ]);
  });

  it("fillets the closing corner of a closed polyline in place", () => {
    const square: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const { drawing, ids } = build([poly(square, true)]);
    const [p = ""] = ids;
    const out = fillet(drawing, { id: p, pick: [0, 5] }, { id: p, pick: [5, 0] }, 2);
    expectVertices(byId(out, p), [
      [[2, 0], 0],
      [[10, 0], 0],
      [[10, 10], 0],
      [[0, 10], 0],
      [[0, 2], TAN_PI_8],
    ]);
  });

  it("refuses segments of a polyline that are not neighbours, and two polylines", () => {
    const square: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const { drawing, ids } = build([poly(square, true), poly(square, false)]);
    const [p = "", q = ""] = ids;
    const msg = "Pick two objects or two neighbouring segments of one polyline.";
    expectError(() => fillet(drawing, { id: p, pick: [5, 0] }, { id: p, pick: [5, 10] }, 1), msg);
    expectError(() => fillet(drawing, { id: p, pick: [5, 0] }, { id: q, pick: [10, 5] }, 1), msg);
  });

  it("says why when the fillet's side would not join two polyline segments at their vertex", () => {
    const vertices: PolyVertex[] = [
      { p: [0, 0], bulge: 0 },
      { p: [10, 0], bulge: -1 },
      { p: [5, -10], bulge: 0 },
    ];
    const { drawing, ids } = build([
      { layer: "0", style: BY_LAYER, type: "polyline", vertices, closed: false },
    ]);
    const [p = ""] = ids;
    // The line is picked outside the arc's circle, so the arc would round its outside.
    expectError(
      () => fillet(drawing, { id: p, pick: [2, 0] }, { id: p, pick: [12.5, -7.5] }, 1),
      "The fillet does not fit at the vertex these segments share.",
    );
    expect(() =>
      fillet(drawing, { id: p, pick: [8, 0] }, { id: p, pick: [12.5, -7.5] }, 1),
    ).not.toThrow();
  });

  it("refuses an object on a locked layer", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0], "L"), line([0, 0], [0, 10])]);
    const [h = "", v = ""] = ids;
    expectError(
      () => fillet(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, 5] }, 2),
      "The layer L is locked.",
    );
  });

  it("fillets at UTM coordinates to a micrometre", () => {
    const o: Vec2 = [372000, 142500];
    const at = (x: number, y: number): Vec2 => [o[0] + x, o[1] + y];
    const { drawing, ids } = build([line(at(0, 0), at(10, 0)), line(at(0, 0), at(0, 10))]);
    const [h = "", v = ""] = ids;
    const out = fillet(drawing, { id: h, pick: at(5, 0) }, { id: v, pick: at(0, 5) }, 2);
    const near6 = (a: Vec2, b: Vec2): boolean => nearPt(a, b, 1e-6);
    expectLine(byId(out, h), at(2, 0), at(10, 0), near6);
    expectLine(byId(out, v), at(0, 2), at(0, 10), near6);
    const [round] = added(drawing, out);
    if (round?.type !== "arc") throw new Error("expected an arc");
    expect(near6(round.c, at(2, 2))).toBe(true);
    expectEnds(round, at(2, 0), at(0, 2), near6);
  });
});

describe("chamfer", () => {
  it("cuts a right corner with a line at the given distances", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([0, 0], [0, 10])]);
    const [h = "", v = ""] = ids;
    const out = chamfer(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, 5] }, 1, 1);
    expectLine(byId(out, h), [1, 0], [10, 0]);
    expectLine(byId(out, v), [0, 1], [0, 10]);
    const [cut] = added(drawing, out);
    if (!cut) throw new Error("expected a line");
    expectEnds(cut, [1, 0], [0, 1]);
    expect(cut.type).toBe("line");
  });

  it("measures the first distance on the first object", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([0, 0], [0, 10])]);
    const [h = "", v = ""] = ids;
    const out = chamfer(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, 5] }, 1, 2);
    const [cut] = added(drawing, out);
    if (!cut) throw new Error("expected a line");
    expectEnds(cut, [1, 0], [0, 2]);
  });

  it("chamfers two neighbouring segments of a polyline in place", () => {
    const { drawing, ids } = build([
      poly(
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        false,
      ),
    ]);
    const [p = ""] = ids;
    const out = chamfer(drawing, { id: p, pick: [5, 0] }, { id: p, pick: [10, 5] }, 1, 1);
    expectVertices(byId(out, p), [
      [[0, 0], 0],
      [[9, 0], 0],
      [[10, 1], 0],
      [[10, 10], 0],
    ]);
  });

  it("refuses distances longer than the objects", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([0, 0], [0, 1])]);
    const [h = "", v = ""] = ids;
    expectError(
      () => chamfer(drawing, { id: h, pick: [5, 0] }, { id: v, pick: [0, 0.5] }, 1, 2),
      "The distances are too large for these objects.",
    );
  });

  it("refuses parallel lines and arcs", () => {
    const { drawing, ids } = build([
      line([0, 0], [10, 0]),
      line([0, 5], [10, 5]),
      arc([0, 0], 3, 0, Math.PI),
    ]);
    const [a = "", b = "", c = ""] = ids;
    expectError(
      () => chamfer(drawing, { id: a, pick: [5, 0] }, { id: b, pick: [5, 5] }, 1, 1),
      "Parallel lines cannot be chamfered.",
    );
    expectError(
      () => chamfer(drawing, { id: a, pick: [5, 0] }, { id: c, pick: [0, 3] }, 1, 1),
      "Only lines and straight polyline segments can be chamfered.",
    );
  });
});
