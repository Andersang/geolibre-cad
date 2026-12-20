/**
 * The map input controller: runs one drawing command at a time, turns map clicks and moves into
 * snapped, constrained drawing-CRS points, passes typed command-line input on, draws the
 * rubber-band preview and snap marker, and takes over the map's mouse and keyboard handling while
 * a command runs.
 * @packageDocumentation
 */

import type { MapMouseEvent, Map as MapLibreMap } from "maplibre-gl";
import type { Projector } from "../../core/crs/projector";
import { DrawOpError } from "../../core/draw/errors";
import { entitySegments } from "../../core/draw/geom/segments";
import { parseInput, type ParsedInput } from "../../core/draw/input/parse";
import { buildSnapIndex, type SnapIndex } from "../../core/draw/snap/index";
import {
  constrain,
  DEFAULT_SNAP_SETTINGS,
  resolveSnap,
  type SnapHit,
  type SnapSettings,
  type SnapSource,
} from "../../core/draw/snap/snap";
import type { DrawingStore } from "../../core/draw/store";
import type { Drawing, EntityId, NewEntity } from "../../core/draw/types";
import type { Vec2 } from "../../core/types";
import type { HostApp } from "../app-types";
import {
  apertureMetres,
  buttonPan,
  currentMap,
  isEditableTarget,
  isInteractiveTarget,
  takeHandlers,
} from "./map-interaction";
import { createDrawOverlay, DEFAULT_DRAWING_SCALE } from "./overlay";

/** Options of a prompt. */
export interface PromptOptions {
  /**
   * What the prompt takes: `"point"` (default) snaps and constrains clicks and makes them the
   * base point; `"object"` passes clicks raw, hides the snap marker and leaves the base point
   * alone; `"text"` ignores clicks and passes typed lines unparsed as `text` input.
   */
  mode?: "point" | "object" | "text";
  /** The value Enter keeps, shown after the options: `"No"` gives `… [Yes/No] <No>`. */
  default?: string;
  /**
   * A one-shot note shown in front of the prompt until the next input, for example
   * `"Some corners were rounded (2)."`.
   */
  note?: string;
}

/** Input passed to {@link Command.onInput}: parsed input, or a raw line in text mode. */
export type CommandInput =
  Exclude<ParsedInput, { kind: "error" }> | { kind: "text"; value: string };

/** Details of a pick passed with {@link Command.onPoint}. */
export interface PickInfo {
  /** The cursor in drawing coordinates before snapping and constraints. */
  raw: Vec2;
  /** Whether Shift was held (removes from a selection). */
  shift: boolean;
}

/** What a running command can do. */
export interface CommandIO {
  /**
   * Shows a prompt on the command line.
   * @param text - The prompt, for example `"Specify next point"`.
   * @param keywords - Options the user may type, shown as `[Close/Undo]`. A digit-led keyword
   *   (`2P`) that is not in this list is refused as invalid input.
   * @param opts - The input mode; point mode unless given.
   */
  prompt(text: string, keywords?: readonly string[], opts?: PromptOptions): void;
  /**
   * Sets the base point that ortho, polar, the status and `@` entries measure from, for example
   * after a command computed a point from a direct distance.
   * @param p - The point, or `null` to clear it.
   */
  setBasePoint(p: Vec2 | null): void;
  /**
   * Shows the rubber-band preview.
   * @param entities - The entities to preview; an empty list clears it.
   */
  preview(entities: readonly NewEntity[]): void;
  /**
   * Highlights entities on the map, for example a selection being gathered; also works from
   * {@link Command.cancel}. The highlight stays after the command ends until changed.
   * @param ids - The entity ids; an empty list clears the highlight.
   */
  highlight(ids: readonly EntityId[]): void;
  /**
   * Applies a change to the drawing as one undo step (`store.apply`).
   * @param next - The new drawing.
   * @param label - The undo label.
   */
  commit(next: Drawing, label: string): void;
  /** The current drawing. */
  readonly drawing: Drawing;
  /**
   * The last point picked or typed, carried over from earlier commands (AutoCAD's last point),
   * or `null`.
   */
  readonly lastPoint: Vec2 | null;
  /**
   * The pick aperture (10 px) in drawing metres at the last cursor position; 1 m while the
   * cursor position is unknown.
   */
  readonly pickTolerance: number;
  /** The drawing scale denominator, for example 500 for 1:500. */
  readonly drawingScale: number;
}

