/**
 * Vertex grip editing for selected lines and polylines: displays vertex grips when idle, lets the
 * user drag a grip directly or click it to place the vertex with snapping, ortho, polar tracking
 * and typed coordinates, and commits each edit as one undo step.
 * @packageDocumentation
 */

import type { Map as MapLibreMap } from "maplibre-gl";
import type { Projector } from "../../core/crs/projector";
import { DrawOpError } from "../../core/draw/errors";
import { EPS, nearPt } from "../../core/draw/geom/eps";
import {
  entityGripPoints,
  moveEntityVertices,
  stripId,
  type VertexRef,
} from "../../core/draw/ops/basic";
import type { DrawingStore } from "../../core/draw/store";
import type { Drawing, EntityId } from "../../core/draw/types";
import type { Vec2 } from "../../core/types";
import type { HostApp } from "../app-types";
import { directDistance, fail, INVALID_INPUT } from "./commands/common";
import type { Command, CommandIO, Controller } from "./controller";
import { apertureMetres, currentMap } from "./map-interaction";
import type { Selection } from "./selection";

/** Maximum number of vertex grip markers shown at once. */
export const MAX_GRIPS = 500;

/** Pointer travel in pixels before a grip press counts as a drag. */
export const DRAG_THRESHOLD_PX = 4;

/** Undo label for a grip vertex move. */
const MOVE_VERTEX_LABEL = "Move vertex";

/** Prompt shown while moving a vertex grip. */
const PROMPT_TEXT = "Specify new vertex point";

/** One grip reference paired with its drawing-space position. */
export interface PositionedGrip extends VertexRef {
  p: Vec2;
}

/** What grip editing reads and drives. */
export interface GripsDeps {
  /** The drawing store. */
  store: DrawingStore;
  /** The active selection. */
  selection: Selection;
  /** The drawing controller. */
  controller: Controller;
  /** Converts lon/lat to the drawing CRS. */
  projector: Projector;
  /**
   * Tells whether a GeoLibre map tool owns the map.
   * @returns `true` while one is active.
   */
  mapToolActive(): boolean;
}

/** Handle returned by {@link bindGrips}. */
export interface GripsBinding {
  /**
   * Tells whether grip editing currently owns the active press/click so pick-first selection
   * leaves the selection untouched.
   * @returns `true` during a grip drag or while suppressing the matching click.
   */
  ownsClick(): boolean;
  /** Stops listening and clears grip markers. */
  dispose(): void;
}

/** Command handle returned by {@link createMoveGripCommand}. */
export interface MoveGripCommand extends Command {
  /**
   * Commits at the latest cursor point seen by `onMove` (used on drag release), falling back to
   * `fallback` when the drag ended before an animation frame updated `onMove`.
   * @param fallback - Optional release point in drawing coordinates.
   * @returns `true` when the edit finished (committed or no-op); `false` if a `DrawOpError`
   *   kept the command active so the user can pick another point.
   */
  finishAtCursor(fallback?: Vec2 | null): boolean;
  /** Stops suppressing the initial click once the press's own click event has passed. */
  clearInitialClick(): void;
}

/**
 * Collects unique displayed grip points and all underlying vertex refs for selected unlocked
 * lines and polylines on visible layers.
 * @param d - The drawing.
 * @param selectedIds - The selected entity ids.
 * @returns The deduplicated grip points (capped at {@link MAX_GRIPS}) and all matching refs.
 */
export function collectGrips(
  d: Drawing,
  selectedIds: readonly EntityId[],
): { points: Vec2[]; refs: PositionedGrip[] } {
  if (selectedIds.length === 0) return { points: [], refs: [] };
  const wanted = new Set(selectedIds);
  const editableLayers = new Set(d.layers.filter((l) => l.on && !l.locked).map((l) => l.name));
  const points: Vec2[] = [];
  const refs: PositionedGrip[] = [];

  for (const e of d.entities) {
    if (!wanted.has(e.id) || !editableLayers.has(e.layer)) continue;
    const pts = entityGripPoints(e);
    for (let index = 0; index < pts.length; index++) {
      const p = pts[index];
      if (!p) continue;
      refs.push({ id: e.id, index, p });
      const exists = points.some((existing) => nearPt(existing, p, EPS));
      if (!exists && points.length < MAX_GRIPS) points.push(p);
    }
  }
  return { points, refs };
}

/**
 * Finds the nearest displayed grip point within a tolerance in metres.
 * @param points - Available grip positions.
 * @param p - The pointer position in drawing coordinates.
 * @param tol - Maximum distance in metres.
 * @returns The matched grip point, or `null` when none is within `tol`.
 */
export function findGripAt(points: readonly Vec2[], p: Vec2, tol: number): Vec2 | null {
  let best: Vec2 | null = null;
  let bestDist = tol;
  for (const q of points) {
    const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (dist <= bestDist) {
      bestDist = dist;
      best = q;
    }
  }
  return best;
}

/**
 * Returns every vertex ref coincident (within {@link EPS}) with a grip position.
 * @param refs - Candidate positioned refs.
 * @param at - The clicked grip position.
 * @returns Matching refs.
 */
