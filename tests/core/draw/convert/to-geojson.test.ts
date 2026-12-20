import type { Feature, LineString, Point, Polygon } from "geojson";
import { at } from "../../../helpers/at";
import { describe, expect, it } from "vitest";
import {
  displayGeoJson,
  LINETYPE_DASH,
  toOrdinaryGeoJson,
} from "../../../../src/core/draw/convert/to-geojson";
import { featuresToEntities } from "../../../../src/core/draw/convert/from-geojson";
import { addEntities, emptyDrawing, upsertLayer } from "../../../../src/core/draw/model";
import type { DrawEntity, NewEntity } from "../../../../src/core/draw/types";
import type { Vec2 } from "../../../../src/core/types";
import { BY_LAYER } from "../../../helpers/draw-fixtures";

const identity = (p: Vec2): Vec2 => p;
const STYLE = { textHeight: 2.5, arrowSize: 2.5, extOffset: 1, extBeyond: 1, decimals: 3 };

/**
 * Builds a drawing with the given entities on layer "0".
 * @param items - The entities.
 * @returns The drawing.
 */
function drawingWith(...items: NewEntity[]): ReturnType<typeof emptyDrawing> {
  return addEntities(emptyDrawing(), items).drawing;
}

/**
 * Collects all coordinates of a LineString feature.
 * @param f - The feature.
 * @returns The coordinates.
 */
function coords(f: Feature | undefined): Vec2[] {
  return (f?.geometry as LineString).coordinates as unknown as Vec2[];
}

