import { describe, expect, it } from "vitest";
import { DrawOpError } from "../../../../src/core/draw/errors";
import { mirrorAcross, translation } from "../../../../src/core/draw/geom/transform";
import {
  copyEntities,
  deleteEntities,
  explodeEntities,
  joinEntities,
  moveEntities,
  setEntityProps,
} from "../../../../src/core/draw/ops/basic";
import { addEntities, emptyDrawing, upsertLayer } from "../../../../src/core/draw/model";
import type { DrawEntity, NewEntity, PolyVertex } from "../../../../src/core/draw/types";
import { BY_LAYER, everyEntityDrawing } from "../../../helpers/draw-fixtures";

const LOCK_MSG = "The layer L is locked.";

function line(a: [number, number], b: [number, number], layer = "0"): NewEntity {
  return { layer, style: BY_LAYER, type: "line", a, b };
}

function poly(vertices: PolyVertex[], closed: boolean): NewEntity {
  return { layer: "0", style: BY_LAYER, type: "polyline", vertices, closed };
}

function byId(entities: readonly DrawEntity[], id: string): DrawEntity {
  const e = entities.find((x) => x.id === id);
  if (!e) throw new Error(`missing ${id}`);
  return e;
}

function lockedDrawing() {
  const d = upsertLayer(emptyDrawing(), {
    name: "L",
    color: { aci: 7, trueColor: null },
    linetype: "Continuous",
    lineweight: -3,
    on: true,
    locked: true,
  });
  return addEntities(d, [line([0, 0], [1, 1], "L"), line([5, 5], [6, 6], "L")]);
}

describe("moveEntities / copyEntities", () => {
  it("moves by [10, 0] and keeps ids", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [line([0, 0], [1, 1])]);
    const moved = moveEntities(drawing, ids, translation(10, 0));
    const e = byId(moved.entities, ids[0] ?? "");
    expect(e).toMatchObject({ type: "line", a: [10, 0], b: [11, 1] });
    expect(drawing.entities[0]).toMatchObject({ a: [0, 0] });
  });

  it("copies to new ids and leaves the originals", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [line([0, 0], [1, 1])]);
    const copy = copyEntities(drawing, ids, translation(10, 0));
    expect(copy.drawing.entities).toHaveLength(2);
    expect(copy.ids).toHaveLength(1);
    expect(copy.ids[0]).not.toBe(ids[0]);
    expect(byId(copy.drawing.entities, ids[0] ?? "")).toMatchObject({ a: [0, 0] });
    expect(byId(copy.drawing.entities, copy.ids[0] ?? "")).toMatchObject({ a: [10, 0] });
  });

  it("mirrors a bulged polyline, negating its bulges", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [
      poly(
        [
          { p: [0, 0], bulge: 0.5 },
          { p: [4, 0], bulge: 0 },
        ],
        false,
      ),
    ]);
    const out = moveEntities(drawing, ids, mirrorAcross([0, 0], [1, 0]));
    const e = byId(out.entities, ids[0] ?? "");
    expect(e.type === "polyline" && e.vertices[0]?.bulge).toBeCloseTo(-0.5, 12);
  });

  it("moves every entity type of the shared fixture", () => {
    const d = everyEntityDrawing();
    const ids = d.entities.map((e) => e.id);
    const out = moveEntities(d, ids, translation(1, 1));
    expect(out.entities.map((e) => e.id)).toEqual(ids);
  });
});

describe("deleteEntities", () => {
  it("removes the entities", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [
      line([0, 0], [1, 1]),
      line([2, 2], [3, 3]),
    ]);
    expect(deleteEntities(drawing, [ids[0] ?? ""]).entities.map((e) => e.id)).toEqual([ids[1]]);
  });
});

