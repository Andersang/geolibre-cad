import type { Feature, FeatureCollection } from "geojson";
import { describe, expect, it, vi } from "vitest";
import { DrawOpError } from "../../../src/core/draw/errors";
import { addEntities, emptyDrawing, upsertLayer } from "../../../src/core/draw/model";
import { createDrawingStore } from "../../../src/core/draw/store";
import type { Drawing, DrawEntity } from "../../../src/core/draw/types";
import {
  copyFeaturesIntoDrawing,
  copyReferenceIntoDrawing,
  copyToGeoLibreLayer,
} from "../../../src/host/draw/copy";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { makeMockApp } from "../../helpers/mock-app";

const SVY21 = { kind: "epsg", code: 3414 } as const;
const RED = { color: { aci: 1, trueColor: null }, linetype: null, lineweight: null };

/** An SVY21 drawing with layers "0" and "walls" (current), one line on each. */
function drawing(locked = false): Drawing {
  let d: Drawing = { ...emptyDrawing(), crs: SVY21 };
  d = upsertLayer(d, {
    name: "walls",
    color: { aci: 3, trueColor: null },
    linetype: "Continuous",
    lineweight: 25,
    on: true,
    locked,
  });
  d = addEntities(d, [
    { layer: "0", style: BY_LAYER, type: "line", a: [30000, 30000], b: [30010, 30000] },
    { layer: "walls", style: BY_LAYER, type: "circle", c: [30000, 30000], r: 5 },
  ]).drawing;
  return { ...d, currentLayer: "walls" };
}

/** {@link drawing} with a survey reference of a red line and a red closed polyline. */
function withReference(locked = false): Drawing {
  const refEntities: DrawEntity[] = [
    { id: "r1", layer: "A", style: RED, type: "line", a: [30000, 30000], b: [30005, 30005] },
    {
      id: "r2",
      layer: "A",
      style: RED,
      type: "polyline",
      vertices: [
        { p: [30000, 30000], bulge: 0 },
        { p: [30001, 30000], bulge: 0 },
        { p: [30001, 30001], bulge: 0 },
      ],
      closed: true,
    },
  ];
  return {
    ...drawing(locked),
    reference: {
      fileName: "survey.dxf",
      crs: SVY21,
      units: "m",
      placement: { kind: "as-is" },
      layers: [{ name: "A", color: { aci: 1, trueColor: null }, on: true }],
      entities: refEntities,
      approximate: true,
      skipped: {},
    },
  };
}

/** A square with a square hole near Singapore, in longitude / latitude. */
const HOLED: Feature = {
  type: "Feature",
  id: "f1",
  properties: { name: "plot" },
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [103.85, 1.29],
        [103.851, 1.29],
        [103.851, 1.291],
        [103.85, 1.291],
        [103.85, 1.29],
      ],
      [
        [103.8502, 1.2902],
        [103.8502, 1.2904],
        [103.8504, 1.2904],
        [103.8504, 1.2902],
        [103.8502, 1.2902],
      ],
    ],
  },
};

const POINT: Feature = {
  type: "Feature",
  id: 7,
  properties: {},
  geometry: { type: "Point", coordinates: [103.85, 1.29] },
};

describe("copyReferenceIntoDrawing", () => {
  it("copies reference entities ByLayer onto the current layer in one undoable step", () => {
    const store = createDrawingStore(withReference());
    const ids = copyReferenceIntoDrawing(store, [1]);
    expect(ids).toHaveLength(1);
    const copy = store.get().entities.find((e) => e.id === ids[0]);
    expect(copy).toMatchObject({ layer: "walls", style: BY_LAYER, type: "polyline", closed: true });
    expect(copy?.type === "polyline" ? copy.vertices : []).toHaveLength(3);
    expect(store.undoLabel()).toBe("Copy from survey");
  });

  it("ignores unknown indices and changes nothing when none is valid", () => {
    const store = createDrawingStore(withReference());
    expect(copyReferenceIntoDrawing(store, [5])).toEqual([]);
    expect(store.canUndo()).toBe(false);
  });

  it("refuses a survey in another CRS than the drawing", () => {
    const d = withReference();
    const store = createDrawingStore({ ...d, crs: { kind: "epsg", code: 32648 } });
    expect(() => copyReferenceIntoDrawing(store, [0])).toThrow(
      new DrawOpError("The survey is in a different coordinate system from the drawing."),
    );
    expect(store.canUndo()).toBe(false);
  });

  it("refuses a locked current layer", () => {
    const store = createDrawingStore(withReference(true));
    expect(() => copyReferenceIntoDrawing(store, [0])).toThrow(
      new DrawOpError("The layer walls is locked."),
    );
    expect(store.canUndo()).toBe(false);
  });
});

