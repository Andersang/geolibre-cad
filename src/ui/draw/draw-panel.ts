/**
 * The Draw tab: the drawing CRS, the tool palette, the command line, the snap bar, the layer
 * manager, the properties of the selection, the survey reference and the copy actions.
 * @packageDocumentation
 */

import { EPSG_CATALOG } from "../../core/crs/epsg-catalog";
import { resolveCrs } from "../../core/crs/projector";
import type { ResolvedCrs } from "../../core/draw/types";
import { reconcileSettings } from "../../core/settings";
import type { HostApp } from "../../host/app-types";
import { collectLayers } from "../../host/collect-layers";
import type { Command } from "../../host/draw/controller";
import { currentMap } from "../../host/draw/map-interaction";
import { resolveExportContext, viewCentre } from "../../host/export-context";
import { el, field, selectEl, setOptions, setValue } from "../dom";
import { readStoredSettings, reconcileForPanel } from "../panel-settings";
import { commandLine } from "./command-line";
import { copySection } from "./copy-actions";
import {
  NO_MAP_MESSAGE,
  type DrawContext,
  type DrawPanelDeps,
  type DrawSection,
} from "./draw-context";
import { crsFromOption, crsOptions, crsOptionValue } from "./import-dialog";
import { layerManager } from "./layer-manager";
import { propertiesSection } from "./properties";
import { snapBar } from "./snap-bar";
import { surveySection } from "./survey";
import { COMMAND_FACTORIES, toolPalette } from "./tool-palette";

export type { DrawPanelDeps } from "./draw-context";

/** How often the 2D map's availability is checked while the tab is visible, in milliseconds. */
const MAP_CHECK_MS = 1000;
/** Least time between two resolutions of the proposed CRS (it reads every layer), in ms. */
const PROPOSE_INTERVAL_MS = 2000;
/** Commands that remember a value from run to run, kept for the plugin's lifetime. */
const REMEMBERING_COMMANDS: ReadonlySet<string> = new Set(["OFFSET", "FILLET", "CHAMFER", "HATCH"]);
/** Undo label of setting the drawing's CRS. */
const SET_CRS_LABEL = "Set drawing CRS";
/** The CRS proposed when nothing else can be resolved (Singapore's SVY21). */
const FALLBACK_CRS: ResolvedCrs = { kind: "epsg", code: 3414 };

/** The host's `code` of an EPSG CRS, such as `EPSG:3414`. */
const EPSG_CODE = /^EPSG:(\d+)$/;
/** Web Mercator, which distorts distances and is never taken from the project. */
const WEB_MERCATOR = 3857;

/**
 * The project (map) CRS as a drawing CRS: only a projected metre CRS of the catalogue, and not
 * Web Mercator.
 * @param app - The host API.
 * @returns The CRS, or `null` when the host cannot tell or the project CRS does not qualify.
 */
function projectCrs(app: HostApp): ResolvedCrs | null {
  let code: number;
  try {
    const match = EPSG_CODE.exec(app.getMapCrs?.()?.code ?? "");
    if (!match?.[1]) return null;
    code = Number(match[1]);
  } catch {
    return null;
  }
  if (code === WEB_MERCATOR || !EPSG_CATALOG.some((def) => def.code === code)) return null;
  return { kind: "epsg", code };
}

/**
 * The CRS proposed for a drawing that has none: the project CRS when it is a projected metre CRS
 * of the catalogue other than Web Mercator, else the CRS the export would use (the export
 * settings' CRS resolved at the export site, else at the view centre), else EPSG:3414.
 * @param app - The host API.
 * @returns The CRS, never automatic UTM.
 */
function proposedDrawingCrs(app: HostApp): ResolvedCrs {
  const fromProject = projectCrs(app);
  if (fromProject) return fromProject;
  const raw = readStoredSettings();
  try {
    const collected = collectLayers(app);
    const def = resolveExportContext(app, reconcileForPanel(raw, collected), collected).crs;
    return def.code === null
      ? { kind: "custom", proj4: def.proj4, wkt: def.wkt }
      : { kind: "epsg", code: def.code };
  } catch {
    // Fall back to the view centre below.
  }
  try {
    const centre = viewCentre(app);
    const choice = reconcileSettings(raw, [], new Set(), []).crs;
    if (centre) {
      const def = resolveCrs(choice, centre);
      if (def.code !== null) return { kind: "epsg", code: def.code };
    }
  } catch {
    // Fall back to the default below.
  }
  return FALLBACK_CRS;
}

