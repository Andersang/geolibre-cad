/**
 * Images section: one row per raster layer (and the basemap) with format, quality, lossless WebP,
 * ground resolution, the live output size and the oversize confirmation.
 * @packageDocumentation
 */

import { defaultCombinedImageOptions } from "../../core/settings";
import type { ImageExportOptions, ImageFormat, RasterSource } from "../../core/types";
import type { PanelContext, Section } from "../context";
import { checkField, el, field, numberEl, readNumber, sectionEl, selectEl, setValue } from "../dom";

/** Key used in `confirmedOversize` for the combined composite image. */
export const COMBINED_IMAGE_ID = "__combined__";

const FORMAT_LABELS: Readonly<Record<ImageFormat, string>> = {
  png: "PNG",
  jpeg: "JPEG",
  webp: "WebP",
};

/** Bytes in a megabyte, for the size estimate. */
const MEGABYTE = 1024 * 1024;

/** Formats a byte count as megabytes with one decimal, at least 0.1. */
function megabytes(bytes: number): string {
  return `${Math.max(0.1, bytes / MEGABYTE).toFixed(1)} MB`;
}

/** Whether an image (or the combined image) would block Export: capturable, included, oversize and not confirmed. */
export function blocksExport(ctx: PanelContext, rasterId: string): boolean {
  const s = ctx.settings();
  if (rasterId === COMBINED_IMAGE_ID) {
    const ticked = ctx.collected().rasters.filter((r) => s.images[r.id]?.include === true).length;
    const plan = ctx.derived().combinedPlan;
    return (
      ctx.derived().imagesBlocked === null &&
      s.combineImages === true &&
      ticked >= 2 &&
      typeof plan === "object" &&
      plan !== null &&
      plan.oversize &&
      !ctx.ui.confirmedOversize.has(COMBINED_IMAGE_ID)
    );
  }
  if (s.combineImages === true) return false;
  const plan = ctx.derived().plans.get(rasterId);
  return (
    ctx.derived().imagesBlocked === null &&
    s.images[rasterId]?.include === true &&
    typeof plan === "object" &&
    plan.oversize &&
    !ctx.ui.confirmedOversize.has(rasterId)
  );
}

/** Builds the row of one raster and returns its refresh function. */
function imageRow(
  ctx: PanelContext,
  raster: RasterSource,
): { row: HTMLElement; refresh: () => void } {
  const row = el("div", "gce-row");
  row.dataset.gceImage = raster.id;
  const set = (patch: Partial<ImageExportOptions>): void => {
    ctx.update((s) => {
      const current = s.images[raster.id];
      return current ? { ...s, images: { ...s.images, [raster.id]: { ...current, ...patch } } } : s;
    });
  };

  const include = checkField("include", raster.name);
  include.wrapper.classList.add("gce-row-title");
  include.input.addEventListener("change", () => {
    set({ include: include.input.checked });
  });

  const format = selectEl(
    "format",
    (["png", "jpeg", "webp"] as const).map((value) => ({ value, label: FORMAT_LABELS[value] })),
  );
  format.addEventListener("change", () => {
    const value = (["png", "jpeg", "webp"] as const).find((f) => f === format.value);
    if (value) set({ format: value });
  });

  const quality = numberEl("quality", { min: 1, max: 100, step: 1 });
  const qualityField = field("Quality", quality);
  quality.addEventListener("change", () => {
    const value = readNumber(quality, 1, 100);
    if (value !== null) set({ quality: Math.round(value) });
    else ctx.message("Quality must be a whole number from 1 to 100.", true);
  });

  const lossless = checkField("lossless", "Lossless");
  lossless.input.addEventListener("change", () => {
    set({ lossless: lossless.input.checked });
  });

  const resolution = numberEl("metersPerPixel", { min: 0, step: "any" });
  resolution.addEventListener("change", () => {
    const value = readNumber(resolution, Number.MIN_VALUE);
    if (value !== null) set({ metersPerPixel: value });
    else ctx.message("Resolution must be a positive number of metres per pixel.", true);
  });

  const size = el("span", "gce-size");
  const webpNote = el("p", "gce-note", "AutoCAD can't attach WebP. Use PNG or JPEG for AutoCAD.");
  const oversize = el("div", "gce-oversize gce-warning");
  const confirm = checkField("confirmOversize", "Export anyway");
  const oversizeText = el("span", "gce-oversize-text");
  oversize.append(oversizeText, confirm.wrapper);
  confirm.input.addEventListener("change", () => {
    if (confirm.input.checked) ctx.ui.confirmedOversize.add(raster.id);
    else ctx.ui.confirmedOversize.delete(raster.id);
    ctx.update((s) => s);
  });

  const controls = el("div", "gce-row-controls");
  controls.append(
    field("Format", format),
    qualityField,
    lossless.wrapper,
    field("m/px", resolution),
    size,
  );
  row.append(include.wrapper, controls, oversize, webpNote);

  const refresh = (): void => {
    const o = ctx.settings().images[raster.id];
    if (!o) return;
    const formats = ctx.formats();
    for (const option of format.options) {
      const value = option.value as ImageFormat;
      option.disabled = formats !== null && !formats[value];
    }
    include.input.checked = o.include;
    setValue(format, o.format);
    setValue(quality, String(o.quality));
    setValue(resolution, String(o.metersPerPixel));
    const losslessWebp = o.format === "webp" && o.lossless;
    qualityField.hidden = o.format === "png" || losslessWebp;
    lossless.wrapper.hidden = o.format !== "webp" || formats?.webpLossless !== true;
    lossless.input.checked = o.lossless;
    webpNote.hidden = o.format !== "webp";

    const plan = ctx.derived().plans.get(raster.id);
    if (typeof plan === "object") {
      size.textContent = `${String(plan.widthPx)} × ${String(plan.heightPx)} px, ~${megabytes(plan.estimatedBytes)}`;
      if (!plan.oversize) ctx.ui.confirmedOversize.delete(raster.id);
      oversize.hidden = !(plan.oversize && o.include);
      oversizeText.textContent =
        "Over 10,000 px on a side. Use a coarser resolution, or confirm to export anyway.";
    } else {
      size.textContent = plan ?? "";
      oversize.hidden = true;
    }
    confirm.input.checked = ctx.ui.confirmedOversize.has(raster.id);
    const hideDetails =
      ctx.settings().combineImages === true && ctx.collected().rasters.length >= 2;
    controls.hidden = hideDetails;
    controls.classList.toggle("gce-off", !o.include);
    if (hideDetails) {
      oversize.hidden = true;
      webpNote.hidden = true;
    }
  };
  return { row, refresh };
}

