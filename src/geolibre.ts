/**
 * GeoLibre plugin entry for GeoLibre CAD: the toolbar menu, the right panel (or a floating panel
 * behind a map button on hosts without a right sidebar), the plugin's stylesheet, and the CAD
 * drawing: its store, its GeoLibre layers, the map input controller, the selection (picked on the
 * map while the panel is open), the undo, redo and Delete keys, and saving it with the project.
 * @packageDocumentation
 */

import { createProjector, resolveCrs, type Projector } from "./core/crs/projector";
import { emptyDrawing } from "./core/draw/model";
import type { SnapSource } from "./core/draw/snap/snap";
import { createDrawingStore, type DrawingStore } from "./core/draw/store";
import { reconcileSettings } from "./core/settings";
import type { HostApp } from "./host/app-types";
import { createController, type Command, type Controller } from "./host/draw/controller";
import { createCadLayerSync, type CadLayerSync } from "./host/draw/layers";
import { createGeoLibreSnap, type GeoLibreSnap } from "./host/draw/geolibre-snap";
import { currentMap } from "./host/draw/map-interaction";
import { bindGrips } from "./host/draw/grips";
import { bindPickFirst } from "./host/draw/pick-first";
import { createReferenceSnapSources } from "./host/draw/reference-snap";
import {
  applyCadProjectState,
  droppedNotice,
  getCadProjectState,
  projectStateKey,
} from "./host/draw/project-state";
import { clearSelectionOnReplace, createSelection, type Selection } from "./host/draw/selection";
import type { GeoLibreAppAPI, GeoLibreControl, GeoLibrePlugin } from "./lib/geolibre/host-api";
import type { LoadNotice } from "./ui/draw/draw-context";
import { bindDeleteKey } from "./ui/draw/delete-key";
import { activeMapTool } from "./ui/draw/draw-panel";
import { bindUndoKeys, type KeyScopes } from "./ui/draw/undo-keys";
import panelCss from "./ui/panel.css?inline";
import { mountPanel } from "./ui/panel";
import { readStoredSettings } from "./ui/panel-settings";

/** Id of the right panel. */
const PANEL_ID = "gce-cad";
/** Id of the toolbar menu. */
const MENU_ID = "gce-menu";
/** Title of the right panel. */
const TITLE = "GeoLibre CAD";
/** Label of the toolbar menu and of the map-button fallback. */
const MENU_LABEL = "CAD";

/** Cleanups of the active plugin, run in reverse order on deactivate. */
let disposers: (() => void)[] = [];

/** The drawing and its collaborators while the plugin is active. */
interface DrawingParts {
  store: DrawingStore;
  sync: CadLayerSync;
  controller: Controller;
  selection: Selection;
  /** Instances of the commands that remember values (OFFSET, FILLET, CHAMFER), plugin-long. */
  commands: Map<string, Command>;
  /**
   * Starts selecting by clicking the map.
   * @returns The function that stops it.
   */
  startPickFirst: () => () => void;
}

/** The drawing parts of the active plugin, or `null` while inactive. */
let drawingParts: DrawingParts | null = null;

/** The elements the mounted panels live in; Ctrl+Z / Ctrl+Y count inside them. */
const panelRoots = new Set<HTMLElement>();
/** Stops selecting by clicking the map; set while a panel is mounted. */
let stopPickFirst: (() => void) | null = null;
/**
 * Project state to restore at the next activation: handed over by `applyProjectState` while the
 * plugin is inactive (GeoLibre restores state before it activates plugins), or kept from the
 * drawing on deactivate so that reactivating shows it again.
 */
let pendingState: { state: unknown } | null = null;

/** Reads the drawing scale denominator from the stored export settings. */
function drawingScale(): number {
  return reconcileSettings(readStoredSettings(), [], new Set(), []).drawingScale;
}

/**
 * Keys ({@link projectStateKey}) of the project states GeoLibre may hand back without a project
 * load: the state last applied, and the states the drawing was restored to on activation (which
 * GeoLibre snapshots when the plugin is turned on).
 *
 * GeoLibre re-applies its stored plugin state whenever the map is re-initialised: a basemap
 * change, a map CRS change, a new map. That stored copy is refreshed on a project load, a plugin
 * toggle, a deep link or a renderer swap, but not on Save or while the user draws, so applying
 * it would roll the drawing back (or empty it) and drop its undo history. GeoLibre gives plugins
 * no way to tell such a replay from a project load (no project id, path, generation or load
 * event reaches `applyProjectState`), so a state whose key is in this set is taken for a replay
 * and ignored, and any other state is a project load.
 *
 * The limit of this rule: opening a project whose drawing equals one of these states, without
 * any change in between, is taken for a replay too and keeps the current drawing. That is
 * re-opening the same unchanged project file to discard edits, or starting a new project, or
 * opening one without a drawing, after a project without a drawing while GeoLibre CAD stays on
 * (when the plugin is off, as GeoLibre turns it off for a new project, a project without a
 * drawing is always applied).
 */
