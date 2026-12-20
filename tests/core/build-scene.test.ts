import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cadColor } from "../../src/core/cad/color";
import { EPSG_CATALOG, type CrsDef } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame, type LocalFrame } from "../../src/core/crs/local-frame";
import { buildScene, type BuildSceneInput } from "../../src/core/scene/build-scene";
import { geometryEntities, toLocalGeometry } from "../../src/core/scene/geometry";
import { interiorPoint } from "../../src/core/scene/labels";
import {
  polygonSelfIntersects,
  SELF_INTERSECTION_MAX_VERTICES,
} from "../../src/core/scene/self-intersection";
import { defaultSettings } from "../../src/core/settings";
import type {
  BasePoint,
  CadEntity,
  CadScene,
  LayerExportOptions,
  LayerStyle,
  SiteBoundary,
  SourceLayer,
  Vec2,
  Vec3,
} from "../../src/core/types";

function svy21(): CrsDef {
  const def = EPSG_CATALOG.find((d) => d.code === 3414);
  if (!def) throw new Error("missing 3414");
  return def;
}

const NO_BASE: BasePoint = { kind: "none" };
const FRAME = createLocalFrame(svy21(), "m", NO_BASE);

const NO_BOUNDARY: SiteBoundary = {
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

function fixture(file: string): GeoJSON.Feature[] {
  const fc = JSON.parse(
    readFileSync(`tests/fixtures/layers/${file}.geojson`, "utf8"),
  ) as GeoJSON.FeatureCollection;
  return fc.features;
}

function layer(name: string, features: GeoJSON.Feature[], style: Partial<LayerStyle> = {}) {
  const fields = [...new Set(features.flatMap((f) => Object.keys(f.properties ?? {})))];
  const source: SourceLayer = {
    id: name.toLowerCase(),
    name,
    features,
    style: { ...STYLE, ...style },
    hostLabelField: null,
    fields,
  };
  return source;
}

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

function build(
  layers: { source: SourceLayer; options?: Partial<LayerExportOptions> }[],
  extra: Partial<Omit<BuildSceneInput, "layers">> = {},
): CadScene {
  const settings = {
    ...defaultSettings(),
    layers: Object.fromEntries(
      layers.map(({ source, options }) => [source.id, { ...OPTIONS, ...options }]),
    ),
  };
  return buildScene({
    layers: layers.map((l) => l.source),
    settings,
    frame: FRAME,
    boundary: NO_BOUNDARY,
    images: [],
    ...extra,
  });
}

function ofKind<K extends CadEntity["kind"]>(
  entities: readonly CadEntity[],
  kind: K,
  layerName?: string,
): Extract<CadEntity, { kind: K }>[] {
  return entities.filter(
    (e): e is Extract<CadEntity, { kind: K }> =>
      e.kind === kind && (layerName === undefined || e.layer === layerName),
  );
}

function layerNames(scene: CadScene): string[] {
  return scene.layers.map((l) => l.name);
}

describe("toLocalGeometry", () => {
  it("flattens multi-geometries and collections, keeping Z or using 0", () => {
    const out = toLocalGeometry(
      {
        type: "GeometryCollection",
        geometries: [
          {
            type: "MultiPoint",
            coordinates: [
              [103.85, 1.29, 4],
              [103.851, 1.29],
            ],
          },
          {
            type: "LineString",
            coordinates: [
              [103.85, 1.29],
              [103.851, 1.291],
            ],
          },
          { type: "Point", coordinates: [103.852, 1.29] },
        ],
      },
      FRAME,
    );
    if (!Array.isArray(out)) throw new Error(out.skipped);
    expect(out.map((g) => g.type)).toEqual(["point", "line"]);
    const points = out[0];
    if (points?.type !== "point") throw new Error("expected points");
    expect(points.coords).toHaveLength(3);
    expect(points.coords[0]?.[2]).toBe(4);
    expect(points.coords[1]?.[2]).toBe(0);
  });

  it("rejects null, empty, non-finite and short-ring geometry with a reason", () => {
    expect(toLocalGeometry(null, FRAME)).toEqual({ skipped: "null geometry" });
    expect(toLocalGeometry({ type: "MultiPolygon", coordinates: [] }, FRAME)).toEqual({
      skipped: "empty geometry",
    });
    expect(toLocalGeometry({ type: "Point", coordinates: [NaN, 1.29] }, FRAME)).toEqual({
      skipped: "invalid coordinates",
    });
    const shortRing: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [103.85, 1.29],
          [103.851, 1.29],
          [103.85, 1.29],
        ],
      ],
    };
    expect(toLocalGeometry(shortRing, FRAME)).toEqual({ skipped: "invalid geometry" });
  });

  it("rejects coordinates outside the WGS84 range", () => {
    for (const coordinates of [
      [181, 1.29],
      [-180.5, 1.29],
      [103.85, 90.1],
      [103.85, -91],
      [Infinity, 1.29],
    ]) {
      expect(toLocalGeometry({ type: "Point", coordinates }, FRAME)).toEqual({
        skipped: "invalid coordinates",
      });
    }
  });
});