/**
 * Tells whether a GeoLibre map tool owns the map's clicks (the controller then refuses commands).
 * @param app - The host API.
 * @returns `true` while Identify, feature selection or the Geo Editor is active; `false` when
 *   the host cannot tell.
 */
export function activeMapTool(app: HostApp): boolean {
  try {
    return (app.getActiveMapTool?.() ?? null) !== null;
  } catch {
    return false;
  }
}

/** Reads the drawing scale from the stored export settings. */
function storedDrawingScale(): number {
  return reconcileSettings(readStoredSettings(), [], new Set(), []).drawingScale;
}

/**
 * Renders the Draw tab into a container.
 *
 * OFFSET, FILLET and CHAMFER are created once, the first time they are used, and kept in
 * `deps.commands` so their remembered distance or radius carries over; every other command is
 * created fresh for each run, so nothing of an earlier run (LINE's points) is left in it.
 * Clicking a tool while the drawing has no CRS first sets the proposed one (undoable as "Set
 * drawing CRS"). Without the 2D map every tool and the command line are disabled with "Drawing
 * needs the 2D map view."; the map is checked again when the tab gains focus and every second.
 * A notice from the last project load (`deps.loadNotice`) is shown at the top.
 * @param container - The element to fill.
 * @param deps - The host API, the drawing store, the controller and the selection.
 * @returns A cleanup function that stops listening and removes the tab's DOM.
 */