export function gripRefsAt(refs: readonly PositionedGrip[], at: Vec2): VertexRef[] {
  return refs.filter((r) => nearPt(r.p, at, EPS)).map(({ id, index }) => ({ id, index }));
}

/**
 * Creates the command that moves one or more coincident vertices from `from` to a destination
 * point (via drag release, map click, typed coordinates, or direct distance).
 * @param refs - The vertices to move together.
 * @param from - The original vertex position.
 * @param opts - Optional click suppression and teardown callback.
 * @returns The command.
 */
export function createMoveGripCommand(
  refs: readonly VertexRef[],
  from: Vec2,
  opts: { suppressInitialClick?: boolean; onEnd?: () => void } = {},
): MoveGripCommand {
  const affectedIds = new Set(refs.map((r) => r.id));
  let lastIo: CommandIO | null = null;
  let lastCursor: Vec2 | null = null;
  let suppressClick = opts.suppressInitialClick === true;
  let ended = false;

  const finish = (): void => {
    if (ended) return;
    ended = true;
    lastIo = null;
    opts.onEnd?.();
  };

  const commitPoint = (io: CommandIO, to: Vec2): "done" => {
    if (!nearPt(to, from, EPS)) {
      const next = moveEntityVertices(io.drawing, refs, to);
      if (next !== io.drawing) io.commit(next, MOVE_VERTEX_LABEL);
    }
    io.preview([]);
    finish();
    return "done";
  };

  return {
    name: "MOVE VERTEX",
    start(io) {
      lastIo = io;
      lastCursor = from;
      io.setBasePoint(from);
      io.prompt(PROMPT_TEXT);
      return "continue";
    },
    onMove(p, io) {
      lastIo = io;
      lastCursor = p;
      try {
        const next = moveEntityVertices(io.drawing, refs, p);
        const preview = next.entities.filter((e) => affectedIds.has(e.id)).map(stripId);
        io.preview(preview);
      } catch (error) {
        if (error instanceof DrawOpError) {
          io.preview([]);
          return;
        }
        throw error;
      }
    },
    onPoint(p, io) {
      if (suppressClick) {
        suppressClick = false;
        return "continue";
      }
      return commitPoint(io, p);
    },
    onInput(input, io) {
      if (input.kind === "point") return commitPoint(io, input.p);
      if (input.kind === "distance")
        return commitPoint(io, directDistance(from, lastCursor, input.value));
      if (input.kind === "empty") {
        io.preview([]);
        finish();
        return "done";
      }
      throw fail(INVALID_INPUT);
    },
    cancel(io) {
      io.preview([]);
      finish();
    },
    finishAtCursor(fallback = null) {
      const io = lastIo;
      const to =
        lastCursor && !nearPt(lastCursor, from, EPS) ? lastCursor : (fallback ?? lastCursor);
      if (!io || !to) return true;
      try {
        commitPoint(io, to);
        return true;
      } catch (error) {
        if (error instanceof DrawOpError) {
          suppressClick = false;
          io.prompt(PROMPT_TEXT, undefined, { note: error.message });
          return false;
        }
        throw error;
      }
    },
    clearInitialClick() {
      suppressClick = false;
    },
  };
}

/**
 * Binds vertex grip display, hover cursor feedback, and drag/click editing to the host map.
 * @param app - The host API; the map comes from `getMap()`.
 * @param deps - Store, selection, controller, projector, and map tool check.
 * @returns Binding handle with `ownsClick()` and `dispose()`.
 */