describe("buildScene: plain CAD", () => {
  it("writes a polygon with a hole as closed polylines plus one hatch on the -FILL layer", () => {
    const parcels = layer("Parcels", fixture("parcels").slice(0, 1), { fillColor: "#cccccc" });
    const scene = build([{ source: parcels }]);
    const lines = ofKind(scene.entities, "polyline", "Parcels");
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.closed && !l.is3d)).toBe(true);
    const hatches = ofKind(scene.entities, "hatch", "Parcels-FILL");
    expect(hatches).toHaveLength(1);
    expect(hatches[0]?.rings).toHaveLength(2);
    expect(layerNames(scene)).toEqual(["Parcels", "Parcels-FILL"]);
    // The outline layer takes the stroke colour, the -FILL layer the fill colour.
    expect(scene.layers[0]?.color.trueColor).toBe(0x333333);
    expect(scene.layers[1]?.color.trueColor).toBe(0xcccccc);
    expect(scene.units).toBe("m");
    expect(scene.skipped).toEqual([]);
  });

  it("marks 3D lines and labels lines upright on the -TEXT layer", () => {
    const roads = layer("Roads", fixture("roads"));
    const scene = build([{ source: roads, options: { labelField: "name" } }]);
    const lines = ofKind(scene.entities, "polyline", "Roads");
    expect(lines).toHaveLength(5);
    expect(lines.filter((l) => l.is3d)).toHaveLength(1);
    expect(lines.find((l) => l.is3d)?.points[0]?.[2]).toBe(10);
    const texts = ofKind(scene.entities, "text", "Roads-TEXT");
    expect(texts.map((t) => t.text)).toEqual(["Jalan Besar", "道路", "Flyover"]);
    for (const t of texts) {
      expect(t.rotationDeg).toBeGreaterThan(-90);
      expect(t.rotationDeg).toBeLessThanOrEqual(90);
      expect(t.height).toBeCloseTo(1.25, 9);
    }
    // 道路's longest part runs east to west: its label is flipped to read left to right.
    const flipped = texts[1];
    expect(flipped?.rotationDeg).toBeLessThan(0);
    expect(flipped?.rotationDeg).toBeGreaterThan(-20);
    expect(layerNames(scene)).toEqual(["Roads", "Roads-TEXT"]);
  });

  it("writes points as POINT entities in point mode", () => {
    const trees = layer("Trees", fixture("trees"));
    const scene = build([{ source: trees, options: { pointMode: "point" } }]);
    const points = ofKind(scene.entities, "point", "Trees");
    expect(points).toHaveLength(5);
    expect(points[1]?.at[2]).toBe(3);
    expect(scene.blocks).toHaveLength(0);
  });

  it("writes points as inserts of one marker block sized in paper mm", () => {
    const trees = layer("Trees", fixture("trees"));
    const scene = build([{ source: trees, options: { pointMode: "block" } }]);
    const inserts = ofKind(scene.entities, "insert", "Trees");
    expect(inserts).toHaveLength(5);
    expect(inserts.every((i) => i.block === "M_Trees" && i.attributes.length === 0)).toBe(true);
    expect(scene.blocks.map((b) => b.name)).toEqual(["M_Trees"]);
    const circle = ofKind(scene.blocks[0]?.entities ?? [], "polyline")[0];
    // 8 px / 2 x 0.25 mm x 500 / 1000 = 0.5 m.
    for (const p of circle?.points ?? []) expect(Math.hypot(p[0], p[1])).toBeCloseTo(0.5, 9);
  });

  it("names icon stand-in blocks after the sanitised icon", () => {
    const trees = layer("Trees", fixture("trees"), { markerShape: "icon", iconName: "tree/big" });
    const scene = build([{ source: trees }]);
    expect(scene.blocks.map((b) => b.name)).toEqual(["M_Trees_tree_big"]);
    expect(ofKind(scene.blocks[0]?.entities ?? [], "polyline")).toHaveLength(3);
  });

  it("keeps companion layer names unique against a user layer named like one", () => {
    const roads = layer("Roads", fixture("roads"));
    const other = { ...layer("Roads-TEXT", fixture("roads")), id: "other" };
    const scene = build([{ source: roads, options: { labelField: "name" } }, { source: other }]);
    // The user layer keeps its literal name; the companion yields.
    expect(layerNames(scene)).toEqual(["Roads", "Roads-TEXT-2", "Roads-TEXT"]);
    expect(ofKind(scene.entities, "text", "Roads-TEXT-2")).toHaveLength(3);
    expect(ofKind(scene.entities, "text", "Roads-TEXT")).toHaveLength(0);
  });
});

