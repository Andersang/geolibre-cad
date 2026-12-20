import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import { writeDxf } from "../../src/core/dxf/write-dxf";
import { buildScene, type BuildSceneInput } from "../../src/core/scene/build-scene";
import { defaultSettings } from "../../src/core/settings";
import type {
  CadScene,
  LayerExportOptions,
  LayerStyle,
  SiteBoundary,
  SourceLayer,
} from "../../src/core/types";
import { runDxfCheck } from "./run-python";

const SVY21 = EPSG_CATALOG.find((d) => d.code === 3414);
if (!SVY21) throw new Error("missing EPSG:3414");
const FRAME = createLocalFrame(SVY21, "m", { kind: "none" });

const BOUNDARY: SiteBoundary = {
  kind: "none",
  area: null,
  drawingScale: 500,
  frameRotationDeg: null,
};

const STYLE: LayerStyle = {
  strokeColor: "#333333",
  fillColor: null,
  strokeWidthPx: 2,
  markerShape: "circle",
  iconName: null,
  markerSizePx: 8,
};

const OPTIONS: LayerExportOptions = {
  include: true,
  labelField: null,
  heightField: null,
  metadata: false,
  metadataFields: "all",
  pointMode: "block",
  keepMapColours: true,
  export3d: true,
};

function fixture(file: string): GeoJSON.Feature[] {
  const fc = JSON.parse(
    readFileSync(`tests/fixtures/layers/${file}.geojson`, "utf8"),
  ) as GeoJSON.FeatureCollection;
  return fc.features;
}

function layer(name: string, features: GeoJSON.Feature[], style: Partial<LayerStyle> = {}) {
  const source: SourceLayer = {
    id: name.toLowerCase(),
    name,
    features,
    style: { ...STYLE, ...style },
    hostLabelField: null,
    fields: [...new Set(features.flatMap((f) => Object.keys(f.properties ?? {})))],
  };
  return { source };
}

function build(
  layers: { source: SourceLayer }[],
  options: Partial<LayerExportOptions>,
  images: BuildSceneInput["images"] = [],
): CadScene {
  const settings = {
    ...defaultSettings(),
    layers: Object.fromEntries(layers.map(({ source }) => [source.id, { ...OPTIONS, ...options }])),
  };
  return buildScene({
    layers: layers.map((l) => l.source),
    settings,
    frame: FRAME,
    boundary: BOUNDARY,
    images,
  });
}

/** One expected-JSON entity or block entity; `lngLat` is replaced by local `points`. */
interface Spec {
  lngLat?: number[][];
  points?: number[][];
  [key: string]: unknown;
}

interface Expected {
  entities: Spec[];
  [key: string]: unknown;
}

/** Replaces each `lngLat` list (lon, lat[, z]) with `points` projected by the SVY21 frame. */
function localise(spec: Spec): Spec {
  const { lngLat, ...rest } = spec;
  if (!lngLat) return spec;
  return {
    ...rest,
    points: lngLat.map(([lng, lat, z]) => {
      const [x, y] = FRAME.toLocal([lng ?? 0, lat ?? 0]);
      return z === undefined ? [x, y] : [x, y, z];
    }),
  };
}

let dir = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gce-dxf-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Writes the scene and its localised expected JSON to the temp dir and runs ezdxf over them. */
async function roundTrip(
  name: string,
  scene: CadScene,
  adjust: (expected: Expected) => void = () => undefined,
) {
  const expected = JSON.parse(
    readFileSync(`tests/roundtrip/expected/${name}.json`, "utf8"),
  ) as Expected;
  expected.entities = expected.entities.map(localise);
  expected.tolerance = 1e-6;
  adjust(expected);
  const dxfPath = join(dir, `${name}.dxf`);
  const expectedPath = join(dir, `${name}.expected.json`);
  await writeFile(dxfPath, writeDxf(scene), "utf8");
  await writeFile(expectedPath, JSON.stringify(expected), "utf8");
  return runDxfCheck(dxfPath, expectedPath);
}

