/**
 * The selection: which entities the modify commands act on, and picking entities by click,
 * window or crossing.
 * @packageDocumentation
 */

import { CHORD_TOL_M } from "../../core/cad/constants";
import { intersectSegs } from "../../core/draw/geom/intersect";
import { entityBounds, segBounds } from "../../core/draw/geom/measure";
import { entitySegments, loopSegments, type Seg } from "../../core/draw/geom/segments";
import { tessellate } from "../../core/draw/geom/tessellate";
import type { DrawingStore } from "../../core/draw/store";
import type { DrawEntity, Drawing, EntityId } from "../../core/draw/types";
import { pointInRings } from "../../core/geom/point-in-polygon";
import type { Vec2 } from "../../core/types";
import { pickEntity } from "./commands/pick";

/** Estimated text width per character, as a share of the text height. */
const TEXT_WIDTH_PER_CHAR = 0.6;

/** The selected entities. */
export interface Selection {
  /**
   * Gives the selected ids, in the order they were selected, without mutating state.
   * @returns The ids.
   */
  ids(): readonly EntityId[];
  /**
   * Drops selected ids no longer present in the drawing or on hidden layers, notifying listeners
   * only when something was removed.
   */
  prune(): void;
  /**
   * Replaces the selection and notifies the listeners.
   * @param ids - The ids; duplicates are dropped.
   */
  set(ids: readonly EntityId[]): void;
  /** Empties the selection and notifies the listeners. */
  clear(): void;
  /**
   * Listens to selection changes: `set`, `clear` and `prune`.
   * @param fn - Called with the new ids.
   * @returns The unsubscribe function.
   */
  subscribe(fn: (ids: readonly EntityId[]) => void): () => void;
}

/**
 * Empties a selection whenever the store's drawing is replaced (a project load): the ids name
 * objects of the drawing that was replaced, and the loaded one may reuse them.
 * @param store - The drawing store.
 * @param selection - The selection over that store's drawing.
 * @returns The unsubscribe function.
 */
export function clearSelectionOnReplace(store: DrawingStore, selection: Selection): () => void {
  return store.subscribe((_d, change) => {
    if (change === "replace") selection.clear();
  });
}

/**
 * Creates an empty selection. Reading `ids()` is pure; call `prune()` (for example from a store
 * subscriber) to remove ids of entities that left the drawing or moved onto hidden layers.
 * @param drawing - Gives the current drawing.
 * @returns The selection.
 */