describe("copyFeaturesIntoDrawing", () => {
  it("copies a polygon with a hole as two closed polylines on the current layer", () => {
    const getLayerFeatures = vi.fn(() => [HOLED, POINT]);
    const app = makeMockApp({ getLayerFeatures });
    const store = createDrawingStore(drawing());
    expect(copyFeaturesIntoDrawing(app, store, "parcels", "all")).toEqual({ added: 2, skipped: 1 });
    expect(getLayerFeatures).toHaveBeenCalledWith("parcels");
    const added = store.get().entities.slice(2);
    expect(added).toHaveLength(2);
    for (const e of added) {
      expect(e).toMatchObject({ layer: "walls", type: "polyline", closed: true, style: BY_LAYER });
      expect(e.type === "polyline" ? e.vertices : []).toHaveLength(4);
    }
    const first = added[0];
    const p = first?.type === "polyline" ? first.vertices[0]?.p : undefined;
    // 103.85 E, 1.29 N in SVY21.
    expect(p?.[0]).toBeCloseTo(29856.5, 1);
    expect(p?.[1]).toBeCloseTo(30267.17, 1);
    expect(store.undoLabel()).toBe("Copy features");
  });

  it("copies only the listed features, matching ids or indices", () => {
    const app = makeMockApp({ getLayerFeatures: () => [HOLED, POINT] });
    const store = createDrawingStore(drawing());
    expect(copyFeaturesIntoDrawing(app, store, "parcels", [7])).toEqual({ added: 0, skipped: 1 });
    expect(store.canUndo()).toBe(false);
    expect(copyFeaturesIntoDrawing(app, store, "parcels", ["f1"])).toEqual({
      added: 2,
      skipped: 0,
    });
  });

  it("refuses a layer without inline features", () => {
    const app = makeMockApp({ getLayerFeatures: () => [] });
    const store = createDrawingStore(drawing());
    expect(() => copyFeaturesIntoDrawing(app, store, "tiles", "all")).toThrow(
      new DrawOpError("That layer has no features to copy."),
    );
    expect(store.canUndo()).toBe(false);
  });

  it("returns zero counts for an empty id list", () => {
    const app = makeMockApp({ getLayerFeatures: () => [HOLED] });
    const store = createDrawingStore(drawing());
    expect(copyFeaturesIntoDrawing(app, store, "parcels", [])).toEqual({ added: 0, skipped: 0 });
    expect(store.canUndo()).toBe(false);
  });

  it("refuses a drawing without a CRS", () => {
    const app = makeMockApp({ getLayerFeatures: () => [HOLED] });
    const store = createDrawingStore({ ...drawing(), crs: null });
    expect(() => copyFeaturesIntoDrawing(app, store, "parcels", "all")).toThrow(
      new DrawOpError("Set the drawing coordinate system first."),
    );
  });

  it("refuses a locked current layer", () => {
    const app = makeMockApp({ getLayerFeatures: () => [HOLED] });
    const store = createDrawingStore(drawing(true));
    expect(() => copyFeaturesIntoDrawing(app, store, "parcels", "all")).toThrow(
      new DrawOpError("The layer walls is locked."),
    );
  });

  it("refuses an unknown GeoLibre layer", () => {
    const app = makeMockApp({
      getLayerFeatures: (id) => {
        throw new Error(`No layer with id "${id}"`);
      },
    });
    const store = createDrawingStore(drawing());
    expect(() => copyFeaturesIntoDrawing(app, store, "nope", "all")).toThrow(
      new DrawOpError("That GeoLibre layer was not found."),
    );
  });
});

