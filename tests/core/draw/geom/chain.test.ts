import { describe, expect, it } from "vitest";
import { closedChainOf } from "../../../../src/core/draw/geom/chain";
import { closedArea, segLength } from "../../../../src/core/draw/geom/measure";
import { addEntities } from "../../../../src/core/draw/model";
import type { Drawing, NewEntity } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { commandDrawing } from "../../../helpers/fake-command-io";

/**
 * Builds a line on layer 0.
 * @param a - The start.
 * @param b - The end.
 * @returns The entity.
 */
function line(a: Vec2, b: Vec2): NewEntity {
  return { type: "line", layer: "0", style: BY_LAYER, a, b };
}

/**
 * Builds a drawing holding the entities (ids e1, e2, …).
 * @param items - The entities.
 * @returns The drawing.
 */
function withEntities(items: NewEntity[]): Drawing {
  return addEntities(commandDrawing(), items).drawing;
}

/**
 * Measures a chain found from an entity.
 * @param d - The drawing.
 * @param id - The entity to start from.
 * @returns The absolute area and the perimeter, or `null` when the chain is open.
 */
function measured(d: Drawing, id: string): { area: number; perimeter: number } | null {
  const chain = closedChainOf(d, id);
  if (chain.status !== "closed") return null;
  return {
    area: Math.abs(closedArea(chain.segs)),
    perimeter: chain.segs.reduce((sum, s) => sum + segLength(s), 0),
  };
}

/** A 4 × 3 rectangle of lines drawn in mixed directions. */
const rectangle: NewEntity[] = [
  line([0, 0], [4, 0]),
  line([4, 3], [4, 0]),
  line([4, 3], [0, 3]),
  line([0, 0], [0, 3]),
];

describe("closedChainOf", () => {
  it("follows lines drawn in any direction around a rectangle", () => {
    const d = withEntities(rectangle);
    for (const id of ["e1", "e2", "e3", "e4"]) {
      const m = measured(d, id);
      expect(m?.area).toBeCloseTo(12, 12);
      expect(m?.perimeter).toBeCloseTo(14, 12);
    }
  });

  it("measures arcs exactly in a D shape of an open polyline, a line and an arc", () => {
    const d = withEntities([
      {
        type: "polyline",
        layer: "0",
        style: BY_LAYER,
        vertices: [
          { p: [4, 0], bulge: 0 },
          { p: [0, 0], bulge: 0 },
          { p: [0, 4], bulge: 0 },
        ],
        closed: false,
      },
      line([0, 4], [4, 4]),
      {
        type: "arc",
        layer: "0",
        style: BY_LAYER,
        c: [4, 2],
        r: 2,
        start: -Math.PI / 2,
        end: Math.PI / 2,
      },
    ]);
    const m = measured(d, "e3");
    expect(m?.area).toBeCloseTo(16 + 2 * Math.PI, 12);
    expect(m?.perimeter).toBeCloseTo(12 + 2 * Math.PI, 12);
  });

  it("joins ends within the tolerance at projected coordinates", () => {
    const x = 370000;
    const y = 140000;
    const d = withEntities([
      line([x, y], [x + 10, y]),
      line([x + 10, y + 5e-7], [x + 10, y + 10]),
      line([x + 10, y + 10], [x, y + 10]),
      line([x, y + 10], [x, y + 4e-7]),
    ]);
    expect(measured(d, "e1")?.area).toBeCloseTo(100, 4);
  });

  it("reports an open chain", () => {
    expect(closedChainOf(withEntities(rectangle.slice(0, 3)), "e1")).toEqual({ status: "open" });
  });

  it("reports a branch when a vertex has more than one continuation", () => {
    const d = withEntities([...rectangle, line([4, 0], [8, 0])]);
    expect(closedChainOf(d, "e1")).toEqual({ status: "branched" });
  });

  it("reports a branch when the chain returns to a start that branches", () => {
    const d = withEntities([...rectangle, line([0, 0], [-3, -3])]);
    expect(closedChainOf(d, "e1")).toEqual({ status: "branched" });
  });

  it("skips objects on layers that are off and follows locked ones", () => {
    const base = withEntities(rectangle);
    const onLayer1 = {
      ...base,
      entities: base.entities.map((e) => (e.id === "e3" ? { ...e, layer: "Layer 1" } : e)),
    };
    const set = (patch: { on?: boolean; locked?: boolean }): Drawing => ({
      ...onLayer1,
      layers: onLayer1.layers.map((l) => (l.name === "Layer 1" ? { ...l, ...patch } : l)),
    });
    expect(closedChainOf(set({}), "e1").status).toBe("closed");
    expect(closedChainOf(set({ on: false }), "e1").status).toBe("open");
    expect(closedChainOf(set({ locked: true }), "e1").status).toBe("closed");
  });

  it("ignores exact duplicates, in either direction, of a piece", () => {
    const d = withEntities([...rectangle, line([4, 0], [4, 3]), line([0, 0], [4, 0])]);
    for (const id of ["e1", "e2", "e5", "e6"]) {
      const m = measured(d, id);
      expect(m?.area).toBeCloseTo(12, 12);
      expect(m?.perimeter).toBeCloseTo(14, 12);
    }
  });

  it("ignores a duplicate arc but not the other arc between the same points", () => {
    const half = (ccw: boolean): NewEntity => ({
      type: "arc",
      layer: "0",
      style: BY_LAYER,
      c: [2, 0],
      r: 2,
      start: ccw ? 0 : Math.PI,
      end: ccw ? Math.PI : 0,
    });
    const top = half(true);
    const base = line([0, 0], [4, 0]);
    expect(measured(withEntities([base, top, top]), "e1")?.area).toBeCloseTo(2 * Math.PI, 12);
    expect(closedChainOf(withEntities([base, top, half(false)]), "e1")).toEqual({
      status: "branched",
    });
  });

  it("reports a branch for two rooms sharing a wall", () => {
    const d = withEntities([
      ...rectangle,
      line([4, 0], [8, 0]),
      line([8, 0], [8, 3]),
      line([8, 3], [4, 3]),
    ]);
    expect(closedChainOf(d, "e1")).toEqual({ status: "branched" });
  });

  it("reports closed polylines, circles and unknown ids as open", () => {
    const d = withEntities([
      { type: "circle", layer: "0", style: BY_LAYER, c: [0, 0], r: 1 },
      {
        type: "polyline",
        layer: "0",
        style: BY_LAYER,
        vertices: [
          { p: [0, 0], bulge: 0 },
          { p: [1, 0], bulge: 0 },
          { p: [1, 1], bulge: 0 },
        ],
        closed: true,
      },
    ]);
    expect(closedChainOf(d, "e1")).toEqual({ status: "open" });
    expect(closedChainOf(d, "e2")).toEqual({ status: "open" });
    expect(closedChainOf(d, "e9")).toEqual({ status: "open" });
  });
});