/** A drawing command driven by the controller. */
export interface Command {
  /** The command name, for example `"LINE"`. */
  readonly name: string;
  /**
   * Starts the command; normally shows the first prompt.
   * @param io - The command's input and output.
   * @returns `"done"` to end the command at once, keeping the prompt it showed (for example why
   *   it cannot run); `"continue"` to go on.
   */
  start(io: CommandIO): "continue" | "done";
  /**
   * Receives a picked point in drawing coordinates: snapped or constrained in point mode, raw in
   * object mode.
   * @param p - The point.
   * @param io - The command's input and output.
   * @param info - The raw cursor and the Shift state.
   * @returns `"done"` to end the command; a prompt shown in the same call stays on the line (for
   *   example an inquiry result or why the command ended).
   * @throws DrawOpError to show its message with the prompt; the command keeps running.
   */
  onPoint(p: Vec2, io: CommandIO, info: PickInfo): "continue" | "done";
  /**
   * Receives typed input: exact points (never snapped or constrained), values, keywords or Enter;
   * in text mode the raw line.
   * @param input - The parsed input, never an `error`; `text` in text mode.
   * @param io - The command's input and output.
   * @returns `"done"` to end the command; a prompt shown in the same call stays on the line.
   * @throws DrawOpError to show its message with the prompt; the command keeps running.
   */
  onInput(input: CommandInput, io: CommandIO): "continue" | "done";
  /**
   * Follows the cursor, snapped or constrained, at most once per animation frame.
   * @param p - The cursor in drawing coordinates.
   * @param io - The command's input and output.
   */
  onMove?(p: Vec2, io: CommandIO): void;
  /**
   * Called when the command is cancelled (Esc, another command, a GeoLibre map tool, map loss),
   * and also when it is aborted (the drawing replaced by a project load, the controller
   * disposed): then `io.commit` does nothing, so what the command keeps on cancel is dropped.
   * @param io - The command's input and output.
   */
  cancel?(io: CommandIO): void;
}

/** What the command line and status bar show. */
export interface ControllerStatus {
  /** The prompt, with any error message in front; empty while no command runs. */
  prompt: string;
  /** The snapped or constrained cursor in drawing coordinates, or `null`. */
  cursor: Vec2 | null;
  /** The distance from this command's last point to the cursor, or `null`. */
  length: number | null;
  /** The direction from this command's last point to the cursor, radians in `[0, 2π)`. */
  angle: number | null;
  /** The snap under the cursor, or `null`. */
  snap: SnapHit | null;
  /** Whether ortho is on. */
  ortho: boolean;
  /**
   * What the prompt takes (see {@link PromptOptions.mode}), or `null` while no command runs. The
   * command line submits on Space except in `"text"` mode.
   */
  mode: "point" | "object" | "text" | null;
}

/** Runs drawing commands on the map. */
export interface Controller {
  /**
   * Runs a command, cancelling the one running. Refused, with a prompt saying why, without the
   * 2D map, while a GeoLibre map tool (Identify, feature selection, Geo Editor) owns the map's
   * clicks, or before the drawing has a coordinate system.
   * @param cmd - The command.
   */
  run(cmd: Command): void;
  /** Cancels the running command, if any. */
  cancel(): void;
  /**
   * Tells whether a command is running.
   * @returns `true` while a command runs.
   */
  isRunning(): boolean;
  /**
   * Passes text typed at the command line to the running command; ignored when none runs.
   * @param text - The typed text; empty for Enter.
   */
  submitText(text: string): void;
  /**
   * Returns the current snap and constraint settings.
   * @returns The settings.
   */
  getSnapSettings(): SnapSettings;
  /**
   * Replaces the snap and constraint settings.
   * @param s - The settings.
   */
  setSnapSettings(s: SnapSettings): void;
  /**
   * Turns ortho on or off (the UI's Ortho button; F8 toggles it too).
   * @param on - Whether ortho is on.
   */
  setOrtho(on: boolean): void;
  /**
   * Highlights entities on the map, whether or not a command runs; follows drawing changes.
   * @param ids - The entity ids; an empty list clears the highlight. Unknown ids are ignored.
   */
  highlight(ids: readonly EntityId[]): void;
  /**
   * Shows draggable vertex grips on the map for selected lines and polylines.
   * @param points - Grip positions in drawing coordinates; an empty list clears them.
   * @param active - Optional grip currently being dragged or moved.
   */
  setGrips(points: readonly Vec2[], active?: Vec2 | null): void;
  /**
   * Shows a one-shot note in front of the running command's prompt, until the next input; does
   * nothing while no command runs.
   * @param text - The note, for example `"GeoLibre layers are too large to snap to."`.
   */
  note(text: string): void;
  /**
   * Listens to status changes.
   * @param fn - Called with every new status.
   * @returns The unsubscribe function.
   */
  onStatus(fn: (s: ControllerStatus) => void): () => void;
  /**
   * Aborts the running command (its cancel commits nothing), removes the overlay and stops
   * listening.
   */
  dispose(): void;
}

