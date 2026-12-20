import type { Feature, Geometry } from "geojson";
import { describe, expect, it } from "vitest";
import {
  featuresToEntities,
  featuresToSnapSources,
} from "../../../../src/core/draw/convert/from-geojson";
import type { Vec2 } from "../../../../src/core/types";

const identity = (p: Vec2): Vec2 => p;
const feature = (geometry: Geometry | null): Feature =>
  ({ type: "Feature", properties: { name: "dropped" }, geometry }) as Feature;

describe("featuresToEntities", () => {
  it("turns a polygon with a hole into two closed polylines", () => {
    const poly = feature({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [2, 2],
          [4, 2],
          [4, 4],
          [2, 2],
        ],
      ],
    });
    const { entities, skipped } = featuresToEntities([poly], identity, "L");
    expect(skipped).toBe(0);
    expect(entities).toHaveLength(2);
    for (const e of entities) {
      expect(e.type).toBe("polyline");
      expect(e.layer).toBe("L");
      if (e.type === "polyline") expect(e.closed).toBe(true);
    }
    const [outer, hole] = entities;
    if (outer?.type === "polyline" && hole?.type === "polyline") {
      expect(outer.vertices).toHaveLength(4);
      expect(hole.vertices).toHaveLength(3);
      expect(outer.vertices[2]).toEqual({ p: [10, 10], bulge: 0 });
    }
  });

  it("turns each part of a MultiLineString into an open polyline", () => {
    const multi = feature({
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [1, 1],
        ],
        [
          [5, 5],
          [6, 5],
          [6, 6],
        ],
      ],
    });
    const { entities, skipped } = featuresToEntities([multi], identity, "L");
    expect(skipped).toBe(0);
    expect(entities).toHaveLength(2);
    expect(entities.every((e) => e.type === "polyline" && !e.closed)).toBe(true);
  });

  it("skips and counts points, null geometry and degenerate parts", () => {
    const features = [
      feature({ type: "Point", coordinates: [1, 2] }),
      feature({
        type: "MultiPoint",
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      }),
      feature(null),
      feature({
        type: "LineString",
        coordinates: [
          [1, 1],
          [1, 1],
        ],
      }),
    ];
    const { entities, skipped } = featuresToEntities(features, identity, "L");
    expect(entities).toHaveLength(0);
    expect(skipped).toBe(5);
  });

  it("recurses into geometry collections", () => {
    const col = feature({
      type: "GeometryCollection",
      geometries: [
        { type: "Point", coordinates: [0, 0] },
        {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 0],
          ],
        },
      ],
    });
    const { entities, skipped } = featuresToEntities([col], identity, "L");
    expect(entities).toHaveLength(1);
    expect(skipped).toBe(1);
  });

  it("keeps coordinates exactly under an identity projection and drops repeats", () => {
    const line = feature({
      type: "LineString",
      coordinates: [
        [372000.123456, 142500.654321],
        [372000.123456, 142500.654321],
        [372010, 142500],
      ],
    });
    const { entities } = featuresToEntities([line], identity, "L");
    const e = entities[0];
    expect(e?.type === "polyline" && e.vertices.map((v) => v.p)).toEqual([
      [372000.123456, 142500.654321],
      [372010, 142500],
    ]);
  });

  it("applies the projection and uses ByLayer style", () => {
    const line = feature({
      type: "LineString",
      coordinates: [
        [1, 2],
        [3, 4],
      ],
    });
    const { entities } = featuresToEntities([line], (p) => [p[0] * 10, p[1] * 10], "L");
    expect(entities[0]?.style).toEqual({ color: null, linetype: null, lineweight: null });
    expect(entities[0]?.type === "polyline" && entities[0].vertices[1]?.p).toEqual([30, 40]);
  });
});

describe("featuresToSnapSources", () => {
  it("makes one source per part with prefixed ids", () => {
    const features = [
      feature({ type: "Point", coordinates: [5, 5] }),
      feature({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 0],
          ],
        ],
      }),
      feature({
        type: "MultiLineString",
        coordinates: [
          [
            [0, 0],
            [1, 0],
          ],
          [
            [2, 0],
            [3, 0],
          ],
        ],
      }),
    ];
    const sources = featuresToSnapSources(features, identity, "f:");
    expect(sources.map((s) => s.id)).toEqual(["f:0:0", "f:1:0", "f:2:0", "f:2:1"]);
    expect(sources[0]?.segs).toEqual([{ kind: "line", a: [5, 5], b: [5, 5] }]);
    expect(sources[1]?.segs).toHaveLength(3);
    expect(sources[2]?.segs).toHaveLength(1);
  });
});
