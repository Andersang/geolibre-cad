/**
 * Adding converted entities to the import result: ids, the object limit, skipped counts, and
 * arcs, polylines and text carried through an affine map (exact under a similarity,
 * tessellated otherwise).
 * @packageDocumentation
 */

import { bulgeToArc } from "../draw/geom/arc";
import { arcSeg } from "../draw/geom/segments";
import { tessellate } from "../draw/geom/tessellate";
import type { DrawEntity, EntityStyle, PolyVertex } from "../draw/types";
import type { CadColor, Vec2 } from "../types";
import { apply, det, isSimilarity, mapAngle, maxStretch, type Affine } from "./affine";
import { ImportError } from "./import-error";
import type { RawBlock } from "./raw-entity";

/** An entity's resolved layer and style. */
export interface Placement {
  layer: string;
  style: EntityStyle;
}

/** Everything collected while walking the file. */
export interface WalkState {
  /** Block definitions by name. */
  blocks: Record<string, RawBlock | undefined>;
  /** Layers: the LAYER table, then layers first used by entities (ACI 7). */
  layers: { name: string; color: CadColor }[];
  /** Index into `layers` by upper-case name (DXF layer names ignore case). */
  layerIndex: Map<string, number>;
  /** Names of the blocks being exploded, to catch a block that inserts itself. */
  stack: Set<string>;
  /** Chord tolerance in file units. */
  tol: number;
  /** Most entities, and most INSERT cells, before the import is refused. */
  limit: number;
  /** INSERT cells visited so far. */
  cells: number;
  entities: DrawEntity[];
  skipped: Record<string, number>;
  approximate: boolean;
  nextId: number;
}

/**
 * Formats a count with spaces between groups of three digits.
 * @param n - The count.
 * @returns For example `"2 000 000"`.
 */