describe("buildScene: metadata", () => {
  it("attaches the chosen fields plus GL_ID as invisible attributes on marker inserts", () => {
    const trees = layer("Trees", fixture("trees"));
    const scene = build([
      {
        source: trees,
        options: {
          metadata: true,
          metadataFields: ["species", "height", "tags"],
          pointMode: "point",
        },
      },
    ]);
    const inserts = ofKind(scene.entities, "insert", "Trees");
    expect(inserts).toHaveLength(5);
    for (const insert of inserts) {
      expect(insert.attributes.map((a) => a.tag)).toEqual(["SPECIES", "HEIGHT", "TAGS", "GL_ID"]);
      expect(insert.attributes.every((a) => !a.visible)).toBe(true);
    }
    expect(inserts[0]?.attributes.map((a) => a.value)).toEqual([
      "Rain tree",
      "18.5",
      '["a","b"]',
      "T1",
    ]);
    expect(inserts[2]?.attributes.map((a) => a.value)).toEqual(["Angsana", "", '{"x":1}', "2"]);
    expect(scene.blocks).toEqual([
      expect.objectContaining({
        name: "M_Trees",
        attributeTags: ["SPECIES", "HEIGHT", "TAGS", "GL_ID"],
      }),
    ]);
  });

  it("writes one block per polygon feature, inserted at its first vertex", () => {
    const features = fixture("parcels");
    const parcels = layer("Parcels", features, { fillColor: "#cccccc" });
    const scene = build([{ source: parcels, options: { metadata: true } }]);
    const n = features.length;
    expect(scene.blocks.map((b) => b.name)).toEqual(
      Array.from({ length: n }, (_, i) => `F_Parcels_${String(i + 1)}`),
    );
    const inserts = ofKind(scene.entities, "insert", "Parcels");
    expect(inserts).toHaveLength(n);
    features.forEach((f, i) => {
      const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
      const first =
        (g.type === "Polygon" ? g.coordinates[0]?.[0] : g.coordinates[0]?.[0]?.[0]) ?? [];
      const [x, y] = FRAME.toLocal([first[0] ?? 0, first[1] ?? 0]);
      expect(inserts[i]?.at[0]).toBeCloseTo(x, 6);
      expect(inserts[i]?.at[1]).toBeCloseTo(y, 6);
      expect(inserts[i]?.block).toBe(`F_Parcels_${String(i + 1)}`);
      expect(inserts[i]?.attributes.map((a) => a.tag)).toEqual(["NAME", "AREA", "GL_ID"]);
    });
    // Entities are relative to the first vertex; the hatch goes inside the block, on -FILL (I3).
    const block = scene.blocks[0];
    expect(ofKind(block?.entities ?? [], "polyline")[0]?.points[0]).toEqual([0, 0, 0]);
    expect(ofKind(block?.entities ?? [], "hatch", "Parcels-FILL")).toHaveLength(1);
    expect(layerNames(scene)).toEqual(["Parcels", "Parcels-FILL"]);
    expect(ofKind(scene.entities, "hatch")).toHaveLength(0);
  });
});

describe("buildScene: self-intersecting polygons", () => {
  const BOW_TIE = "Bow tie";

  function parcelsWithFill(): SourceLayer {
    return layer("Parcels", fixture("parcels"), { fillColor: "#cccccc" });
  }

  it("exports a bow-tie as outline only, without hatch, and notes it", () => {
    const scene = build([{ source: parcelsWithFill() }]);
    // Lot 1: 2 rings, Lot 2: 1, Lot 3: 2 polygons, bow tie: 1.
    expect(ofKind(scene.entities, "polyline", "Parcels")).toHaveLength(6);
    // Lot 1, Lot 2 and both parts of Lot 3 are hatched; the bow tie is not.
    expect(ofKind(scene.entities, "hatch", "Parcels-FILL")).toHaveLength(4);
    expect(scene.skipped).toEqual([
      "Exported 1 self-intersecting polygons in Parcels without fill",
    ]);
  });

  it("leaves the hatch out of the bow-tie's feature block with metadata on", () => {
    const parcels = parcelsWithFill();
    const scene = build([{ source: parcels, options: { metadata: true } }]);
    const index = parcels.features.findIndex((f) => f.properties?.name === BOW_TIE);
    const block = scene.blocks.find((b) => b.name === `F_Parcels_${String(index + 1)}`);
    expect(ofKind(block?.entities ?? [], "polyline")).toHaveLength(1);
    expect(ofKind(block?.entities ?? [], "hatch")).toHaveLength(0);
    expect(ofKind(scene.blocks[0]?.entities ?? [], "hatch")).toHaveLength(1);
    expect(scene.skipped).toEqual([
      "Exported 1 self-intersecting polygons in Parcels without fill",
    ]);
  });

  it("does not note anything without a fill colour", () => {
    const scene = build([{ source: layer("Parcels", fixture("parcels")) }]);
    expect(scene.skipped).toEqual([]);
  });
});