/** Builds the dedicated settings bar for the combined composite image. */
function combinedImageBar(ctx: PanelContext): { element: HTMLElement; refresh: () => void } {
  const bar = el("div", "gce-combined-controls");
  bar.dataset.gceImage = COMBINED_IMAGE_ID;
  const title = el("p", "gce-row-title", "Combined image");
  const set = (patch: Partial<ImageExportOptions>): void => {
    ctx.update((s) => ({
      ...s,
      combinedImage: { ...(s.combinedImage ?? defaultCombinedImageOptions()), ...patch },
    }));
  };

  const format = selectEl(
    "combinedFormat",
    (["png", "jpeg", "webp"] as const).map((value) => ({ value, label: FORMAT_LABELS[value] })),
  );
  format.addEventListener("change", () => {
    const value = (["png", "jpeg", "webp"] as const).find((f) => f === format.value);
    if (value) set({ format: value });
  });

  const quality = numberEl("combinedQuality", { min: 1, max: 100, step: 1 });
  const qualityField = field("Quality", quality);
  quality.addEventListener("change", () => {
    const value = readNumber(quality, 1, 100);
    if (value !== null) set({ quality: Math.round(value) });
    else ctx.message("Quality must be a whole number from 1 to 100.", true);
  });

  const lossless = checkField("combinedLossless", "Lossless");
  lossless.input.addEventListener("change", () => {
    set({ lossless: lossless.input.checked });
  });

  const resolution = numberEl("combinedMetersPerPixel", { min: 0, step: "any" });
  resolution.addEventListener("change", () => {
    const value = readNumber(resolution, Number.MIN_VALUE);
    if (value !== null) set({ metersPerPixel: value });
    else ctx.message("Resolution must be a positive number of metres per pixel.", true);
  });

  const size = el("span", "gce-size");
  const webpNote = el("p", "gce-note", "AutoCAD can't attach WebP. Use PNG or JPEG for AutoCAD.");
  const oversize = el("div", "gce-oversize gce-warning");
  const confirm = checkField("confirmCombinedOversize", "Export anyway");
  const oversizeText = el("span", "gce-oversize-text");
  oversize.append(oversizeText, confirm.wrapper);
  confirm.input.addEventListener("change", () => {
    if (confirm.input.checked) ctx.ui.confirmedOversize.add(COMBINED_IMAGE_ID);
    else ctx.ui.confirmedOversize.delete(COMBINED_IMAGE_ID);
    ctx.update((s) => s);
  });

  const controls = el("div", "gce-row-controls");
  controls.append(
    field("Format", format),
    qualityField,
    lossless.wrapper,
    field("m/px", resolution),
    size,
  );
  bar.append(title, controls, oversize, webpNote);

  const refresh = (): void => {
    const s = ctx.settings();
    const rasters = ctx.collected().rasters;
    const tickedCount = rasters.filter((r) => s.images[r.id]?.include === true).length;
    const visible = s.combineImages === true && rasters.length >= 2;
    bar.hidden = !visible;
    if (!visible) return;
    const o = s.combinedImage ?? defaultCombinedImageOptions();
    const formats = ctx.formats();
    for (const option of format.options) {
      const value = option.value as ImageFormat;
      option.disabled = formats !== null && !formats[value];
    }
    setValue(format, o.format);
    setValue(quality, String(o.quality));
    setValue(resolution, String(o.metersPerPixel));
    const losslessWebp = o.format === "webp" && o.lossless;
    qualityField.hidden = o.format === "png" || losslessWebp;
    lossless.wrapper.hidden = o.format !== "webp" || formats?.webpLossless !== true;
    lossless.input.checked = o.lossless;
    webpNote.hidden = o.format !== "webp";
    const blocked = ctx.derived().imagesBlocked !== null;
    for (const control of controls.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      "input, select",
    )) {
      control.disabled = blocked;
    }
    confirm.input.disabled = blocked;

    const plan = ctx.derived().combinedPlan;
    if (tickedCount < 2) {
      size.textContent = "Tick 2 or more images to combine.";
      oversize.hidden = true;
    } else if (typeof plan === "object" && plan !== null) {
      size.textContent = `${String(plan.widthPx)} × ${String(plan.heightPx)} px, ~${megabytes(plan.estimatedBytes)}`;
      if (!plan.oversize) ctx.ui.confirmedOversize.delete(COMBINED_IMAGE_ID);
      oversize.hidden = !plan.oversize;
      oversizeText.textContent =
        "Over 10,000 px on a side. Use a coarser resolution, or confirm to export anyway.";
    } else {
      size.textContent = plan ?? "";
      oversize.hidden = true;
    }
    confirm.input.checked = ctx.ui.confirmedOversize.has(COMBINED_IMAGE_ID);
    controls.classList.toggle("gce-off", tickedCount < 2);
  };
  return { element: bar, refresh };
}

