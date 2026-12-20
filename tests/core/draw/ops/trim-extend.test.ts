import { describe, expect, it } from "vitest";
import { DrawOpError } from "../../../../src/core/draw/errors";
import { entitySegments } from "../../../../src/core/draw/geom/segments";
import { addEntities, emptyDrawing, upsertLayer } from "../../../../src/core/draw/model";
import { extendTo, trimAt } from "../../../../src/core/draw/ops/trim-extend";
import type { DrawEntity, Drawing, NewEntity, PolyVertex } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { near9 } from "../../../helpers/geom-assert";

function line(a: Vec2, b: Vec2, layer = "0"): NewEntity {
  return { layer, style: BY_LAYER, type: "line", a, b };
}

function poly(vertices: PolyVertex[], closed: boolean): NewEntity {
  return { layer: "0", style: BY_LAYER, type: "polyline", vertices, closed };
}

function build(items: NewEntity[]): { drawing: Drawing; ids: string[] } {
  let d = emptyDrawing();
  for (const [name, on, locked] of [
    ["Off", false, false],
    ["L", true, true],
  ] as const) {
    d = upsertLayer(d, {
      name,
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on,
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

function arcEnds(e: DrawEntity): [Vec2, Vec2] {
  const s = entitySegments(e)[0];
  if (!s) throw new Error("no segment");
  return [s.a, s.b];
}

describe("trimAt", () => {
  it("trims the right half of a cross's horizontal line to the crossing exactly", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([5, -5], [5, 5])]);
    const [h = "", v = ""] = ids;
    const out = trimAt(drawing, [v], h, [8, 0]);
    expect(out.entities).toHaveLength(2);
    const e = byId(out, h);
    if (e.type !== "line") throw new Error("expected a line");
    expect(e.a).toEqual([0, 0]);
    expect(near9(e.b, [5, 0])).toBe(true);
  });

  it("trims a line between two cuts into two lines", () => {
    const { drawing, ids } = build([
      line([0, 0], [10, 0]),
      line([3, -1], [3, 1]),
      line([7, -1], [7, 1]),
    ]);
    const out = trimAt(drawing, "all-visible", ids[0] ?? "", [5, 0.1]);
    const pieces = added(drawing, out);
    expect(out.entities.some((e) => e.id === ids[0])).toBe(false);
    expect(pieces).toHaveLength(2);
    const [p1, p2] = pieces;
    if (p1?.type !== "line" || p2?.type !== "line") throw new Error("expected lines");
    expect(p1.a).toEqual([0, 0]);
    expect(near9(p1.b, [3, 0])).toBe(true);
    expect(near9(p2.a, [7, 0])).toBe(true);
    expect(p2.b).toEqual([10, 0]);
  });

  it("removes the picked middle of an arc between two cutting lines, leaving two arcs", () => {
    const { drawing, ids } = build([
      { layer: "0", style: BY_LAYER, type: "arc", c: [0, 0], r: 5, start: 0, end: Math.PI },
      line([-3, -1], [-3, 10]),
      line([3, -1], [3, 10]),
    ]);
    const out = trimAt(drawing, [ids[1] ?? "", ids[2] ?? ""], ids[0] ?? "", [0, 5]);
    const pieces = added(drawing, out);
    expect(pieces).toHaveLength(2);
    expect(pieces.every((e) => e.type === "arc")).toBe(true);
    const [right, left] = pieces;
    if (!right || !left) throw new Error("missing pieces");
    expect(near9(arcEnds(right)[0], [5, 0])).toBe(true);
    expect(near9(arcEnds(right)[1], [3, 4])).toBe(true);
    expect(near9(arcEnds(left)[0], [-3, 4])).toBe(true);
    expect(near9(arcEnds(left)[1], [-5, 0])).toBe(true);
  });

  it("trims a circle with two cutters into an arc", () => {
    const { drawing, ids } = build([
      { layer: "0", style: BY_LAYER, type: "circle", c: [0, 0], r: 5 },
      line([0, 0], [10, 0]),
      line([0, 0], [0, 10]),
    ]);
    const out = trimAt(drawing, "all-visible", ids[0] ?? "", [-5, 0]);
    const e = byId(out, ids[0]);
    expect(e).toMatchObject({ type: "arc", c: [0, 0], r: 5 });
    const [a, b] = arcEnds(e);
    expect(near9(a, [5, 0])).toBe(true);
    expect(near9(b, [0, 5])).toBe(true);
  });

  it("leaves a circle with one cut unchanged", () => {
    const { drawing, ids } = build([
      { layer: "0", style: BY_LAYER, type: "circle", c: [0, 0], r: 5 },
      line([0, 0], [10, 0]),
    ]);
    expect(() => trimAt(drawing, "all-visible", ids[0] ?? "", [-5, 0])).toThrow(
      "Nothing to trim there.",
    );
  });

  it("refuses a target with no cut", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([20, -5], [20, 5])]);
    expect(() => trimAt(drawing, [ids[1] ?? ""], ids[0] ?? "", [5, 0])).toThrow(DrawOpError);
    expect(() => trimAt(drawing, [ids[1] ?? ""], ids[0] ?? "", [5, 0])).toThrow(
      "Nothing to trim there.",
    );
  });

  it("refuses a pick exactly on a cut", () => {
    const { drawing, ids } = build([
      line([0, 0], [10, 0]),
      line([3, -1], [3, 1]),
      line([7, -1], [7, 1]),
    ]);
    expect(() => trimAt(drawing, "all-visible", ids[0] ?? "", [3, 0])).toThrow(
      "Pick a point away from the cutting edge.",
    );
  });

  it("ignores a cut at the target's own end", () => {
    const { drawing, ids } = build([line([0, 0], [10, 0]), line([10, -5], [10, 5])]);
    expect(() => trimAt(drawing, "all-visible", ids[0] ?? "", [5, 0])).toThrow(
      "Nothing to trim there.",
    );
  });

  it("cuts with locked layers but not with layers that are off, and refuses locked targets", () => {
    const { drawing, ids } = build([
      line([0, 0], [10, 0]),
      line([5, -5], [5, 5], "L"),
      line([2, -5], [2, 5], "Off"),
      line([0, 1], [10, 1], "L"),
    ]);
    const out = trimAt(drawing, "all-visible", ids[0] ?? "", [1, 0]);
    expect(byId(out, ids[0])).toMatchObject({ a: [5, 0], b: [10, 0] });
    expect(() => trimAt(drawing, "all-visible", ids[3] ?? "", [8, 1])).toThrow(
      "The layer L is locked.",
    );
  });

  it("opens a closed polyline cut twice, keeping the other side", () => {
    const square = poly(
      [
        { p: [0, 0], bulge: 0 },
        { p: [10, 0], bulge: 0 },
        { p: [10, 10], bulge: 0 },
        { p: [0, 10], bulge: 0 },
      ],
      true,
    );
    const { drawing, ids } = build([square, line([5, -5], [5, 15])]);
    const out = trimAt(drawing, "all-visible", ids[0] ?? "", [10, 5]);
    const e = byId(out, ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.closed).toBe(false);
    expect(e.vertices.map((v) => v.p)).toEqual([
      [5, 10],
      [0, 10],
      [0, 0],
      [5, 0],
    ]);
  });

  it("trims a polyline arc segment, keeping bulges", () => {
    const p = poly(
      [
        { p: [0, 0], bulge: 0 },
        { p: [10, 0], bulge: 1 },
        { p: [10, 10], bulge: 0 },
      ],
      false,
    );
    const { drawing, ids } = build([p, line([20, 5], [10, 5])]);
    const out = trimAt(drawing, "all-visible", ids[0] ?? "", [10, 10]);
    const e = byId(out, ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(e.vertices).toHaveLength(3);
    expect(near9(e.vertices[2]?.p ?? [0, 0], [15, 5])).toBe(true);
    const arc = entitySegments(e)[1];
    if (arc?.kind !== "arc") throw new Error("expected an arc");
    expect(near9(arc.c, [10, 5])).toBe(true);
    expect(arc.r).toBeCloseTo(5, 12);
  });

  it("trims at UTM coordinates to the crossing exactly", () => {
    const o: Vec2 = [372845.123, 142671.456];
    const { drawing, ids } = build([
      line([o[0], o[1]], [o[0] + 40, o[1] + 10]),
      line([o[0] + 20, o[1] - 10], [o[0] + 20, o[1] + 20]),
    ]);
    const out = trimAt(drawing, [ids[1] ?? ""], ids[0] ?? "", [o[0] + 35, o[1] + 8.75]);
    const e = byId(out, ids[0]);
    if (e.type !== "line") throw new Error("expected a line");
    expect(Math.hypot(e.b[0] - (o[0] + 20), e.b[1] - (o[1] + 5))).toBeLessThan(1e-6);
  });
});