describe("displayGeoJson", () => {
  const arcEntity: NewEntity = {
    layer: "0",
    style: BY_LAYER,
    type: "arc",
    c: [3, 4],
    r: 10,
    start: 0.3,
    end: 2.1,
  };

  it("tessellates an arc within the chord tolerance", () => {
    const d = drawingWith(arcEntity);
    const fc = displayGeoJson(d, "0", identity, 0.01, 100);
    expect(fc.features).toHaveLength(1);
    const pts = coords(fc.features[0]);
    for (const p of pts) expect(Math.abs(Math.hypot(p[0] - 3, p[1] - 4) - 10)).toBeLessThan(1e-9);
    for (let i = 1; i < pts.length; i++) {
      const a = at(pts, i - 1);
      const b = at(pts, i);
      const sagitta = 10 - Math.sqrt(100 - Math.hypot(b[0] - a[0], b[1] - a[1]) ** 2 / 4);
      expect(sagitta).toBeLessThanOrEqual(0.01);
    }
    expect(fc.features[0]?.properties).toMatchObject({ kind: "geom", id: "e1", entity: "e1" });
  });

  it("resolves ByLayer colour, width and dash from the layer", () => {
    let d = upsertLayer(emptyDrawing(), {
      name: "Red",
      color: { aci: 1, trueColor: null },
      linetype: "Dashed",
      lineweight: 50,
      on: true,
      locked: false,
    });
    d = addEntities(d, [
      { layer: "Red", style: BY_LAYER, type: "line", a: [0, 0], b: [1, 0] },
      {
        layer: "Red",
        style: { color: { aci: 7, trueColor: null }, linetype: "Continuous", lineweight: 5 },
        type: "line",
        a: [0, 0],
        b: [1, 0],
      },
    ]).drawing;
    const fc = displayGeoJson(d, "Red", identity, 0.01, 100);
    expect(fc.features[0]?.properties).toMatchObject({
      color: "#ff0000",
      width: 1.9,
      dash: [4, 2],
    });
    expect(fc.features[1]?.properties).toMatchObject({
      color: "#1a1a1a",
      width: 1,
      dash: null,
    });
  });

  it("uses 1 px for default lineweights", () => {
    const d = drawingWith({ layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [1, 1] });
    const fc = displayGeoJson(d, "0", identity, 0.01, 100);
    expect(fc.features[0]?.properties?.width).toBe(1);
  });

  it("returns an empty collection for a hidden or missing layer", () => {
    const d = drawingWith(arcEntity);
    const hidden = upsertLayer(d, {
      name: "0",
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: false,
      locked: false,
    });
    expect(displayGeoJson(hidden, "0", identity, 0.01, 100).features).toHaveLength(0);
    expect(displayGeoJson(d, "Nope", identity, 0.01, 100).features).toHaveLength(0);
  });

  it("emits closed shapes as closed LineStrings", () => {
    const d = drawingWith(
      { layer: "0", style: BY_LAYER, type: "circle", c: [0, 0], r: 5 },
      {
        layer: "0",
        style: BY_LAYER,
        type: "polyline",
        vertices: [
          { p: [0, 0], bulge: 0 },
          { p: [4, 0], bulge: 0 },
          { p: [4, 3], bulge: 0 },
        ],
        closed: true,
      },
    );
    const fc = displayGeoJson(d, "0", identity, 0.01, 100);
    for (const f of fc.features) {
      expect(f.geometry.type).toBe("LineString");
      const c = coords(f);
      expect(c[0]).toEqual(c[c.length - 1]);
    }
    expect(coords(fc.features[1])).toHaveLength(4);
  });

  it("emits text and dimensions", () => {
    const d = drawingWith(
      {
        layer: "0",
        style: BY_LAYER,
        type: "text",
        at: [10, 20],
        height: 2,
        rotation: Math.PI / 2,
        text: "Hi",
      },
      {
        layer: "0",
        style: BY_LAYER,
        type: "dimension",
        dim: { kind: "aligned", p1: [0, 0], p2: [10, 0], at: [5, 3], text: null },
      },
    );
    const toLngLat = (p: Vec2): Vec2 => [p[0] / 1e5, p[1] / 1e5];
    const fc = displayGeoJson(d, "0", toLngLat, 0.01, 100);
    const text = fc.features[0];
    expect(text?.geometry).toEqual({ type: "Point", coordinates: [10 / 1e5, 20 / 1e5] });
    expect(text?.properties).toMatchObject({ kind: "text", label: "Hi", sizeM: 2, entity: "e1" });
    expect(text?.properties?.rotation).toBeCloseTo(-90, 6);
    const kinds = fc.features.map((f): unknown => f.properties?.kind);
    expect(kinds).toContain("arrow");
    expect(kinds.filter((k) => k === "text")).toHaveLength(2);
    const arrow = fc.features.find((f) => f.properties?.kind === "arrow");
    expect(arrow?.geometry.type).toBe("Polygon");
    expect(arrow?.properties?.entity).toBe("e2");
  });

  it("round-trips a polyline at UTM scale through an affine projector pair", () => {
    const toLngLat = (p: Vec2): Vec2 => [(p[0] - 372000) / 1e5 + 103, (p[1] - 142500) / 1e5 + 1.3];
    const project = (q: Vec2): Vec2 => [(q[0] - 103) * 1e5 + 372000, (q[1] - 1.3) * 1e5 + 142500];
    const src: Vec2[] = [
      [372000.123456, 142500.654321],
      [372050.5, 142533.25],
      [372100, 142500],
    ];
    const d = drawingWith({
      layer: "0",
      style: BY_LAYER,
      type: "polyline",
      vertices: src.map((p) => ({ p, bulge: 0 })),
      closed: false,
    });
    const fc = displayGeoJson(d, "0", toLngLat, 0.01, 100);
    const { entities } = featuresToEntities(fc.features, project, "0");
    const e = entities[0];
    expect(e?.type === "polyline").toBe(true);
    if (e?.type === "polyline") {
      e.vertices.forEach((v, i) => {
        expect(v.p[0]).toBeCloseTo(at(src, i)[0], 6);
        expect(v.p[1]).toBeCloseTo(at(src, i)[1], 6);
      });
    }
  });
});