/** Pick tolerance in metres while the cursor position is unknown. */
const DEFAULT_PICK_TOLERANCE = 1;

/** Message for a digit-led keyword the prompt does not offer. */
const INVALID_INPUT = "Invalid input.";

/** A keyword that starts with a digit, such as `2P`. */
const DIGIT_KEYWORD = /^\d/;

/** Prompt shown when a command is started without the 2D map. */
const NO_MAP_PROMPT = "Drawing needs the 2D map view.";

/** Prompt shown when a command is started before the drawing has a CRS. */
const NO_CRS_PROMPT = "Set the drawing coordinate system first.";

/** The status fields of an idle controller (all but `ortho`). */
const IDLE_STATUS: Omit<ControllerStatus, "ortho"> = {
  prompt: "",
  cursor: null,
  length: null,
  angle: null,
  snap: null,
  mode: null,
};

/** Names of GeoLibre's click-owning map tools, by the id `getActiveMapTool` returns. */
const MAP_TOOL_NAMES: Readonly<Record<string, string>> = {
  identify: "Identify",
  "feature-selection": "feature selection",
  "geo-editor": "Geo Editor",
};

/** The state of one running command. */
interface Session {
  cmd: Command;
  io: CommandIO;
  map: MapLibreMap;
  /** The prompt the command set, with its keywords. */
  base: string;
  /** An error shown in front of the prompt until the next input. */
  message: string | null;
  /** The base point of this command: what ortho, polar and the status measure from. */
  from: Vec2 | null;
  /** What the prompt takes. */
  mode: "point" | "object" | "text";
  /** The keywords of the prompt, upper case. */
  keywords: readonly string[];
  /** The aperture in metres at the last cursor position, or `null` while unknown. */
  pickTolerance: number | null;
  /** How often the command set the base point; tells whether it did while handling an input. */
  baseSets: number;
  /** How often the command showed a prompt; tells whether it did while handling an input. */
  prompts: number;
  /** The latest cursor position in lon/lat, for re-evaluating it. */
  lngLat: { lng: number; lat: number } | null;
  /** Cancels the scheduled mouse-move frame, if one is scheduled. */
  cancelFrame: (() => void) | null;
  /** Disables the taken interaction handlers again (after a style change). */
  reassert: () => void;
  /** Undo the session's listeners and handler changes, in order. */
  cleanups: (() => void)[];
  /** Set when the session is aborted: the command's commits are dropped. */
  aborted: boolean;
}

/**
 * How a session ends: `done` (the command finished), `cancel` (Esc, another command, a map tool,
 * map loss: the command's cancel may commit what it has) or `abort` (a project load, disposal:
 * the command's cancel runs, but commits nothing).
 */
type EndMode = "done" | "cancel" | "abort";

/**
 * Schedules a callback for the next animation frame.
 * @param callback - The callback.
 * @returns A function that cancels it.
 */
function nextFrame(callback: () => void): () => void {
  if ("requestAnimationFrame" in globalThis) {
    const id = globalThis.requestAnimationFrame(callback);
    return () => {
      globalThis.cancelAnimationFrame(id);
    };
  }
  const timer = setTimeout(callback, 16);
  return () => {
    clearTimeout(timer);
  };
}

/**
 * Builds the prompt that refuses drawing while a GeoLibre map tool owns the clicks.
 * @param tool - The id `getActiveMapTool` returned.
 * @returns For example `"Turn off GeoLibre's Identify tool to draw."`.
 */
function toolPrompt(tool: string): string {
  return `Turn off GeoLibre's ${MAP_TOOL_NAMES[tool] ?? tool} tool to draw.`;
}