describe("polygonSelfIntersects", () => {
  const square: Vec2[] = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
    [0, 0],
  ];

  it("finds crossings within a ring and between rings", () => {
    const bowTie: Vec2[] = [
      [0, 0],
      [4, 4],
      [4, 0],
      [0, 4],
      [0, 0],
    ];
    const insideHole: Vec2[] = [
      [1, 1],
      [1, 3],
      [3, 3],
      [3, 1],
      [1, 1],
    ];
    const crossingHole: Vec2[] = [
      [3, 1],
      [3, 3],
      [5, 3],
      [5, 1],
      [3, 1],
    ];
    expect(polygonSelfIntersects([square])).toBe(false);
    expect(polygonSelfIntersects([bowTie])).toBe(true);
    expect(polygonSelfIntersects([square, insideHole])).toBe(false);
    expect(polygonSelfIntersects([square, crossingHole])).toBe(true);
  });

  it("treats rings above the vertex limit as valid", () => {
    /** A bow-tie whose first edge is split into `steps` collinear pieces. */
    const bowTie = (steps: number): Vec2[] => [
      ...Array.from({ length: steps }, (_, k): Vec2 => [(4 * k) / steps, (4 * k) / steps]),
      [4, 4],
      [4, 0],
      [0, 4],
      [0, 0],
    ];
    // 10 steps put a vertex exactly on the crossing (2, 2); 7 steps do not.
    expect(polygonSelfIntersects([bowTie(10)])).toBe(true);
    expect(polygonSelfIntersects([bowTie(7)])).toBe(true);
    expect(polygonSelfIntersects([bowTie(SELF_INTERSECTION_MAX_VERTICES)])).toBe(false);
  });
});

describe("buildScene: broken features (Review Focus 1)", () => {
  it("skips and counts null, empty, non-finite and short-ring features without throwing", () => {
    const broken = layer("Broken", fixture("broken"));
    const scene = build([{ source: broken, options: { pointMode: "point" } }]);
    expect(ofKind(scene.entities, "point", "Broken")).toHaveLength(1);
    expect(scene.skipped).toEqual([
      "Skipped 1 features in Broken: null geometry",
      "Skipped 1 features in Broken: empty geometry",
      "Skipped 1 features in Broken: invalid coordinates",
      "Skipped 1 features in Broken: invalid geometry",
    ]);
  });

  describe("clip failures", () => {
    afterEach(() => {
      vi.doUnmock("../../src/core/clip/clip");
      vi.resetModules();
    });

    type ClipModule = typeof import("../../src/core/clip/clip");

    /** Re-imports buildScene with a clipGeometry that throws the error made by `makeError`. */
    async function buildWithFailingClip(makeError: (clip: ClipModule) => Error): Promise<CadScene> {
      vi.resetModules();
      vi.doMock("../../src/core/clip/clip", async (importOriginal) => {
        const original = await importOriginal<ClipModule>();
        return {
          ...original,
          clipGeometry: () => {
            throw makeError(original);
          },
        };
      });
      const mod = await import("../../src/core/scene/build-scene");
      const trees = layer("Trees", fixture("trees").slice(0, 2));
      return mod.buildScene({
        layers: [trees],
        settings: { ...defaultSettings(), layers: { trees: OPTIONS } },
        frame: FRAME,
        boundary: NO_BOUNDARY,
        images: [],
      });
    }

    it("counts InvalidGeometryError from clipping as invalid geometry", async () => {
      const scene = await buildWithFailingClip(
        (clip) => new clip.InvalidGeometryError("bad", null),
      );
      expect(scene.skipped).toEqual(["Skipped 2 features in Trees: invalid geometry"]);
      expect(scene.entities).toHaveLength(0);
    });

    it("lets any other error propagate", async () => {
      await expect(buildWithFailingClip(() => new Error("bug"))).rejects.toThrow("bug");
    });
  });
});