function grouped(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/**
 * Builds the error for a drawing over the object limit.
 * @param limit - The limit.
 * @returns The error.
 */
export function tooLarge(limit: number): ImportError {
  return new ImportError(
    `This drawing is too large to import (more than ${grouped(limit)} objects after exploding ` +
      "blocks).",
  );
}

/**
 * Gives the next entity id, enforcing the object limit.
 * @param state - The walk state.
 * @returns `"r1"`, `"r2"`, … in the order entities are added.
 * @throws {@link ImportError} When the limit would be exceeded.
 */
export function nextId(state: WalkState): string {
  if (state.entities.length >= state.limit) throw tooLarge(state.limit);
  return `r${String(state.nextId++)}`;
}

/**
 * Counts an entity that is left out.
 * @param state - The walk state.
 * @param key - The DXF type name or reason.
 */
export function skip(state: WalkState, key: string): void {
  const prev = Object.hasOwn(state.skipped, key) ? (state.skipped[key] ?? 0) : 0;
  state.skipped[key] = prev + 1;
}

/**
 * Adds a polyline through mapped points with straight segments.
 * @param state - The walk state.
 * @param where - Layer and style.
 * @param m - The map.
 * @param pts - The points in entity coordinates.
 * @param closed - Whether the polyline is closed.
 * @throws {@link ImportError} When the object limit is exceeded.
 */
export function emitPoints(
  state: WalkState,
  where: Placement,
  m: Affine,
  pts: readonly Vec2[],
  closed: boolean,
): void {
  const vertices: PolyVertex[] = [];
  for (const p of pts) vertices.push({ p: apply(m, p), bulge: 0 });
  const { layer, style } = where;
  state.entities.push({ id: nextId(state), layer, style, type: "polyline", vertices, closed });
}

/**
 * Adds an arc or circle, exactly under a similarity and tessellated otherwise.
 * @param state - The walk state.
 * @param where - Layer and style.
 * @param m - The map.
 * @param c - The centre.
 * @param r - The radius.
 * @param angles - Start and end angles in radians (counter-clockwise), or `null` for a circle.
 * @throws {@link ImportError} When the object limit is exceeded.
 */
export function emitArc(
  state: WalkState,
  where: Placement,
  m: Affine,
  c: Vec2,
  r: number,
  angles: readonly [number, number] | null,
): void {
  if (!(r > 0) || !Number.isFinite(r)) {
    skip(state, angles === null ? "CIRCLE (degenerate)" : "ARC (degenerate)");
    return;
  }
  if (isSimilarity(m)) {
    const { layer, style } = where;
    const cc = apply(m, c);
    const rr = m.identity ? r : r * Math.sqrt(Math.abs(det(m)));
    if (angles === null) {
      state.entities.push({ id: nextId(state), layer, style, type: "circle", c: cc, r: rr });
      return;
    }
    let start = mapAngle(m, angles[0]);
    let end = mapAngle(m, angles[1]);
    if (det(m) < 0) [start, end] = [end, start];
    state.entities.push({ id: nextId(state), layer, style, type: "arc", c: cc, r: rr, start, end });
    return;
  }
  const seg = arcSeg(c, r, angles?.[0] ?? 0, angles?.[1] ?? 0, true);
  const pts = tessellate(seg, state.tol / maxStretch(m));
  if (angles === null) pts.pop();
  state.approximate = true;
  emitPoints(state, where, m, pts, angles === null);
}

/**
 * Adds a polyline with bulges, exactly under a similarity and with bulged segments tessellated
 * otherwise.
 * @param state - The walk state.
 * @param where - Layer and style.
 * @param m - The map.
 * @param pts - The vertices (at least two).
 * @param bulges - The bulge of the segment starting at each vertex.
 * @param closed - Whether the polyline is closed.
 * @throws {@link ImportError} When the object limit is exceeded.
 */
export function emitPolyline(
  state: WalkState,
  where: Placement,
  m: Affine,
  pts: readonly Vec2[],
  bulges: readonly number[],
  closed: boolean,
): void {
  if (isSimilarity(m) || bulges.every((b) => b === 0)) {
    const sign = det(m) < 0 ? -1 : 1;
    const vertices: PolyVertex[] = [];
    pts.forEach((p, i) => {
      vertices.push({ p: apply(m, p), bulge: sign * (bulges[i] ?? 0) });
    });
    const { layer, style } = where;
    state.entities.push({ id: nextId(state), layer, style, type: "polyline", vertices, closed });
    return;
  }
  const tol = state.tol / maxStretch(m);
  const out: Vec2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i] ?? [0, 0];
    out.push(p);
    const q = pts[(i + 1) % n] ?? p;
    const bulge = bulges[i] ?? 0;
    if (bulge === 0 || (!closed && i === n - 1)) continue;
    const curve = tessellate(bulgeToArc(p, q, bulge), tol);
    for (let k = 1; k + 1 < curve.length; k++) out.push(curve[k] ?? p);
    state.approximate = true;
  }
  emitPoints(state, where, m, out, closed);
}

/**
 * Adds a text, carrying its insertion point, direction and height through the map.
 * @param state - The walk state.
 * @param where - Layer and style.
 * @param m - The map.
 * @param at - The insertion point.
 * @param height - The text height.
 * @param rotation - The rotation in radians.
 * @param text - The plain text.
 * @throws {@link ImportError} When the object limit is exceeded.
 */
export function emitText(
  state: WalkState,
  where: Placement,
  m: Affine,
  at: Vec2,
  height: number,
  rotation: number,
  text: string,
): void {
  let h = height;
  if (!m.identity) {
    const ux = -Math.sin(rotation);
    const uy = Math.cos(rotation);
    h = height * Math.hypot(m.a * ux + m.b * uy, m.d * ux + m.e * uy);
  }
  state.entities.push({
    id: nextId(state),
    layer: where.layer,
    style: where.style,
    type: "text",
    at: apply(m, at),
    height: h,
    rotation: mapAngle(m, rotation),
    text,
  });
}
