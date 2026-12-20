import type { Feature } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { collectLayers } from "../../src/host/collect-layers";
import type { HostLayerSummary } from "../../src/host/app-types";
import {
  basemapStyleLayerIds,
  overlayStyleLayerIds,
  readLayerStyle,
  styleLayerIdsFor,
} from "../../src/host/read-style";
import type { SourceLayer } from "../../src/core/types";
import { makeEvaluableMap } from "../helpers/evaluable-map";
import { makeMockApp, makeMockMap } from "../helpers/mock-app";

const point = (properties: Record<string, unknown>): Feature => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [1, 2] },
  properties,
});

const summary = (id: string, type: string, visible = true): HostLayerSummary => ({
  id,
  name: id.toUpperCase(),
  type,
  visible,
  opacity: 1,
});

describe("collectLayers", () => {
  const layers: HostLayerSummary[] = [
    summary("roads", "geojson"),
    summary("hidden", "geojson", false),
    summary("tiles", "vector-tiles"),
    summary("ortho", "cog"),
    summary("sketches", "geojson"),
  ];
  const features: Record<string, Feature[]> = {
    roads: [point({ name: "A", __gm_id: "x" })],
    hidden: [point({ kind: 1 })],
    sketches: [point({ __gm_shape: "text_marker", __gm_text: "Hello", __gm_id: "y" })],
  };
  const map = makeMockMap([
    { id: "carto-bg", type: "background" },
    { id: "layer-roads-line", type: "line", paint: { "line-color": "#112233" } },
    { id: "raster-abc", type: "raster" },
  ]);
  const app = makeMockApp({
    listLayers: () => layers,
    getLayerFeatures: (id) => features[id] ?? [],
    getMap: () => map,
  });

  it("sorts layers into vectors, rasters and unexportable", () => {
    const result = collectLayers(app);
    expect(result.vectors.map((v) => v.id)).toEqual(["roads", "hidden", "sketches"]);
    expect(result.rasters).toEqual([
      { id: "ortho", name: "ORTHO", isBasemap: false },
      { id: "__basemap__", name: "Basemap", isBasemap: true },
    ]);
    expect(result.unexportable).toEqual([
      { id: "tiles", name: "TILES", reason: "vector-tiles layers can't be exported yet" },
    ]);
  });

  it("resolves group paths, fields, style and visibility", () => {
    const result = collectLayers(app);
    const roads = result.vectors[0];
    expect(roads?.fields).toEqual(["name"]);
    expect(roads?.style.strokeColor).toBe("#112233");
    expect(result.visibleIds.has("hidden")).toBe(false);
    expect(result.visibleIds.has("roads")).toBe(true);
  });

  it("labels GeoEditor text markers and hides internal keys", () => {
    const sketches = collectLayers(app).vectors[2];
    expect(sketches?.hostLabelField).toBe("__gm_text");
    expect(sketches?.fields).toEqual([]);
    expect(sketches?.features[0]?.properties?.__gm_text).toBe("Hello");
  });

  it("makes a layer with no features but style layers unexportable", () => {
    const big = makeMockApp({
      listLayers: () => [summary("big", "geojson"), summary("empty", "geojson")],
      getMap: () => makeMockMap([{ id: "layer-big-fill", type: "fill" }]),
    });
    const result = collectLayers(big);
    expect(result.unexportable).toEqual([
      { id: "big", name: "BIG", reason: "This layer is too large for plugins to read" },
    ]);
    expect(result.vectors.map((v) => v.id)).toEqual(["empty"]);
    expect(result.rasters).toEqual([]);
  });

  it("marks an empty inline layer as empty and only a tiled one as too large", () => {
    const map = makeMockMap([
      { id: "layer-inline-fill", type: "fill" },
      { id: "layer-tiled-fill", type: "fill" },
    ]);
    map.addSource("source-inline", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addSource("source-tiled", { type: "vector" });
    const result = collectLayers(
      makeMockApp({
        listLayers: () => [summary("inline", "geojson"), summary("tiled", "geojson")],
        getMap: () => map,
      }),
    );
    expect(result.vectors).toEqual([]);
    expect(result.unexportable).toEqual([
      { id: "inline", name: "INLINE", reason: "The layer has no features." },
      { id: "tiled", name: "TILED", reason: "This layer is too large for plugins to read" },
    ]);
  });

  it("turns a throwing getLayerFeatures into an unexportable layer", () => {
    const failing = makeMockApp({
      listLayers: () => [summary("bad", "geojson")],
      getLayerFeatures: () => {
        throw new Error('No layer with id "bad"');
      },
    });
    expect(collectLayers(failing).unexportable).toEqual([
      { id: "bad", name: "BAD", reason: 'No layer with id "bad"' },
    ]);
  });

  it("keeps null-geometry features and does not call such a layer too large", () => {
    const nullGeom = {
      type: "Feature",
      geometry: null,
      properties: { a: 1 },
    } as unknown as Feature;
    const result = collectLayers(
      makeMockApp({
        listLayers: () => [summary("n", "geojson")],
        getLayerFeatures: () => [nullGeom],
        getMap: () => makeMockMap([{ id: "layer-n-fill", type: "fill" }]),
      }),
    );
    expect(result.unexportable).toEqual([]);
    expect(result.vectors[0]?.features).toHaveLength(1);
  });

  it("explains a host without getLayerFeatures", () => {
    const app2 = makeMockApp({ listLayers: () => [summary("g", "geojson")] });
    delete (app2 as { getLayerFeatures?: unknown }).getLayerFeatures;
    expect(collectLayers(app2).unexportable[0]?.reason).toBe(
      "This GeoLibre version can't provide layer features to plugins",
    );
  });

  it("adds no basemap for raster-engine, plugin-owned or host overlay layers only", () => {
    const only = makeMockApp({
      getMap: () =>
        makeMockMap([
          { id: "raster-1", type: "raster" },
          { id: "gce-x", type: "line" },
          { id: "geolibre-highlight-fill", type: "fill" },
          { id: "geolibre-highlight-line", type: "line" },
        ]),
    });
    expect(collectLayers(only).rasters).toEqual([]);
  });

  it("skips the plugin's own gce- layers", () => {
    const own = makeMockApp({
      listLayers: () => [summary("gce-boundary-preview", "geojson"), summary("roads", "geojson")],
      getLayerFeatures: () => [point({})],
    });
    const result = collectLayers(own);
    expect(result.vectors.map((v) => v.id)).toEqual(["roads"]);
    expect(result.visibleIds.has("gce-boundary-preview")).toBe(false);
  });

  it("skips the CAD drawing's gcad- layers, which are exported through the drawing", () => {
    const own = makeMockApp({
      listLayers: () => [summary("gcad-layer-walls", "geojson"), summary("roads", "geojson")],
      getLayerFeatures: () => [point({})],
    });
    const result = collectLayers(own);
    expect(result.vectors.map((v) => v.id)).toEqual(["roads"]);
    expect(result.unexportable).toEqual([]);
    expect(result.visibleIds.has("gcad-layer-walls")).toBe(false);
  });

  it("copes with a null map", () => {
    const result = collectLayers(
      makeMockApp({ listLayers: () => [summary("a", "geojson")], getMap: () => null }),
    );
    expect(result.vectors.map((v) => v.id)).toEqual(["a"]);
    expect(result.rasters).toEqual([]);
  });

  it("returns empty results when listLayers throws", () => {
    const result = collectLayers(
      makeMockApp({
        listLayers: () => {
          throw new Error("boom");
        },
      }),
    );
    expect(result.vectors).toEqual([]);
    expect(result.unexportable).toEqual([]);
  });

  it("returns empty results for a host without listLayers", () => {
    const bare = makeMockApp();
    delete (bare as { listLayers?: unknown }).listLayers;
    expect(collectLayers(bare)).toEqual({
      vectors: [],
      rasters: [],
      unexportable: [],
      visibleIds: new Set(["__basemap__"]),
    });
  });
});

describe("style layer lookup", () => {
  const map = makeMockMap([
    { id: "osm", type: "raster" },
    { id: "layer-a-fill", type: "fill" },
    { id: "layer-a-line", type: "line" },
    { id: "layer-ab-line", type: "line" },
    { id: "raster-1f", type: "raster" },
    { id: "gce-overlay", type: "line" },
    { id: "geolibre-highlight-fill", type: "fill" },
    { id: "gcad-walls-line", type: "line" },
  ]);

  it("finds the style layers owned by an app layer", () => {
    expect(styleLayerIdsFor(map, "a")).toEqual(["layer-a-fill", "layer-a-line"]);
    expect(styleLayerIdsFor(null, "a")).toEqual([]);
  });

  it("finds the basemap style layers", () => {
    expect(basemapStyleLayerIds(map, ["a", "ab", "raster-1f"])).toEqual(["osm"]);
  });

  it("treats the CAD drawing's gcad- style layers as own overlays", () => {
    expect(basemapStyleLayerIds(map, [])).not.toContain("gcad-walls-line");
    expect(overlayStyleLayerIds(map)).toContain("gcad-walls-line");
  });
});

describe("readLayerStyle", () => {
  it("reads line, fill, circle and label settings", () => {
    const map = makeMockMap([
      { id: "layer-x-fill", type: "fill", paint: { "fill-color": "#aabbcc" } },
      {
        id: "layer-x-line",
        type: "line",
        paint: { "line-color": "#336699", "line-width": 3 },
      },
      { id: "layer-x-circle", type: "circle", paint: { "circle-radius": 5 } },
      { id: "layer-x-label", type: "symbol", layout: { "text-field": ["get", "name"] } },
    ]);
    const ids = styleLayerIdsFor(map, "x");
    const { style, hostLabelField } = readLayerStyle(map, ids);
    expect(style).toMatchObject({
      strokeColor: "#336699",
      strokeWidthPx: 3,
      fillColor: "#aabbcc",
      markerShape: "circle",
      markerSizePx: 10,
    });
    expect(hostLabelField).toBe("name");
  });

  it("accepts template and to-string label fields and rejects other expressions", () => {
    const label = (textField: unknown): string | null =>
      readLayerStyle(
        makeMockMap([{ id: "layer-x-label", type: "symbol", layout: { "text-field": textField } }]),
        ["layer-x-label"],
      ).hostLabelField;
    expect(label("{name}")).toBe("name");
    expect(label(["to-string", ["get", "name"]])).toBe("name");
    expect(label(["concat", ["get", "a"], "b"])).toBeNull();
    expect(label("static")).toBeNull();
  });

  it("outlines a fill-only layer like MapLibre: fill-outline-color, else fill-color", () => {
    const stroke = (paint: Record<string, unknown>): string =>
      readLayerStyle(makeMockMap([{ id: "layer-x-fill", type: "fill", paint }]), ["layer-x-fill"])
        .style.strokeColor;
    expect(stroke({ "fill-color": "#aabbcc" })).toBe("#aabbcc");
    expect(stroke({ "fill-color": "#aabbcc", "fill-outline-color": "#123456" })).toBe("#123456");
    expect(stroke({ "fill-color": ["get", "c"] })).toBe("");
    expect(stroke({})).toBe("#000000");
  });

  it("reads a literal fill opacity: 0 means no fill, below 1 is kept", () => {
    const read = (
      paint: Record<string, unknown>,
    ): { fillColor: string | null; fillOpacity?: number } =>
      readLayerStyle(makeMockMap([{ id: "layer-x-fill", type: "fill", paint }]), ["layer-x-fill"])
        .style;
    expect(read({ "fill-color": "#aabbcc", "fill-opacity": 0 }).fillColor).toBeNull();
    expect(read({ "fill-color": "#aabbcc", "fill-opacity": 0.45 })).toMatchObject({
      fillColor: "#aabbcc",
      fillOpacity: 0.45,
    });
    expect(read({ "fill-color": "#aabbcc", "fill-opacity": 1 }).fillOpacity).toBeUndefined();
    expect(read({ "fill-color": "#aabbcc", "fill-opacity": ["get", "o"] })).toMatchObject({
      fillColor: "#aabbcc",
    });
    expect(read({ "fill-color": "#aabbcc", "fill-opacity": ["get", "o"] }).fillOpacity).toBe(
      undefined,
    );
    expect(read({ "fill-color": "#aabbcc" }).fillOpacity).toBeUndefined();
  });

  it("returns an empty fill colour for an expression fill", () => {
    const map = makeMockMap([
      { id: "layer-x-fill", type: "fill", paint: { "fill-color": ["get", "c"] } },
    ]);
    expect(readLayerStyle(map, ["layer-x-fill"]).style.fillColor).toBe("");
  });

  it("returns empty colours for expressions and an icon marker for icon-image", () => {
    const map = makeMockMap([
      { id: "layer-x-line", type: "line", paint: { "line-color": ["get", "c"] } },
      { id: "layer-x-symbol", type: "symbol", layout: { "icon-image": "pin" } },
    ]);
    const { style } = readLayerStyle(map, styleLayerIdsFor(map, "x"));
    expect(style.strokeColor).toBe("");
    expect(style.markerShape).toBe("icon");
    expect(style.iconName).toBe("pin");
  });

  it("returns defaults without a map", () => {
    expect(readLayerStyle(null, ["layer-x-line"])).toEqual({
      style: {
        strokeColor: "#000000",
        fillColor: null,
        strokeWidthPx: 1,
        markerShape: "circle",
        iconName: null,
        markerSizePx: 8,
      },
      hostLabelField: null,
      colorPaints: { line: null, fill: null, point: null, extrusion: null },
      extrusion: null,
    });
  });

  it("reports which colour paints are data-driven", () => {
    const map = makeMockMap([
      { id: "layer-x-line", type: "line", paint: { "line-color": ["get", "c"] } },
      { id: "layer-x-fill", type: "fill", paint: { "fill-color": "#00ff00" } },
      {
        id: "layer-x-circle",
        type: "circle",
        paint: { "circle-color": "#ff0000", "circle-stroke-color": ["get", "s"] },
      },
    ]);
    expect(readLayerStyle(map, styleLayerIdsFor(map, "x")).colorPaints).toEqual({
      line: { styleLayerId: "layer-x-line", prop: "line-color" },
      fill: null,
      point: { styleLayerId: "layer-x-circle", prop: "circle-stroke-color" },
      extrusion: null,
    });
  });
});

describe("map colours (C-5)", () => {
  const VIRIDIS = ["#440154", "#3b528b", "#5ec962", "#fde725"];
  // GeoLibre 3.14's Graduated colour (packages/core/src/vector-color.ts:512-517).
  const graduated = (field: string): unknown[] => [
    "step",
    ["to-number", ["get", field], 1],
    VIRIDIS[0],
    2,
    VIRIDIS[1],
    8,
    VIRIDIS[2],
    13,
    VIRIDIS[3],
  ];
  const polygon = (levels: unknown): Feature => ({
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    },
    properties: { "building:levels": levels },
  });
  const buildings = [1, 5, 10, 20].map(polygon);
  const collect = (map: MapLibreMap): SourceLayer | undefined =>
    collectLayers(
      makeMockApp({
        listLayers: () => [summary("b", "geojson")],
        getLayerFeatures: () => buildings,
        getMap: () => map,
      }),
    ).vectors[0];

  it("reads a fill-only layer's colours per feature, its outline from the fill colour", () => {
    const map = makeEvaluableMap([
      { id: "layer-b-fill", type: "fill", paint: { "fill-color": graduated("building:levels") } },
    ]);
    const source = collect(map);
    expect(buildings.map((f) => source?.mapColors?.fill?.(f))).toEqual(VIRIDIS);
    expect(buildings.map((f) => source?.mapColors?.line?.(f))).toEqual(VIRIDIS);
    expect(source?.mapColors?.point).toBeUndefined();
  });

  it("follows GeoLibre's layers: flat polygon outlines, data-driven fill and circles", () => {
    // packages/core/src/vector-color.ts:1084-1090: outlines of polygons keep the stroke colour.
    const lineColor = [
      "case",
      ["==", ["geometry-type"], "Polygon"],
      "#222222",
      graduated("building:levels"),
    ];
    const map = makeEvaluableMap([
      { id: "layer-b-fill", type: "fill", paint: { "fill-color": graduated("building:levels") } },
      { id: "layer-b-line", type: "line", paint: { "line-color": lineColor } },
      {
        id: "layer-b-circle",
        type: "circle",
        paint: { "circle-color": graduated("building:levels"), "circle-stroke-color": "#222222" },
      },
    ]);
    const source = collect(map);
    expect(buildings.map((f) => source?.mapColors?.line?.(f))).toEqual(Array(4).fill("#222222"));
    expect(buildings.map((f) => source?.mapColors?.fill?.(f))).toEqual(VIRIDIS);
    expect(buildings.map((f) => source?.mapColors?.point?.(f))).toEqual(VIRIDIS);
  });

  it("has no map colours when every colour is constant", () => {
    const map = makeEvaluableMap([
      { id: "layer-b-fill", type: "fill", paint: { "fill-color": "#00ff00" } },
      { id: "layer-b-line", type: "line", paint: { "line-color": "#222222" } },
    ]);
    expect(collect(map)?.mapColors).toBeUndefined();
  });

  it("reads null colours, without an error, from a host map that cannot evaluate", () => {
    const map = makeMockMap([
      { id: "layer-b-fill", type: "fill", paint: { "fill-color": graduated("building:levels") } },
    ]);
    const [first] = buildings;
    if (!first) throw new Error("no building");
    expect(collect(map)?.mapColors?.fill?.(first)).toBeNull();
  });
});