describe("buildScene: boundary, reference and images", () => {
  function square(center: Vec2, half: number): SiteBoundary {
    const [cx, cy] = center;
    return {
      kind: "shape",
      area: [
        [
          [
            [cx - half, cy - half],
            [cx + half, cy - half],
            [cx + half, cy + half],
            [cx - half, cy + half],
            [cx - half, cy - half],
          ],
        ],
      ],
      drawingScale: 500,
      frameRotationDeg: null,
    };
  }

  it("draws a shape boundary on BOUNDARY and clips exactly", () => {
    const trees = layer("Trees", fixture("trees"));
    const center = FRAME.toLocal([103.8502, 1.2902]);
    const scene = build([{ source: trees, options: { pointMode: "point" } }], {
      boundary: square(center, 50),
    });
    expect(ofKind(scene.entities, "point", "Trees")).toHaveLength(3);
    expect(ofKind(scene.entities, "polyline", "BOUNDARY")).toHaveLength(1);
    expect(layerNames(scene)).toEqual(["Trees", "BOUNDARY"]);
    expect(scene.skipped).toEqual([]);
  });

  it("draws a paper boundary on SHEET, and the base point on 00_REFERENCE", () => {
    const frame: LocalFrame = createLocalFrame(svy21(), "mm", {
      kind: "point",
      easting: 29000,
      northing: 30000,
      rotationDeg: 30,
      crsKey: null,
    });
    const scene = build([], {
      frame,
      boundary: { ...square([0, 0], 100_000), kind: "paper", frameRotationDeg: 0 },
      images: [
        { path: "images/aerial.png", origin: [1, 2], widthPx: 10, heightPx: 20, pixelSize: 250 },
      ],
    });
    expect(layerNames(scene)).toEqual(["SHEET", "00_REFERENCE", "IMAGES"]);
    const reference = ofKind(scene.entities, "polyline", "00_REFERENCE");
    // Crosshair arms are 2 m long (2000 mm) centred on the origin.
    expect(reference[0]?.points).toEqual([
      [-1000, 0, 0],
      [1000, 0, 0],
    ]);
    const north = ofKind(scene.entities, "text", "00_REFERENCE")[0];
    expect(north?.text).toBe("N");
    expect(north?.rotationDeg).toBe(30);
    expect(ofKind(scene.entities, "image", "IMAGES")).toEqual([
      {
        kind: "image",
        layer: "IMAGES",
        path: "images/aerial.png",
        origin: [1, 2],
        widthPx: 10,
        heightPx: 20,
        pixelSize: 250,
      },
    ]);
  });
});

describe("interiorPoint", () => {
  it("uses the centroid when inside, else the longest horizontal chord's midpoint", () => {
    const squareRing: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ];
    expect(interiorPoint([squareRing])).toEqual([2, 2]);
    // A U shape: the centroid falls in the notch.
    const u: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [8, 10],
      [8, 2],
      [2, 2],
      [2, 10],
      [0, 10],
      [0, 0],
    ];
    const [x, y] = interiorPoint([u]);
    expect(y).toBe(5);
    expect(x === 1 || x === 9).toBe(true);
  });
});

describe("Z scaling (I1)", () => {
  const MM_FRAME = createLocalFrame(svy21(), "mm", NO_BASE);
  const lineZ: GeoJSON.Feature = {
    type: "Feature",
    properties: { a: 1 },
    geometry: {
      type: "LineString",
      coordinates: [
        [103.8, 1.3, 10],
        [103.801, 1.301, 12],
      ],
    },
  };

  it("scales Z by units per metre like X and Y", () => {
    const scene = build([{ source: layer("Lines", [lineZ]) }], { frame: MM_FRAME });
    const line = ofKind(scene.entities, "polyline")[0];
    expect(line?.points.map((p) => p[2])).toEqual([10000, 12000]);
  });

  it("scales the Z of block insert points", () => {
    const scene = build([{ source: layer("Lines", [lineZ]), options: { metadata: true } }], {
      frame: MM_FRAME,
    });
    const insert = ofKind(scene.entities, "insert")[0];
    expect(insert?.at[2]).toBe(10000);
  });

  it("scales the Z of clipped polygons", () => {
    const square = (z: number): GeoJSON.Position[] => [
      [103.8, 1.3, z],
      [103.801, 1.3, z],
      [103.801, 1.301, z],
      [103.8, 1.301, z],
      [103.8, 1.3, z],
    ];
    const poly: GeoJSON.Feature = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [square(10)] },
    };
    const wide: [number, number] = [-1e9, 1e9];
    const area = [
      [
        [
          [wide[0], wide[0]],
          [wide[1], wide[0]],
          [wide[1], wide[1]],
          [wide[0], wide[1]],
          [wide[0], wide[0]],
        ],
      ],
    ] as SiteBoundary["area"];
    const scene = build([{ source: layer("Poly", [poly]) }], {
      frame: MM_FRAME,
      boundary: { ...NO_BOUNDARY, kind: "shape", area },
    });
    const ring = ofKind(scene.entities, "polyline", "Poly")[0];
    expect(ring?.points.every((p) => p[2] === 10000)).toBe(true);
  });
});

