// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { LocalFrame } from "../../src/core/crs/local-frame";
import type { ImagePlan } from "../../src/core/raster/capture-plan";
import type { RgbaImage } from "../../src/core/raster/resample";
import { captureRaster, EmptyCaptureError } from "../../src/host/capture-raster";
import { encodeImage, flattenOnWhite } from "../../src/host/encode-image";
import type { HostApp } from "../../src/host/app-types";
import { makeMockApp, makeMockMap, type MockMap } from "../helpers/mock-app";

interface Camera {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

interface FixtureOptions {
  failOnJump?: number;
  projection?: "globe" | "mercator";
  ratio?: number;
  minZoom?: number;
  /** Extra zoom the "user" adds on each jump, to simulate a map that moved. */
  zoomDrift?: number;
  /** CSS pixels the projection is shifted by, to simulate leftover padding. */
  projectOffset?: number;
}

const CSS_W = 40;
const CSS_H = 30;

/** World size in pixels of the given scale at a zoom. */
const worldAt = (zoom: number, ratio = 1): number => 512 * 2 ** zoom * ratio;
const pxOfLng = (lng: number, world: number): number => ((lng + 180) / 360) * world;
const pxOfLat = (lat: number, world: number): number => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
};

/** A fake map whose camera moves and that goes idle after each change, plus a 2-layer host. */
function makeFixture(options: FixtureOptions = {}) {
  const ratio = options.ratio ?? 1;
  const map = makeMockMap([
    { id: "osm", type: "raster", layout: { visibility: "visible" } },
    { id: "layer-a-raster", type: "raster", layout: { visibility: "visible" } },
    { id: "layer-b-raster", type: "raster", layout: { visibility: "visible" } },
    { id: "gce-boundary", type: "line", layout: { visibility: "visible" } },
    { id: "geolibre-highlight-fill", type: "fill", layout: { visibility: "visible" } },
  ]) as unknown as Record<string, unknown> & MockMap;
  const visible = new Map([
    ["a", true],
    ["b", true],
  ]);
  const state = {
    map: map as MockMap,
    app: undefined as unknown as HostApp,
    visible,
    camera: { center: [10, 20], zoom: 5, bearing: 30, pitch: 40 },
    jumps: 0,
    jumpArgs: [] as Record<string, unknown>[],
  };
  const styleVis = new Map<string, unknown>([
    ["osm", "visible"],
    ["layer-a-raster", "visible"],
    ["layer-b-raster", "visible"],
    ["gce-boundary", "visible"],
    ["geolibre-highlight-fill", "visible"],
  ]);
  Object.assign(map, {
    getCenter: () => ({ lng: state.camera.center[0] ?? 0, lat: state.camera.center[1] ?? 0 }),
    getZoom: () => state.camera.zoom,
    getBearing: () => state.camera.bearing,
    getPitch: () => state.camera.pitch,
    getPadding: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
    getTerrain: () => null,
    setTerrain: () => undefined,
    getMaxZoom: () => 22,
    getMinZoom: () => options.minZoom ?? 0,
    getCanvas: () => ({
      width: CSS_W * ratio,
      height: CSS_H * ratio,
      clientWidth: CSS_W,
      clientHeight: CSS_H,
    }),
    getLayoutProperty: (id: string) => styleVis.get(id),
    setLayoutProperty: (id: string, _n: string, v: unknown) => styleVis.set(id, v),
    project: ([lng, lat]: [number, number]) => {
      const world = worldAt(state.camera.zoom);
      const off = options.projectOffset ?? 0;
      return {
        x: pxOfLng(lng, world) - pxOfLng(state.camera.center[0] ?? 0, world) + CSS_W / 2 + off,
        y: pxOfLat(lat, world) - pxOfLat(state.camera.center[1] ?? 0, world) + CSS_H / 2,
      };
    },
    triggerRepaint: () => {
      queueMicrotask(() => {
        map.emit("idle");
      });
    },
    jumpTo: (o: Camera & Record<string, unknown>) => {
      state.jumps += 1;
      state.jumpArgs.push(o);
      if (state.jumps === options.failOnJump) throw new Error("jump failed");
      state.camera = {
        center: o.center,
        zoom: o.zoom + (options.zoomDrift ?? 0),
        bearing: o.bearing,
        pitch: o.pitch,
      };
    },
  });
  state.app = makeMockApp({
    getMap: () => map,
    getMapProjection: () => options.projection ?? "mercator",
    listLayers: () =>
      [...visible].map(([id, v]) => ({ id, name: id, type: "wms", visible: v, opacity: 1 })),
    setLayerVisibility: (id: string, v: boolean) => {
      visible.set(id, v);
      styleVis.set(`layer-${id}-raster`, v ? "visible" : "none");
    },
  });
  return { state, styleVis };
}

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
/** An opaque grey frame of the fixture canvas. */
const readPixels = (): RgbaImage => ({
  width: CSS_W,
  height: CSS_H,
  data: new Uint8ClampedArray(CSS_W * CSS_H * 4).fill(128),
});
const source = { id: "a", name: "A", isBasemap: false };
const common = { frame, mask: null, readPixels, quietMs: 0 };