let knownStates = new Set<string>([projectStateKey(undefined)]);

/** What the last project load left to tell the user. */
interface LoadIssue {
  /** How many objects could not be read and were left out. */
  dropped: number;
  /** The state that could not be read at all, kept to be saved back unchanged, and why. */
  unreadable: { state: unknown; message: string } | null;
  /** Whether the drawing was changed since; the unreadable state is then no longer saved. */
  changed: boolean;
}

/** The issue of the last project load, or `null` when it went well. */
let loadIssue: LoadIssue | null = null;

/**
 * Restores project state into the store; `undefined` (a project without a drawing) clears it.
 * Records what to tell the user: objects left out, or a state that could not be read (the
 * drawing is then emptied and the state kept, see {@link projectState}).
 */
function restoreDrawing(store: DrawingStore, state: unknown): void {
  const result = applyCadProjectState(store, state);
  if (result.kind === "unreadable") {
    loadIssue = { dropped: 0, unreadable: { state, message: result.message }, changed: false };
  } else {
    loadIssue =
      result.dropped > 0 ? { dropped: result.dropped, unreadable: null, changed: false } : null;
  }
}

/**
 * The project state of the active drawing. A state that could not be read is given back as it
 * was until the drawing is changed, so saving the project does not overwrite it with an empty
 * drawing.
 */
function projectState(store: DrawingStore): unknown {
  const unreadable = loadIssue?.unreadable;
  if (unreadable && !loadIssue?.changed) return unreadable.state;
  return getCadProjectState(store);
}

/** The notice about the last project load shown in the Draw tab, or `null`. */
function loadNotice(): LoadNotice | null {
  if (!loadIssue) return null;
  const { unreadable, changed, dropped } = loadIssue;
  if (unreadable) {
    const what = `The saved drawing could not be read (${unreadable.message}).`;
    return {
      text: changed
        ? `${what} Saving the project now replaces it with this drawing.`
        : `${what} It stays in the project unchanged until you change the drawing.`,
      isError: true,
    };
  }
  const text = droppedNotice(dropped);
  return text === null ? null : { text, isError: false };
}

/**
 * A projector that follows the drawing's CRS. Without a CRS, or with one that cannot be used,
 * it gives non-finite points, which the controller ignores.
 * @param store - The drawing store.
 * @returns The projector.
 */
function drawingProjector(store: DrawingStore): Projector {
  let key: string | null = null;
  let projector: Projector | null = null;
  const current = (): Projector | null => {
    const crs = store.get().crs;
    const next = crs ? JSON.stringify(crs) : null;
    if (next !== key) {
      key = next;
      projector = null;
      if (crs) {
        try {
          projector = createProjector(resolveCrs(crs, [0, 0]));
        } catch (error) {
          console.warn("[GeoLibre CAD] The drawing CRS cannot be used", error);
        }
      }
    }
    return projector;
  };
  return {
    forward: (p) => current()?.forward(p) ?? [NaN, NaN],
    inverse: (p) => current()?.inverse(p) ?? [NaN, NaN],
  };
}

/**
 * The survey reference's and GeoLibre's snap sources together; the same array while neither
 * changed. Concatenated with a loop: the arrays can be large.
 * @param reference - Gives the reference's sources.
 * @param geolibre - Gives GeoLibre's sources.
 * @returns A function giving all sources.
 */
function combinedSnapSources(
  reference: () => readonly SnapSource[],
  geolibre: GeoLibreSnap,
): () => readonly SnapSource[] {
  let cached: {
    a: readonly SnapSource[];
    b: readonly SnapSource[];
    all: readonly SnapSource[];
  } | null = null;
  return () => {
    const a = reference();
    const b = geolibre.sources();
    if (cached?.a !== a || cached.b !== b) {
      let all: readonly SnapSource[] = a.length === 0 ? b : a;
      if (a.length > 0 && b.length > 0) {
        const both: SnapSource[] = [];
        for (const s of a) both.push(s);
        for (const s of b) both.push(s);
        all = both;
      }
      cached = { a, b, all };
    }
    return cached.all;
  };
}

/**
 * Creates the drawing store, its GeoLibre layers, the controller, the selection and the undo and
 * Delete keys; returns their teardown. GeoLibre's visible vector layers are read as snap targets
 * when a command starts and after GeoLibre's layers change, not on mouse moves.
 */
