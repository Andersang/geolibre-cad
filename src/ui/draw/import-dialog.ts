/**
 * The survey import dialog: the survey's name, the file's CRS and units, and its placement
 * (as-is, or a local grid placed at an easting, northing and rotation).
 * @packageDocumentation
 */

import { EPSG_CATALOG } from "../../core/crs/epsg-catalog";
import type { ResolvedCrs } from "../../core/draw/types";
import type { ImportUnits, ReadDxfResult } from "../../core/import/read-dxf";
import type { Vec2 } from "../../core/types";
import type { SurveyPlacement } from "../../host/draw/import";
import { buttonEl, el, field, numberEl, readNumber, selectEl, type OptionSpec } from "../dom";

/** Name the dialog proposes. */
const DEFAULT_NAME = "Survey";
/** The units a survey file can be in. */
const UNITS: readonly ImportUnits[] = ["mm", "cm", "m", "ft", "in"];
/** Select value of a custom CRS. */
const CUSTOM = "custom";

/**
 * The select value of a resolved CRS.
 * @param crs - The CRS.
 * @returns `epsg:<code>` or `custom`.
 */
export function crsOptionValue(crs: ResolvedCrs): string {
  return crs.kind === "epsg" ? `epsg:${String(crs.code)}` : CUSTOM;
}

/**
 * The catalogue's projected CRSs as select options, plus a custom CRS when one is given.
 * @param custom - A custom CRS to offer, or `null`.
 * @returns The options.
 */
export function crsOptions(custom: ResolvedCrs | null): OptionSpec[] {
  const options: OptionSpec[] = EPSG_CATALOG.flatMap((def) =>
    def.code === null
      ? []
      : [{ value: `epsg:${String(def.code)}`, label: `EPSG:${String(def.code)} ${def.name}` }],
  );
  if (custom?.kind === "custom") options.push({ value: CUSTOM, label: "Custom CRS (drawing)" });
  return options;
}

/**
 * Reads a CRS select value back.
 * @param value - The select value.
 * @param custom - The custom CRS behind the `custom` value, if any.
 * @returns The CRS, or `null` for an unknown value.
 */
export function crsFromOption(value: string, custom: ResolvedCrs | null): ResolvedCrs | null {
  if (value === CUSTOM) return custom?.kind === "custom" ? custom : null;
  const code = Number(value.slice("epsg:".length));
  return value.startsWith("epsg:") && Number.isInteger(code) ? { kind: "epsg", code } : null;
}

/** Defaults of the dialog. */
export interface ImportDefaults {
  /** The file CRS proposed: the drawing's, else the panel's proposal. */
  crs: ResolvedCrs;
  /** Site centre `[lon, lat]`, passed on for placement. */
  siteLngLat: Vec2;
  /** Aborting it (the panel going away) answers the dialog with `null`. */
  signal?: AbortSignal;
}

/**
 * Shows the import dialog inside a host element and waits for the user.
 * @param host - The element the dialog is added to; it is removed when answered.
 * @param read - The read file, for its units and counts.
 * @param defaults - The proposed CRS, the site centre and an optional abort signal.
 * @returns The placement and name, or `null` when the user cancels or the signal aborts.
 */
export function askSurveyPlacement(
  host: HTMLElement,
  read: ReadDxfResult,
  defaults: ImportDefaults,
): Promise<SurveyPlacement | null> {
  return new Promise((resolve) => {
    const dialog = el("div", "gce-import-dialog gce-subgroup");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-label", "Import survey");
    const name = el("input", "gce-input");
    name.type = "text";
    name.name = "importName";
    name.value = DEFAULT_NAME;
    const custom = defaults.crs.kind === "custom" ? defaults.crs : null;
    const options = crsOptions(custom);
    const wanted = crsOptionValue(defaults.crs);
    if (!options.some((o) => o.value === wanted) && defaults.crs.kind === "epsg") {
      options.push({ value: wanted, label: `EPSG:${String(defaults.crs.code)}` });
    }
    const crs = selectEl("importCrs", options);
    crs.value = wanted;
    const units = selectEl(
      "importUnits",
      UNITS.map((u) => ({ value: u, label: u })),
    );
    units.value = read.units ?? "m";
    const unitsNote = el("p", "gce-note", "The file does not state its units: check them.");
    unitsNote.hidden = read.units !== null;
    const placement = selectEl("importPlacement", [
      { value: "as-is", label: "As drawn (file coordinates are in the CRS)" },
      { value: "local", label: "Local grid placed at a point" },
    ]);
    const easting = numberEl("importEasting");
    const northing = numberEl("importNorthing");
    const rotation = numberEl("importRotation");
    rotation.value = "0";
    const localBox = el("div", "gce-inline");
    localBox.append(field("E", easting), field("N", northing), field("Rotation °", rotation));
    localBox.hidden = true;
    placement.addEventListener("change", () => {
      localBox.hidden = placement.value !== "local";
      if (placement.value !== "local") error.hidden = true;
    });
    const error = el("p", "gce-error");
    error.hidden = true;
    const count = el(
      "p",
      "gce-note",
      `${String(read.entities.length)} objects on ${String(read.layers.length)} layers.`,
    );

    const onAbort = (): void => {
      finish(null);
    };
    const finish = (value: SurveyPlacement | null): void => {
      defaults.signal?.removeEventListener("abort", onAbort);
      dialog.remove();
      resolve(value);
    };
    if (defaults.signal?.aborted) {
      resolve(null);
      return;
    }
    defaults.signal?.addEventListener("abort", onAbort);
    const ok = buttonEl("importOk", "Import", () => {
      const fileCrs = crsFromOption(crs.value, custom);
      const unit = UNITS.find((u) => u === units.value);
      if (!fileCrs || !unit) return;
      let place: SurveyPlacement["placement"] = { kind: "as-is" };
      if (placement.value === "local") {
        const e = readNumber(easting);
        const n = readNumber(northing);
        const r = readNumber(rotation);
        if (e === null || n === null || r === null) {
          error.textContent = "Enter the easting, northing and rotation as numbers.";
          error.hidden = false;
          return;
        }
        place = { kind: "local", easting: e, northing: n, rotationDeg: r };
      }
      finish({
        name: name.value.trim() === "" ? DEFAULT_NAME : name.value.trim(),
        units: unit,
        placement: place,
        fileCrs,
        drawingCrs: null,
        siteLngLat: defaults.siteLngLat,
      });
    });
    ok.classList.add("gce-primary");
    const cancel = buttonEl("importCancel", "Cancel", () => {
      finish(null);
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(null);
    });
    const actions = el("div", "gce-inline");
    actions.append(ok, cancel);
    dialog.append(
      el("p", "gce-row-title", "Import survey"),
      count,
      field("Name", name),
      field("File CRS", crs),
      field("Units", units),
      unitsNote,
      field("Placement", placement),
      localBox,
      error,
      actions,
    );
    host.append(dialog);
    name.focus();
  });
}