describe("huge features (I7)", () => {
  /** A C-shaped ring whose centroid lies in the hollow, outside the polygon. */
  function cRing(vertices: number): Vec2[] {
    const half = Math.floor((vertices - 1) / 2);
    const outer: Vec2[] = [];
    const inner: Vec2[] = [];
    for (let i = 0; i < half; i++) {
      const a = 0.4 + ((2 * Math.PI - 0.8) * i) / (half - 1);
      outer.push([10 * Math.cos(a), 10 * Math.sin(a)]);
      inner.push([5 * Math.cos(a), 5 * Math.sin(a)]);
    }
    const ring = [...outer, ...inner.reverse()];
    const first = ring[0] ?? [0, 0];
    return [...ring, first];
  }

  it("finds an interior point of a 300k-vertex ring without overflowing the stack", () => {
    const ring = cRing(300_000);
    expect(ring.length).toBeGreaterThan(299_000);
    const point = interiorPoint([ring]);
    expect(Number.isFinite(point[0])).toBe(true);
  });

  it("converts a 150k-point MultiPoint and exports it as entities", () => {
    const coordinates = Array.from({ length: 150_000 }, (_, i): GeoJSON.Position => {
      return [103.8 + (i % 1000) * 1e-6, 1.3 + Math.floor(i / 1000) * 1e-6];
    });
    const feature: GeoJSON.Feature = {
      type: "Feature",
      properties: {},
      geometry: { type: "MultiPoint", coordinates },
    };
    const local = toLocalGeometry(feature.geometry, FRAME);
    expect(Array.isArray(local) && local[0]?.type === "point" && local[0].coords.length).toBe(
      150_000,
    );
    const asPoints = build([{ source: layer("Pts", [feature]), options: { pointMode: "point" } }]);
    expect(ofKind(asPoints.entities, "point")).toHaveLength(150_000);
    const asBlocks = build([{ source: layer("Pts", [feature]) }]);
    expect(ofKind(asBlocks.entities, "insert")).toHaveLength(150_000);
  });

  it("converts a MultiLineString with 150k parts", () => {
    const coordinates = Array.from({ length: 150_000 }, (_, i): GeoJSON.Position[] => [
      [103.8, 1.3 + i * 1e-7],
      [103.801, 1.3 + i * 1e-7],
    ]);
    const local = toLocalGeometry({ type: "MultiLineString", coordinates }, FRAME);
    expect(Array.isArray(local) && local[0]?.type === "line" && local[0].parts.length).toBe(
      150_000,
    );
  });
});

describe("buildScene: hatches (I2, I3, M5)", () => {
  const square: GeoJSON.Feature = {
    type: "Feature",
    properties: { a: 1 },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [103.8, 1.3],
          [103.801, 1.3],
          [103.801, 1.301],
          [103.8, 1.301],
          [103.8, 1.3],
        ],
      ],
    },
  };

  it("puts the hatch of a metadata feature block on -FILL in the fill colour", () => {
    const source = layer("Lots", [square], { strokeColor: "#ff0000", fillColor: "#00ff00" });
    const scene = build([{ source, options: { metadata: true } }]);
    const hatch = ofKind(scene.blocks[0]?.entities ?? [], "hatch")[0];
    expect(hatch?.layer).toBe("Lots-FILL");
    const fill = scene.layers.find((l) => l.name === "Lots-FILL");
    const stroke = scene.layers.find((l) => l.name === "Lots");
    expect(fill?.color.trueColor).toBe(0x00ff00);
    expect(stroke?.color.trueColor).toBe(0xff0000);
  });

  it("passes the literal fill opacity to the hatch", () => {
    const source = layer("Lots", [square], { fillColor: "#00ff00", fillOpacity: 0.4 });
    const hatch = ofKind(build([{ source }]).entities, "hatch")[0];
    expect(hatch?.opacity).toBe(0.4);
  });

  it("leaves the opacity off the hatch when the style has none", () => {
    const source = layer("Lots", [square], { fillColor: "#00ff00" });
    const hatch = ofKind(build([{ source }]).entities, "hatch")[0];
    expect(hatch).toBeDefined();
    expect(hatch && "opacity" in hatch).toBe(false);
  });

  it("writes only the outline of a zero-area polygon", () => {
    const [p, q] = [
      [103.8, 1.3],
      [103.801, 1.3],
    ];
    const flat: GeoJSON.Feature = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[p, q, q, p, p] as GeoJSON.Position[]] },
    };
    const duplicated: GeoJSON.Feature = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[p, p, p, p] as GeoJSON.Position[]] },
    };
    const scene = build([
      { source: layer("Flat", [flat, duplicated, square], { fillColor: "#fff" }) },
    ]);
    expect(ofKind(scene.entities, "hatch")).toHaveLength(1);
    expect(ofKind(scene.entities, "polyline", "Flat")).toHaveLength(3);
  });
});