function startDrawing(app: HostApp): () => void {
  const store = createDrawingStore(emptyDrawing());
  if (pendingState) restoreDrawing(store, pendingState.state);
  pendingState = null;
  // GeoLibre stores what the plugin reports right after it is turned on, and may replay it.
  knownStates.add(projectStateKey(projectState(store)));
  const unsubscribeChanges = store.subscribe((_d, change) => {
    if (change === "apply" && loadIssue) loadIssue = { ...loadIssue, changed: true };
  });
  const sync = createCadLayerSync(app, store, drawingScale);
  const projector = drawingProjector(store);
  let notify: (note: string) => void = () => undefined;
  const geolibreSnap = createGeoLibreSnap(app, store, projector, (note) => {
    notify(note);
  });
  const base = createController(
    app,
    store,
    projector,
    combinedSnapSources(
      createReferenceSnapSources(store, () => sync.referenceVisible()),
      geolibreSnap,
    ),
    drawingScale,
  );
  const controller: Controller = {
    ...base,
    run(cmd) {
      geolibreSnap.invalidate();
      base.run(cmd);
      // Read the layers now, while the command's prompt can show a note about them.
      if (base.isRunning()) geolibreSnap.sources();
    },
  };
  notify = (note) => {
    controller.note(note);
  };
  const selection = createSelection(() => store.get());
  const unsubscribeReplace = clearSelectionOnReplace(store, selection);
  const unsubscribePrune = store.subscribe(() => {
    selection.prune();
  });
  const unsubscribeSelection = selection.subscribe((ids) => {
    controller.highlight(ids);
  });
  const scopes: KeyScopes = {
    panels: () => [...panelRoots],
    mapBox: () => currentMap(app)?.getCanvasContainer() ?? null,
    mapToolActive: () => activeMapTool(app),
  };
  const unbindKeys = bindUndoKeys(store, controller, scopes);
  const unbindDelete = bindDeleteKey(selection, controller, scopes);
  const grips = bindGrips(app, {
    store,
    selection,
    controller,
    projector,
    mapToolActive: () => activeMapTool(app),
  });
  const startPickFirst = (): (() => void) =>
    bindPickFirst(app, {
      store,
      selection,
      projector,
      isRunning: () => controller.isRunning() || grips.ownsClick(),
      mapToolActive: () => activeMapTool(app),
    });
  drawingParts = { store, sync, controller, selection, commands: new Map(), startPickFirst };
  return () => {
    stopPickFirst?.();
    stopPickFirst = null;
    grips.dispose();
    unbindDelete();
    unbindKeys();
    unsubscribeSelection();
    unsubscribePrune();
    unsubscribeReplace();
    controller.dispose();
    geolibreSnap.dispose();
    sync.dispose();
    unsubscribeChanges();
    pendingState = { state: projectState(store) };
    drawingParts = null;
  };
}

/** Adds the plugin's stylesheet as one `<style data-gce>` element; returns its removal. */
function injectStyle(): () => void {
  const style = document.createElement("style");
  style.dataset.gce = "";
  style.textContent = panelCss;
  document.head.append(style);
  return () => {
    style.remove();
  };
}

/**
 * Mounts the panel and returns an idempotent cleanup, also run on deactivate. Once run, the
 * cleanup leaves the plugin's disposer list. Clicking the map selects drawing objects from the
 * first panel mounted until the last one is gone, which also clears the selection.
 */
function mountTracked(container: HTMLElement, app: HostApp): () => void {
  const parts = drawingParts;
  let cleanup: (() => void) | null = mountPanel(
    container,
    app,
    parts
      ? {
          draw: {
            store: parts.store,
            controller: parts.controller,
            selection: parts.selection,
            commands: parts.commands,
            drawingScale,
            loadNotice,
            onDrawingScaleChange: () => {
              parts.sync.sync(parts.store.get());
            },
          },
        }
      : {},
  );
  panelRoots.add(container);
  if (parts && !stopPickFirst) stopPickFirst = parts.startPickFirst();
  const dispose = (): void => {
    disposers = disposers.filter((d) => d !== dispose);
    panelRoots.delete(container);
    if (panelRoots.size === 0) {
      stopPickFirst?.();
      stopPickFirst = null;
      // Delete must not act on a selection the user can no longer see or change.
      parts?.selection.clear();
    }
    cleanup?.();
    cleanup = null;
  };
  disposers.push(dispose);
  return dispose;
}

