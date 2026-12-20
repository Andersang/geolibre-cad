/**
 * Captures a raster layer (or the basemap) from the live map into the local CAD grid. The map is
 * driven tile by tile at a fixed top-down view and always put back as the user had it.
 * @packageDocumentation
 */

import type { Map as MapLibreMap } from "maplibre-gl";
import type { LocalFrame } from "../core/crs/local-frame";
import type { ImagePlan } from "../core/raster/capture-plan";
import { mercatorPixelMapping } from "../core/raster/mercator-mapping";
import { resampleToLocal, type RgbaImage } from "../core/raster/resample";
import type { LocalMultiPolygon, RasterSource } from "../core/types";
import type { HostApp } from "./app-types";
import { BASEMAP_ID } from "./collect-layers";
import { captureState, restoreState } from "./map-state";
import { basemapStyleLayerIds, overlayStyleLayerIds } from "./read-style";
import { readViewPixels } from "./read-view-pixels";

/** Milliseconds to wait for the map to finish rendering. */
const IDLE_TIMEOUT_MS = 20000;
/** Milliseconds without a `render` event required before pixels are read. */
const QUIET_MS = 500;
/** Milliseconds to wait for the host to hide the other layers. */
const HIDE_TIMEOUT_MS = 5000;
/** Interval of the hidden-layer poll, in milliseconds. */
const HIDE_POLL_MS = 50;
/** Width of the Web Mercator world at zoom 0, in CSS pixels. */
const WORLD_SIZE_Z0 = 512;
/** Earth circumference at the equator, in metres. */
const EARTH_CIRCUMFERENCE = 40075016.686;
/** Most pixels the stitched mosaic may hold; the zoom is lowered to fit. */
const MAX_MOSAIC_PIXELS = 50_000_000;
/** Latitude beyond which Web Mercator is undefined for capture. */
const MAX_LATITUDE = 85.05;
/** Largest tolerated camera drift after a jump, in CSS pixels. */
const CAMERA_TOLERANCE_PX = 0.5;
/** Padding that leaves the viewport centred. */
const NO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 };

/** Thrown when every captured pixel is fully transparent, so the image would be blank. */
export class EmptyCaptureError extends Error {
  /** Creates the error with the message `The map image came out empty.` */
  constructor() {
    super("The map image came out empty.");
    this.name = "EmptyCaptureError";
  }
}

/** Reads the current frame of the map as RGBA pixels (a test seam). */
export type ViewPixelReader = (map: MapLibreMap) => RgbaImage;

/** Input of {@link captureRaster}. */
export interface CaptureRasterInput {
  app: HostApp;
  map: MapLibreMap;
  source: RasterSource;
  /**
   * Optional set of raster/basemap ids to keep visible together for a composite capture (including
   * {@link BASEMAP_ID} or per-source `__basemap__:<source>` ids). When omitted, only `source` is
   * kept.
   */
  keepIds?: ReadonlySet<string>;
  /** All collected raster/basemap sources, used to map per-source basemap ids to style layers. */
  allRasters?: readonly RasterSource[];
  plan: ImagePlan;
  frame: LocalFrame;
  mask: LocalMultiPolygon | null;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Reads the rendered pixels; defaults to {@link readViewPixels}. */
  readPixels?: ViewPixelReader;
  /** Quiet period before reading, in milliseconds (a test seam); defaults to 500. */
  quietMs?: number;
  /** Mosaic pixel budget (a test seam); defaults to 50 million. */
  maxMosaicPixels?: number;
}

/** The captured image and how closely it matches what was asked for. */
export interface CaptureResult {
  /** The image in the local grid. */
  image: RgbaImage;
  /** Ground size of one captured (Mercator) pixel, in metres. */
  metersPerPixel: number;
  /** Messages for the user, for example when the capture is coarser than requested. */
  warnings: string[];
}

/** Builds the error thrown when the caller cancels. */
function abortError(): DOMException {
  return new DOMException("Image export was cancelled", "AbortError");
}

