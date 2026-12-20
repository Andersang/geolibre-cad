/**
 * The CAD panel: a Draw tab (see `draw/draw-panel.ts`) and an Export tab with the Layers, Images,
 * Site, Coordinates and Files sections, the Export button with progress and result, settings
 * persistence and the boundary preview on the map.
 * @packageDocumentation
 */

import { serializeSettings } from "../core/settings";
import type { ExportSettings } from "../core/types";
import type { HostApp } from "../host/app-types";
import { collectLayers, type CollectedLayers } from "../host/collect-layers";
import { supportedImageFormats, type SupportedImageFormats } from "../host/encode-image";
import { boundaryLngLatPolygons } from "../host/export-context";
import { runExport } from "../host/run-export";
import { saveFile } from "../host/save";
import { crsKeyOf } from "../core/crs/epsg-catalog";
import {
  derive,
  emptyExportReason,
  type Derived,
  type PanelContext,
  type Section,
} from "./context";
import { buttonEl, el, fileButton } from "./dom";
import { mountDrawPanel, type DrawPanelDeps } from "./draw/draw-panel";
import { reconcileForPanel, readStoredSettings, storeSettings } from "./panel-settings";
import { createBoundaryPreview } from "./preview";
import { adoptDrawingCrs, coordinatesSection } from "./sections/coordinates";
import { filesSection } from "./sections/files";
import { blocksExport, COMBINED_IMAGE_ID, imagesSection } from "./sections/images";
import { layersSection } from "./sections/layers";
import { siteSection } from "./sections/site";

/** Delay after the map stops moving before a view boundary is refreshed, in milliseconds. */
const MOVE_DEBOUNCE_MS = 150;

/** File name used by "Save settings…". */
const SETTINGS_FILE_NAME = "cad-export-settings.json";

/** The drawing behind the Draw tab. */
export interface PanelDrawDeps extends Omit<DrawPanelDeps, "app"> {
  /** Called after the export settings' drawing scale changed (the CAD layers redraw). */
  onDrawingScaleChange?: () => void;
}

/** Optional collaborators of {@link mountPanel}; each defaults to the real one. */
export interface PanelDeps {
  /** Probes the encodable image formats. */
  formats?: () => Promise<SupportedImageFormats>;
  /** Runs an export. */
  runExport?: typeof runExport;
  /** The drawing; without it the panel shows the Export tab's content only. */
  draw?: PanelDrawDeps;
}

/** Counter making the ids of each mounted panel's tabs unique. */
let panelCount = 0;

/** Runs a host call, returning `fallback` when it throws. */
function attempt<T>(call: () => T, fallback: T): T {
  try {
    return call();
  } catch {
    return fallback;
  }
}

/** True for the error thrown when an export is cancelled. */
function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

/**
 * Renders the CAD panel into a container: with `deps.draw`, a Draw tab and an Export tab (Draw
 * first; arrow keys move between the tabs), otherwise the Export tab's content alone.
 *
 * Settings are restored from `localStorage` and reconciled with the project on mount and whenever
 * the host's layers change; every change is saved back. The resolved boundary is previewed on the
 * map as a dashed outline (MapLibre source `gce-boundary-preview`), refreshed after the view moves
 * when the boundary is the current view. Export is blocked while the base point belongs to a CRS
 * other than the resolved one.
 *
 * @param container - The element to fill.
 * @param app - The host API.
 * @param deps - Optional format probe, export runner and drawing.
 * @returns A cleanup function that cancels a running export, removes the preview, listeners and
 *   the panel's DOM.
 */
