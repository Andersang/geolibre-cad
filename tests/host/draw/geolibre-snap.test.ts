// @vitest-environment jsdom
import type { Feature } from "geojson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Projector } from "../../../src/core/crs/projector";
import { emptyDrawing } from "../../../src/core/draw/model";
import { createDrawingStore, type DrawingStore } from "../../../src/core/draw/store";
import type { Vec2 } from "../../../src/core/types";
import type { HostApp, HostLayerSummary } from "../../../src/host/app-types";
import { createController, type Command } from "../../../src/host/draw/controller";
import {
  createGeoLibreSnap,
  GEOLIBRE_SNAP_VERTEX_LIMIT,
  TOO_LARGE_NOTE,
} from "../../../src/host/draw/geolibre-snap";
import { makeMockApp, makeMockMap, type MockMap } from "../../helpers/mock-app";

/** Drawing metres around the mock map's centre: 1 degree is 100 km in both axes. */
const projector: Projector = {
  forward: ([lng, lat]) => [(lng - 103.85) * 1e5, (lat - 1.29) * 1e5],
  inverse: ([x, y]) => [103.85 + x / 1e5, 1.29 + y / 1e5],
};

/** A polygon feature with its first vertex at lon/lat `corner`. */
function square(corner: Vec2, size = 0.0001): Feature {
  const [x, y] = corner;
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [x, y],
          [x + size, y],
          [x + size, y + size],
          [x, y + size],
          [x, y],
        ],
      ],
    },
  };
}

/** A layer summary. */
function summary(id: string, type = "geojson", visible = true): HostLayerSummary {
  return { id, name: id, type, visible, opacity: 1 };
}

const CORNER: Vec2 = [103.8501234, 1.2900567];

let layers: HostLayerSummary[];
let features: Record<string, Feature[]>;
let layersChanged: ((ids: string[]) => void) | null;
let unsubscribed: number;
let map: MockMap;
let app: HostApp;
let store: DrawingStore;

beforeEach(() => {
  layers = [summary("parcels")];
  features = { parcels: [square(CORNER)] };
  layersChanged = null;
  unsubscribed = 0;
  map = makeMockMap();
  map.setZoom(20);
  app = makeMockApp({
    getMap: () => map,
    listLayers: () => layers,
    getLayerFeatures: (id) => {
      const found = features[id];
      if (!found) throw new Error(`No layer with id "${id}"`);
      return found;
    },
    onLayersChanged: (callback) => {
      layersChanged = callback;
      return () => {
        unsubscribed += 1;
      };
    },
  });
  store = createDrawingStore({ ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every segment end of the sources. */
function ends(sources: readonly { segs: readonly { a: Vec2; b: Vec2 }[] }[]): Vec2[] {
  const out: Vec2[] = [];
  for (const s of sources) for (const seg of s.segs) out.push(seg.a, seg.b);
  return out;
}

describe("createGeoLibreSnap", () => {
  it("makes a visible GeoJSON layer's vertex an exact endpoint snap", () => {
    const snap = createGeoLibreSnap(app, store, projector, () => undefined);
    const controller = createController(app, store, projector, () => snap.sources());
    const points: Vec2[] = [];
    const cmd: Command = {
      name: "TEST",
      start(io) {
        io.prompt("Pick");
        return "continue";
      },
      onPoint(p) {
        points.push(p);
        return "continue";
      },
      onInput: () => "continue",
    };
    controller.run(cmd);
    const target = projector.forward(CORNER);
    const near = projector.inverse([target[0] - 0.3, target[1] - 0.2]);
    map.emit("click", {
      lngLat: { lng: near[0], lat: near[1] },
      point: map.project({ lng: near[0], lat: near[1] }),
    });
    expect(points).toEqual([target]);
    controller.dispose();
    snap.dispose();
  });

  it("leaves out hidden layers, CAD and plugin layers and rasters", () => {
    layers = [
      summary("hidden", "geojson", false),
      summary("gcad-layer-0"),
      summary("gce-preview"),
      summary("ortho", "cog"),
    ];
    features = {
      hidden: [square(CORNER)],
      "gcad-layer-0": [square(CORNER)],
      "gce-preview": [square(CORNER)],
      ortho: [square(CORNER)],
    };
    const snap = createGeoLibreSnap(app, store, projector, () => undefined);
    expect(snap.sources()).toEqual([]);
  });

  it("gives nothing while the drawing has no CRS", () => {
    store = createDrawingStore(emptyDrawing());
    const snap = createGeoLibreSnap(app, store, projector, () => undefined);
    expect(snap.sources()).toEqual([]);
  });

  it("keeps its sources until GeoLibre's layers change or it is invalidated", () => {
    const read = vi.spyOn(app, "getLayerFeatures");
    const snap = createGeoLibreSnap(app, store, projector, () => undefined);
    const first = snap.sources();
    expect(snap.sources()).toBe(first);
    expect(read).toHaveBeenCalledTimes(1);
    const moved: Vec2 = [103.8502, 1.2902];
    features = { parcels: [square(moved)] };
    expect(snap.sources()).toBe(first);
    layersChanged?.(["parcels"]);
    const second = snap.sources();
    expect(second).not.toBe(first);
    expect(ends(second)).toContainEqual(projector.forward(moved));
    features = { parcels: [square(CORNER)] };
    snap.invalidate();
    expect(ends(snap.sources())).toContainEqual(projector.forward(CORNER));
    snap.dispose();
    expect(unsubscribed).toBe(1);
  });

  it("skips GeoLibre snapping above the vertex limit and says so once", () => {
    const line: [number, number][] = [];
    for (let i = 0; i <= GEOLIBRE_SNAP_VERTEX_LIMIT; i++) line.push([103.85 + i * 1e-7, 1.29]);
    features = {
      parcels: [
        { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } },
      ],
    };
    const notes: string[] = [];
    const snap = createGeoLibreSnap(app, store, projector, (text) => notes.push(text));
    expect(snap.sources()).toEqual([]);
    snap.invalidate();
    expect(snap.sources()).toEqual([]);
    expect(notes).toEqual([TOO_LARGE_NOTE]);
  });

  it("counts the holes of multipolygons towards the vertex limit", () => {
    const ring = (n: number, dx: number): [number, number][] => {
      const out: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const t = (2 * Math.PI * i) / n;
        out.push([103.85 + dx + 1e-3 * Math.cos(t), 1.29 + 1e-3 * Math.sin(t)]);
      }
      const first = out[0];
      if (first) out.push(first);
      return out;
    };
    const half = GEOLIBRE_SNAP_VERTEX_LIMIT / 2;
    // Two polygons; the second's hole tips the total over the limit (outer rings alone fit).
    const multi = (holeSize: number): Feature => ({
      type: "Feature",
      properties: {},
      geometry: {
        type: "MultiPolygon",
        coordinates: [[ring(half - 10, 0)], [ring(10, 0.01), ring(holeSize, 0.01)]],
      },
    });
    features = { parcels: [multi(10)] };
    const notes: string[] = [];
    const snap = createGeoLibreSnap(app, store, projector, (text) => notes.push(text));
    expect(snap.sources()).not.toEqual([]);
    features = { parcels: [multi(half)] };
    snap.invalidate();
    expect(snap.sources()).toEqual([]);
    expect(notes).toEqual([TOO_LARGE_NOTE]);
  });

  it("drops its sources on dispose", () => {
    const snap = createGeoLibreSnap(app, store, projector, () => undefined);
    expect(snap.sources()).not.toEqual([]);
    snap.dispose();
    expect(snap.sources()).toEqual([]);
  });
});