describe("explodeEntities / joinEntities", () => {
  const bulges = [0.5, 0, -0.3, 0];
  const square = (): NewEntity =>
    poly(
      [
        { p: [0, 0], bulge: bulges[0] ?? 0 },
        { p: [4, 0], bulge: bulges[1] ?? 0 },
        { p: [4, 4], bulge: bulges[2] ?? 0 },
        { p: [0, 4], bulge: bulges[3] ?? 0 },
      ],
      true,
    );

  it("explodes a closed polyline and joins it back (cyclic compare)", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [square()]);
    const ex = explodeEntities(drawing, ids);
    expect(ex.ids).toHaveLength(4);
    expect(ex.drawing.entities.map((e) => e.type)).toEqual(["arc", "line", "arc", "line"]);
    const j = joinEntities(ex.drawing, ex.ids);
    expect(j.drawing.entities).toHaveLength(1);
    const e = byId(j.drawing.entities, j.id);
    if (e.type !== "polyline") throw new Error("not a polyline");
    expect(e.closed).toBe(true);
    expect(e.vertices).toHaveLength(4);
    const start = e.vertices.findIndex((v) => Math.hypot(v.p[0], v.p[1]) < 1e-9);
    const orig = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ];
    for (let i = 0; i < 4; i++) {
      const v = e.vertices[(start + i) % 4];
      expect(v?.p[0]).toBeCloseTo(orig[i]?.[0] ?? NaN, 9);
      expect(v?.p[1]).toBeCloseTo(orig[i]?.[1] ?? NaN, 9);
      expect(v?.bulge).toBeCloseTo(bulges[i] ?? NaN, 9);
    }
  });

  it("leaves non-polylines unchanged on explode", () => {
    const d = everyEntityDrawing();
    const nonPoly = d.entities.filter((e) => e.type !== "polyline").map((e) => e.id);
    const out = explodeEntities(d, nonPoly);
    expect(out.drawing.entities).toEqual(d.entities);
    expect(out.ids).toEqual([]);
  });

  it("joins out-of-order, reversed pieces into an open polyline", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [
      line([0, 0], [1, 0]),
      line([2, 3], [2, 0]),
      line([2, 0], [1, 0]),
    ]);
    const j = joinEntities(drawing, ids);
    const e = byId(j.drawing.entities, j.id);
    if (e.type !== "polyline") throw new Error("not a polyline");
    expect(e.closed).toBe(false);
    expect(e.vertices.map((v) => v.p)).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
      [2, 3],
    ]);
  });

  it("joins at UTM coordinates", () => {
    const x = 372000.123456;
    const y = 142500.654321;
    const { drawing, ids } = addEntities(emptyDrawing(), [
      line([x + 10, y], [x + 10, y + 10]),
      { layer: "0", style: BY_LAYER, type: "arc", c: [x, y], r: 10, start: 0, end: Math.PI / 2 },
    ]);
    const j = joinEntities(drawing, ids);
    const e = byId(j.drawing.entities, j.id);
    if (e.type !== "polyline") throw new Error("not a polyline");
    expect(e.vertices).toHaveLength(3);
    expect(e.vertices[0]?.bulge).toBeCloseTo(-Math.tan(Math.PI / 8), 9);
    expect(e.vertices[0]?.p[0]).toBeCloseTo(x, 6);
    expect(e.vertices[0]?.p[1]).toBeCloseTo(y + 10, 6);
  });

  it("refuses lines that are 2e-6 apart", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [
      line([0, 0], [1, 0]),
      line([1 + 2e-6, 0], [2, 0]),
    ]);
    expect(() => joinEntities(drawing, ids)).toThrow(
      new DrawOpError("These objects do not connect end to end."),
    );
  });
});

describe("setEntityProps", () => {
  it("changes layer and style", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [line([0, 0], [1, 1])]);
    const d = upsertLayer(drawing, {
      name: "N",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: false,
    });
    const out = setEntityProps(d, ids, {
      layer: "N",
      style: { color: null, linetype: "Dashed", lineweight: null },
    });
    expect(out.entities[0]).toMatchObject({ layer: "N", style: { linetype: "Dashed" } });
  });

  it("refuses an unknown layer", () => {
    const { drawing, ids } = addEntities(emptyDrawing(), [line([0, 0], [1, 1])]);
    expect(() => setEntityProps(drawing, ids, { layer: "Nope" })).toThrow('Layer "Nope"');
  });
});

describe("locked layers", () => {
  const { drawing, ids } = lockedDrawing();
  const t = translation(1, 0);
  const ops: [string, () => unknown][] = [
    ["move", () => moveEntities(drawing, ids, t)],
    ["copy", () => copyEntities(drawing, ids, t)],
    ["delete", () => deleteEntities(drawing, ids)],
    ["explode", () => explodeEntities(drawing, ids)],
    ["join", () => joinEntities(drawing, ids)],
    ["props", () => setEntityProps(drawing, ids, { layer: "0" })],
  ];
  it.each(ops)("%s refuses a locked-layer entity", (_name, run) => {
    expect(run).toThrow(new DrawOpError(LOCK_MSG));
  });
});
