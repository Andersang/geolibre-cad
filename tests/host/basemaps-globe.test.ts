// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { LocalFrame } from "../../src/core/crs/local-frame";
import type { ImagePlan } from "../../src/core/raster/capture-plan";
import type { RgbaImage } from "../../src/core/raster/resample";
import { defaultSettings } from "../../src/core/settings";
import { captureRaster } from "../../src/host/capture-raster";
import { collectLayers } from "../../src/host/collect-layers";
import {
  basemapGroups,
  basemapStyleLayerIds,
  overlayStyleLayerIds,
  readLayerStyle,
} from "../../src/host/read-style";
import { imagesBlockedReason, runExport } from "../../src/host/run-export";
import { makeMockApp, makeMockMap } from "../helpers/mock-app";

describe("basemapGroups and collectLayers", () => {
  it("returns empty when no visible drawable basemap layer exists", () => {
    const map = makeMockMap([{ id: "osm", type: "raster", layout: { visibility: "none" } }]);
    expect(basemapGroups(map, [])).toEqual([]);
  });

  it("collapses a single source into __basemap__ and splits 2+ sources attaching background to bottom", () => {
    const one = makeMockMap([
      { id: "bg", type: "background" },
      { id: "osm-tiles", type: "raster", source: "osm" },
    ]);
    expect(basemapGroups(one, [])).toEqual([
      { id: "__basemap__", name: "Basemap", styleLayerIds: ["bg", "osm-tiles"] },
    ]);

    const two = makeMockMap([
      { id: "bg", type: "background" },
      { id: "sat-tiles", type: "raster", source: "satellite" },
      { id: "labels", type: "symbol", source: "overlay" },
    ]);
    expect(basemapGroups(two, [])).toEqual([
      {
        id: "__basemap__:satellite",
        name: "Basemap: satellite",
        styleLayerIds: ["bg", "sat-tiles"],
      },
      { id: "__basemap__:overlay", name: "Basemap: overlay", styleLayerIds: ["labels"] },
    ]);
  });

  it("collects image and mbtiles layer types and reads fill-pattern", () => {
    const map = makeMockMap([{ id: "layer-p-fill", type: "fill" }]);
    const origPaint = map.getPaintProperty.bind(map);
    vi.spyOn(map, "getPaintProperty").mockImplementation((id, prop) => {
      if (id === "layer-p-fill" && prop === "fill-pattern") return "diagonal-stripes";
      return origPaint(id, prop);
    });
    const app = makeMockApp({
      getMap: () => map,
      getLayerFeatures: () => [],
      listLayers: () => [
        { id: "p", name: "Parcels", type: "geojson", visible: true, opacity: 1 },
        { id: "img1", name: "Overlay", type: "image", visible: true, opacity: 1 },
        { id: "mb1", name: "Tiles", type: "mbtiles", visible: true, opacity: 1 },
      ],
    });
    const collected = collectLayers(app);
    expect(collected.rasters.map((r) => r.id)).toEqual(["img1", "mb1"]);
    const style = readLayerStyle(map, ["layer-p-fill"]);
    expect(style.style.fillPattern).toBe("diagonal-stripes");
    expect(style.style.fillColor).toBe("#808080");
  });

  it("excludes got- plugin preview overlays from basemap detection and hides them on capture", () => {
    const map = makeMockMap([
      { id: "osm-tiles", type: "raster", source: "osm" },
      { id: "got-area-preview-fill", type: "fill", source: "got-area-preview" },
      { id: "got-area-preview-line", type: "line", source: "got-area-preview" },
    ]);
    expect(basemapStyleLayerIds(map, [])).toEqual(["osm-tiles"]);
    expect(overlayStyleLayerIds(map)).toEqual(["got-area-preview-fill", "got-area-preview-line"]);
  });
});

