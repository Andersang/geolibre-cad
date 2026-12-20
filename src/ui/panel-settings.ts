/**
 * Loading, reconciling and storing the panel's settings.
 * @packageDocumentation
 */

import { reconcileSettings, SETTINGS_STORAGE_KEY, serializeSettings } from "../core/settings";
import type { ExportSettings } from "../core/types";
import type { CollectedLayers } from "../host/collect-layers";

/** True for a plain object. */
function isDict(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reconciles raw settings with the project. A raster with no saved entry starts ticked when it is
 * visible, except the basemap, which starts unticked.
 * @param raw - Parsed settings of unknown shape.
 * @param collected - The collected layers.
 * @returns Valid settings for the current layers.
 */
export function reconcileForPanel(raw: unknown, collected: CollectedLayers): ExportSettings {
  const settings = reconcileSettings(
    raw,
    collected.vectors,
    collected.visibleIds,
    collected.rasters,
  );
  const saved = isDict(raw) && raw.version === 1 && isDict(raw.images) ? raw.images : {};
  const images = { ...settings.images };
  for (const raster of collected.rasters) {
    const options = images[raster.id];
    if (options && !Object.hasOwn(saved, raster.id)) {
      images[raster.id] = {
        ...options,
        include: !raster.isBasemap && collected.visibleIds.has(raster.id),
      };
    }
  }
  return { ...settings, images };
}

/**
 * Reads the stored settings.
 * @returns The parsed stored value, or `null` when there is none or it is unreadable.
 */
export function readStoredSettings(): unknown {
  try {
    const text = localStorage.getItem(SETTINGS_STORAGE_KEY);
    return text === null ? null : (JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

/**
 * Stores the settings; storage failures (quota, private mode) are ignored.
 * @param settings - The settings.
 * @returns Nothing.
 */
export function storeSettings(settings: ExportSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, serializeSettings(settings));
  } catch {
    // Settings simply are not remembered.
  }
}
