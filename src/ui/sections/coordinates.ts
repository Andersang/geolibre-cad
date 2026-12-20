/**
 * Coordinates section: CRS (auto-UTM, catalogue or custom; it defaults to the drawing's CRS),
 * units, base point (none, picked on the map, typed, site centre or bottom-left), rotation and
 * loading an origin file.
 * @packageDocumentation
 */

import type { MapMouseEvent } from "maplibre-gl";
import { UNITS } from "../../core/cad/constants";
import { crsKeyOf, EPSG_CATALOG } from "../../core/crs/epsg-catalog";
import { originFileToSettings, parseOriginFile } from "../../core/crs/origin-file";
import { createProjector } from "../../core/crs/projector";
import type { ResolvedCrs } from "../../core/draw/types";
import { SETTINGS_STORAGE_KEY } from "../../core/settings";
import type { BasePoint, CrsChoice, ExportSettings, Vec2 } from "../../core/types";
import type { BasePointMode, PanelContext, Section } from "../context";
import {
  buttonEl,
  el,
  field,
  fileButton,
  numberEl,
  readNumber,
  sectionEl,
  selectEl,
  setValue,
} from "../dom";

const MODES: readonly BasePointMode[] = ["none", "pick", "typed", "centre", "bottom-left"];

/**
 * Storage key of the drawing CRS the export CRS last defaulted to, so a later choice of another
 * export CRS stands until the drawing's CRS changes.
 */
const ADOPTED_DRAWING_CRS_KEY = `${SETTINGS_STORAGE_KEY}.drawingCrs`;

/** Shown when exporting into a CRS other than the drawing's. */
const ARC_NOTE =
  "Arcs will be converted to segments because the export CRS differs from the drawing CRS.";

/** The key of a drawing CRS, comparable with `crsKeyOf` of the resolved export CRS. */
function drawingCrsKey(crs: ResolvedCrs): string {
  return crs.kind === "epsg" ? `EPSG:${String(crs.code)}` : crs.proj4;
}

/** The adopted drawing CRS kept in memory while storage refuses to save it, else `null`. */
let adoptedInMemory: string | null = null;

/** Reads the drawing CRS the export CRS last defaulted to; `null` when unknown. */
function adoptedDrawingCrs(): string | null {
  if (adoptedInMemory !== null) return adoptedInMemory;
  try {
    return localStorage.getItem(ADOPTED_DRAWING_CRS_KEY);
  } catch {
    return null;
  }
}

/**
 * Remembers the drawing CRS the export CRS defaulted to: in storage, or in memory (for this
 * session) when storage refuses.
 */
function rememberAdopted(key: string): void {
  try {
    localStorage.setItem(ADOPTED_DRAWING_CRS_KEY, key);
    adoptedInMemory = null;
  } catch {
    adoptedInMemory = key;
  }
}

/** The select value of a CRS choice. */
function crsValue(crs: CrsChoice): string {
  if (crs.kind === "epsg") return `epsg:${String(crs.code)}`;
  return crs.kind;
}