export function createSelection(drawing: () => Drawing): Selection {
  let current: EntityId[] = [];
  const listeners = new Set<(ids: readonly EntityId[]) => void>();
  const notify = (): void => {
    const ids = [...current];
    for (const fn of [...listeners]) fn(ids);
  };
  return {
    ids: () => [...current],
    prune() {
      if (current.length === 0) return;
      const d = drawing();
      const visible = new Set(d.layers.filter((l) => l.on).map((l) => l.name));
      const present = new Set(d.entities.filter((e) => visible.has(e.layer)).map((e) => e.id));
      const kept = current.filter((id) => present.has(id));
      if (kept.length !== current.length) {
        current = kept;
        notify();
      }
    },
    set(ids) {
      current = [...new Set(ids)];
      notify();
    },
    clear() {
      current = [];
      notify();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/**
 * Estimates a text's width: `0.6 × height` per character (code point).
 * @param e - The text entity.
 * @returns The width in metres.
 */
function textWidth(e: Extract<DrawEntity, { type: "text" }>): number {
  return TEXT_WIDTH_PER_CHAR * e.height * Array.from(e.text).length;
}

/**
 * Gives the corners of a text's estimated box: `0.6 × height` wide per character, one height
 * high, from the insertion point (bottom left) and turned by the text rotation.
 * @param e - The text entity.
 * @returns The corners, counter-clockwise from the insertion point.
 */
function textCorners(e: Extract<DrawEntity, { type: "text" }>): Vec2[] {
  const w = textWidth(e);
  const h = e.height;
  const cos = Math.cos(e.rotation);
  const sin = Math.sin(e.rotation);
  const local: Vec2[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  return local.map(([x, y]) => [e.at[0] + x * cos - y * sin, e.at[1] + x * sin + y * cos]);
}

/**
 * Joins points into the closed ring of line segments through them.
 * @param pts - The points.
 * @returns The segments.
 */
function ring(pts: readonly Vec2[]): Seg[] {
  const segs: Seg[] = [];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    if (b) segs.push({ kind: "line", a, b });
  });
  return segs;
}

/**
 * Gives the geometry an entity is picked and window-selected by: its segments, a text's
 * estimated box, or the box around a dimension's defining points and text position.
 * @param e - The entity.
 * @returns The segments; none for a polyline without vertices.
 */
function selectionOutline(e: DrawEntity): Seg[] {
  if (e.type === "text") return ring(textCorners(e));
  if (e.type === "dimension") {
    const { min, max } = entityBounds(e);
    return ring([min, [max[0], min[1]], max, [min[0], max[1]]]);
  }
  return entitySegments(e);
}

/** Options of {@link pickAt} and {@link pickWindow}. */
export interface PickSetOptions {
  /** Whether entities on locked layers are found too (cutting edges); off by default. */
  includeLocked?: boolean;
}

/**
 * Finds the entity under a click: the nearest within the tolerance, on layers that are on and,
 * unless asked otherwise, unlocked. Text is found near its estimated box, dimensions near the
 * box around their points.
 * @param d - The drawing.
 * @param p - The click in drawing coordinates.
 * @param tol - The largest distance in metres.
 * @param opts - Whether locked layers count.
 * @returns The entity id, or `null` when none is near enough.
 */
export function pickAt(
  d: Drawing,
  p: Vec2,
  tol: number,
  opts: PickSetOptions = {},
): EntityId | null {
  const skipLocked = opts.includeLocked !== true;
  const edgeHit = pickEntity(d, p, tol, { skipLocked, segments: selectionOutline });
  if (edgeHit) return edgeHit.entity.id;
  // Fall back to interior click testing for hatch entities (topmost first).
  const usable = new Set(
    d.layers.filter((l) => l.on && !(skipLocked && l.locked)).map((l) => l.name),
  );
  for (let i = d.entities.length - 1; i >= 0; i--) {
    const e = d.entities[i];
    if (e?.type !== "hatch" || !usable.has(e.layer)) continue;
    const rings = e.loops.map((loop) => {
      const pts: Vec2[] = [];
      for (const seg of loopSegments(loop)) {
        const run = tessellate(seg, CHORD_TOL_M);
        for (const q of run.slice(pts.length === 0 ? 0 : 1)) pts.push(q);
      }
      return pts;
    });
    if (pointInRings(p, rings)) return e.id;
  }
  return null;
}

/** An axis-aligned rectangle. */
interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Tells whether a point lies in a rectangle, edges included.
 * @param r - The rectangle.
 * @param p - The point.
 * @returns `true` when inside or on an edge.
 */
function inRect(r: Rect, p: Vec2): boolean {
  return p[0] >= r.minX && p[0] <= r.maxX && p[1] >= r.minY && p[1] <= r.maxY;
}

/**
 * Tells whether a point lies in a text's estimated box.
 * @param e - The text entity.
 * @param p - The point.
 * @returns `true` when inside or on an edge.
 */
function inTextBox(e: Extract<DrawEntity, { type: "text" }>, p: Vec2): boolean {
  const dx = p[0] - e.at[0];
  const dy = p[1] - e.at[1];
  const x = dx * Math.cos(e.rotation) + dy * Math.sin(e.rotation);
  const y = -dx * Math.sin(e.rotation) + dy * Math.cos(e.rotation);
  return x >= 0 && x <= textWidth(e) && y >= 0 && y <= e.height;
}

/**
 * Tells whether an entity touches a rectangle: an outline end inside it, an outline segment
 * crossing an edge, or (text, which counts as filled) the rectangle inside the text box.
 * @param e - The entity.
 * @param outline - Its outline.
 * @param r - The rectangle.
 * @returns `true` when they touch.
 */
function touches(e: DrawEntity, outline: readonly Seg[], r: Rect): boolean {
  const edges = ring([
    [r.minX, r.minY],
    [r.maxX, r.minY],
    [r.maxX, r.maxY],
    [r.minX, r.maxY],
  ]);
  for (const s of outline) {
    if (inRect(r, s.a) || inRect(r, s.b)) return true;
    for (const edge of edges) if (intersectSegs(s, edge).length > 0) return true;
  }
  return e.type === "text" && inTextBox(e, [r.minX, r.minY]);
}

/**
 * Selects entities by a rectangle from corner `a` to corner `b`, on layers that are on and,
 * unless asked otherwise, unlocked. Dragged left to right (`b` not left of `a`) it is a window
 * and takes entities lying fully inside; right to left it is a crossing and also takes entities
 * touching it. Curves use their exact geometry, text an estimated box (`0.6 × height` per
 * character, turned with the text), dimensions the box around their defining points and text
 * position.
 * @param d - The drawing.
 * @param a - The first corner.
 * @param b - The opposite corner.
 * @param opts - Whether locked layers count.
 * @returns The ids, in drawing order.
 */
export function pickWindow(d: Drawing, a: Vec2, b: Vec2, opts: PickSetOptions = {}): EntityId[] {
  const lockedToo = opts.includeLocked === true;
  const usable = new Set(
    d.layers.filter((l) => l.on && (lockedToo || !l.locked)).map((l) => l.name),
  );
  const crossing = b[0] < a[0];
  const r: Rect = {
    minX: Math.min(a[0], b[0]),
    minY: Math.min(a[1], b[1]),
    maxX: Math.max(a[0], b[0]),
    maxY: Math.max(a[1], b[1]),
  };
  const ids: EntityId[] = [];
  for (const e of d.entities) {
    if (!usable.has(e.layer)) continue;
    const outline = selectionOutline(e);
    if (outline.length === 0) continue;
    const inside = outline.every((s) => {
      const box = segBounds(s);
      return inRect(r, [box.minX, box.minY]) && inRect(r, [box.maxX, box.maxY]);
    });
    if (inside || (crossing && touches(e, outline, r))) ids.push(e.id);
  }
  return ids;
}