describe("buildScene: images (I5)", () => {
  it("emits IMAGE entities before every vector entity", () => {
    const image = {
      path: "images/a.png",
      origin: [0, 0] as Vec2,
      widthPx: 10,
      heightPx: 10,
      pixelSize: 1,
    };
    const scene = build([{ source: layer("Trees", fixture("trees")) }], { images: [image] });
    expect(scene.entities[0]?.kind).toBe("image");
    expect(scene.entities.slice(1).every((e) => e.kind !== "image")).toBe(true);
  });
});

describe("buildScene: layers without output (I6)", () => {
  const away: SiteBoundary = {
    kind: "shape",
    area: [
      [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    ],
    drawingScale: 500,
    frameRotationDeg: null,
  };

  it("warns when every feature of a layer is clipped away", () => {
    const scene = build([{ source: layer("Trees", fixture("trees")) }], { boundary: away });
    expect(scene.skipped).toEqual(["Trees: no features inside the boundary"]);
  });

  it("does not warn when some features survive or nothing is clipped", () => {
    const trees = layer("Trees", fixture("trees"));
    expect(build([{ source: trees }]).skipped).toEqual([]);
  });
});

describe("flat polygons at projected coordinates (M5)", () => {
  it.each([
    ["UTM metres", 500123.37, 5538411.91, 1],
    ["UTM millimetres", 500123370.1, 5538411910.3, 1000],
  ])("writes no hatch for collinear rings in %s", (_label, x0, y0, unit) => {
    for (let k = 1; k <= 200; k++) {
      const dx = 0.731 * k * unit;
      const dy = 0.377 * k * unit;
      const p: Vec3 = [x0, y0, 0];
      const m: Vec3 = [x0 + dx / 3, y0 + dy / 3, 0];
      const q: Vec3 = [x0 + dx, y0 + dy, 0];
      const out = geometryEntities({ type: "polygon", polygons: [[[p, m, q, p]]] }, "L", {
        layer: "F",
      });
      expect(out.some((e) => e.kind === "hatch")).toBe(false);
    }
  });
});

describe("pure black and white fills (ruling)", () => {
  const square: GeoJSON.Feature = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [103.8, 1.3],
          [103.801, 1.3],
          [103.801, 1.301],
          [103.8, 1.301],
          [103.8, 1.3],
        ],
      ],
    },
  };

  it("keeps the true colour of -FILL layers while outlines become ACI 7", () => {
    const scene = build([
      { source: layer("Lots", [square], { strokeColor: "#000000", fillColor: "#ffffff" }) },
    ]);
    expect(scene.layers.find((l) => l.name === "Lots")?.color).toEqual({
      trueColor: null,
      aci: 7,
    });
    expect(scene.layers.find((l) => l.name === "Lots-FILL")?.color).toEqual({
      trueColor: 0xffffff,
      aci: 7,
    });
    const black = build([{ source: layer("Lots", [square], { fillColor: "#000000" }) }]);
    expect(black.layers.find((l) => l.name === "Lots-FILL")?.color.trueColor).toBe(0);
  });
});

