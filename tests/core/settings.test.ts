import { describe, expect, it } from "vitest";
import {
  SETTINGS_STORAGE_KEY,
  defaultImageOptions,
  defaultLayerOptions,
  defaultSettings,
  reconcileSettings,
  serializeSettings,
} from "../../src/core/settings";
import type { RasterSource, SourceLayer } from "../../src/core/types";

function makeLayer(id: string, hostLabelField: string | null = null): SourceLayer {
  return {
    id,
    name: id,
    features: [],
    style: {
      strokeColor: "#000000",
      fillColor: null,
      strokeWidthPx: 1,
      markerShape: "circle",
      iconName: null,
      markerSizePx: 6,
    },
    hostLabelField,
    fields: ["name"],
  };
}

const layers = [makeLayer("a", "name"), makeLayer("b")];
const visible: ReadonlySet<string> = new Set(["a"]);
const rasters: RasterSource[] = [{ id: "r1", name: "Ortho", isBasemap: false }];

describe("defaultSettings", () => {
  it("matches the spec defaults", () => {
    expect(SETTINGS_STORAGE_KEY).toBe("geolibre-cad:settings:v1");
    expect(defaultSettings()).toEqual({
      version: 1,
      exportName: "site",
      crs: { kind: "auto-utm" },
      units: "m",
      basePoint: { kind: "none" },
      boundary: { kind: "extent" },
      offsetM: 0,
      clipMode: "exact",
      drawingScale: 500,
      layers: {},
      images: {},
      combineImages: false,
      combinedImage: {
        include: true,
        format: "png",
        quality: 85,
        lossless: false,
        metersPerPixel: 0.25,
      },
      files: { dxf: true, origin: true, prj: true },
      drawing: { include: true, reference: false },
    });
  });

  it("builds layer and image defaults", () => {
    expect(defaultLayerOptions(makeLayer("a", "name"), true)).toEqual({
      include: true,
      labelField: "name",
      heightField: null,
      metadata: false,
      metadataFields: "all",
      pointMode: "block",
      keepMapColours: true,
      export3d: true,
    });
    expect(defaultImageOptions()).toEqual({
      include: false,
      format: "png",
      quality: 85,
      lossless: false,
      metersPerPixel: 0.25,
    });
  });

  it("defaults pointMode to point only when every point coordinate carries finite Z", () => {
    const all3d = {
      ...makeLayer("spots", null),
      features: [
        {
          type: "Feature" as const,
          properties: { elevation: 12 },
          geometry: { type: "Point" as const, coordinates: [103.85, 1.29, 12] },
        },
        {
          type: "Feature" as const,
          properties: { elevation: 15 },
          geometry: {
            type: "MultiPoint" as const,
            coordinates: [
              [103.85, 1.29, 15],
              [103.86, 1.3, 16],
            ],
          },
        },
      ],
    };
    const mixed = {
      ...makeLayer("mixed", null),
      features: [
        {
          type: "Feature" as const,
          properties: {},
          geometry: { type: "Point" as const, coordinates: [103.85, 1.29, 12] },
        },
        {
          type: "Feature" as const,
          properties: {},
          geometry: { type: "Point" as const, coordinates: [103.86, 1.3] },
        },
      ],
    };
    expect(defaultLayerOptions(all3d, true).pointMode).toBe("point");
    expect(defaultLayerOptions(mixed, true).pointMode).toBe("block");
    expect(defaultLayerOptions(makeLayer("empty", null), true).pointMode).toBe("block");
  });
});

