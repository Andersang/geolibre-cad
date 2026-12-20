/**
 * State shared by the panel's sections: the settings, the collected layers and values derived
 * from them for live feedback.
 * @packageDocumentation
 */

import { crsKeyOf } from "../core/crs/epsg-catalog";
import type { Drawing } from "../core/draw/types";
import type { ImagePlan } from "../core/raster/capture-plan";
import { defaultCombinedImageOptions } from "../core/settings";
import type { ExportSettings } from "../core/types";
import type { HostApp } from "../host/app-types";
import type { CollectedLayers } from "../host/collect-layers";
import type { SupportedImageFormats } from "../host/encode-image";
import { resolveExportContext, type ExportContext } from "../host/export-context";
import { imagesBlockedReason, planFor } from "../host/run-export";

/** How the base point is set; only `none` and a point are stored in the settings. */
export type BasePointMode = "none" | "pick" | "typed" | "centre" | "bottom-left";

/** Values computed from the settings on every change. */
export interface Derived {
  /** The resolved export context, or `null` when it cannot be resolved. */
  context: ExportContext | null;
  /** Why the context cannot be resolved, or `null`. */
  error: string | null;
  /** The image plan of each raster, or the reason there is none. */
  plans: ReadonlyMap<string, ImagePlan | string>;
  /** Plan for the combined composite image when `combineImages` is on and 2+ images are ticked. */
  combinedPlan: ImagePlan | string | null;
  /** Why images cannot be exported on this map, or `null`. */
  imagesBlocked: string | null;
  /** Why the base point no longer fits the resolved CRS, or `null`; blocks Export. */
  basePointStale: string | null;
}

/** The panel's state and actions, handed to each section. */
export interface PanelContext {
  readonly app: HostApp;
  /** The current settings. */
  settings(): ExportSettings;
  /** Replaces the settings, saves them and refreshes the panel. */
  update(next: (current: ExportSettings) => ExportSettings): void;
  /** The layers collected from the host. */
  collected(): CollectedLayers;
  /** The CAD drawing, or `null` when the panel has none. */
  drawing(): Drawing | null;
  /** Values derived from the current settings. */
  derived(): Derived;
  /** The image formats the browser can encode, or `null` while probing. */
  formats(): SupportedImageFormats | null;
  /** Shows a message under the Export button. */
  message(text: string, isError: boolean): void;
  /** Registers a function run when the panel is removed. */
  onCleanup(fn: () => void): void;
  /** State that lives only in the panel, not in the settings. */
  readonly ui: {
    /** Rasters whose oversize warning the user confirmed. */
    confirmedOversize: Set<string>;
    /** The chosen way of setting the base point. */
    basePointMode: BasePointMode;
  };
}

/**
 * Describes a CRS key for messages.
 * @param key - A key from {@link crsKeyOf}.
 * @returns The key itself for an EPSG code, otherwise "the custom CRS".
 */
function crsLabel(key: string): string {
  return key.startsWith("EPSG:") ? key : "the custom CRS";
}

/**
 * Explains why a stored base point no longer fits the resolved CRS.
 * @param settings - The settings holding the base point and the CRS it was set in.
 * @param context - The resolved export context, or `null`.
 * @returns The message, or `null` when there is no point, its CRS is unknown or it still fits.
 */
function basePointStaleReason(
  settings: ExportSettings,
  context: ExportContext | null,
): string | null {
  const base = settings.basePoint;
  if (base.kind !== "point" || base.crsKey === null || !context) return null;
  const current = crsKeyOf(context.crs);
  if (current === base.crsKey) return null;
  return (
    `Base point is in ${crsLabel(base.crsKey)}, but the CRS is now ${crsLabel(current)}. ` +
    "Pick it again or set it to None."
  );
}

/** A panel section: its element and a function that updates it from the state. */
export interface Section {
  element: HTMLElement;
  refresh(): void;
}

/**
 * Computes the derived values for some settings.
 * @param app - The host API.
 * @param settings - The settings.
 * @param collected - The collected layers.
 * @param drawing - The CAD drawing, whose ticked objects count towards the extent, or `null`.
 * @returns The derived values; never throws.
 */
export function derive(
  app: HostApp,
  settings: ExportSettings,
  collected: CollectedLayers,
  drawing: Drawing | null = null,
): Derived {
  let context: ExportContext | null = null;
  let error: string | null = null;
  try {
    context = resolveExportContext(app, settings, collected, drawing);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const plans = new Map<string, ImagePlan | string>();
  for (const raster of collected.rasters) {
    const options = settings.images[raster.id];
    if (!options) continue;
    if (!context) {
      plans.set(raster.id, "Fix the problem above to see the image size.");
      continue;
    }
    try {
      plans.set(raster.id, planFor(context, options));
    } catch (e) {
      plans.set(raster.id, e instanceof Error ? e.message : String(e));
    }
  }
  const tickedCount = collected.rasters.filter(
    (r) => settings.images[r.id]?.include === true,
  ).length;
  let combinedPlan: ImagePlan | string | null = null;
  if (settings.combineImages === true && tickedCount >= 2) {
    if (!context) combinedPlan = "Fix the problem above to see the image size.";
    else {
      try {
        combinedPlan = planFor(context, settings.combinedImage ?? defaultCombinedImageOptions());
      } catch (e) {
        combinedPlan = e instanceof Error ? e.message : String(e);
      }
    }
  }
  return {
    context,
    error,
    plans,
    combinedPlan,
    imagesBlocked: imagesBlockedReason(app),
    basePointStale: basePointStaleReason(settings, context),
  };
}

/**
 * Tells whether the ticked parts of the drawing hold anything to export.
 * @param settings - The settings, with the Drawing and Survey reference ticks.
 * @param drawing - The drawing, or `null`.
 * @returns `true` when a ticked part has objects.
 */
function drawingHasContent(settings: ExportSettings, drawing: Drawing | null): boolean {
  if (!drawing) return false;
  if (settings.drawing.include && drawing.entities.length > 0) return true;
  return settings.drawing.reference && (drawing.reference?.entities.length ?? 0) > 0;
}

/**
 * Explains why an export would hold nothing: no DXF content and no image.
 * @param settings - The settings.
 * @param collected - The collected layers.
 * @param derived - The derived values; an image counts only when it can be captured and planned.
 * @param drawing - The CAD drawing, whose ticked objects count as DXF content.
 * @returns The reason, or `null` when the zip would hold a DXF layer, drawing objects or an image.
 */
export function emptyExportReason(
  settings: ExportSettings,
  collected: CollectedLayers,
  derived: Derived,
  drawing: Drawing | null = null,
): string | null {
  const tickedIds = collected.rasters
    .filter((raster) => settings.images[raster.id]?.include === true)
    .map((raster) => raster.id);
  const hasImage =
    derived.imagesBlocked === null &&
    (settings.combineImages === true && tickedIds.length >= 2
      ? typeof derived.combinedPlan === "object" && derived.combinedPlan !== null
      : tickedIds.some((id) => typeof derived.plans.get(id) === "object"));
  if (hasImage) return null;
  if (!settings.files.dxf) return "Tick the DXF file or an image to export.";
  const hasLayer =
    collected.vectors.some((layer) => settings.layers[layer.id]?.include === true) ||
    drawingHasContent(settings, drawing);
  return hasLayer ? null : "Tick a layer or an image to export.";
}