export function mountDrawPanel(container: HTMLElement, deps: DrawPanelDeps): () => void {
  const { app, store, controller, selection } = deps;
  const cleanups: (() => void)[] = [];
  const commands = deps.commands ?? new Map<string, Command>();
  let lastCommand: string | null = null;
  let mapOk = currentMap(app) !== null;
  let proposed = proposedDrawingCrs(app);
  let proposedAt = Date.now();
  const mapToolActive = (): boolean => activeMapTool(app);

  const root = el("div", "gce-draw");
  const loadNote = el("p", "gce-load-note");
  loadNote.setAttribute("role", "status");
  loadNote.hidden = true;
  const message = el("p", "gce-draw-message");
  message.setAttribute("role", "status");
  message.hidden = true;

  const ctx: DrawContext = {
    app,
    store,
    controller,
    selection,
    drawingScale: deps.drawingScale ?? storedDrawingScale,
    message(text, isError) {
      message.textContent = text;
      message.hidden = false;
      message.classList.toggle("gce-error", isError);
    },
    runCommand(name) {
      const factory = COMMAND_FACTORIES[name];
      if (!factory) return;
      checkMap();
      if (!mapOk) {
        ctx.message(NO_MAP_MESSAGE, true);
        return;
      }
      const d = store.get();
      // The picker shows the proposed CRS until one is set (a change there sets it at once).
      // While a GeoLibre map tool owns the map the controller refuses, so nothing is set.
      if (d.crs === null && !mapToolActive()) store.apply({ ...d, crs: proposed }, SET_CRS_LABEL);
      let cmd = REMEMBERING_COMMANDS.has(name) ? commands.get(name) : undefined;
      if (!cmd) {
        cmd = factory(selection);
        if (REMEMBERING_COMMANDS.has(name)) commands.set(name, cmd);
      }
      lastCommand = name;
      message.hidden = true;
      controller.run(cmd);
    },
    proposedCrs: () => proposed,
    mapAvailable: () => mapOk,
    onCleanup(fn) {
      cleanups.push(fn);
    },
  };

  // Drawing CRS.
  const crsSelect = selectEl("drawingCrs", []);
  const crsNote = el("p", "gce-note gce-drawing-crs-note");
  crsSelect.addEventListener("change", () => {
    const d = store.get();
    const crs = crsFromOption(crsSelect.value, d.crs ?? proposed);
    if (crs && d.entities.length === 0 && !d.reference) store.apply({ ...d, crs }, SET_CRS_LABEL);
  });
  const crsLine = el("div", "gce-drawing-crs");
  crsLine.append(field("Drawing CRS", crsSelect), crsNote);
  const refreshCrs = (): void => {
    const d = store.get();
    setOptions(crsSelect, crsOptions(d.crs ?? proposed));
    setValue(crsSelect, crsOptionValue(d.crs ?? proposed));
    // A survey is placed in the drawing's CRS: changing it would leave the survey elsewhere.
    const reason =
      d.entities.length > 0
        ? "Fixed: the drawing has objects."
        : d.reference
          ? "Remove the survey to change the coordinate system."
          : null;
    crsSelect.disabled = reason !== null;
    crsNote.textContent =
      reason ?? (d.crs === null ? "Not set yet: the first drawing tool uses this CRS." : "");
    crsNote.hidden = crsNote.textContent === "";
    crsSelect.title = reason ?? "";
  };

  const mapNote = el("p", "gce-warning gce-map-note", NO_MAP_MESSAGE);
  const palette = toolPalette((name) => {
    ctx.runCommand(name);
    // Typed values go to the command line, as in CAD programs.
    if (controller.isRunning()) line.focus();
  });
  const line = commandLine(ctx, {
    run(name) {
      if (!COMMAND_FACTORIES[name]) return false;
      ctx.runCommand(name);
      return true;
    },
    repeat() {
      if (lastCommand) ctx.runCommand(lastCommand);
    },
  });
  const sections: DrawSection[] = [
    palette,
    line,
    snapBar(ctx),
    layerManager(ctx),
    propertiesSection(ctx),
    surveySection(ctx),
    copySection(ctx),
  ];
  const [paletteSection, lineSection, snapSection, ...rest] = sections;
  const tools = el("section", "gce-section gce-tools");
  tools.setAttribute("aria-label", "Drawing tools");
  if (paletteSection && lineSection && snapSection) {
    tools.append(paletteSection.element, lineSection.element, snapSection.element, message);
  }
  root.append(loadNote, crsLine, mapNote, tools, ...rest.map((s) => s.element));

  function refreshLoadNote(): void {
    const notice = deps.loadNotice?.() ?? null;
    loadNote.hidden = notice === null;
    loadNote.textContent = notice?.text ?? "";
    loadNote.className = notice?.isError ? "gce-load-note gce-error" : "gce-load-note gce-warning";
  }

  function checkMap(): void {
    mapOk = currentMap(app) !== null;
    const reason = mapOk ? null : NO_MAP_MESSAGE;
    palette.setDisabled(reason);
    line.setDisabled(reason);
    mapNote.hidden = mapOk;
  }

  function refresh(): void {
    refreshLoadNote();
    refreshCrs();
    checkMap();
    for (const section of sections) section.refresh();
  }

  const onFocus = (): void => {
    let changed = false;
    if (store.get().crs === null && Date.now() - proposedAt >= PROPOSE_INTERVAL_MS) {
      const next = proposedDrawingCrs(app);
      proposedAt = Date.now();
      if (JSON.stringify(next) !== JSON.stringify(proposed)) {
        proposed = next;
        changed = true;
      }
    }
    if ((currentMap(app) !== null) !== mapOk) changed = true;
    if (changed) refresh();
  };
  root.addEventListener("focusin", onFocus);
  try {
    const stop = app.onMapCrsChange?.(() => {
      if (store.get().crs !== null) return;
      proposed = proposedDrawingCrs(app);
      proposedAt = Date.now();
      refresh();
    });
    if (stop) cleanups.push(stop);
  } catch {
    // A host that cannot subscribe keeps the polled proposal.
  }
  cleanups.push(
    store.subscribe(() => {
      refresh();
    }),
  );

  // The host reports no map change: poll, only while the tab is on screen when that can be told.
  let visible = true;
  const timer = setInterval(() => {
    if (visible && mapOk !== (currentMap(app) !== null)) refresh();
  }, MAP_CHECK_MS);
  cleanups.push(() => {
    clearInterval(timer);
  });
  if (typeof IntersectionObserver === "function") {
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    });
    observer.observe(root);
    cleanups.push(() => {
      observer.disconnect();
    });
  }

  container.append(root);
  refresh();

  return () => {
    for (const fn of cleanups.splice(0)) fn();
    root.removeEventListener("focusin", onFocus);
    root.remove();
  };
}