describe("buildScene: keep map colours (C-5)", () => {
  /** The Viridis stops of a Graduated style on `levels`, evaluated like MapLibre's `step`. */
  const VIRIDIS = [0x440154, 0x3b528b, 0x5ec962, 0xfde725];
  const hex = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;
  const graduated = (feature: GeoJSON.Feature): string => {
    const levels = Number(feature.properties?.levels);
    const index = levels < 2 ? 0 : levels < 8 ? 1 : levels < 13 ? 2 : 3;
    return hex(VIRIDIS[index] ?? 0);
  };
  const square = (x: number, levels: number): GeoJSON.Feature => ({
    type: "Feature",
    properties: { levels },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [103.85 + x, 1.29],
          [103.8501 + x, 1.29],
          [103.8501 + x, 1.2901],
          [103.85 + x, 1.2901],
          [103.85 + x, 1.29],
        ],
      ],
    },
  });
  const buildings = (): GeoJSON.Feature[] => [1, 5, 10, 20].map((l, i) => square(i * 0.001, l));
  /** A fill-only layer: MapLibre draws the outline in the (data-driven) fill colour. */
  const fillOnly = (features = buildings()): SourceLayer => ({
    ...layer("Buildings", features, { strokeColor: "", fillColor: "" }),
    mapColors: { line: graduated, fill: graduated },
  });
  const trueColors = (entities: readonly CadEntity[]): (number | null | undefined)[] =>
    entities.map((e) => ("color" in e ? e.color.trueColor : undefined));

  it("gives each outline and hatch its feature's exact map colour", () => {
    const scene = build([{ source: fillOnly() }]);
    const outlines = ofKind(scene.entities, "polyline", "Buildings");
    const hatches = ofKind(scene.entities, "hatch", "Buildings-FILL");
    expect(trueColors(outlines)).toEqual(VIRIDIS);
    expect(trueColors(hatches)).toEqual(VIRIDIS);
    expect(hatches.map((h) => h.color)).toEqual(VIRIDIS.map((c) => cadColor(hex(c), 0, false)));
    expect(outlines.map((o) => o.color)).toEqual(VIRIDIS.map((c) => cadColor(hex(c), 0)));
  });

  it("leaves every entity ByLayer with keepMapColours off", () => {
    const scene = build([{ source: fillOnly(), options: { keepMapColours: false } }]);
    for (const e of scene.entities) expect("color" in e && e.color).toBeFalsy();
  });

  it("leaves a layer with constant colours ByLayer", () => {
    const constant = layer("Lots", buildings(), { fillColor: "#00ff00" });
    const scene = build([{ source: constant }]);
    for (const e of scene.entities) expect("color" in e && e.color).toBeFalsy();
  });

  it("keeps ByLayer where the feature's colour is the layer colour or unknown", () => {
    // GeoLibre's line colour keeps polygon outlines in the flat stroke colour.
    const source: SourceLayer = {
      ...layer("Buildings", buildings(), { strokeColor: "#222222", fillColor: "" }),
      mapColors: {
        line: () => "#222222",
        fill: (f) => (f.properties?.levels === 20 ? null : graduated(f)),
      },
    };
    const scene = build([{ source }]);
    expect(trueColors(ofKind(scene.entities, "polyline", "Buildings"))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(trueColors(ofKind(scene.entities, "hatch", "Buildings-FILL"))).toEqual([
      ...VIRIDIS.slice(0, 3),
      undefined,
    ]);
  });

  it("evaluates each colour once per feature, however many parts and vertices", () => {
    let calls = 0;
    const counting = (f: GeoJSON.Feature): string => {
      calls++;
      return graduated(f);
    };
    const multi: GeoJSON.Feature = {
      type: "Feature",
      properties: { levels: 5 },
      geometry: {
        type: "MultiPolygon",
        coordinates: [square(0, 5), square(0.002, 5)].map(
          (f) => (f.geometry as GeoJSON.Polygon).coordinates,
        ),
      },
    };
    const source: SourceLayer = {
      ...layer("Buildings", [multi, ...buildings()], { strokeColor: "", fillColor: "" }),
      mapColors: { line: counting, fill: counting },
    };
    const scene = build([{ source }]);
    expect(calls).toBe(2 * 5);
    expect(trueColors(ofKind(scene.entities, "hatch")).slice(0, 2)).toEqual([
      VIRIDIS[1],
      VIRIDIS[1],
    ]);
  });

  it("colours the entities inside per-feature metadata blocks", () => {
    const scene = build([{ source: fillOnly(), options: { metadata: true } }]);
    const blockHatches = scene.blocks.flatMap((b) => ofKind(b.entities, "hatch"));
    const blockOutlines = scene.blocks.flatMap((b) => ofKind(b.entities, "polyline"));
    expect(trueColors(blockHatches)).toEqual(VIRIDIS);
    expect(trueColors(blockOutlines)).toEqual(VIRIDIS);
  });

  it("colours point markers through ByBlock marker entities, and POINTs directly", () => {
    const trees = fixture("trees");
    const colourOf = (f: GeoJSON.Feature): string =>
      f.properties?.species === "Rain tree" ? "#ff0000" : "#333333";
    const source: SourceLayer = { ...layer("Trees", trees), mapColors: { point: colourOf } };
    const expected = trees.map((f) => (colourOf(f) === "#ff0000" ? 0xff0000 : undefined));
    expect(expected).toContain(0xff0000);

    const blocks = build([{ source }]);
    expect(trueColors(ofKind(blocks.entities, "insert", "Trees"))).toEqual(expected);
    for (const e of blocks.blocks[0]?.entities ?? []) {
      expect("color" in e && e.color).toEqual({ trueColor: null, aci: 0 });
    }
    const points = build([{ source, options: { pointMode: "point" } }]);
    expect(trueColors(ofKind(points.entities, "point", "Trees"))).toEqual(expected);

    const off = build([{ source, options: { keepMapColours: false } }]);
    for (const e of off.blocks[0]?.entities ?? []) expect("color" in e && e.color).toBeFalsy();
  });
});