describe("toOrdinaryGeoJson", () => {
  const withId = (e: NewEntity, id = "e1"): DrawEntity => ({ ...e, id });

  it("turns a circle into a polygon within 1 mm", () => {
    const { data: fc, skipped } = toOrdinaryGeoJson(
      [withId({ layer: "0", style: BY_LAYER, type: "circle", c: [1, 2], r: 10 })],
      identity,
      STYLE,
      100,
    );
    expect(skipped).toBe(0);
    const f = fc.features[0];
    expect(f?.properties).toMatchObject({ cadType: "circle", cadLayer: "0" });
    const ring = (f?.geometry as Polygon).coordinates[0] as unknown as Vec2[];
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    for (let i = 1; i < ring.length; i++) {
      const a = at(ring, i - 1);
      const b = at(ring, i);
      expect(
        10 - Math.sqrt(100 - Math.hypot(b[0] - a[0], b[1] - a[1]) ** 2 / 4),
      ).toBeLessThanOrEqual(0.001);
    }
    let area = 0;
    for (let i = 1; i < ring.length; i++) {
      const a = at(ring, i - 1);
      const b = at(ring, i);
      area += a[0] * b[1] - b[0] * a[1];
    }
    expect(area).toBeGreaterThan(0);
  });

  it("leaves out and counts a closed polyline with fewer than 3 distinct vertices", () => {
    const flat = (vertices: Vec2[], bulge = 0): DrawEntity =>
      withId({
        layer: "0",
        style: BY_LAYER,
        type: "polyline",
        vertices: vertices.map((p) => ({ p, bulge })),
        closed: true,
      });
    const { data, skipped } = toOrdinaryGeoJson(
      [
        flat([
          [0, 0],
          [1, 0],
        ]),
        flat([
          [0, 0],
          [1, 0],
          [1, 0],
          [0, 0],
        ]),
        // Two vertices with bulges enclose an area: kept.
        flat(
          [
            [0, 0],
            [1, 0],
          ],
          1,
        ),
      ],
      identity,
      STYLE,
      100,
    );
    expect(skipped).toBe(2);
    expect(data.features).toHaveLength(1);
    const ring = (data.features[0]?.geometry as Polygon).coordinates[0] ?? [];
    expect(ring.length).toBeGreaterThanOrEqual(4);
  });

  it("orients rings counter-clockwise even when the map flips the axes", () => {
    const flip = (p: Vec2): Vec2 => [-p[0], p[1]];
    const sq = withId({
      layer: "0",
      style: BY_LAYER,
      type: "polyline",
      vertices: [
        { p: [0, 0], bulge: 0 },
        { p: [1, 0], bulge: 0 },
        { p: [1, 1], bulge: 0 },
      ],
      closed: true,
    });
    const ring = (toOrdinaryGeoJson([sq], flip, STYLE, 100).data.features[0]?.geometry as Polygon)
      .coordinates[0] as unknown as Vec2[];
    let area = 0;
    for (let i = 1; i < ring.length; i++) {
      const a = at(ring, i - 1);
      const b = at(ring, i);
      area += a[0] * b[1] - b[0] * a[1];
    }
    expect(area).toBeGreaterThan(0);
  });

  it("gives lines, arcs, text and dimensions their types", () => {
    const { data: fc } = toOrdinaryGeoJson(
      [
        withId({ layer: "A", style: BY_LAYER, type: "line", a: [0, 0], b: [1, 0] }, "e1"),
        withId(
          { layer: "A", style: BY_LAYER, type: "arc", c: [0, 0], r: 1, start: 0, end: 1 },
          "e2",
        ),
        withId(
          {
            layer: "A",
            style: BY_LAYER,
            type: "text",
            at: [2, 2],
            height: 1,
            rotation: 0,
            text: "T",
          },
          "e3",
        ),
        withId(
          {
            layer: "A",
            style: BY_LAYER,
            type: "dimension",
            dim: { kind: "aligned", p1: [0, 0], p2: [10, 0], at: [5, 3], text: null },
          },
          "e4",
        ),
      ],
      identity,
      STYLE,
      100,
    );
    const types = fc.features.map((f) => f.geometry.type);
    expect(types.slice(0, 3)).toEqual(["LineString", "LineString", "Point"]);
    expect(fc.features[2]?.properties).toMatchObject({ cadType: "text", text: "T" });
    const dimPoint = fc.features.find(
      (f) => f.properties?.cadType === "dimension" && f.geometry.type === "Point",
    ) as Feature<Point> | undefined;
    expect(dimPoint?.properties?.value).toBe("10.000");
    expect(
      fc.features.filter(
        (f) => f.properties?.cadType === "dimension" && f.geometry.type === "LineString",
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe("LINETYPE_DASH", () => {
  it("lists the MapLibre dash arrays", () => {
    expect(LINETYPE_DASH.Continuous).toBeNull();
    expect(LINETYPE_DASH.Center).toEqual([8, 2, 2, 2]);
    expect(LINETYPE_DASH.Dot).toEqual([0.5, 2]);
  });
});