/** Throws the abort error when the signal fired. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError();
}

/**
 * Runs `trigger`, waits for the map to report `idle`, then for `quietMs` without a `render`.
 * @param map - The map.
 * @param trigger - The camera or style change that starts a render.
 * @param signal - Cancels the wait.
 * @param quietMs - Required quiet period after `idle`.
 */
function renderAfter(
  map: MapLibreMap,
  trigger: () => void,
  signal: AbortSignal | undefined,
  quietMs: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let idle = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      clearTimeout(quiet);
      map.off("idle", onIdle);
      map.off("render", onRender);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (): void => {
      cleanup();
      resolve();
    };
    const armQuiet = (): void => {
      clearTimeout(quiet);
      quiet = setTimeout(finish, quietMs);
    };
    const onIdle = (): void => {
      idle = true;
      if (quietMs > 0) armQuiet();
      else finish();
    };
    const onRender = (): void => {
      if (idle && quietMs > 0) armQuiet();
    };
    const onAbort = (): void => {
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Map did not finish rendering"));
    }, IDLE_TIMEOUT_MS);
    map.on("idle", onIdle);
    map.on("render", onRender);
    signal?.addEventListener("abort", onAbort);
    try {
      trigger();
      map.triggerRepaint();
    } catch (error) {
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** Whether any pixel of the image is not fully transparent. */
function hasVisiblePixel(image: RgbaImage): boolean {
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 0) return true;
  return false;
}

/** Longitude of a world pixel column, given the world width in pixels. */
function lngOfPixel(px: number, world: number): number {
  return (px / world) * 360 - 180;
}

/** Latitude of a world pixel row, given the world height in pixels. */
function latOfPixel(py: number, world: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / world))) * 180) / Math.PI;
}

/** World pixel column of a longitude. */
function pixelOfLng(lng: number, world: number): number {
  return ((lng + 180) / 360) * world;
}

/** World pixel row of a latitude. */
function pixelOfLat(lat: number, world: number): number {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
}

/**
 * Hides everything but the target raster (or the basemap), including the plugin's and the host's
 * overlays. The host applies app layer
 * visibility asynchronously, so the caller must wait for {@link waitForHidden}.
 * @returns The ids of the app layers that were hidden.
 */
function showOnly(
  app: HostApp,
  map: MapLibreMap,
  source: RasterSource,
  keepIds?: ReadonlySet<string>,
  allRasters?: readonly RasterSource[],
): string[] {
  const layers = app.listLayers?.() ?? [];
  const wantedIds = keepIds ?? new Set([source.id]);
  const keepAnyLegacyBasemap = wantedIds.has(BASEMAP_ID);
  const basemapSources = (allRasters ?? (source.isBasemap ? [source] : [])).filter(
    (r) => r.isBasemap && r.styleLayerIds && r.styleLayerIds.length > 0,
  );
  const keptStyleIds = new Set<string>();
  for (const b of basemapSources) {
    if (wantedIds.has(b.id) || keepAnyLegacyBasemap) {
      for (const sid of b.styleLayerIds ?? []) keptStyleIds.add(sid);
    }
  }
  const hidden: string[] = [];
  for (const layer of layers) {
    const wanted = wantedIds.has(layer.id);
    if (layer.visible !== wanted) app.setLayerVisibility?.(layer.id, wanted);
    if (!wanted) hidden.push(layer.id);
  }
  const allBasemapIds = basemapStyleLayerIds(
    map,
    layers.map((layer) => layer.id),
  );
  if (basemapSources.length > 0) {
    for (const id of allBasemapIds) {
      if (!keptStyleIds.has(id)) map.setLayoutProperty(id, "visibility", "none");
    }
  } else if (!keepAnyLegacyBasemap) {
    for (const id of allBasemapIds) {
      map.setLayoutProperty(id, "visibility", "none");
    }
  }
  // The plugin's preview and the host's selection highlight never belong in an image.
  for (const id of overlayStyleLayerIds(map)) map.setLayoutProperty(id, "visibility", "none");
  return hidden;
}