/**
 * Formats a prompt with its options and default.
 * @param text - The prompt.
 * @param keywords - The options.
 * @param fallback - The value Enter keeps, if any.
 * @returns For example `"Specify next point [Close/Undo]"` or
 *   `"Erase source objects? [Yes/No] <No>"`.
 */
export function formatPrompt(
  text: string,
  keywords: readonly string[] | undefined,
  fallback?: string,
): string {
  const withOptions = keywords && keywords.length > 0 ? `${text} [${keywords.join("/")}]` : text;
  return fallback === undefined ? withOptions : `${withOptions} <${fallback}>`;
}

/**
 * Builds the snap sources of a drawing: every curve entity on a layer that is on.
 * @param d - The drawing.
 * @returns One source per entity, with the entity id.
 */
function drawingSnapSources(d: Drawing): SnapSource[] {
  const on = new Set(d.layers.filter((l) => l.on).map((l) => l.name));
  const sources: SnapSource[] = [];
  for (const e of d.entities) {
    if (!on.has(e.layer)) continue;
    const segs = entitySegments(e);
    if (segs.length > 0) sources.push({ id: e.id, segs });
  }
  return sources;
}

/**
 * Creates the map input controller.
 *
 * While a command runs: left-button map panning, right-button rotation and double-click zoom
 * are off (right or middle drag pans instead) and are restored to the states found when the
 * command ends, is cancelled, the map goes away (`getMap()` returning another map or `null`, the
 * map's `remove`) or the controller is disposed. A map style change (`style.load`) keeps the
 * command: the overlay is drawn again and the handlers are turned off again. Keys, unless typed
 * into a text field: Esc cancels, Enter or Space send an empty input, F8 toggles ortho. The snap
 * aperture is 10 px, converted to metres at the cursor. When the drawing is replaced (a project
 * load) the running command is aborted, committing nothing, and the highlight is cleared. The
 * last point carries over from one
 * command to the next (for `@` entries) until the drawing is replaced or the controller is
 * disposed; ortho, polar, perpendicular and tangent snaps and the status measure only from points
 * of the running command.
 * @param app - The host API; the map comes from `getMap()`.
 * @param store - The drawing store; commands commit through it.
 * @param projector - Converts between lon/lat and the drawing CRS.
 * @param snapSources - Extra geometry to snap to (survey reference, GeoLibre features). The
 *   snap index is rebuilt only when the drawing or the returned array changes, so return the
 *   same array while the sources are unchanged.
 * @param getDrawingScale - The drawing scale denominator, for dimension previews.
 * @returns The controller.
 */