/**
 * Builds the Images section.
 * @param ctx - The panel context.
 * @returns The section.
 */
export function imagesSection(ctx: PanelContext): Section {
  const { section, body } = sectionEl("Images");
  const blocked = el("p", "gce-reason");
  const combine = checkField("combineImages", "Combine ticked images into one");
  combine.wrapper.title =
    "Captures the ticked basemaps and raster layers together, keeping their stacking order and opacity.";
  combine.input.addEventListener("change", () => {
    ctx.update((s) => ({ ...s, combineImages: combine.input.checked }));
  });
  const combinedBar = combinedImageBar(ctx);
  const rowsBox = el("div", "gce-rows");
  body.append(blocked, combine.wrapper, combinedBar.element, rowsBox);
  let key = "";
  let refreshers: (() => void)[] = [];

  return {
    element: section,
    refresh() {
      const rasters = ctx.collected().rasters;
      const next = JSON.stringify(rasters);
      if (next !== key) {
        key = next;
        refreshers = [];
        const rows = rasters.map((raster) => {
          const { row, refresh } = imageRow(ctx, raster);
          refreshers.push(refresh);
          return row;
        });
        if (rows.length === 0) rows.push(el("p", "gce-empty", "No raster layers to export."));
        rowsBox.replaceChildren(...rows);
      }
      const reason = ctx.derived().imagesBlocked;
      blocked.hidden = reason === null;
      blocked.textContent = reason ? `${reason} Ticked images are skipped until then.` : "";
      const s = ctx.settings();
      combine.wrapper.hidden = rasters.length < 2;
      combine.input.checked = s.combineImages === true;
      combine.input.disabled = reason !== null;
      // Include stays usable so the user can untick images; the rest waits for a suitable map.
      for (const control of rowsBox.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        "input, select",
      )) {
        control.disabled = reason !== null && control.name !== "include";
      }
      combinedBar.refresh();
      for (const refresh of refreshers) refresh();
    },
  };
}