/** Waits until every style layer of the hidden app layers reports `visibility: none`. */
async function waitForHidden(
  map: MapLibreMap,
  hiddenAppIds: readonly string[],
  signal: AbortSignal | undefined,
): Promise<void> {
  const pending = (): string[] =>
    map
      .getStyle()
      .layers.map((layer) => layer.id)
      .filter(
        (id) =>
          hiddenAppIds.some((appId) => id === appId || id.startsWith(`layer-${appId}-`)) &&
          map.getLayoutProperty(id, "visibility") !== "none",
      );
  const deadline = Date.now() + HIDE_TIMEOUT_MS;
  while (pending().length > 0) {
    throwIfAborted(signal);
    if (Date.now() > deadline) throw new Error("Map layers did not update");
    await new Promise((resolve) => setTimeout(resolve, HIDE_POLL_MS));
  }
}

/** The mosaic grid at one zoom: world sizes in canvas pixels, origin and tile counts. */
interface MosaicLayout {
  worldX: number;
  worldY: number;
  x0: number;
  y0: number;
  cols: number;
  rows: number;
}

/**
 * Captures the site area of one raster layer into the local CAD grid.
 *
 * @param input - The host, map, target layer, image plan, frame, optional mask polygon, abort
 *   signal and progress callback.
 * @returns The image in the local grid with the captured resolution and any warnings.
 * @throws Error when the map is not the flat Web Mercator map, the area crosses the 180th
 *   meridian or reaches the poles, the map cannot zoom out far enough, the map does not finish
 *   rendering or moves during capture; EmptyCaptureError when every captured pixel is fully
 *   transparent; `AbortError` when cancelled. The map is restored in every case.
 */
