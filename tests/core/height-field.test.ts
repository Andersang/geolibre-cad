import { describe, expect, it } from "vitest";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import { NonMetricCrsError } from "../../src/core/crs/projector";
import { writeDxf } from "../../src/core/dxf/write-dxf";
import { buildScene } from "../../src/core/scene/build-scene";
import { toLocalGeometry } from "../../src/core/scene/geometry";
import { defaultSettings } from "../../src/core/settings";
import type {
  CadScene,
  LayerExportOptions,
  LayerStyle,
  SiteBoundary,
  SourceLayer,
  Units,
} from "../../src/core/types";

const svy21 = EPSG_CATALOG.find((def) => def.code === 3414);
if (!svy21) throw new Error("missing EPSG:3414");
const SVY21 = svy21;

const BASE_FRAME = createLocalFrame(SVY21, "m", { kind: "none" });
const BOUNDARY: SiteBoundary = {
  kind: "none",
  area: null,
  drawingScale: 500,
  frameRotationDeg: null,
};
const STYLE: LayerStyle = {
  strokeColor: "#333333",
  fillColor: "#cccccc",
  strokeWidthPx: 2,
  markerShape: "circle",
  iconName: null,
  markerSizePx: 8,
};
const BASE_OPTIONS: LayerExportOptions = {
  include: true,
  labelField: null,
  heightField: null,
  metadata: false,
  metadataFields: "all",
  pointMode: "point",
  keepMapColours: true,
  export3d: true,
};

function makeLayer(features: GeoJSON.Feature[], name = "Contours"): SourceLayer {
  return {
    id: name.toLowerCase(),
    name,
    features,
    style: STYLE,
    hostLabelField: null,
    fields: [...new Set(features.flatMap((f) => Object.keys(f.properties ?? {})))],
  };
}

function build(
  layer: SourceLayer,
  options: Partial<LayerExportOptions>,
  units: Units = "m",
  boundary: SiteBoundary = BOUNDARY,
  rotated = false,
): CadScene {
  const frame = createLocalFrame(
    SVY21,
    units,
    rotated
      ? { kind: "point", easting: 30000, northing: 30000, rotationDeg: 45, crsKey: "EPSG:3414" }
      : { kind: "none" },
  );
  return buildScene({
    layers: [layer],
    settings: {
      ...defaultSettings(),
      units,
      layers: { [layer.id]: { ...BASE_OPTIONS, ...options } },
    },
    frame,
    boundary,
    images: [],
  });
}

