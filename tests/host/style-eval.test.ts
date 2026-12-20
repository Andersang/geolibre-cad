import type { Feature, Geometry } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { evaluateColor, evaluatePaint } from "../../src/host/style-eval";
import { makeEvaluableMap } from "../helpers/evaluable-map";

const SQUARE: Geometry = {
  type: "Polygon",
  coordinates: [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ],
  ],
};
const LINE: Geometry = {
  type: "LineString",
  coordinates: [
    [0, 0],
    [1, 1],
  ],
};

const feature = (properties: Record<string, unknown>, geometry: Geometry = SQUARE): Feature => ({
  type: "Feature",
  geometry,
  properties,
});

/** The Viridis stops of the user's Graduated style on building:levels. */
const VIRIDIS = ["#440154", "#3b528b", "#5ec962", "#fde725"];

describe("evaluatePaint and evaluateColor", () => {
  it("evaluates a step on a numeric field to the class colour of each feature", () => {
    const map = makeEvaluableMap([
      {
        id: "layer-b-fill",
        type: "fill",
        paint: {
          "fill-color": [
            "step",
            ["get", "levels"],
            VIRIDIS[0],
            2,
            VIRIDIS[1],
            8,
            VIRIDIS[2],
            13,
            VIRIDIS[3],
          ],
        },
      },
    ]);
    const colours = [1, 5, 10, 20].map((levels) =>
      evaluateColor(map, "layer-b-fill", "fill-color", feature({ levels })),
    );
    expect(colours).toEqual(VIRIDIS);
  });

  it("evaluates GeoLibre's Graduated shape: step over to-number of a string field", () => {
    // packages/core/src/vector-color.ts:512-517 (GeoLibre 3.14): the first stop's value is the
    // to-number fallback, its colour the base, the other stops the breaks.
    const graduated = [
      "step",
      ["to-number", ["get", "building:levels"], 1],
      VIRIDIS[0],
      2,
      VIRIDIS[1],
      8,
      VIRIDIS[2],
      13,
      VIRIDIS[3],
    ];
    const map = makeEvaluableMap([
      { id: "layer-b-fill", type: "fill", paint: { "fill-color": graduated } },
    ]);
    const colours = ["1", "5", "10", "20", undefined].map((levels) =>
      evaluateColor(map, "layer-b-fill", "fill-color", feature({ "building:levels": levels })),
    );
    expect(colours).toEqual([...VIRIDIS, VIRIDIS[0]]);
  });

  it("reads the geometry type, as GeoLibre's line colour does for polygon outlines", () => {
    // packages/core/src/vector-color.ts:1084-1090: polygon outlines keep the flat stroke colour.
    const lineColor = [
      "case",
      ["==", ["geometry-type"], "Polygon"],
      "#222222",
      ["match", ["to-string", ["get", "kind"]], "a", "#ff0000", "#00ff00"],
    ];
    const map = makeEvaluableMap([
      { id: "layer-x-line", type: "line", paint: { "line-color": lineColor } },
    ]);
    const polygon = evaluateColor(map, "layer-x-line", "line-color", feature({ kind: "a" }));
    const line = evaluateColor(map, "layer-x-line", "line-color", feature({ kind: "a" }, LINE));
    const multi = evaluateColor(
      map,
      "layer-x-line",
      "line-color",
      feature({ kind: "a" }, { type: "MultiPolygon", coordinates: [] }),
    );
    expect([polygon, line, multi]).toEqual(["#222222", "#ff0000", "#222222"]);
  });

  it("undoes MapLibre's premultiplied alpha and treats a clear colour as none", () => {
    const map = makeEvaluableMap([
      {
        id: "layer-a-fill",
        type: "fill",
        paint: {
          "fill-color": ["match", ["get", "k"], "half", "rgba(51, 102, 153, 0.5)", "rgba(0,0,0,0)"],
        },
      },
    ]);
    expect(evaluateColor(map, "layer-a-fill", "fill-color", feature({ k: "half" }))).toBe(
      "#336699",
    );
    expect(evaluateColor(map, "layer-a-fill", "fill-color", feature({ k: "x" }))).toBeNull();
  });

  it("returns the raw evaluated value from evaluatePaint", () => {
    const map = makeEvaluableMap([
      { id: "layer-a-line", type: "line", paint: { "line-width": ["get", "w"] } },
    ]);
    expect(evaluatePaint(map, "layer-a-line", "line-width", feature({ w: 3 }))).toBe(3);
  });

  it("returns null when the host map cannot evaluate", () => {
    const f = feature({ levels: 1 });
    const noGetLayer = { getPaintProperty: () => "#ff0000" } as unknown as MapLibreMap;
    const noPaint = { getLayer: () => ({ id: "x" }) } as unknown as MapLibreMap;
    const throwing = {
      getLayer: () => ({
        paint: {
          get: () => ({
            evaluate: () => {
              throw new Error("boom");
            },
          }),
        },
      }),
    } as unknown as MapLibreMap;
    const missing = makeEvaluableMap([]);
    for (const map of [null, noGetLayer, noPaint, throwing, missing]) {
      expect(evaluatePaint(map, "x", "fill-color", f)).toBeNull();
      expect(evaluateColor(map, "x", "fill-color", f)).toBeNull();
    }
  });
});