/** Formats a coordinate for display. */
function coord(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/**
 * Adopts a newly selected drawing CRS as the export CRS when it differs from the last adopted
 * drawing CRS (kept outside `refresh()` so rendering has no side effects).
 * @param settings - The current export settings.
 * @param drawingCrs - The drawing's CRS, or `null`.
 * @returns Updated settings when adopted, else `null`.
 */
export function adoptDrawingCrs(
  settings: ExportSettings,
  drawingCrs: ResolvedCrs | null,
): ExportSettings | null {
  if (!drawingCrs) return null;
  const key = drawingCrsKey(drawingCrs);
  if (key === adoptedDrawingCrs()) return null;
  rememberAdopted(key);
  return { ...settings, crs: drawingCrs };
}

/**
 * Builds the Coordinates section.
 * @param ctx - The panel context.
 * @returns The section.
 */
export function coordinatesSection(ctx: PanelContext): Section {
  const { section, body } = sectionEl("Coordinates");
  let stopPick: (() => void) | null = null;

  const crs = selectEl("crs", [
    { value: "auto-utm", label: "Auto-UTM" },
    ...EPSG_CATALOG.flatMap((def) =>
      def.code === null
        ? []
        : [{ value: `epsg:${String(def.code)}`, label: `EPSG:${String(def.code)} ${def.name}` }],
    ),
    { value: "custom", label: "Custom…" },
  ]);
  const crsNote = el("p", "gce-note gce-crs-note");
  const crsWarning = el("p", "gce-warning gce-crs-warning");
  const arcNote = el("p", "gce-note gce-arc-note", ARC_NOTE);
  arcNote.hidden = true;
  const proj4Text = el("textarea", "gce-textarea");
  proj4Text.name = "customProj4";
  proj4Text.rows = 2;
  proj4Text.placeholder = "+proj=tmerc +lat_0=… +units=m";
  const wktText = el("textarea", "gce-textarea");
  wktText.name = "customWkt";
  wktText.rows = 2;
  wktText.placeholder = "PROJCS[…] (optional, for the .prj file)";
  const customBox = el("div", "gce-subgroup");
  customBox.append(field("PROJ string", proj4Text), field("WKT", wktText));

  crs.addEventListener("change", () => {
    const value = crs.value;
    ctx.update((s) => {
      if (value === "auto-utm") return { ...s, crs: { kind: "auto-utm" } };
      if (value === "custom") {
        const current = ctx.derived().context?.crs;
        return {
          ...s,
          crs: { kind: "custom", proj4: current?.proj4 ?? "", wkt: current?.wkt ?? null },
        };
      }
      const code = Number(value.slice("epsg:".length));
      return Number.isInteger(code) ? { ...s, crs: { kind: "epsg", code } } : s;
    });
  });
  const onCustom = (): void => {
    const proj4 = proj4Text.value.trim();
    const wkt = wktText.value.trim();
    if (proj4 === "") {
      ctx.message("Enter a PROJ string for the custom CRS.", true);
      return;
    }
    ctx.update((s) => ({ ...s, crs: { kind: "custom", proj4, wkt: wkt === "" ? null : wkt } }));
  };
  proj4Text.addEventListener("change", onCustom);
  wktText.addEventListener("change", onCustom);

  const units = selectEl(
    "units",
    UNITS.map((u) => ({ value: u, label: u })),
  );
  units.addEventListener("change", () => {
    const value = UNITS.find((u) => u === units.value);
    if (value) ctx.update((s) => ({ ...s, units: value }));
  });

  const setPoint = (easting: number, northing: number): void => {
    // The new point is in the resolved CRS; when there is none yet the panel adopts it later.
    const crs = ctx.derived().context?.crs;
    ctx.update((s) => ({
      ...s,
      basePoint: {
        kind: "point",
        easting,
        northing,
        rotationDeg: s.basePoint.kind === "point" ? s.basePoint.rotationDeg : 0,
        crsKey: crs ? crsKeyOf(crs) : null,
      },
    }));
  };

  /** The base point of a site shortcut, in projected metres, or `null`. */
  const sitePoint = (which: "centre" | "bottom-left"): Vec2 | null => {
    const context = ctx.derived().context;
    if (!context) return null;
    let box: [number, number, number, number] | null = null;
    for (const polygon of context.boundary.area ?? []) {
      for (const ring of polygon) {
        for (const [x, y] of ring) {
          box = box
            ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
            : [x, y, x, y];
        }
      }
    }
    box ??= context.dataExtentLocal;
    if (!box) return null;
    const local: Vec2 =
      which === "centre" ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : [box[0], box[1]];
    return context.frame.localToProjected(local);
  };

  const endPick = (): void => {
    stopPick?.();
  };
  const startPick = (): void => {
    endPick();
    const map = ctx.app.getMap?.() ?? null;
    if (!map) {
      ctx.message("The map isn't available for picking. Type the base point instead.", true);
      return;
    }
    const canvas = map.getCanvas();
    const previousCursor = canvas.style.cursor;
    canvas.style.cursor = "crosshair";
    const onClick = (event: MapMouseEvent): void => {
      endPick();
      const context = ctx.derived().context;
      if (!context) {
        ctx.message("Fix the problem above, then pick the base point again.", true);
        return;
      }
      try {
        const [e, n] = createProjector(context.crs).forward([event.lngLat.lng, event.lngLat.lat]);
        setPoint(e, n);
      } catch {
        ctx.message("That point can't be projected. Pick a point inside the CRS area.", true);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      endPick();
    };
    map.once("click", onClick);
    document.addEventListener("keydown", onKey);
    pickButton.textContent = "Click the map…";
    stopPick = () => {
      stopPick = null;
      map.off("click", onClick);
      document.removeEventListener("keydown", onKey);
      canvas.style.cursor = previousCursor;
      pickButton.textContent = "Pick on map";
    };
  };
  ctx.onCleanup(endPick);

  const mode = selectEl("basePointMode", [
    { value: "none", label: "None (true coordinates)" },
    { value: "pick", label: "Pick on map" },
    { value: "typed", label: "Type E, N" },
    { value: "centre", label: "Site centre" },
    { value: "bottom-left", label: "Site bottom-left" },
  ]);
  mode.addEventListener("change", () => {
    const value = MODES.find((m) => m === mode.value) ?? "none";
    endPick();
    ctx.ui.basePointMode = value;
    if (value === "none") {
      ctx.update((s) => ({ ...s, basePoint: { kind: "none" } }));
      return;
    }
    if (value === "centre" || value === "bottom-left") {
      const p = sitePoint(value);
      if (p) setPoint(p[0], p[1]);
      else ctx.message("The site has no extent yet. Tick a layer or choose a boundary.", true);
    } else if (value === "typed" && ctx.settings().basePoint.kind === "none") {
      const p = sitePoint("centre");
      if (p) setPoint(p[0], p[1]);
    }
    ctx.update((s) => s);
    if (value === "pick") startPick();
  });

  const pickButton = buttonEl("pick", "Pick on map", startPick);
  const easting = numberEl("easting");
  const northing = numberEl("northing");
  const onTyped = (): void => {
    const e = readNumber(easting);
    const n = readNumber(northing);
    if (e === null || n === null) {
      ctx.message("Enter the base point as two numbers, easting and northing.", true);
      return;
    }
    ctx.ui.basePointMode = "typed";
    setPoint(e, n);
  };
  easting.addEventListener("change", onTyped);
  northing.addEventListener("change", onTyped);

  const rotation = numberEl("rotation");
  rotation.addEventListener("change", () => {
    const value = readNumber(rotation);
    if (value === null) {
      ctx.message("Rotation must be a number of degrees.", true);
      return;
    }
    ctx.update((s) =>
      s.basePoint.kind === "point"
        ? { ...s, basePoint: { ...s.basePoint, rotationDeg: value } }
        : s,
    );
  });

  let unmounted = false;
  ctx.onCleanup(() => {
    unmounted = true;
  });
  const origin = fileButton("loadOrigin", "Load origin…", (file) => {
    void file.text().then(
      (text) => {
        if (unmounted) return;
        try {
          const loaded = originFileToSettings(parseOriginFile(text));
          ctx.ui.basePointMode = loaded.basePoint.kind === "none" ? "none" : "typed";
          ctx.update((s) => ({ ...s, ...loaded }));
          ctx.message("Origin loaded: CRS, units and base point are set from the file.", false);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          ctx.message(`${reason}. Choose a .cad-origin.json file from an earlier export.`, true);
        }
      },
      () => {
        if (!unmounted) ctx.message("The file couldn't be read. Try choosing it again.", true);
      },
    );
  });
  origin.input.accept = ".json,application/json";

  const pointBox = el("div", "gce-subgroup");
  const enRow = el("div", "gce-inline");
  enRow.append(field("E", easting), field("N", northing));
  const stale = el("p", "gce-warning gce-basepoint-stale");
  pointBox.append(stale, pickButton, enRow, field("Rotation °", rotation));

  const top = el("div", "gce-inline");
  top.append(field("CRS", crs), field("Units", units));
  const baseRow = el("div", "gce-inline");
  baseRow.append(field("Base point", mode), origin.button, origin.input);
  body.append(top, crsNote, crsWarning, arcNote, customBox, baseRow, pointBox);

  return {
    element: section,
    refresh() {
      const drawingCrs = ctx.drawing()?.crs ?? null;
      const s = ctx.settings();
      setValue(crs, crsValue(s.crs));
      customBox.hidden = s.crs.kind !== "custom";
      if (s.crs.kind === "custom") {
        setValue(proj4Text, s.crs.proj4);
        setValue(wktText, s.crs.wkt ?? "");
      }
      const resolved = ctx.derived().context?.crs;
      crsNote.hidden = s.crs.kind !== "auto-utm" || !resolved;
      crsNote.textContent = resolved ? `Using EPSG:${String(resolved.code)} ${resolved.name}` : "";
      const scaleWarning = ctx.derived().context?.crsWarning ?? null;
      crsWarning.hidden = scaleWarning === null;
      crsWarning.textContent = scaleWarning ?? "";
      arcNote.hidden =
        drawingCrs === null || !resolved || crsKeyOf(resolved) === drawingCrsKey(drawingCrs);
      setValue(units, s.units);

      const base: BasePoint = s.basePoint;
      if (base.kind === "point" && ctx.ui.basePointMode === "none") ctx.ui.basePointMode = "typed";
      setValue(mode, ctx.ui.basePointMode);
      pointBox.hidden = ctx.ui.basePointMode === "none";
      const staleReason = ctx.derived().basePointStale;
      stale.hidden = staleReason === null;
      stale.textContent = staleReason ?? "";
      pickButton.hidden = ctx.ui.basePointMode !== "pick";
      setValue(easting, base.kind === "point" ? coord(base.easting) : "");
      setValue(northing, base.kind === "point" ? coord(base.northing) : "");
      setValue(rotation, base.kind === "point" ? String(base.rotationDeg) : "0");
      rotation.disabled = base.kind !== "point";
    },
  };
}