describe("DXF round trip through ezdxf", () => {
  it("roads: layers, 2D and 3D polylines and upright labels", async () => {
    const scene = build([layer("Roads", fixture("roads"))], { labelField: "name" });
    const result = await roundTrip("roads", scene);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("trees: points with invisible metadata attributes on a marker block", async () => {
    const scene = build([layer("Trees", fixture("trees"))], {
      pointMode: "point",
      metadata: true,
      metadataFields: ["species", "height", "tags"],
    });
    const result = await roundTrip("trees", scene);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("parcels: closed outlines, solid hatch with a hole and per-feature blocks", async () => {
    const parcels = layer("Parcels", fixture("parcels").slice(0, 2), { fillColor: "#cccccc" });
    const result = await roundTrip("parcels", build([parcels], { metadata: true }));
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("parcels without metadata: outline plus hatch on the -FILL layer", async () => {
    const parcels = layer("Parcels", fixture("parcels").slice(0, 1), { fillColor: "#cccccc" });
    const result = await roundTrip("parcels-fill", build([parcels], {}));
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("awkward names: CJK layer and UTF-8 attribute values survive", async () => {
    const features: GeoJSON.Feature[] = [
      {
        type: "Feature",
        properties: { name: "Jalan Besar", species: "樹", note: "first\nsecond" },
        geometry: { type: "Point", coordinates: [103.85, 1.29] },
      },
      {
        type: "Feature",
        properties: { name: "道路", species: "Rain tree", note: "tab\there" },
        geometry: { type: "Point", coordinates: [103.851, 1.291] },
      },
    ];
    const scene = build([layer("道路", features)], {
      metadata: true,
      metadataFields: ["name", "species", "note"],
    });
    const result = await roundTrip("awkward-names", scene);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("closed 3D polyline: the repeated closing vertex is written once", async () => {
    const ring = [
      [103.85, 1.29, 1],
      [103.851, 1.29, 2],
      [103.851, 1.291, 3],
    ] as const;
    const local = [...ring, ring[0]].map(([lng, lat, z]) => {
      const [x, y] = FRAME.toLocal([lng, lat]);
      return [x, y, z] as const;
    });
    const scene: CadScene = {
      units: "m",
      layers: [{ name: "Ridge", color: { trueColor: 0xff0000, aci: 1 }, lineweight: 25 }],
      blocks: [],
      entities: [{ kind: "polyline", layer: "Ridge", points: local, closed: true, is3d: true }],
      skipped: [],
    };
    const result = await roundTrip("closed-3d", scene);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("images: IMAGE entity with a relative path, size and bottom-left origin", async () => {
    const scene = build([], {}, [
      {
        path: "images/site.png",
        origin: FRAME.toLocal([103.85, 1.29]),
        widthPx: 200,
        heightPx: 100,
        pixelSize: 0.5,
      },
    ]);
    const result = await roundTrip("image", scene);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("true coordinates with fill and metadata: hatch on -FILL with transparency, framed view", async () => {
    const parcels = layer("Parcels", fixture("parcels").slice(0, 1), {
      fillColor: "#cccccc",
      fillOpacity: 0.4,
    });
    const scene = build([parcels], { metadata: true });
    const corners = [
      [103.85, 1.29],
      [103.851, 1.29],
      [103.851, 1.291],
      [103.85, 1.291],
    ].map(([lng, lat]) => FRAME.toLocal([lng ?? 0, lat ?? 0]));
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
    const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
    const result = await roundTrip("parcels-framed", scene, (expected) => {
      expected.extents = { min: [minX, minY], max: [maxX, maxY] };
      expected.view = {
        center: [(minX + maxX) / 2, (minY + maxY) / 2],
        size: Math.max(maxX - minX, maxY - minY),
      };
    });
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("map colours: each feature's true colour (420) and nearest ACI on outline, hatch, insert", async () => {
    const VIRIDIS = ["#440154", "#3b528b", "#5ec962", "#fde725"];
    const levelsColour = (f: GeoJSON.Feature): string => {
      const levels = Number(f.properties?.levels);
      return VIRIDIS[levels < 2 ? 0 : levels < 8 ? 1 : levels < 13 ? 2 : 3] ?? "";
    };
    const buildings = [1, 5, 10, 20].map((levels, i): GeoJSON.Feature => {
      const x = 103.85 + i * 0.001;
      return {
        type: "Feature",
        properties: { levels },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [x, 1.29],
              [x + 0.0001, 1.29],
              [x + 0.0001, 1.2901],
              [x, 1.2901],
              [x, 1.29],
            ],
          ],
        },
      };
    });
    const trees = ["red", "plain"].map((kind, i): GeoJSON.Feature => ({
      type: "Feature",
      properties: { kind },
      geometry: { type: "Point", coordinates: [103.86 + i * 0.001, 1.29] },
    }));
    const scene = build(
      [
        {
          source: {
            ...layer("Buildings", buildings, { strokeColor: "", fillColor: "" }).source,
            mapColors: { line: levelsColour, fill: levelsColour },
          },
        },
        {
          source: {
            ...layer("Trees", trees).source,
            mapColors: {
              point: (f: GeoJSON.Feature) => (f.properties?.kind === "red" ? "#ff0000" : "#333333"),
            },
          },
        },
      ],
      {},
    );
    const result = await roundTrip("map-colours", scene);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("images are drawn before the vectors; PNG has transparency on, JPEG does not", async () => {
    const parcels = layer("Parcels", fixture("parcels").slice(0, 1));
    const image = (path: string, transparent: boolean) => ({
      path,
      origin: FRAME.toLocal([103.85, 1.29]),
      widthPx: 200,
      heightPx: 100,
      pixelSize: 0.5,
      transparent,
    });
    const scene = build([parcels], {}, [image("images/a.png", true), image("images/b.jpg", false)]);
    const result = await roundTrip("images-order", scene);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });
});

describe("3D buildings round trip through ezdxf", () => {
  /** Millimetres with a base point near the site, so heights must scale by 1000 only. */
  const MM_FRAME = createLocalFrame(SVY21, "mm", {
    kind: "point",
    easting: 29990,
    northing: 29990,
    rotationDeg: 0,
    crsKey: "EPSG:3414",
  });
  const M_FRAME = createLocalFrame(SVY21, "m", { kind: "none" });
  /** A ring of the projected-metre rectangle at (x, y), in WGS84. */
  const ring = (x: number, y: number, w: number, h: number, reverse = false): number[][] => {
    const corners: [number, number][] = [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
      [x, y],
    ];
    return (reverse ? corners.reverse() : corners).map((p) => [...M_FRAME.toLngLat(p)]);
  };
  const feature = (rings: number[][][], properties: Record<string, number>): GeoJSON.Feature => ({
    type: "Feature",
    properties,
    geometry: { type: "Polygon", coordinates: rings },
  });

  it("reads back closed meshes with their bounding box and volume", async () => {
    const source: SourceLayer = {
      ...layer("Buildings", [
        feature([ring(30000, 30000, 10, 6), ring(30004, 30002, 2, 2, true)], { height: 12 }),
        feature([ring(30020, 30000, 5, 4)], { height: 9, base: 3 }),
      ]).source,
      extrusion: {
        height: (f) => Number(f.properties?.height),
        base: (f) => Number(f.properties?.base ?? 0),
        color: "#aabbcc",
      },
    };
    const scene = buildScene({
      layers: [source],
      settings: { ...defaultSettings(), units: "mm", layers: { [source.id]: OPTIONS } },
      frame: MM_FRAME,
      boundary: BOUNDARY,
      images: [],
    });
    const meshes = scene.entities.filter((e) => e.kind === "mesh");
    expect(meshes).toHaveLength(2);
    // The box of what was written; the volumes are the exact building volumes in mm³.
    const bbox = (vertices: readonly (readonly number[])[]) => ({
      min: [0, 1, 2].map((i) => Math.min(...vertices.map((v) => v[i] ?? 0))),
      max: [0, 1, 2].map((i) => Math.max(...vertices.map((v) => v[i] ?? 0))),
    });
    const [holed, plain] = meshes.map((m) => bbox(m.vertices));
    expect(holed?.min[0]).toBeCloseTo(10000, 3);
    expect(holed?.max).toEqual([expect.closeTo(20000, 3), expect.closeTo(16000, 3), 12000]);
    expect(plain?.min[2]).toBe(3000);
    const result = await roundTrip("buildings-3d", scene, (expected) => {
      expected.entities = [
        {
          type: "POLYLINE",
          layer: "Buildings-3D",
          mesh: { vertices: 16, faces: 8 + 2 * 8, bbox: holed, volume: 56 * 12 * 1e9 },
        },
        {
          type: "POLYLINE",
          layer: "Buildings-3D",
          mesh: { vertices: 8, faces: 8, hidden_edges: 4, bbox: plain, volume: 20 * 6 * 1e9 },
        },
      ];
    });
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("exports GeoLibre fill-pattern layers as matching DXF HATCH patterns", async () => {
    const poly = (x: number, y: number): GeoJSON.Feature => ({
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [ring(x, y, 5, 5)],
      },
    });
    const layers = [
      layer("Diag", [poly(30000, 30000)], {
        fillColor: "#336699",
        fillPattern: "diagonal-stripes",
      }),
      layer("Cross", [poly(30010, 30000)], { fillColor: "#336699", fillPattern: "cross-hatch" }),
      layer("Dotted", [poly(30020, 30000)], { fillColor: "#336699", fillPattern: "dots" }),
    ];
    const scene = build(layers, {});
    const expected = {
      insunits: 6,
      tolerance: 1e-6,
      entities: [
        { type: "HATCH", layer: "Diag-FILL", pattern: "ANSI31", solid_fill: false },
        { type: "HATCH", layer: "Cross-FILL", pattern: "ANSI37", solid_fill: false },
        { type: "HATCH", layer: "Dotted-FILL", pattern: "DOTS", solid_fill: false },
      ],
    };
    const dxfPath = join(dir, "fill-patterns.dxf");
    const expectedPath = join(dir, "fill-patterns.expected.json");
    await writeFile(dxfPath, writeDxf(scene), "utf8");
    await writeFile(expectedPath, JSON.stringify(expected), "utf8");
    const result = await runDxfCheck(dxfPath, expectedPath);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("exports 3D contours, spot heights and heightField layers in mm with rotated base point", async () => {
    const rotFrame = createLocalFrame(SVY21, "mm", {
      kind: "point",
      easting: 30000,
      northing: 30000,
      rotationDeg: 30,
      crsKey: "EPSG:3414",
    });
    const toLngLat = (x: number, y: number): [number, number] => {
      const [lng, lat] = M_FRAME.toLngLat([x, y]);
      return [lng, lat];
    };
    const p1 = toLngLat(30000, 30000);
    const p2 = toLngLat(30010, 30000);
    const p3 = toLngLat(30010, 30010);
    const contoursZ = layer("ContoursZ", [
      {
        type: "Feature",
        properties: { elevation: 12.5 },
        geometry: {
          type: "LineString",
          coordinates: [
            [p1[0], p1[1], 12.5],
            [p2[0], p2[1], 12.5],
          ],
        },
      },
    ]);
    const contoursAttr = layer("ContoursAttr", [
      {
        type: "Feature",
        properties: { elevation: 25 },
        geometry: {
          type: "LineString",
          coordinates: [p1, p2],
        },
      },
      {
        type: "Feature",
        properties: { elevation: -3.2 },
        geometry: {
          type: "Point",
          coordinates: p3,
        },
      },
    ]);
    const polyAttr = layer(
      "Terrace",
      [
        {
          type: "Feature",
          properties: { elev: 7.5 },
          geometry: {
            type: "Polygon",
            coordinates: [[p1, p2, p3, p1]],
          },
        },
      ],
      { fillColor: "#aaaaaa" },
    );
    const scene = buildScene({
      layers: [contoursZ.source, contoursAttr.source, polyAttr.source],
      settings: {
        ...defaultSettings(),
        units: "mm",
        layers: {
          [contoursZ.source.id]: { ...OPTIONS },
          [contoursAttr.source.id]: {
            ...OPTIONS,
            heightField: "elevation",
            pointMode: "point",
          },
          [polyAttr.source.id]: { ...OPTIONS, heightField: "elev" },
        },
      },
      frame: rotFrame,
      boundary: BOUNDARY,
      images: [],
    });
    const dxfPath = join(dir, "heights-3d.dxf");
    const expectedPath = join(dir, "heights-3d.expected.json");
    const [lp1x, lp1y] = rotFrame.toLocal(p1);
    const [lp2x, lp2y] = rotFrame.toLocal(p2);
    const [lp3x, lp3y] = rotFrame.toLocal(p3);
    const expected = {
      insunits: 4,
      tolerance: 1e-3,
      entities: [
        {
          type: "POLYLINE",
          layer: "ContoursZ",
          closed: false,
          points: [
            [lp1x, lp1y, 12500],
            [lp2x, lp2y, 12500],
          ],
        },
        {
          type: "POLYLINE",
          layer: "ContoursAttr",
          closed: false,
          points: [
            [lp1x, lp1y, 25000],
            [lp2x, lp2y, 25000],
          ],
        },
        {
          type: "POINT",
          layer: "ContoursAttr",
          points: [[lp3x, lp3y, -3200]],
        },
        {
          type: "POLYLINE",
          layer: "Terrace",
          closed: true,
          points: [
            [lp1x, lp1y, 7500],
            [lp2x, lp2y, 7500],
            [lp3x, lp3y, 7500],
          ],
        },
        {
          type: "HATCH",
          layer: "Terrace-FILL",
          solid_fill: true,
        },
      ],
    };
    await writeFile(dxfPath, writeDxf(scene), "utf8");
    await writeFile(expectedPath, JSON.stringify(expected), "utf8");
    const result = await runDxfCheck(dxfPath, expectedPath);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("exports unified single DXF with 3D contours, 3D index labels, spot heights, and smoothed plinth terrain mesh", async () => {
    const utm48 = EPSG_CATALOG.find((c) => c.code === 32648);
    if (!utm48) throw new Error("missing EPSG:32648");
    const rotFrame = createLocalFrame(utm48, "mm", {
      kind: "point",
      easting: 370000,
      northing: 142000,
      rotationDeg: 30,
      crsKey: "EPSG:32648",
    });
    const p1 = rotFrame.toLngLat([0, 0]);
    const p2 = rotFrame.toLngLat([20000, 0]);
    const p3 = rotFrame.toLngLat([10000, 10000]);

    const idxContour = layer("ContoursIndex", [
      {
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [p1[0], p1[1], 30],
            [p2[0], p2[1], 30],
          ],
        },
        properties: { elevation: 30, label: "30m", index: true },
      },
    ]);
    const spotPts = layer("SpotHeights", [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [p3[0], p3[1], 42.5] },
        properties: { elevation: 42.5 },
      },
    ]);
    const meshLayer: SourceLayer = {
      id: "terrain-mesh",
      name: "TerrainMesh",
      features: [],
      style: STYLE,
      hostLabelField: null,
      fields: [],
      terrainMesh: {
        cols: 3,
        rows: 3,
        originX: 370000,
        originY: 142000,
        spacingM: 10,
        crsProj4: utm48.proj4,
        crsCode: 32648,
        heights: new Float32Array([10, 12, 14, 11, 13, 15, 12, 14, 16]),
        mode: "plinth",
        plinthBaseM: 0,
        smoothed: true,
        gridSmoothM: 0,
        meshSmoothPasses: 2,
      },
    };
    const scene = buildScene({
      layers: [idxContour.source, spotPts.source, meshLayer],
      settings: {
        ...defaultSettings(),
        units: "mm",
        layers: {
          [idxContour.source.id]: { ...OPTIONS, labelField: "label" },
          [spotPts.source.id]: { ...OPTIONS, pointMode: "point" },
          [meshLayer.id]: { ...OPTIONS, labelField: null },
        },
      },
      frame: rotFrame,
      boundary: BOUNDARY,
      images: [],
    });

    const dxfPath = join(dir, "unified-topo.dxf");
    const expectedPath = join(dir, "unified-topo.expected.json");
    const [lp1x, lp1y] = rotFrame.toLocal(p1);
    const [lp2x, lp2y] = rotFrame.toLocal(p2);
    const [lp3x, lp3y] = rotFrame.toLocal(p3);
    const expected = {
      insunits: 4,
      tolerance: 1e-2,
      entities: [
        {
          type: "POLYLINE",
          layer: "ContoursIndex",
          closed: false,
          points: [
            [lp1x, lp1y, 30000],
            [lp2x, lp2y, 30000],
          ],
        },
        {
          type: "TEXT",
          layer: "ContoursIndex-TEXT",
          text: "30m",
          points: [[(lp1x + lp2x) / 2, (lp1y + lp2y) / 2, 30000]],
        },
        {
          type: "POINT",
          layer: "SpotHeights",
          points: [[lp3x, lp3y, 42500]],
        },
        {
          type: "POLYLINE",
          layer: "TerrainMesh",
          mesh: {
            vertices: 18,
            faces: 24,
            volume: 5.2e12,
          },
        },
      ],
    };
    await writeFile(dxfPath, writeDxf(scene), "utf8");
    await writeFile(expectedPath, JSON.stringify(expected), "utf8");
    const result = await runDxfCheck(dxfPath, expectedPath);
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });
});