describe("globe auto-switch and combinedImage export", () => {
  const frame = {
    unitsPerMeter: 1,
    toLngLat: ([x, y]: [number, number]) => [10 + x * 1e-4, 20 + y * 1e-4],
  } as unknown as LocalFrame;
  const plan: ImagePlan = {
    localOrigin: [0, 0],
    widthPx: 4,
    heightPx: 4,
    pixelSize: 100,
    estimatedBytes: 0,
    oversize: false,
    mercatorBounds: [10, 20, 10.01, 20.01],
  };

  function globeApp(withSetter: boolean) {
    let projection: "globe" | "mercator" = "globe";
    let zoom = 5;
    const calls: string[] = [];
    const map = makeMockMap([{ id: "osm", type: "raster", layout: { visibility: "visible" } }]);
    Object.assign(map, {
      getCenter: () => ({ lng: 10, lat: 20 }),
      getZoom: () => zoom,
      getBearing: () => 0,
      getPitch: () => 0,
      getPadding: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
      getTerrain: () => null,
      setTerrain: () => undefined,
      getMaxZoom: () => 22,
      getMinZoom: () => 0,
      getCanvas: () => ({ width: 40, height: 30, clientWidth: 40, clientHeight: 30 }),
      getLayoutProperty: () => "visible",
      setLayoutProperty: () => undefined,
      project: () => ({ x: 0, y: 0 }),
      triggerRepaint: () => {
        queueMicrotask(() => {
          map.emit("idle");
        });
      },
      jumpTo: (o: { zoom?: number }) => {
        if (o.zoom !== undefined) zoom = o.zoom;
      },
    });
    const app = makeMockApp({
      getMap: () => map,
      getMapProjection: () => projection,
      ...(withSetter
        ? {
            setMapProjection: (p: "globe" | "mercator") => {
              calls.push(p);
              projection = p;
            },
          }
        : {}),
      listLayers: () => [],
    });
    return { app, map, calls, getProjection: () => projection };
  }

  it("blocks globe when setMapProjection is absent and allows it when available", () => {
    expect(imagesBlockedReason(globeApp(false).app)).toMatch(/globe/i);
    expect(imagesBlockedReason(globeApp(true).app)).toBeNull();
  });

  it("switches globe to mercator during capture and restores globe on success and error", async () => {
    const ok = globeApp(true);
    const opaque: RgbaImage = {
      width: 40,
      height: 30,
      data: new Uint8ClampedArray(40 * 30 * 4).fill(255),
    };
    await captureRaster({
      app: ok.app,
      map: ok.map,
      source: { id: "__basemap__", name: "Basemap", isBasemap: true },
      plan,
      frame,
      mask: null,
      quietMs: 0,
      readPixels: () => opaque,
    });
    expect(ok.calls).toEqual(["mercator", "globe"]);
    expect(ok.getProjection()).toBe("globe");

    const bad = globeApp(true);
    await expect(
      captureRaster({
        app: bad.app,
        map: bad.map,
        source: { id: "__basemap__", name: "Basemap", isBasemap: true },
        plan,
        frame,
        mask: null,
        quietMs: 0,
        readPixels: () => {
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow("boom");
    expect(bad.calls).toEqual(["mercator", "globe"]);
    expect(bad.getProjection()).toBe("globe");
  });

  it("passes settings.combinedImage options to capture and encode when combining 2+ ticked images", async () => {
    const map = makeMockMap([{ id: "osm", type: "raster", layout: { visibility: "visible" } }]);
    const app = makeMockApp({
      getMap: () => map,
      getViewBounds: () => [103.8, 1.25, 103.82, 1.27],
      listLayers: () => [
        { id: "r1", name: "R1", type: "raster", visible: true, opacity: 1 },
        { id: "r2", name: "R2", type: "raster", visible: true, opacity: 0.5 },
      ],
      saveBinaryFile: () => Promise.resolve("/tmp/out.zip"),
    });
    const encode = vi.fn(() => Promise.resolve(new Uint8Array([1, 2, 3])));
    const capture = vi.fn(() =>
      Promise.resolve({
        image: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) },
        metersPerPixel: 1,
        warnings: [],
      }),
    );
    const settings = {
      ...defaultSettings(),
      boundary: { kind: "view" as const },
      combineImages: true,
      combinedImage: {
        include: true,
        format: "jpeg" as const,
        quality: 60,
        lossless: false,
        metersPerPixel: 5,
      },
      images: {
        r1: {
          include: true,
          format: "png" as const,
          quality: 95,
          lossless: false,
          metersPerPixel: 1,
        },
        r2: {
          include: true,
          format: "png" as const,
          quality: 95,
          lossless: false,
          metersPerPixel: 1,
        },
      },
      files: { dxf: false, origin: false, prj: false },
    };
    await runExport(app, settings, { capture, encode });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledWith(expect.anything(), "jpeg", 60, false);
  });

  it("excludes got-area-preview and got-labels overlays while keeping got-dem layers out of overlay hide lists", () => {
    const map = makeMockMap([
      { id: "osm", type: "raster" },
      { id: "got-area-preview-fill", type: "fill" },
      { id: "got-area-preview-line", type: "line" },
      { id: "got-labels-dem1", type: "symbol" },
      { id: "got-dem-dem1", type: "raster" },
    ]);
    expect(basemapStyleLayerIds(map, ["got-dem-dem1"])).toEqual(["osm"]);
    expect(overlayStyleLayerIds(map)).toEqual([
      "got-area-preview-fill",
      "got-area-preview-line",
      "got-labels-dem1",
    ]);
  });
});