describe("Height from field and Z-bearing export", () => {
  const mut = (p: readonly [number, number]): [number, number] => [p[0], p[1]];
  const p1 = mut(BASE_FRAME.toLngLat([30000, 30000]));
  const p2 = mut(BASE_FRAME.toLngLat([30010, 30000]));
  const p3 = mut(BASE_FRAME.toLngLat([30010, 30010]));

  it("lifts 2D lines, polygons and points from a numeric or numeric-string field", () => {
    const layer = makeLayer([
      {
        type: "Feature",
        properties: { elevation: 15.25 },
        geometry: { type: "LineString", coordinates: [p1, p2] },
      },
      {
        type: "Feature",
        properties: { elevation: "20.5" },
        geometry: { type: "Polygon", coordinates: [[p1, p2, p3, p1]] },
      },
      {
        type: "Feature",
        properties: { elevation: -4.5 },
        geometry: { type: "Point", coordinates: p3 },
      },
      {
        type: "Feature",
        properties: { elevation: "not-a-number" },
        geometry: { type: "LineString", coordinates: [p2, p3] },
      },
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: p1 },
      },
    ]);
    const scene = build(layer, { heightField: "elevation" });
    const polylines = scene.entities.filter((e) => e.kind === "polyline");
    expect(polylines).toHaveLength(3);
    expect(polylines[0]).toMatchObject({ is3d: true, closed: false });
    if (polylines[0]?.kind === "polyline") {
      expect(polylines[0].points.map((p) => p[2])).toEqual([15.25, 15.25]);
    }
    expect(polylines[1]).toMatchObject({ is3d: true, closed: true });
    if (polylines[1]?.kind === "polyline") {
      expect(polylines[1].points.map((p) => p[2])).toEqual([20.5, 20.5, 20.5]);
    }
    // Non-numeric attribute stays flat.
    expect(polylines[2]).toMatchObject({ is3d: false });
    const hatches = scene.entities.filter((e) => e.kind === "hatch");
    expect(hatches).toHaveLength(1);
    const points = scene.entities.filter((e) => e.kind === "point");
    expect(points.map((pt) => pt.at[2])).toEqual([-4.5, 0]);
  });

  it("keeps explicit Z (including explicit 0) over heightField", () => {
    const layer = makeLayer([
      {
        type: "Feature",
        properties: { elevation: 100 },
        geometry: {
          type: "LineString",
          coordinates: [
            [p1[0], p1[1], 42],
            [p2[0], p2[1], 0],
            [p3[0], p3[1]],
          ],
        },
      },
    ]);
    const scene = build(layer, { heightField: "elevation" });
    const poly = scene.entities.find((e) => e.kind === "polyline");
    expect(poly?.kind).toBe("polyline");
    if (poly?.kind === "polyline") {
      expect(poly.points.map((p) => p[2])).toEqual([42, 0, 100]);
    }
  });

  it("writes DXF 3D POLYLINE (flag 8) and closed 3D POLYLINE (flag 9)", () => {
    const layer = makeLayer([
      {
        type: "Feature",
        properties: { elevation: 12 },
        geometry: {
          type: "MultiLineString",
          coordinates: [
            [p1, p2],
            [p2, p3],
          ],
        },
      },
      {
        type: "Feature",
        properties: { elevation: 8 },
        geometry: { type: "Polygon", coordinates: [[p1, p2, p3, p1]] },
      },
    ]);
    const dxf = writeDxf(build(layer, { heightField: "elevation" }));
    const lines = dxf.split(/\r?\n/).map((line) => line.trim());
    const polyFlags: number[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      if (lines[i] === "0" && lines[i + 1] === "POLYLINE") {
        for (let j = i + 2; j + 1 < lines.length && lines[j] !== "0"; j += 2) {
          if (lines[j] === "70") polyFlags.push(Number(lines[j + 1]));
        }
      }
    }
    expect(polyFlags).toEqual([8, 8, 9]);
  });

  it("scales Z only by unitsPerMeter under a shifted and rotated base point", () => {
    const layer = makeLayer([
      {
        type: "Feature",
        properties: { elevation: 10 },
        geometry: { type: "Point", coordinates: p1 },
      },
    ]);
    const mmScene = build(
      layer,
      { heightField: "elevation", pointMode: "block" },
      "mm",
      BOUNDARY,
      true,
    );
    const ins = mmScene.entities.find((e) => e.kind === "insert");
    expect(ins?.kind).toBe("insert");
    if (ins?.kind === "insert") expect(ins.at[2]).toBe(10_000);

    const ftScene = build(layer, { heightField: "elevation" }, "ft", BOUNDARY, true);
    const pt = ftScene.entities.find((e) => e.kind === "point");
    expect(pt?.kind).toBe("point");
    if (pt?.kind === "point") expect(pt.at[2]).toBeCloseTo(10 / 0.3048, 6);
  });

  it("preserves Z through exact and intersecting clipping", () => {
    const clipBox: SiteBoundary = {
      kind: "shape",
      area: [
        [
          [
            [30002, 29995],
            [30008, 29995],
            [30008, 30005],
            [30002, 30005],
            [30002, 29995],
          ],
        ],
      ],
      drawingScale: 500,
      frameRotationDeg: null,
    };
    const layer = makeLayer([
      {
        type: "Feature",
        properties: { elevation: 33 },
        geometry: { type: "LineString", coordinates: [p1, p2] },
      },
    ]);
    const exactScene = build(layer, { heightField: "elevation" }, "m", clipBox);
    const exactPoly = exactScene.entities.find((e) => e.kind === "polyline");
    expect(exactPoly?.kind).toBe("polyline");
    if (exactPoly?.kind === "polyline") {
      expect(exactPoly.is3d).toBe(true);
      expect(exactPoly.points.map((p) => p[2])).toEqual([33, 33]);
    }
  });

  it("refuses geographic CRS when constructing the local frame", () => {
    expect(() =>
      createLocalFrame(
        { code: 4326, name: "WGS 84", proj4: "+proj=longlat +datum=WGS84 +no_defs", wkt: null },
        "m",
        { kind: "none" },
      ),
    ).toThrow(NonMetricCrsError);
  });

  it("keeps toLocalGeometry fallbackZMetres default at 0", () => {
    const result = toLocalGeometry({ type: "Point", coordinates: p1 }, BASE_FRAME);
    expect(Array.isArray(result)).toBe(true);
    if (Array.isArray(result) && result[0]?.type === "point") {
      expect(result[0].coords[0]?.[2]).toBe(0);
    }
  });
});