describe("copyToGeoLibreLayer", () => {
  it("adds a GeoJSON layer with cadLayer and cadType properties", () => {
    const addGeoJsonLayer = vi.fn(() => "layer-1");
    const app = makeMockApp({ addGeoJsonLayer });
    const store = createDrawingStore(drawing());
    const ids = store.get().entities.map((e) => e.id);
    expect(copyToGeoLibreLayer(app, store, ids, "Plan")).toEqual({ id: "layer-1", skipped: 0 });
    expect(addGeoJsonLayer).toHaveBeenCalledTimes(1);
    const [name, data] = addGeoJsonLayer.mock.calls[0] as unknown as [string, FeatureCollection];
    expect(name).toBe("Plan");
    expect(data.type).toBe("FeatureCollection");
    expect(data.features.map((f) => f.properties)).toEqual([
      { cadLayer: "0", cadType: "line" },
      { cadLayer: "walls", cadType: "circle" },
    ]);
    const [lng, lat] =
      data.features[0]?.geometry.type === "LineString"
        ? (data.features[0].geometry.coordinates[0] ?? [])
        : [];
    expect(lng).toBeCloseTo(103.851289, 6);
    expect(lat).toBeCloseTo(1.287584, 6);
  });

  it("copies every entity of a drawing layer", () => {
    const addGeoJsonLayer = vi.fn(() => "layer-2");
    const app = makeMockApp({ addGeoJsonLayer });
    const store = createDrawingStore(drawing());
    expect(copyToGeoLibreLayer(app, store, { layer: "walls" }, "Walls")).toEqual({
      id: "layer-2",
      skipped: 0,
    });
    const data = (addGeoJsonLayer.mock.calls[0] as unknown as [string, FeatureCollection])[1];
    expect(data.features.map((f) => f.geometry.type)).toEqual(["Polygon"]);
  });

  it("leaves out a closed polyline without area and counts it", () => {
    const addGeoJsonLayer = vi.fn(() => "layer-3");
    const app = makeMockApp({ addGeoJsonLayer });
    const degenerate = addEntities(drawing(), [
      {
        layer: "0",
        style: BY_LAYER,
        type: "polyline",
        vertices: [
          { p: [30000, 30000], bulge: 0 },
          { p: [30001, 30000], bulge: 0 },
        ],
        closed: true,
      },
    ]);
    const store = createDrawingStore(degenerate.drawing);
    expect(copyToGeoLibreLayer(app, store, ["e1", ...degenerate.ids], "Plan")).toEqual({
      id: "layer-3",
      skipped: 1,
    });
    const data = (addGeoJsonLayer.mock.calls[0] as unknown as [string, FeatureCollection])[1];
    expect(data.features.map((f) => f.geometry.type)).toEqual(["LineString"]);
    // Nothing left to copy: no layer is added.
    expect(copyToGeoLibreLayer(app, store, degenerate.ids, "Plan")).toBeNull();
    expect(addGeoJsonLayer).toHaveBeenCalledTimes(1);
  });

  it("returns null when the host cannot add GeoJSON layers", () => {
    const store = createDrawingStore(drawing());
    expect(copyToGeoLibreLayer(makeMockApp(), store, ["e1"], "Plan")).toBeNull();
  });

  it("returns null for an empty selection or a drawing without a CRS", () => {
    const addGeoJsonLayer = vi.fn(() => "x");
    const app = makeMockApp({ addGeoJsonLayer });
    expect(copyToGeoLibreLayer(app, createDrawingStore(drawing()), [], "Plan")).toBeNull();
    expect(copyToGeoLibreLayer(app, createDrawingStore(drawing()), ["e9"], "Plan")).toBeNull();
    const noCrs = createDrawingStore({ ...drawing(), crs: null });
    expect(copyToGeoLibreLayer(app, noCrs, ["e1"], "Plan")).toBeNull();
    expect(addGeoJsonLayer).not.toHaveBeenCalled();
  });
});