describe("reconcileSettings", () => {
  it("fills defaults from visibility when nothing is saved", () => {
    const s = reconcileSettings(undefined, layers, visible, rasters);
    expect(s.layers.a?.include).toBe(true);
    expect(s.layers.a?.labelField).toBe("name");
    expect(s.layers.b?.include).toBe(false);
    expect(s.images.r1).toEqual(defaultImageOptions());
  });

  it("drops unknown layer ids and images", () => {
    const raw = {
      version: 1,
      layers: { gone: { include: true }, a: { include: false } },
      images: { gone: { include: true } },
    };
    const s = reconcileSettings(raw, layers, visible, rasters);
    expect(Object.keys(s.layers).sort()).toEqual(["a", "b"]);
    expect(s.layers.a?.include).toBe(false);
    expect(Object.keys(s.images)).toEqual(["r1"]);
  });

  it("resets invalid nested values individually", () => {
    const raw = {
      version: 1,
      images: { r1: { include: true, quality: 400, metersPerPixel: -1, format: "gif" } },
      layers: {
        a: {
          include: false,
          pointMode: "x",
          heightField: 123,
          metadataFields: [1],
          keepMapColours: 0,
          export3d: "no",
        },
      },
      units: "km",
      offsetM: -5,
      drawingScale: 0,
    };
    const s = reconcileSettings(raw, layers, visible, rasters);
    expect(s.images.r1).toEqual({ ...defaultImageOptions(), include: true });
    expect(s.layers.a).toEqual({
      ...defaultLayerOptions(makeLayer("a", "name"), true),
      include: false,
    });
    expect(s.units).toBe("m");
    expect(s.offsetM).toBe(0);
    expect(s.drawingScale).toBe(500);
  });

  it("keeps valid values", () => {
    const raw = {
      version: 1,
      exportName: "plan",
      crs: { kind: "epsg", code: 32648 },
      units: "ft",
      images: { r1: { include: true, quality: 40, format: "jpeg" } },
    };
    const s = reconcileSettings(raw, layers, visible, rasters);
    expect(s.exportName).toBe("plan");
    expect(s.crs).toEqual({ kind: "epsg", code: 32648 });
    expect(s.units).toBe("ft");
    expect(s.images.r1?.quality).toBe(40);
    expect(s.images.r1?.format).toBe("jpeg");
  });

  it("returns defaults for a wrong version", () => {
    const expected = reconcileSettings(undefined, layers, visible, rasters);
    expect(reconcileSettings({ version: 0, units: "ft" }, layers, visible, rasters)).toEqual(
      expected,
    );
    expect(reconcileSettings({ version: "1", units: "ft" }, layers, visible, rasters)).toEqual(
      expected,
    );
  });

  it("never throws on junk", () => {
    for (const raw of [
      null,
      [],
      "x",
      3,
      { layers: 3 },
      { layers: { a: 5 }, images: [] },
      { crs: 7 },
    ]) {
      expect(() => reconcileSettings(raw, layers, visible, rasters)).not.toThrow();
    }
  });

  it("round-trips through serialize", () => {
    const s = reconcileSettings(
      {
        version: 1,
        exportName: "plan",
        crs: { kind: "custom", proj4: "+proj=utm +zone=48", wkt: null },
        basePoint: { kind: "point", easting: 1, northing: 2, rotationDeg: 3, crsKey: "EPSG:3414" },
        boundary: {
          kind: "paper",
          paper: "A3",
          customMm: null,
          orientation: "portrait",
          scale: 1000,
          rotationDeg: 10,
          centerLngLat: [103.8, 1.3],
        },
        clipMode: "intersecting",
        layers: {
          a: {
            metadata: true,
            heightField: "elevation",
            metadataFields: ["name"],
            pointMode: "point",
            keepMapColours: false,
            export3d: false,
          },
        },
        images: { r1: { include: true, lossless: true } },
        files: { dxf: true, origin: false, prj: true },
      },
      layers,
      visible,
      rasters,
    );
    expect(s.boundary.kind).toBe("paper");
    expect(s.layers.a?.keepMapColours).toBe(false);
    expect(s.layers.a?.export3d).toBe(false);
    expect(s.layers.a?.heightField).toBe("elevation");
    expect(s.basePoint).toMatchObject({ crsKey: "EPSG:3414" });
    expect(reconcileSettings(JSON.parse(serializeSettings(s)), layers, visible, rasters)).toEqual(
      s,
    );
  });

  it("fills the drawing options with defaults and keeps valid stored values", () => {
    const of = (drawing: unknown): unknown =>
      reconcileSettings({ version: 1, drawing }, layers, visible, rasters).drawing;
    expect(of(undefined)).toEqual({ include: true, reference: false });
    expect(of({ include: false, reference: true })).toEqual({ include: false, reference: true });
    expect(of({ include: "yes", reference: 1 })).toEqual({ include: true, reference: false });
  });

  it("migrates a stored EPSG:4326 choice to Auto-UTM", () => {
    const s = reconcileSettings(
      { version: 1, crs: { kind: "epsg", code: 4326 } },
      layers,
      visible,
      rasters,
    );
    expect(s.crs).toEqual({ kind: "auto-utm" });
  });

  it("gives an older settings file without drawing options the drawing defaults", () => {
    const old = JSON.parse(serializeSettings(defaultSettings())) as Record<string, unknown>;
    delete old.drawing;
    const s = reconcileSettings(old, layers, visible, rasters);
    expect(s.drawing).toEqual({ include: true, reference: false });
    expect(s).toEqual(reconcileSettings(defaultSettings(), layers, visible, rasters));
  });

  it("reconciles combinedImage options with defaults and keeps valid values", () => {
    const missing = reconcileSettings({ version: 1 }, layers, visible, rasters);
    expect(missing.combinedImage).toEqual({
      include: true,
      format: "png",
      quality: 85,
      lossless: false,
      metersPerPixel: 0.25,
    });
    const custom = reconcileSettings(
      {
        version: 1,
        combineImages: true,
        combinedImage: { format: "jpeg", quality: 72, metersPerPixel: 0.5 },
      },
      layers,
      visible,
      rasters,
    );
    expect(custom.combineImages).toBe(true);
    expect(custom.combinedImage).toEqual({
      include: true,
      format: "jpeg",
      quality: 72,
      lossless: false,
      metersPerPixel: 0.5,
    });
  });

  it("keeps the base point's CRS key, or null when it is missing or invalid", () => {
    const base = { kind: "point", easting: 1, northing: 2, rotationDeg: 0 };
    const keyOf = (basePoint: unknown): unknown => {
      const s = reconcileSettings({ version: 1, basePoint }, layers, visible, rasters);
      return s.basePoint.kind === "point" ? s.basePoint.crsKey : "none";
    };
    expect(keyOf({ ...base, crsKey: "EPSG:32648" })).toBe("EPSG:32648");
    expect(keyOf(base)).toBeNull();
    expect(keyOf({ ...base, crsKey: 5 })).toBeNull();
    expect(keyOf({ ...base, crsKey: "" })).toBeNull();
    expect(keyOf({ ...base, easting: "x" })).toBe("none");
  });

  it("defaults index contour layers to labelField='label' and terrain mesh rows to no labels", () => {
    const indexContour: SourceLayer = {
      id: "idx",
      name: "Contours (index) (COP30, 10m)",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0, 50],
              [1, 1, 50],
            ],
          },
          properties: { elevation: 50, label: "50m", index: true },
        },
      ],
      style: {
        strokeColor: "#333",
        fillColor: null,
        strokeWidthPx: 1,
        markerShape: "circle",
        iconName: null,
        markerSizePx: 6,
      },
      hostLabelField: null,
      fields: ["elevation", "label", "index"],
    };
    const meshLayer: SourceLayer = {
      ...indexContour,
      id: "mesh",
      name: "Terrain mesh (COP30, 30m)",
      terrainMesh: {
        cols: 2,
        rows: 2,
        originX: 0,
        originY: 0,
        spacingM: 30,
        crsProj4: "+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs",
        crsCode: 32648,
        heights: new Float32Array([10, 12, 11, 13]),
        mode: "surface",
        plinthBaseM: null,
        smoothed: false,
        gridSmoothM: 0,
        meshSmoothPasses: 0,
      },
    };
    expect(
      reconcileSettings(null, [indexContour, meshLayer], new Set(["idx", "mesh"]), []).layers,
    ).toMatchObject({
      idx: { labelField: "label" },
      mesh: { labelField: null, heightField: null, metadata: false },
    });
  });
});