export function createController(
  app: HostApp,
  store: DrawingStore,
  projector: Projector,
  snapSources: () => readonly SnapSource[],
  getDrawingScale: () => number = () => DEFAULT_DRAWING_SCALE,
): Controller {
  const overlay = createDrawOverlay(app, projector, getDrawingScale);
  const listeners = new Set<(s: ControllerStatus) => void>();
  let settings: SnapSettings = DEFAULT_SNAP_SETTINGS;
  let status: ControllerStatus = { ...IDLE_STATUS, ortho: settings.ortho };
  let session: Session | null = null;
  let lastPoint: Vec2 | null = null;
  let highlighted: readonly EntityId[] = [];
  let indexCache: {
    drawing: Drawing;
    extra: readonly SnapSource[];
    index: SnapIndex | null;
  } | null = null;
  let disposed = false;

  const emit = (change: Partial<ControllerStatus>): void => {
    status = { ...status, ...change };
    for (const listener of [...listeners]) listener(status);
  };

  const promptOf = (s: Session): string => (s.message ? `${s.message} ${s.base}` : s.base);

  const measure = (
    cursor: Vec2 | null,
    from: Vec2 | null,
  ): Pick<ControllerStatus, "length" | "angle"> => {
    if (!cursor || !from) return { length: null, angle: null };
    const dx = cursor[0] - from[0];
    const dy = cursor[1] - from[1];
    const angle = Math.atan2(dy, dx);
    return { length: Math.hypot(dx, dy), angle: angle < 0 ? angle + 2 * Math.PI : angle };
  };

  const snapIndex = (): SnapIndex | null => {
    const drawing = store.get();
    let extra: readonly SnapSource[] = [];
    try {
      extra = snapSources();
    } catch (error) {
      console.warn("[GeoLibre CAD] Could not read the snap sources", error);
    }
    if (indexCache?.drawing !== drawing || indexCache.extra !== extra) {
      let index: SnapIndex | null = null;
      try {
        const sources = drawingSnapSources(drawing);
        for (const source of extra) sources.push(source);
        index = buildSnapIndex(sources);
      } catch (error) {
        // Cached as null: snapping stays off, with one warning, until the inputs change.
        console.warn("[GeoLibre CAD] Could not index the geometry to snap to", error);
      }
      indexCache = { drawing, extra, index };
    }
    return indexCache.index;
  };

  /** Ends a session: cancels the command if asked, then restores the map and clears overlays. */
  const end = (s: Session, mode: EndMode): void => {
    if (session !== s) return;
    // Cleared first, so a command that cancels the controller from its cancel() cannot recurse.
    session = null;
    if (mode === "abort") s.aborted = true;
    if (mode !== "done" && s.cmd.cancel) {
      try {
        s.cmd.cancel(s.io);
      } catch (error) {
        console.error("[GeoLibre CAD] Cancelling the command failed", error);
      }
    }
    s.cancelFrame?.();
    s.cancelFrame = null;
    for (const cleanup of s.cleanups.reverse()) {
      try {
        cleanup();
      } catch (error) {
        console.warn("[GeoLibre CAD] Could not restore the map", error);
      }
    }
    overlay.setPreview([], store.get());
    overlay.setSnap(null);
    emit(IDLE_STATUS);
  };

  /** Ends the session when the map it runs on is gone; returns whether it may go on. */
  const mapStillThere = (s: Session): boolean => {
    if (currentMap(app) === s.map) return true;
    end(s, "cancel");
    return false;
  };

  /**
   * Calls into the command: a DrawOpError is shown and the command goes on; any other error is
   * logged and cancels it; `"done"` ends it.
   */
  const step = (s: Session, call: () => "continue" | "done" | undefined): boolean => {
    let result: "continue" | "done" | undefined;
    const prompts = s.prompts;
    try {
      result = call();
    } catch (error) {
      if (error instanceof DrawOpError) {
        if (session === s) {
          s.message = error.message;
          emit({ prompt: promptOf(s) });
        }
        return false;
      }
      console.error(`[GeoLibre CAD] The ${s.cmd.name} command failed`, error);
      end(s, "cancel");
      return false;
    }
    if (result === "done") {
      end(s, "done");
      // A prompt shown while ending (a result, or why the command stopped) stays on the line.
      if (s.prompts !== prompts) emit({ prompt: promptOf(s) });
    }
    return true;
  };

  /**
   * Converts a map position to the picked drawing point: snapped or constrained in point mode,
   * raw in object mode. Returns `null` when the projector gives no finite position.
   */
  const locate = (
    s: Session,
    lngLat: { lng: number; lat: number },
  ): { p: Vec2; raw: Vec2; hit: SnapHit | null } | null => {
    const raw = projector.forward([lngLat.lng, lngLat.lat]);
    if (!Number.isFinite(raw[0]) || !Number.isFinite(raw[1])) return null;
    const tol = apertureMetres(s.map, projector, lngLat, raw);
    if (tol > 0) s.pickTolerance = tol;
    if (s.mode !== "point") return { p: raw, raw, hit: null };
    const index = tol > 0 ? snapIndex() : null;
    const hit = index ? resolveSnap(raw, tol, index.query(raw, tol), settings, s.from) : null;
    if (hit) return { p: hit.p, raw, hit };
    return { p: s.from ? constrain(s.from, raw, settings) : raw, raw, hit: null };
  };

  /** Re-evaluates the latest cursor position: snap marker, onMove and status. */
  const moveFrame = (s: Session): void => {
    s.cancelFrame = null;
    if (session !== s || !s.lngLat || !mapStillThere(s)) return;
    const located = locate(s, s.lngLat);
    if (!located) return;
    const { p, hit } = located;
    overlay.setSnap(hit);
    const onMove = s.cmd.onMove?.bind(s.cmd);
    if (onMove) {
      step(s, () => {
        onMove(p, s.io);
        return undefined;
      });
    }
    if (session === s) emit({ cursor: p, snap: hit, ...measure(p, s.from) });
  };

  const scheduleMove = (s: Session): void => {
    if (s.cancelFrame || !s.lngLat) return;
    s.cancelFrame = nextFrame(() => {
      moveFrame(s);
    });
  };

  const pointTaken = (s: Session, p: Vec2): void => {
    s.from = p;
    lastPoint = p;
  };

  const setOrtho = (on: boolean): void => {
    if (disposed) return;
    if (settings.ortho !== on) settings = { ...settings, ortho: on };
    if (session) scheduleMove(session);
    emit({ ortho: on });
  };

  const showHighlight = (): void => {
    const drawing = store.get();
    const wanted = new Set(highlighted);
    overlay.setSelection(
      drawing.entities.filter((e) => wanted.has(e.id)),
      drawing,
    );
  };

  const setHighlight = (ids: readonly EntityId[]): void => {
    if (disposed) return;
    highlighted = [...ids];
    showHighlight();
  };

  const unsubscribeStore = store.subscribe((_d, change) => {
    if (change === "replace") {
      // A project load: the running command belongs to the drawing that was replaced, and the
      // highlighted ids may name other objects in the new one.
      lastPoint = null;
      if (session) end(session, "abort");
      if (highlighted.length > 0) {
        highlighted = [];
        showHighlight();
      }
    }
    if (highlighted.length > 0) showHighlight();
  });

  const submit = (s: Session, text: string): void => {
    if (session !== s || !mapStillThere(s)) return;
    s.message = null;
    const parsed: ParsedInput | { kind: "text"; value: string } =
      s.mode === "text" ? { kind: "text", value: text } : parseInput(text, lastPoint);
    if (parsed.kind === "error") {
      s.message = parsed.message;
      emit({ prompt: promptOf(s) });
      return;
    }
    if (
      parsed.kind === "keyword" &&
      DIGIT_KEYWORD.test(parsed.value) &&
      !s.keywords.includes(parsed.value)
    ) {
      s.message = INVALID_INPUT;
      emit({ prompt: promptOf(s) });
      return;
    }
    const input: CommandInput = parsed;
    const baseSets = s.baseSets;
    const ok = step(s, () => s.cmd.onInput(input, s.io));
    if (ok && !s.aborted && input.kind === "point" && s.baseSets === baseSets) {
      pointTaken(s, input.p);
    }
    if (session !== s) return;
    emit({ prompt: promptOf(s), ...measure(status.cursor, s.from) });
  };

  /** Hooks the session's map and keyboard listeners up; each pushes its undo. */
  const attach = (s: Session): void => {
    const { map } = s;
    const onClick = (e: MapMouseEvent): void => {
      if (session !== s || s.mode === "text" || !mapStillThere(s)) return;
      s.message = null;
      s.lngLat = { lng: e.lngLat.lng, lat: e.lngLat.lat };
      const located = locate(s, s.lngLat);
      if (!located) return;
      const { p, raw, hit } = located;
      const original = e.originalEvent as MouseEvent | undefined;
      const info: PickInfo = { raw, shift: original?.shiftKey === true };
      const mode = s.mode;
      const baseSets = s.baseSets;
      const ok = step(s, () => s.cmd.onPoint(p, s.io, info));
      if (ok && !s.aborted && mode === "point" && s.baseSets === baseSets) pointTaken(s, p);
      if (session !== s) return;
      emit({ prompt: promptOf(s), cursor: p, snap: hit, ...measure(p, s.from) });
    };
    const onMouseMove = (e: MapMouseEvent): void => {
      if (session !== s) return;
      s.lngLat = { lng: e.lngLat.lng, lat: e.lngLat.lat };
      scheduleMove(s);
    };
    const onGone = (): void => {
      end(s, "cancel");
    };
    const onStyleLoad = (): void => {
      if (session === s) s.reassert();
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (session !== s || ev.defaultPrevented || isEditableTarget(ev.target)) return;
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        end(s, "cancel");
      } else if (
        (ev.key === "Enter" || (ev.key === " " && s.mode !== "text")) &&
        !isInteractiveTarget(ev.target)
      ) {
        ev.preventDefault();
        if (!ev.repeat) submit(s, "");
      } else if (ev.key === "F8") {
        ev.preventDefault();
        if (ev.repeat) return;
        setOrtho(!settings.ortho);
      }
    };
    map.on("click", onClick);
    map.on("mousemove", onMouseMove);
    map.on("style.load", onStyleLoad);
    map.on("remove", onGone);
    s.cleanups.push(() => {
      map.off("click", onClick);
      map.off("mousemove", onMouseMove);
      map.off("style.load", onStyleLoad);
      map.off("remove", onGone);
    });
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", onKey);
      s.cleanups.push(() => {
        window.removeEventListener("keydown", onKey);
      });
    }
    const unsubscribeTool = app.onActiveMapToolChange?.((tool) => {
      if (tool === null || session !== s) return;
      end(s, "cancel");
      emit({ prompt: toolPrompt(tool) });
    });
    if (unsubscribeTool) s.cleanups.push(unsubscribeTool);
    const handlers = takeHandlers(map);
    s.reassert = handlers.reassert;
    s.cleanups.push(handlers.restore);
    if (typeof window !== "undefined") s.cleanups.push(buttonPan(map));
  };

  return {
    run(cmd) {
      if (disposed) return;
      if (session) end(session, "cancel");
      const map = currentMap(app);
      if (!map) {
        emit({ ...IDLE_STATUS, prompt: NO_MAP_PROMPT });
        return;
      }
      let tool: string | null = null;
      try {
        tool = app.getActiveMapTool?.() ?? null;
      } catch (error) {
        console.warn("[GeoLibre CAD] Could not read GeoLibre's active map tool", error);
      }
      if (tool !== null) {
        emit({ ...IDLE_STATUS, prompt: toolPrompt(tool) });
        return;
      }
      if (store.get().crs === null) {
        emit({ ...IDLE_STATUS, prompt: NO_CRS_PROMPT });
        return;
      }
      const io: CommandIO = {
        prompt(text, keywords, opts) {
          if (session !== s) return;
          s.base = formatPrompt(text, keywords, opts?.default);
          s.prompts += 1;
          s.message = opts?.note ?? null;
          s.mode = opts?.mode ?? "point";
          s.keywords = (keywords ?? []).map((k) => k.toUpperCase());
          if (s.mode !== "point") overlay.setSnap(null);
          emit({
            prompt: promptOf(s),
            mode: s.mode,
            ...(s.mode !== "point" ? { snap: null } : {}),
          });
        },
        setBasePoint(p) {
          if (session !== s) return;
          s.from = p;
          s.baseSets += 1;
          lastPoint = p;
          emit(measure(status.cursor, p));
        },
        preview(entities) {
          if (session === s) overlay.setPreview(entities, store.get());
        },
        highlight: setHighlight,
        commit(next, label) {
          if (!s.aborted) store.apply(next, label);
        },
        get drawing() {
          return store.get();
        },
        get lastPoint() {
          return lastPoint;
        },
        get pickTolerance() {
          return s.pickTolerance ?? DEFAULT_PICK_TOLERANCE;
        },
        get drawingScale() {
          return getDrawingScale();
        },
      };
      const s: Session = {
        cmd,
        io,
        map,
        base: cmd.name,
        message: null,
        from: null,
        mode: "point",
        keywords: [],
        pickTolerance: null,
        baseSets: 0,
        prompts: 0,
        lngLat: null,
        cancelFrame: null,
        reassert: () => undefined,
        cleanups: [],
        aborted: false,
      };
      session = s;
      try {
        attach(s);
      } catch (error) {
        console.error("[GeoLibre CAD] Could not take over the map", error);
        end(s, "done");
        return;
      }
      emit({ ...IDLE_STATUS, prompt: promptOf(s), mode: s.mode });
      step(s, () => cmd.start(io));
    },
    cancel() {
      if (session) end(session, "cancel");
    },
    isRunning: () => session !== null,
    submitText(text) {
      if (session) submit(session, text);
    },
    getSnapSettings: () => settings,
    setSnapSettings(s) {
      if (disposed) return;
      const orthoChanged = s.ortho !== settings.ortho;
      settings = s;
      if (session) scheduleMove(session);
      if (orthoChanged) emit({ ortho: s.ortho });
    },
    setOrtho,
    highlight: setHighlight,
    setGrips(points, active = null) {
      if (disposed) return;
      overlay.setGrips(points, active);
    },
    note(text) {
      if (disposed || !session) return;
      session.message = text;
      emit({ prompt: promptOf(session) });
    },
    onStatus(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (session) end(session, "abort");
      unsubscribeStore();
      overlay.dispose();
      listeners.clear();
      lastPoint = null;
      highlighted = [];
    },
  };
}