export async function captureRaster(input: CaptureRasterInput): Promise<CaptureResult> {
  const { app, map, source, keepIds, allRasters, plan, frame, mask, signal, onProgress } = input;
  const read = input.readPixels ?? readViewPixels;
  const quietMs = input.quietMs ?? QUIET_MS;
  const maxPixels = input.maxMosaicPixels ?? MAX_MOSAIC_PIXELS;
  const isGlobe = (app.getMapProjection?.() ?? "mercator") === "globe";
  const canSwitchProjection = typeof app.setMapProjection === "function";
  if (
    app.getMap?.() === null ||
    (isGlobe && !canSwitchProjection) ||
    (!isGlobe && (app.getMapProjection?.() ?? "mercator") !== "mercator") ||
    (app.getMapCrs?.() ?? null) !== null
  ) {
    throw new Error("Image export needs the flat Web Mercator map");
  }
  const [west, south, east, north] = plan.mercatorBounds;
  if (west > east) throw new Error("Image export can't cross the 180° meridian");
  if (Math.abs(south) >= MAX_LATITUDE || Math.abs(north) >= MAX_LATITUDE) {
    throw new Error("Image export can't cover latitudes beyond 85.05°");
  }
  throwIfAborted(signal);

  const snapshot = captureState(app, map);
  try {
    if (snapshot.projection === "globe" && canSwitchProjection) {
      await renderAfter(
        map,
        () => {
          app.setMapProjection?.("mercator");
        },
        signal,
        quietMs,
      );
    }
    const hiddenAppIds = showOnly(app, map, source, keepIds, allRasters);
    if (map.getTerrain()) map.setTerrain(null);
    await waitForHidden(map, hiddenAppIds, signal);
    await renderAfter(map, () => undefined, signal, quietMs);

    const canvas = map.getCanvas();
    const tileW = canvas.width;
    const tileH = canvas.height;
    if (!(tileW > 0) || !(tileH > 0)) {
      throw new Error("The map has no visible size. Show the map and try again.");
    }
    const ratioX = tileW / (canvas.clientWidth || tileW);
    const ratioY = tileH / (canvas.clientHeight || tileH);
    const midLat = (south + north) / 2;
    const targetMeters = plan.pixelSize / frame.unitsPerMeter;
    const groundAt = (z: number): number =>
      (EARTH_CIRCUMFERENCE * Math.cos((midLat * Math.PI) / 180)) /
      (WORLD_SIZE_Z0 * 2 ** z * Math.min(ratioX, ratioY));
    const layoutAt = (z: number): MosaicLayout => {
      const worldX = WORLD_SIZE_Z0 * 2 ** z * ratioX;
      const worldY = WORLD_SIZE_Z0 * 2 ** z * ratioY;
      // Snap the origin to whole CSS pixels so raster tiles sample on the pixel grid.
      const x0 = Math.floor(pixelOfLng(west, worldX) / ratioX) * ratioX;
      const y0 = Math.floor(pixelOfLat(north, worldY) / ratioY) * ratioY;
      return {
        worldX,
        worldY,
        x0,
        y0,
        cols: Math.max(1, Math.ceil((pixelOfLng(east, worldX) - x0) / tileW)),
        rows: Math.max(1, Math.ceil((pixelOfLat(south, worldY) - y0) / tileH)),
      };
    };
    const pixelsAt = (z: number): number => {
      const { cols, rows } = layoutAt(z);
      return cols * rows * tileW * tileH;
    };

    const minZoom = map.getMinZoom();
    let zoom = Math.max(
      minZoom,
      Math.min(map.getMaxZoom(), Math.ceil(Math.log2(groundAt(0) / (0.5 * targetMeters)))),
    );
    while (pixelsAt(zoom) > maxPixels) {
      if (zoom <= minZoom) {
        throw new Error("The map can't zoom far enough out to capture this area");
      }
      zoom = Math.max(minZoom, zoom - 1);
    }

    const { worldX, worldY, x0, y0, cols, rows } = layoutAt(zoom);
    const mosaic: RgbaImage = {
      width: cols * tileW,
      height: rows * tileH,
      data: new Uint8ClampedArray(cols * tileW * rows * tileH * 4),
    };

    const total = cols * rows;
    let done = 0;
    onProgress?.(0, total);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        throwIfAborted(signal);
        const left = x0 + col * tileW;
        const top = y0 + row * tileH;
        await renderAfter(
          map,
          () => {
            map.jumpTo({
              center: [lngOfPixel(left + tileW / 2, worldX), latOfPixel(top + tileH / 2, worldY)],
              zoom,
              bearing: 0,
              pitch: 0,
              padding: NO_PADDING,
            });
          },
          signal,
          quietMs,
        );
        const corner = map.project([lngOfPixel(left, worldX), latOfPixel(top, worldY)]);
        if (
          Math.abs(map.getZoom() - zoom) > 1e-6 ||
          Math.abs(corner.x) > CAMERA_TOLERANCE_PX ||
          Math.abs(corner.y) > CAMERA_TOLERANCE_PX
        ) {
          throw new Error(
            "The map moved during image capture. Try again without touching the map.",
          );
        }
        const view = read(map);
        if (view.width !== tileW || view.height !== tileH) {
          throw new Error("The map changed size during image capture");
        }
        for (let y = 0; y < tileH; y++) {
          const from = y * tileW * 4;
          mosaic.data.set(
            view.data.subarray(from, from + tileW * 4),
            ((row * tileH + y) * mosaic.width + col * tileW) * 4,
          );
        }
        done += 1;
        onProgress?.(done, total);
      }
    }

    if (!hasVisiblePixel(mosaic)) throw new EmptyCaptureError();

    const mapping = mercatorPixelMapping(
      [
        lngOfPixel(x0, worldX),
        latOfPixel(y0 + mosaic.height, worldY),
        lngOfPixel(x0 + mosaic.width, worldX),
        latOfPixel(y0, worldY),
      ],
      mosaic.width,
      mosaic.height,
    );
    const image = resampleToLocal({
      source: mosaic,
      sourceToLngLat: (px, py) => mapping.sourceToLngLat(px, py),
      lngLatToSource: (lngLat) => mapping.lngLatToSource(lngLat),
      plan,
      frame,
      mask,
    });
    const metersPerPixel = groundAt(zoom);
    const warnings: string[] = [];
    if (metersPerPixel > targetMeters) {
      warnings.push(
        `Image ${source.name} captured at ${metersPerPixel.toFixed(2)} m/px ` +
          `(requested ${targetMeters.toFixed(2)})`,
      );
    }
    return { image, metersPerPixel, warnings };
  } finally {
    restoreState(app, map, snapshot);
    try {
      await renderAfter(map, () => undefined, undefined, 0);
    } catch {
      // The map was restored; a slow final render must not hide the real outcome.
    }
  }
}
