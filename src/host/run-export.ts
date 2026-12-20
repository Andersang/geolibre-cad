/**
 * Runs one export: collect the layers, resolve CRS, frame and boundary, capture and encode the
 * images, build the scene, write the DXF, package the zip and save it.
 * @packageDocumentation
 */

import type { Drawing } from "../core/draw/types";
import { appendAll } from "../core/geom/append";
import { writeDxf } from "../core/dxf/write-dxf";
import { buildPackage, imageZipPaths, type PackageImage } from "../core/package/build-package";
import { EmptyImageExtentError, planImage, type ImagePlan } from "../core/raster/capture-plan";
import { buildScene, type CadImageRef } from "../core/scene/build-scene";
import { defaultCombinedImageOptions } from "../core/settings";
import type { ExportSettings, ImageExportOptions, RasterSource } from "../core/types";
import type { HostApp } from "./app-types";
import {
  captureRaster,
  EmptyCaptureError,
  type CaptureRasterInput,
  type CaptureResult,
} from "./capture-raster";
import { collectLayers } from "./collect-layers";
import { encodeImage } from "./encode-image";
import { resolveExportContext, type ExportContext } from "./export-context";
import { saveFile } from "./save";

/** Optional collaborators of {@link runExport}; each defaults to the real one. */
export interface RunExportDeps {
  /** The current date, used in the zip name and entry times. */
  now?: () => Date;
  /** Receives a short line for each step. */
  onProgress?: (msg: string) => void;
  /** Cancels the export. */
  signal?: AbortSignal;
  /** Captures one raster layer (a test seam). */
  capture?: (input: CaptureRasterInput) => Promise<CaptureResult>;
  /** Encodes one image (a test seam). */
  encode?: typeof encodeImage;
  /** The CAD drawing, exported when `settings.drawing.include` is set. */
  drawing?: Drawing | null;
}

/** The outcome of an export. */
export interface RunExportResult {
  /** `false` when the user cancelled the save dialog. */
  saved: boolean;
  /** The zip file name. */
  fileName: string;
  /** Capture warnings and skipped-feature lines, also written to README.txt. */
  warnings: string[];
}

/** An image ticked for export with its options. */
interface ImageJob {
  source: RasterSource;
  options: ImageExportOptions;
  keepIds?: ReadonlySet<string>;
}

/** README and warning line written when ticked images are skipped on an unsuitable map. */
const IMAGES_SKIPPED_LINE =
  "Images skipped: image export needs the flat 2D Web Mercator map. " +
  "Switch the map to 2D Web Mercator and export again.";

/**
 * Why images cannot be captured on the host's current map.
 * @param app - The host API.
 * @returns The reason, or `null` when the flat Web Mercator map is available.
 */
export function imagesBlockedReason(app: HostApp): string | null {
  try {
    if (!app.getMap?.()) {
      return "Images need the flat Web Mercator map. Switch to the 2D map to export images.";
    }
    const projection = app.getMapProjection?.() ?? "mercator";
    if (projection !== "mercator" && typeof app.setMapProjection !== "function") {
      return "Images can't be captured on the globe. Switch to the flat map to export images.";
    }
    if ((app.getMapCrs?.() ?? null) !== null) {
      return "Images need the Web Mercator map. Switch the map CRS back to export images.";
    }
  } catch {
    return "The map isn't available. Reopen the panel to try again.";
  }
  return null;
}

/** Throws an `AbortError` when the signal fired. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("Export was cancelled", "AbortError");
}

/**
 * Plans the output image of a raster.
 * @param context - The export context.
 * @param options - The image options.
 * @returns The plan.
 * @throws Error when there is no area to cover; EmptyImageExtentError when the area is empty.
 */
export function planFor(context: ExportContext, options: ImageExportOptions): ImagePlan {
  const extent = context.dataExtentLocal;
  if (context.boundary.area === null && extent === null) {
    throw new Error("Images need an area. Tick a layer or choose a boundary.");
  }
  return planImage({
    frame: context.frame,
    boundary: context.boundary,
    dataExtentLocal: extent ?? [0, 0, 0, 0],
    options,
  });
}