describe("captureRaster", () => {
  it("restores layers, style layers and camera when a later tile fails", async () => {
    const { state, styleVis } = makeFixture({ failOnJump: 2 });
    await expect(captureRaster({ ...state, source, plan, ...common })).rejects.toThrow(
      "jump failed",
    );
    expect(state.jumps).toBeGreaterThanOrEqual(2);
    expect(state.visible.get("b")).toBe(true);
    expect(state.visible.get("a")).toBe(true);
    expect(styleVis.get("osm")).toBe("visible");
    expect(styleVis.get("gce-boundary")).toBe("visible");
    expect(state.camera).toEqual({ center: [10, 20], zoom: 5, bearing: 30, pitch: 40 });
  });

  it("hides the other layers while capturing and zeroes the padding", async () => {
    const { state, styleVis } = makeFixture();
    const seen: unknown[] = [];
    await captureRaster({
      ...state,
      source,
      plan,
      ...common,
      readPixels: () => {
        seen.push(state.visible.get("b"), styleVis.get("osm"), styleVis.get("gce-boundary"));
        return readPixels();
      },
    });
    expect(seen.slice(0, 3)).toEqual([false, "none", "none"]);
    expect(state.visible.get("b")).toBe(true);
    expect(state.jumpArgs[0]?.padding).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it.each([
    ["a raster layer", source],
    ["the basemap", { id: "__basemap__", name: "Basemap", isBasemap: true }],
  ])("hides the host's selection highlight while capturing %s", async (_name, target) => {
    const { state, styleVis } = makeFixture();
    const seen: unknown[] = [];
    await captureRaster({
      ...state,
      source: target,
      plan,
      ...common,
      readPixels: () => {
        seen.push(styleVis.get("geolibre-highlight-fill"));
        return readPixels();
      },
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((v) => v === "none")).toBe(true);
    if (target.isBasemap) expect(styleVis.get("osm")).toBe("visible");
    expect(styleVis.get("geolibre-highlight-fill")).toBe("visible");
  });

  it("restores a hidden highlight as hidden after a failed capture", async () => {
    const { state, styleVis } = makeFixture({ failOnJump: 1 });
    styleVis.set("geolibre-highlight-fill", "none");
    await expect(captureRaster({ ...state, source, plan, ...common })).rejects.toThrow();
    expect(styleVis.get("geolibre-highlight-fill")).toBe("none");
  });

  it("rejects with AbortError and restores the map when aborted", async () => {
    const { state } = makeFixture();
    const controller = new AbortController();
    const promise = captureRaster({
      ...state,
      source,
      plan,
      ...common,
      signal: controller.signal,
      readPixels: () => {
        controller.abort();
        return readPixels();
      },
    });
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(state.visible.get("b")).toBe(true);
    expect(state.camera.zoom).toBe(5);
  });

  it("rejects a fully transparent capture instead of writing a blank image", async () => {
    const { state, styleVis } = makeFixture();
    const empty = (): RgbaImage => ({
      width: CSS_W,
      height: CSS_H,
      data: new Uint8ClampedArray(CSS_W * CSS_H * 4),
    });
    await expect(
      captureRaster({ ...state, source, plan, ...common, readPixels: empty }),
    ).rejects.toBeInstanceOf(EmptyCaptureError);
    expect(state.visible.get("b")).toBe(true);
    expect(styleVis.get("osm")).toBe("visible");
    expect(state.camera).toEqual({ center: [10, 20], zoom: 5, bearing: 30, pitch: 40 });
  });

  it("keeps a capture in which only part of the area has pixels", async () => {
    const { state } = makeFixture();
    const partial = (): RgbaImage => {
      // The bottom half of each tile has pixels; the top half is transparent.
      const data = new Uint8ClampedArray(CSS_W * CSS_H * 4);
      data.fill(255, (CSS_W * CSS_H * 4) / 2);
      return { width: CSS_W, height: CSS_H, data };
    };
    const result = await captureRaster({ ...state, source, plan, ...common, readPixels: partial });
    expect(result.image.width).toBe(plan.widthPx);
    expect(result.image.data.some((value, i) => i % 4 === 3 && value > 0)).toBe(true);
  });

  it("rejects on a globe map", async () => {
    const { state } = makeFixture({ projection: "globe" });
    await expect(captureRaster({ ...state, source, plan, ...common })).rejects.toThrow(
      "Image export needs the flat Web Mercator map",
    );
  });

  it("rejects bounds that cross the antimeridian", async () => {
    const { state } = makeFixture();
    const crossing = { ...plan, mercatorBounds: [179, 0, -179, 1] as ImagePlan["mercatorBounds"] };
    await expect(captureRaster({ ...state, source, plan: crossing, ...common })).rejects.toThrow(
      "Image export can't cross the 180° meridian",
    );
  });

  it("rejects bounds near the poles", async () => {
    const { state } = makeFixture();
    const polar = { ...plan, mercatorBounds: [0, 80, 1, 86] as ImagePlan["mercatorBounds"] };
    await expect(captureRaster({ ...state, source, plan: polar, ...common })).rejects.toThrow(
      "beyond 85.05",
    );
  });

  it("rejects when the map cannot zoom out far enough", async () => {
    const { state } = makeFixture({ minZoom: 12 });
    await expect(
      captureRaster({ ...state, source, plan, ...common, maxMosaicPixels: 10 }),
    ).rejects.toThrow("The map can't zoom far enough out to capture this area");
    expect(state.visible.get("b")).toBe(true);
  });

  it("rejects when the camera does not land where it was sent", async () => {
    const drift = makeFixture({ zoomDrift: 0.5 });
    await expect(captureRaster({ ...drift.state, source, plan, ...common })).rejects.toThrow(
      "The map moved during image capture",
    );
    const padded = makeFixture({ projectOffset: 3 });
    await expect(captureRaster({ ...padded.state, source, plan, ...common })).rejects.toThrow(
      "The map moved during image capture",
    );
    expect(padded.state.camera.zoom).toBe(5);
  });

  it("rejects a view whose size differs from the canvas", async () => {
    const { state } = makeFixture();
    await expect(
      captureRaster({
        ...state,
        source,
        plan,
        ...common,
        readPixels: () => ({ width: 3, height: 3, data: new Uint8ClampedArray(36) }),
      }),
    ).rejects.toThrow("changed size");
  });

  it("reports a coarser capture when the mosaic budget lowers the zoom", async () => {
    const { state } = makeFixture();
    const wide = { ...plan, mercatorBounds: [10, 20, 10.05, 20.05] as ImagePlan["mercatorBounds"] };
    const full = await captureRaster({ ...state, source, plan: wide, ...common });
    expect(full.warnings).toEqual([]);
    const capped = await captureRaster({
      ...state,
      source,
      plan: wide,
      ...common,
      maxMosaicPixels: 1200 * 4,
    });
    expect(capped.metersPerPixel).toBeGreaterThan(full.metersPerPixel);
    expect(capped.warnings[0]).toMatch(/^Image A captured at [\d.]+ m\/px \(requested 100\.00\)$/);
  });
});

describe.each([1, 1.5, 2])("tiling and stitching at device ratio %s", (ratio) => {
  it("lands a known lng/lat on the expected output pixel", async () => {
    const { state } = makeFixture({ ratio });
    const target =
      2 * ((40075016.686 * Math.cos((20 * Math.PI) / 180)) / (512 * 2 ** 11.5 * ratio));
    const size = 24;
    const lng0 = 10;
    const lat0 = 20;
    const dLng = (target / (111320 * Math.cos((20 * Math.PI) / 180))) * 1;
    const dLat = target / 110574;
    const grid = {
      unitsPerMeter: 1 / target,
      toLngLat: ([x, y]: [number, number]) => [lng0 + x * dLng, lat0 + y * dLat],
    } as unknown as LocalFrame;
    const mapPlan: ImagePlan = {
      localOrigin: [0, 0],
      widthPx: size,
      heightPx: size,
      pixelSize: 1,
      estimatedBytes: 0,
      oversize: false,
      mercatorBounds: [lng0, lat0, lng0 + size * dLng, lat0 + size * dLat],
    };
    const anchor: [number, number] = [lng0 + (size / 2) * dLng, lat0 + (size / 2) * dLat];
    /** Paints R/G as 128 plus the world pixel offset from the anchor at the current camera. */
    const paint = (): RgbaImage => {
      const w = CSS_W * ratio;
      const h = CSS_H * ratio;
      const world = worldAt(state.camera.zoom, ratio);
      const cx = pxOfLng(state.camera.center[0] ?? 0, world);
      const cy = pxOfLat(state.camera.center[1] ?? 0, world);
      const ax = pxOfLng(anchor[0], world);
      const ay = pxOfLat(anchor[1], world);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          const at = (j * w + i) * 4;
          data[at] = 128 + (cx - w / 2 + i + 0.5 - ax);
          data[at + 1] = 128 + (cy - h / 2 + j + 0.5 - ay);
          data[at + 3] = 255;
        }
      }
      return { width: w, height: h, data };
    };
    let lastZoom = 0;
    const result = await captureRaster({
      ...state,
      source,
      plan: mapPlan,
      frame: grid,
      mask: null,
      quietMs: 0,
      readPixels: () => {
        lastZoom = state.camera.zoom;
        return paint();
      },
    });
    expect(state.jumps).toBeGreaterThan(1);
    expect(lastZoom).toBe(12);
    expect(result.warnings).toEqual([]);
    const world = worldAt(lastZoom, ratio);
    const ax = pxOfLng(anchor[0], world);
    const ay = pxOfLat(anchor[1], world);
    for (const [i, j] of [
      [0, 0],
      [23, 0],
      [11, 12],
      [0, 23],
      [23, 23],
    ] as const) {
      const [lng, lat] = grid.toLngLat([i + 0.5, size - (j + 0.5)]);
      const at = (j * size + i) * 4;
      expect(result.image.data[at]).toBeCloseTo(128 + pxOfLng(lng, world) - ax, -0.3);
      expect(
        Math.abs((result.image.data[at] ?? 0) - (128 + pxOfLng(lng, world) - ax)),
      ).toBeLessThan(1.6);
      expect(
        Math.abs((result.image.data[at + 1] ?? 0) - (128 + pxOfLat(lat, world) - ay)),
      ).toBeLessThan(1.6);
    }
  });
});

describe("encodeImage", () => {
  it("flattens a fully transparent pixel to white for JPEG", async () => {
    const img = { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 0]) };
    let received: RgbaImage | undefined;
    await encodeImage(img, "jpeg", 90, false, (i, mime, q) => {
      received = i;
      expect(mime).toBe("image/jpeg");
      expect(q).toBe(0.9);
      return Promise.resolve(new Uint8Array());
    });
    expect([...(received?.data ?? [])]).toEqual([255, 255, 255, 255]);
    expect([...flattenOnWhite(img).data]).toEqual([255, 255, 255, 255]);
  });

  it("uses quality 1.0 for lossless WebP", async () => {
    const img = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
    let quality = 0;
    await encodeImage(img, "webp", 50, true, (_i, _m, q) => {
      quality = q;
      return Promise.resolve(new Uint8Array());
    });
    expect(quality).toBe(1);
  });
});