describe("extendTo", () => {
  it("extends [0,0]-[5,0] to a vertical line at x 10", () => {
    const { drawing, ids } = build([line([0, 0], [5, 0]), line([10, -5], [10, 5])]);
    const out = extendTo(drawing, [ids[1] ?? ""], ids[0] ?? "", [4, 0]);
    const e = byId(out, ids[0]);
    if (e.type !== "line") throw new Error("expected a line");
    expect(e.a).toEqual([0, 0]);
    expect(near9(e.b, [10, 0])).toBe(true);
  });

  it("extends the start when the pick is nearer it, to the first boundary hit", () => {
    const { drawing, ids } = build([
      line([0, 0], [5, 0]),
      line([-3, -5], [-3, 5]),
      line([-8, -5], [-8, 5]),
      line([10, -5], [10, 5]),
    ]);
    const out = extendTo(drawing, "all-visible", ids[0] ?? "", [1, 0]);
    const e = byId(out, ids[0]);
    if (e.type !== "line") throw new Error("expected a line");
    expect(near9(e.a, [-3, 0])).toBe(true);
    expect(e.b).toEqual([5, 0]);
  });

  it("extends an arc to a line", () => {
    const { drawing, ids } = build([
      { layer: "0", style: BY_LAYER, type: "arc", c: [0, 0], r: 5, start: 0, end: Math.PI / 2 },
      line([-10, -3], [10, -3]),
    ]);
    const out = extendTo(drawing, [ids[1] ?? ""], ids[0] ?? "", [0, 5]);
    const e = byId(out, ids[0]);
    expect(e).toMatchObject({ type: "arc", c: [0, 0], r: 5, start: 0 });
    expect(near9(arcEnds(e)[1], [-4, -3])).toBe(true);
  });

  it("extends a polyline's last segment", () => {
    const p = poly(
      [
        { p: [0, 0], bulge: 0 },
        { p: [5, 0], bulge: 0 },
        { p: [5, 5], bulge: 0 },
      ],
      false,
    );
    const { drawing, ids } = build([p, line([0, 12], [10, 12])]);
    const out = extendTo(drawing, "all-visible", ids[0] ?? "", [5, 4]);
    const e = byId(out, ids[0]);
    if (e.type !== "polyline") throw new Error("expected a polyline");
    expect(near9(e.vertices[2]?.p ?? [0, 0], [5, 12])).toBe(true);
  });

  it("refuses when no boundary is hit", () => {
    const { drawing, ids } = build([line([0, 0], [5, 0]), line([10, 5], [10, 15])]);
    expect(() => extendTo(drawing, "all-visible", ids[0] ?? "", [4, 0])).toThrow(DrawOpError);
    expect(() => extendTo(drawing, "all-visible", ids[0] ?? "", [4, 0])).toThrow(
      "Nothing to extend to.",
    );
  });

  it("refuses circles and closed polylines", () => {
    const { drawing, ids } = build([
      { layer: "0", style: BY_LAYER, type: "circle", c: [0, 0], r: 5 },
      line([10, -5], [10, 5]),
    ]);
    expect(() => extendTo(drawing, "all-visible", ids[0] ?? "", [4, 0])).toThrow(
      "Only lines, arcs and open polylines can be extended.",
    );
  });
});