export function mountPanel(container: HTMLElement, app: HostApp, deps: PanelDeps = {}): () => void {
  const cleanups: (() => void)[] = [];
  let disposed = false;
  let collected: CollectedLayers = collectLayers(app);
  let settings: ExportSettings = reconcileForPanel(readStoredSettings(), collected);
  let derived: Derived = derive(app, settings, collected, deps.draw?.store.get() ?? null);
  let formats: SupportedImageFormats | null = null;
  let running: AbortController | null = null;
  const map = attempt(() => app.getMap?.() ?? null, null);
  const preview = createBoundaryPreview(map);

  const root = el("div", "gce-root gce-panel");
  const message = el("p", "gce-message");
  message.hidden = true;

  const draw = deps.draw ?? null;
  let activeTab: "draw" | "export" = draw ? "draw" : "export";
  let exportDirty = false;
  const ctx: PanelContext = {
    app,
    settings: () => settings,
    update(next) {
      const scale = settings.drawingScale;
      settings = next(settings);
      storeSettings(settings);
      refresh();
      if (settings.drawingScale !== scale) draw?.onDrawingScaleChange?.();
    },
    drawing: () => draw?.store.get() ?? null,
    collected: () => collected,
    derived: () => derived,
    formats: () => formats,
    message(text, isError) {
      message.textContent = text;
      message.hidden = false;
      message.classList.toggle("gce-error", isError);
    },
    onCleanup(fn) {
      cleanups.push(fn);
    },
    ui: {
      confirmedOversize: new Set(),
      basePointMode: settings.basePoint.kind === "none" ? "none" : "typed",
    },
  };

  const sections: Section[] = [
    layersSection(ctx),
    imagesSection(ctx),
    siteSection(ctx),
    coordinatesSection(ctx),
    filesSection(ctx),
  ];

  const extentWarning = el("p", "gce-warning gce-extent-warning");
  const contextError = el("p", "gce-error gce-context-error");
  const emptyNote = el("p", "gce-warning gce-empty-note");
  const progress = el("p", "gce-progress");
  const result = el("p", "gce-result");
  const warnings = el("ul", "gce-warnings");

  const exportButton = buttonEl("export", "Export…", () => {
    if (running) running.abort();
    else void startExport();
  });
  exportButton.classList.add("gce-primary");

  const saveSettings = buttonEl("saveSettings", "Save settings…", () => {
    const bytes = new TextEncoder().encode(serializeSettings(settings));
    saveFile(app, SETTINGS_FILE_NAME, bytes).then(
      (saved) => {
        if (saved) ctx.message("Settings saved.", false);
      },
      (error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        ctx.message(`Settings couldn't be saved: ${reason}. Try again.`, true);
      },
    );
  });
  const loadSettings = fileButton("loadSettings", "Load settings…", (file) => {
    file.text().then(
      (text) => {
        if (disposed) return;
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          ctx.message("That file isn't valid JSON. Choose a file made with Save settings….", true);
          return;
        }
        const loaded = reconcileForPanel(raw, collected);
        ctx.ui.basePointMode = loaded.basePoint.kind === "none" ? "none" : "typed";
        ctx.ui.confirmedOversize.clear();
        ctx.update(() => loaded);
        ctx.message("Settings loaded.", false);
      },
      () => {
        ctx.message("The file couldn't be read. Try choosing it again.", true);
      },
    );
  });

  const settingsRow = el("div", "gce-inline gce-settings-files");
  settingsRow.append(saveSettings, loadSettings.button, loadSettings.input);
  const exportBar = el("div", "gce-export-bar");
  exportBar.append(exportButton, progress);
  const footer = el("div", "gce-footer");
  footer.append(
    extentWarning,
    contextError,
    emptyNote,
    exportBar,
    result,
    warnings,
    message,
    settingsRow,
  );
  const exportContent: HTMLElement[] = [...sections.map((s) => s.element), footer];
  let unmountDraw: (() => void) | null = null;
  if (draw) {
    panelCount += 1;
    const id = `gce-panel-${String(panelCount)}`;
    const tablist = el("div", "gce-tabs");
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("aria-label", "CAD panel");
    const tabs: HTMLButtonElement[] = [];
    const panels: HTMLElement[] = [];
    const select = (index: number, focus: boolean): void => {
      activeTab = index === 0 ? "draw" : "export";
      tabs.forEach((tab, i) => {
        const on = i === index;
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
        const panel = panels[i];
        if (panel) panel.hidden = !on;
        if (on && focus) tab.focus();
      });
      if (activeTab === "export" && exportDirty) {
        exportDirty = false;
        refresh();
      }
    };
    for (const [i, title] of ["Draw", "Export"].entries()) {
      const tab = buttonEl(`tab${title}`, title, () => {
        select(i, false);
      });
      tab.className = "gce-tab";
      tab.id = `${id}-tab-${title.toLowerCase()}`;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", `${id}-${title.toLowerCase()}`);
      tab.addEventListener("keydown", (event) => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        select((i + step + 2) % 2, true);
      });
      const panel = el("div", "gce-tabpanel");
      panel.id = `${id}-${title.toLowerCase()}`;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      tabs.push(tab);
      panels.push(panel);
      tablist.append(tab);
    }
    const [drawPanel, exportPanel] = panels;
    if (!drawPanel || !exportPanel) throw new Error("The panel's tabs are missing.");
    exportPanel.classList.add("gce-export");
    exportPanel.append(...exportContent);
    root.append(tablist, drawPanel, exportPanel);
    select(0, false);
    unmountDraw = mountDrawPanel(drawPanel, { ...draw, app });
    cleanups.push(
      draw.store.subscribe(() => {
        syncDrawingCrs();
        if (activeTab === "draw") {
          exportDirty = true;
          return;
        }
        refresh();
      }),
    );
  } else {
    root.append(...exportContent);
  }

  function syncDrawingCrs(): void {
    const adopted = adoptDrawingCrs(settings, ctx.drawing()?.crs ?? null);
    if (adopted) {
      settings = adopted;
      storeSettings(settings);
    }
  }

  function refresh(): void {
    if (disposed) return;
    syncDrawingCrs();
    derived = derive(app, settings, collected, ctx.drawing());
    adoptBasePointCrs();
    for (const section of sections) section.refresh();
    extentWarning.textContent = derived.context?.extentWarning ?? "";
    extentWarning.hidden = !derived.context?.extentWarning;
    contextError.textContent = derived.error ?? "";
    contextError.hidden = derived.error === null;
    const blocked =
      blocksExport(ctx, COMBINED_IMAGE_ID) ||
      collected.rasters.some((raster) => blocksExport(ctx, raster.id));
    const stale = derived.basePointStale !== null;
    const empty = emptyExportReason(settings, collected, derived, ctx.drawing());
    emptyNote.textContent = empty ?? "";
    emptyNote.hidden = empty === null;
    exportButton.disabled =
      running === null && (derived.error !== null || blocked || stale || empty !== null);
    exportButton.title = blocked
      ? "Confirm or fix the oversize image first."
      : stale
        ? "Pick the base point again first."
        : (empty ?? "");
    preview.update(derived.context ? boundaryLngLatPolygons(derived.context) : null);
  }

  /**
   * Records the resolved CRS with a base point that has none yet (settings saved before the CRS
   * was stored with the point, or a point typed while the CRS could not be resolved).
   */
  function adoptBasePointCrs(): void {
    const base = settings.basePoint;
    const crs = derived.context?.crs;
    if (base.kind !== "point" || base.crsKey !== null || !crs) return;
    settings = { ...settings, basePoint: { ...base, crsKey: crsKeyOf(crs) } };
    storeSettings(settings);
  }

  async function startExport(): Promise<void> {
    const controller = new AbortController();
    running = controller;
    exportButton.textContent = "Cancel";
    exportButton.disabled = false;
    result.textContent = "";
    result.classList.remove("gce-error");
    warnings.replaceChildren();
    message.hidden = true;
    progress.hidden = false;
    try {
      const outcome = await (deps.runExport ?? runExport)(app, settings, {
        drawing: ctx.drawing(),
        signal: controller.signal,
        onProgress: (text) => {
          progress.textContent = text;
        },
      });
      if (disposed) return;
      result.textContent = outcome.saved
        ? `Saved ${outcome.fileName}.`
        : "Save cancelled. Nothing was written.";
      warnings.replaceChildren(...outcome.warnings.map((w) => el("li", undefined, w)));
    } catch (error) {
      if (disposed) return;
      if (isAbort(error)) {
        result.textContent = "Export cancelled.";
      } else {
        const reason = error instanceof Error ? error.message : String(error);
        result.textContent = `Export failed: ${reason}`;
        result.classList.add("gce-error");
      }
    } finally {
      if (running === controller) running = null;
      if (!disposed) {
        exportButton.textContent = "Export…";
        progress.textContent = "";
        progress.hidden = true;
        refresh();
      }
    }
  }

  const unsubscribe = attempt(
    () =>
      app.onLayersChanged?.(() => {
        if (disposed) return;
        collected = collectLayers(app);
        settings = reconcileForPanel(settings, collected);
        storeSettings(settings);
        if (activeTab === "draw") {
          exportDirty = true;
          return;
        }
        refresh();
      }),
    undefined,
  );

  let moveTimer: ReturnType<typeof setTimeout> | undefined;
  const onMoveEnd = (): void => {
    if (settings.boundary.kind !== "view") return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (activeTab === "draw") {
        exportDirty = true;
        return;
      }
      refresh();
    }, MOVE_DEBOUNCE_MS);
  };
  if (map) attempt(() => map.on("moveend", onMoveEnd), undefined);

  container.append(root);
  progress.hidden = true;
  storeSettings(settings);
  refresh();

  void (deps.formats ?? supportedImageFormats)().then(
    (found) => {
      formats = found;
      if (activeTab === "draw") {
        exportDirty = true;
        return;
      }
      refresh();
    },
    () => undefined,
  );

  return () => {
    if (disposed) return;
    disposed = true;
    running?.abort();
    running = null;
    for (const fn of cleanups) fn();
    unmountDraw?.();
    attempt(() => unsubscribe?.(), undefined);
    clearTimeout(moveTimer);
    if (map) attempt(() => map.off("moveend", onMoveEnd), undefined);
    preview.dispose();
    root.remove();
  };
}