/** A floating panel opened from a map button, for hosts without a right sidebar. */
class FloatingPanelControl implements GeoLibreControl {
  private button: HTMLElement | null = null;
  private floating: HTMLElement | null = null;
  private closePanel: (() => void) | null = null;

  /**
   * @param app - The host API.
   */
  constructor(private readonly app: HostApp) {}

  /**
   * Creates the map button.
   * @returns The control element.
   */
  onAdd(): HTMLElement {
    const container = document.createElement("div");
    container.className = "maplibregl-ctrl maplibregl-ctrl-group gce-ctrl";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "gce-ctrl-button";
    button.textContent = MENU_LABEL;
    button.title = "Open CAD panel";
    button.addEventListener("click", () => {
      this.open();
    });
    container.append(button);
    this.button = container;
    return container;
  }

  /**
   * Removes the map button and closes the panel.
   * @returns Nothing.
   */
  onRemove(): void {
    this.close();
    this.button?.remove();
    this.button = null;
  }

  /**
   * Opens the floating panel, or keeps the open one.
   * @returns Nothing.
   */
  open(): void {
    if (this.floating) return;
    const floating = document.createElement("div");
    floating.className = "gce-floating";
    const header = document.createElement("div");
    header.className = "gce-floating-header";
    const title = document.createElement("span");
    title.textContent = TITLE;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "gce-button";
    close.textContent = "Close";
    close.addEventListener("click", () => {
      this.close();
    });
    header.append(title, close);
    const body = document.createElement("div");
    floating.append(header, body);
    document.body.append(floating);
    this.floating = floating;
    this.closePanel = mountTracked(body, this.app);
  }

  /**
   * Closes the floating panel.
   * @returns Nothing.
   */
  close(): void {
    this.closePanel?.();
    this.closePanel = null;
    this.floating?.remove();
    this.floating = null;
  }
}

/**
 * GeoLibre plugin entry for GeoLibre CAD. `clearsStateOnProjectLoad` (GeoLibre's flag for project
 * data) makes every project load call `applyProjectState`, with `undefined` when the project has
 * no drawing, so one project's drawing is not carried into another. GeoLibre also calls it with
 * stale state after a basemap or map CRS change; see {@link knownStates} for how that is told
 * apart and ignored.
 */
export const plugin: GeoLibrePlugin & { clearsStateOnProjectLoad: boolean } = {
  id: "geolibre-cad",
  name: "GeoLibre CAD",
  version: "0.1.0",
  clearsStateOnProjectLoad: true,
  activate(hostApp: GeoLibreAppAPI) {
    // The host passes its full API; HostApp types the optional members documented by GeoLibre.
    const app = hostApp as unknown as HostApp;
    disposers.push(injectStyle());
    disposers.push(startDrawing(app));

    let open: () => void;
    const unregisterPanel = app.registerRightPanel?.({
      id: PANEL_ID,
      title: TITLE,
      defaultWidth: 380,
      render: (container) => mountTracked(container, app),
    });
    if (unregisterPanel) {
      disposers.push(() => {
        app.closeRightPanel?.(PANEL_ID);
        unregisterPanel();
      });
      open = () => {
        app.openRightPanel?.(PANEL_ID);
      };
    } else {
      const control = new FloatingPanelControl(app);
      if (!app.addMapControl(control, "top-right")) {
        plugin.deactivate(hostApp);
        return false;
      }
      disposers.push(() => {
        app.removeMapControl(control);
        control.onRemove();
      });
      open = () => {
        control.open();
      };
    }

    const unregisterMenu = app.registerToolbarMenu?.({
      id: MENU_ID,
      label: MENU_LABEL,
      items: [
        {
          id: "open",
          label: "Open CAD panel",
          onSelect: () => {
            open();
          },
        },
      ],
    });
    if (unregisterMenu) disposers.push(unregisterMenu);
    return true;
  },
  getProjectState() {
    return drawingParts ? projectState(drawingParts.store) : pendingState?.state;
  },
  applyProjectState(_app, state) {
    const key = projectStateKey(state);
    // A project without a drawing while the plugin is off is a load (a new project turns the
    // plugin off first); otherwise a known state is GeoLibre replaying stale state.
    const replay = knownStates.has(key) && (state !== undefined || drawingParts !== null);
    if (replay) return false;
    knownStates = new Set([key]);
    if (drawingParts) restoreDrawing(drawingParts.store, state);
    else pendingState = { state };
    return true;
  },
  deactivate() {
    const pending = disposers.reverse();
    disposers = [];
    for (const dispose of pending) {
      try {
        dispose();
      } catch {
        // Keep removing the rest.
      }
    }
  },
};

export default plugin;