export function bindGrips(app: HostApp, deps: GripsDeps): GripsBinding {
  const { store, selection, controller, projector } = deps;
  let points: Vec2[] = [];
  let refs: PositionedGrip[] = [];
  let activePoint: Vec2 | null = null;
  let attached: MapLibreMap | null = null;
  let container: HTMLElement | null = null;
  let hoverCursorSet = false;
  let owningClick = false;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let dragCleanup: (() => void) | null = null;
  let gripRunning = false;
  let disposed = false;

  const setCursor = (move: boolean): void => {
    const map = attached;
    if (!map) return;
    let canvas: HTMLCanvasElement;
    try {
      canvas = map.getCanvas();
    } catch {
      return;
    }
    if (move && !hoverCursorSet) {
      canvas.style.cursor = "move";
      hoverCursorSet = true;
    } else if (!move && hoverCursorSet) {
      canvas.style.cursor = "";
      hoverCursorSet = false;
    }
  };

  const clearOwnsLater = (): void => {
    if (releaseTimer !== null) clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      owningClick = false;
    }, 0);
  };

  const refresh = (): void => {
    if (disposed) return;
    attach();
    if (gripRunning && activePoint) {
      controller.setGrips(points, activePoint);
      return;
    }
    if (controller.isRunning() || deps.mapToolActive()) {
      points = [];
      refs = [];
      setCursor(false);
      controller.setGrips([]);
      return;
    }
    const collected = collectGrips(store.get(), selection.ids());
    points = collected.points;
    refs = collected.refs;
    if (points.length === 0) setCursor(false);
    controller.setGrips(points, null);
  };

  const projectClient = (map: MapLibreMap, clientX: number, clientY: number): Vec2 | null => {
    const box = map.getCanvasContainer().getBoundingClientRect();
    const lngLat = map.unproject([clientX - box.left, clientY - box.top]);
    const p = projector.forward([lngLat.lng, lngLat.lat]);
    return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p : null;
  };

  const hitAtClient = (map: MapLibreMap, clientX: number, clientY: number): Vec2 | null => {
    if (points.length === 0) return null;
    const box = map.getCanvasContainer().getBoundingClientRect();
    const lngLat = map.unproject([clientX - box.left, clientY - box.top]);
    const p = projector.forward([lngLat.lng, lngLat.lat]);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    const tol = apertureMetres(map, projector, { lng: lngLat.lng, lat: lngLat.lat }, p);
    if (tol <= 0) return null;
    return findGripAt(points, p, tol);
  };

  const onHoverMove = (ev: MouseEvent): void => {
    if (disposed || gripRunning || controller.isRunning() || deps.mapToolActive() || !attached) {
      setCursor(false);
      return;
    }
    setCursor(hitAtClient(attached, ev.clientX, ev.clientY) !== null);
  };

  const onMouseDown = (ev: MouseEvent): void => {
    if (disposed || ev.button !== 0 || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (gripRunning || controller.isRunning() || deps.mapToolActive()) return;
    const map = attached;
    if (!map) return;
    const hit = hitAtClient(map, ev.clientX, ev.clientY);
    if (!hit) return;

    const matchedRefs = gripRefsAt(refs, hit);
    if (matchedRefs.length === 0) return;

    ev.preventDefault();
    ev.stopPropagation();
    owningClick = true;
    gripRunning = true;
    activePoint = hit;
    setCursor(false);
    controller.setGrips(points, hit);

    const startX = ev.clientX;
    const startY = ev.clientY;
    let moved = false;

    const stopDrag = (): void => {
      dragCleanup?.();
      dragCleanup = null;
    };

    const cmd = createMoveGripCommand(matchedRefs, hit, {
      suppressInitialClick: true,
      onEnd() {
        stopDrag();
        gripRunning = false;
        activePoint = null;
        clearOwnsLater();
        refresh();
      },
    });

    const onDragMove = (moveEv: MouseEvent): void => {
      if (
        !moved &&
        Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) > DRAG_THRESHOLD_PX
      ) {
        moved = true;
      }
    };

    const onDragUp = (upEv: MouseEvent): void => {
      stopDrag();
      if (moved) {
        const fallback = projectClient(map, upEv.clientX, upEv.clientY);
        const done = cmd.finishAtCursor(fallback);
        if (done && controller.isRunning()) controller.cancel();
      } else {
        setTimeout(() => {
          cmd.clearInitialClick();
        }, 0);
        clearOwnsLater();
      }
    };

    window.addEventListener("mousemove", onDragMove, true);
    window.addEventListener("mouseup", onDragUp, true);
    dragCleanup = () => {
      window.removeEventListener("mousemove", onDragMove, true);
      window.removeEventListener("mouseup", onDragUp, true);
    };

    controller.run(cmd);
    if (!controller.isRunning()) {
      stopDrag();
      gripRunning = false;
      activePoint = null;
      clearOwnsLater();
      refresh();
    }
  };

  const detach = (): void => {
    setCursor(false);
    if (container) {
      container.removeEventListener("mousedown", onMouseDown, true);
      container.removeEventListener("mousemove", onHoverMove);
      container = null;
    }
    if (attached) {
      attached.off("remove", detach);
      attached = null;
    }
  };

  const attach = (): void => {
    const map = currentMap(app);
    if (map === attached) return;
    detach();
    if (!map) return;
    try {
      const box = map.getCanvasContainer();
      box.addEventListener("mousedown", onMouseDown, true);
      box.addEventListener("mousemove", onHoverMove);
      map.on("remove", detach);
      attached = map;
      container = box;
    } catch {
      detach();
    }
  };

  let wasRunning = controller.isRunning();
  const unsubscribeStatus = controller.onStatus((s) => {
    const running = s.mode !== null;
    if (running !== wasRunning) {
      wasRunning = running;
      refresh();
    }
  });
  const unsubscribeSelection = selection.subscribe(refresh);
  const unsubscribeStore = store.subscribe(refresh);
  const unsubscribeTool = app.onActiveMapToolChange?.(refresh);

  attach();
  refresh();

  return {
    ownsClick: () => owningClick || gripRunning,
    dispose() {
      if (disposed) return;
      disposed = true;
      dragCleanup?.();
      dragCleanup = null;
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      releaseTimer = null;
      owningClick = false;
      gripRunning = false;
      activePoint = null;
      unsubscribeTool?.();
      unsubscribeStore();
      unsubscribeSelection();
      unsubscribeStatus();
      detach();
      controller.setGrips([]);
    },
  };
}