describe("3D extrusion", () => {
  // GeoLibre 3.14 draws an extruded polygon layer as `layer-<id>-extrusion` alone (no fill or
  // line layer for polygons): packages/map/src/layer-sync-vector-render.ts:396-418, 517, id from
  // packages/map/src/style-layer-ids.ts:34-36. Height from a property scaled
  // (packages/core/src/vector-color.ts:1164-1167), base from a property
  // (vector-color.ts:1204-1208), a floor height on top of the base (vector-color.ts:1151-1156).
  const HEIGHT = ["*", ["to-number", ["get", "height"], 0], 1];
  const LEVELS_BASE = ["*", ["to-number", ["get", "building:min_level"], 0], 3];
  const FLOORS = ["+", ["max", 0, LEVELS_BASE], 3];
  const VIRIDIS = ["#440154", "#3b528b"];
  const COLOR = ["step", ["to-number", ["get", "building:levels"], 1], VIRIDIS[0], 2, VIRIDIS[1]];
  const polygon = (properties: Record<string, unknown>): Feature => ({
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    },
    properties,
  });
  const tall = polygon({ height: "12.5", "building:levels": 1, "building:min_level": 2 });
  const low = polygon({ height: 4, "building:levels": 4 });
  const collect = (map: MapLibreMap): SourceLayer | undefined =>
    collectLayers(
      makeMockApp({
        listLayers: () => [summary("b", "geojson")],
        getLayerFeatures: () => [tall, low],
        getMap: () => map,
      }),
    ).vectors[0];
  const extruded = (paint: Record<string, unknown>, layout: Record<string, unknown> = {}) =>
    makeEvaluableMap([
      { id: "layer-b-extrusion", type: "fill-extrusion", paint, layout: { ...layout } },
    ]);

  it("evaluates GeoLibre's height and base expressions per feature", () => {
    const source = collect(
      extruded({ "fill-extrusion-height": HEIGHT, "fill-extrusion-base": LEVELS_BASE }),
    );
    expect([tall, low].map((f) => source?.extrusion?.height(f))).toEqual([12.5, 4]);
    expect([tall, low].map((f) => source?.extrusion?.base(f))).toEqual([6, 0]);
  });

  it("evaluates a floor height on top of the base", () => {
    const source = collect(
      extruded({ "fill-extrusion-height": FLOORS, "fill-extrusion-base": LEVELS_BASE }),
    );
    expect([tall, low].map((f) => source?.extrusion?.height(f))).toEqual([9, 3]);
  });

  it("reads literal heights, the spec default 0 when unset, and a literal colour", () => {
    const source = collect(
      extruded({ "fill-extrusion-height": 20, "fill-extrusion-color": "#aabbcc" }),
    );
    expect(source?.extrusion?.height(tall)).toBe(20);
    expect(source?.extrusion?.base(tall)).toBe(0);
    expect(source?.extrusion?.color).toBe("#aabbcc");
    expect(source?.mapColors).toBeUndefined();
  });

  it("reads a data-driven fill-extrusion-color per feature as a map colour", () => {
    const source = collect(
      extruded({ "fill-extrusion-height": HEIGHT, "fill-extrusion-color": COLOR }),
    );
    expect(source?.extrusion?.color).toBe("");
    expect([tall, low].map((f) => source?.mapColors?.extrusion?.(f))).toEqual(VIRIDIS);
  });

  it("colours footprints with a constant fill-extrusion-color, as the map shows them", () => {
    const source = collect(
      extruded({ "fill-extrusion-height": HEIGHT, "fill-extrusion-color": "#aabbcc" }),
    );
    expect(source?.style.strokeColor).toBe("#aabbcc");
    expect(source?.mapColors).toBeUndefined();
  });

  it("colours footprints per feature with a data-driven fill-extrusion-color", () => {
    const source = collect(
      extruded({ "fill-extrusion-height": HEIGHT, "fill-extrusion-color": COLOR }),
    );
    expect(source?.style.strokeColor).toBe("");
    expect([tall, low].map((f) => source?.mapColors?.line?.(f))).toEqual(VIRIDIS);
  });

  it("keeps the line colour for footprints when the layer has a line layer", () => {
    const map = makeEvaluableMap([
      { id: "layer-b-line", type: "line", paint: { "line-color": "#123456" } },
      {
        id: "layer-b-extrusion",
        type: "fill-extrusion",
        paint: { "fill-extrusion-height": HEIGHT, "fill-extrusion-color": "#aabbcc" },
      },
    ]);
    expect(collect(map)?.style.strokeColor).toBe("#123456");
  });

  it("ignores a hidden extrusion layer and a layer without one", () => {
    const hidden = extruded({ "fill-extrusion-height": HEIGHT }, { visibility: "none" });
    expect(collect(hidden)?.extrusion).toBeUndefined();
    const flat = makeEvaluableMap([{ id: "layer-b-fill", type: "fill", paint: {} }]);
    expect(collect(flat)?.extrusion).toBeUndefined();
  });

  it("reads null heights, without an error, from a host map that cannot evaluate", () => {
    const map = makeMockMap([
      {
        id: "layer-b-extrusion",
        type: "fill-extrusion",
        paint: { "fill-extrusion-height": HEIGHT },
      },
    ]);
    expect(collect(map)?.extrusion?.height(tall)).toBeNull();
  });
});