/** Captures and encodes the ticked images, in layer order. */
async function exportImages(
  app: HostApp,
  context: ExportContext,
  jobs: readonly ImageJob[],
  allRasters: readonly RasterSource[],
  deps: RunExportDeps,
  warnings: string[],
): Promise<Omit<PackageImage, "path">[]> {
  if (jobs.length === 0) return [];
  const map = imagesBlockedReason(app) === null ? (app.getMap?.() ?? null) : null;
  if (!map) {
    warnings.push(IMAGES_SKIPPED_LINE);
    return [];
  }
  const capture = deps.capture ?? captureRaster;
  const encode = deps.encode ?? encodeImage;
  const out: Omit<PackageImage, "path">[] = [];
  for (const [index, { source, options, keepIds }] of jobs.entries()) {
    throwIfAborted(deps.signal);
    const step = `${String(index + 1)} of ${String(jobs.length)}`;
    deps.onProgress?.(`Capturing ${source.name} (${step})…`);
    let plan: ImagePlan;
    try {
      plan = planFor(context, options);
    } catch (error) {
      if (!(error instanceof EmptyImageExtentError)) throw error;
      warnings.push(`${source.name} skipped: the image extent is empty`);
      continue;
    }
    let result: CaptureResult;
    try {
      result = await capture({
        app,
        map,
        source,
        plan,
        frame: context.frame,
        mask: context.boundary.area,
        allRasters,
        ...(keepIds ? { keepIds } : {}),
        ...(deps.signal ? { signal: deps.signal } : {}),
      });
    } catch (error) {
      if (!(error instanceof EmptyCaptureError)) throw error;
      warnings.push(
        `The ${source.name} image came out empty and was left out. ` +
          "Check that the layer is visible, wait for the map to finish loading, and export again.",
      );
      continue;
    }
    appendAll(warnings, result.warnings);
    throwIfAborted(deps.signal);
    deps.onProgress?.(`Encoding ${source.name} (${step})…`);
    const bytes = await encode(result.image, options.format, options.quality, options.lossless);
    out.push({ layerName: source.name, format: options.format, bytes, plan });
  }
  return out;
}

/**
 * Exports the project as a zip and saves it.
 *
 * Steps: collect the layers, resolve the CRS (auto-UTM from the boundary or the ticked layers'
 * centre), frame and boundary, capture and encode each ticked image in turn, build the scene,
 * write the DXF, build the package and save it. Each image's zip path is computed once and used
 * both for the DXF's IMAGE reference and the zip entry. Unexportable layers that are visible or
 * ticked (`Not exported: <name> (<reason>)`), skipped images on an unsuitable map or with an empty
 * extent, capture
 * warnings and the scene's skipped lines go to README.txt and are returned.
 *
 * @param app - The host API.
 * @param settings - The export settings.
 * @param deps - Optional clock, progress callback, abort signal and test seams.
 * @returns Whether the file was saved, its name and the warnings.
 * @throws Error with a message for the user when the export cannot be made; `AbortError` when
 *   cancelled.
 */
export async function runExport(
  app: HostApp,
  settings: ExportSettings,
  deps: RunExportDeps = {},
): Promise<RunExportResult> {
  const { signal, onProgress } = deps;
  throwIfAborted(signal);
  onProgress?.("Reading layers…");
  const collected = collectLayers(app);
  const context = resolveExportContext(app, settings, collected, deps.drawing ?? null);

  const tickedJobs = collected.rasters.flatMap((source): ImageJob[] => {
    const options = settings.images[source.id];
    return options?.include ? [{ source, options }] : [];
  });
  const jobs: ImageJob[] =
    settings.combineImages && tickedJobs.length >= 2
      ? [
          {
            source: {
              id: "__combined__",
              name: tickedJobs.some((j) => j.source.isBasemap) ? "Basemap" : "Combined images",
              isBasemap: tickedJobs.some((j) => j.source.isBasemap),
            },
            options: settings.combinedImage ?? defaultCombinedImageOptions(),
            keepIds: new Set(tickedJobs.map((j) => j.source.id)),
          },
        ]
      : tickedJobs;
  const warnings: string[] = collected.unexportable
    .filter((layer) => collected.visibleIds.has(layer.id) || settings.layers[layer.id]?.include)
    .map((layer) => `Not exported: ${layer.name} (${layer.reason})`);
  const encoded = await exportImages(app, context, jobs, collected.rasters, deps, warnings);
  const paths = imageZipPaths(encoded);
  const images: PackageImage[] = encoded.map((image, i) => ({ ...image, path: paths[i] ?? "" }));

  throwIfAborted(signal);
  let dxf: string | null = null;
  if (settings.files.dxf) {
    onProgress?.("Writing DXF…");
    const refs: CadImageRef[] = images
      .filter((image) => image.format !== "webp")
      .map((image) => ({
        path: image.path,
        origin: image.plan.localOrigin,
        widthPx: image.plan.widthPx,
        heightPx: image.plan.heightPx,
        pixelSize: image.plan.pixelSize,
        transparent: image.format === "png",
      }));
    const scene = buildScene({
      layers: collected.vectors,
      settings,
      frame: context.frame,
      boundary: context.boundary,
      images: refs,
      drawing: settings.drawing.include ? (deps.drawing ?? null) : null,
      includeReference: settings.drawing.reference,
    });
    appendAll(warnings, scene.skipped);
    dxf = writeDxf(scene);
  }

  throwIfAborted(signal);
  onProgress?.("Packaging…");
  const pkg = buildPackage({
    settings,
    frame: context.frame,
    dxf,
    images,
    skipped: warnings,
    date: (deps.now ?? (() => new Date()))(),
  });
  throwIfAborted(signal);
  onProgress?.("Saving…");
  const saved = await saveFile(app, pkg.fileName, pkg.bytes);
  return { saved, fileName: pkg.fileName, warnings };
}
