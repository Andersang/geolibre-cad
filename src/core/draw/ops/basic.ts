/**
 * Basic modify operations on a drawing: move, rotate, scale, mirror (one similarity transform),
 * copy, delete, explode, join and set properties. Every operation is pure and refuses entities
 * on locked layers.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { normAngle } from "../geom/angle";
import { EPS, nearPt } from "../geom/eps";
import type { Seg } from "../geom/segments";
import { entitySegments, reverseSeg, segEnd, segmentsToPolyline, segStart } from "../geom/segments";
import type { Similarity } from "../geom/transform";
import { applyToEntity } from "../geom/transform";
import { replaceEntities } from "../model";
import type { DrawEntity, Drawing, EntityId, NewEntity } from "../types";

const NOT_CONNECTED = "These objects do not connect end to end.";

/**
 * Removes the id from an entity.
 * @param e - The entity.
 * @returns The entity without its id.
 */
export function stripId(e: DrawEntity): NewEntity {
  const copy: Partial<DrawEntity> = { ...e };
  delete copy.id;
  return copy as NewEntity;
}

/**
 * Finds the entities with the given ids and refuses any on a locked layer (shared by every modify
 * operation).
 * @param d - The drawing.
 * @param ids - The entity ids; unknown ids are ignored.
 * @returns The entities, in the order of `ids` (duplicates dropped).
 * @throws {@link DrawOpError} When an entity is on a locked layer.
 */
export function selectUnlocked(d: Drawing, ids: readonly EntityId[]): DrawEntity[] {
  const byId = new Map(d.entities.map((e) => [e.id, e]));
  const locked = new Set(d.layers.filter((l) => l.locked).map((l) => l.name));
  const seen = new Set<EntityId>();
  const picked: DrawEntity[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = byId.get(id);
    if (!e) continue;
    if (locked.has(e.layer)) throw new DrawOpError(`The layer ${e.layer} is locked.`);
    picked.push(e);
  }
  return picked;
}

/**
 * Transforms entities in place (move, rotate, scale or mirror); ids are kept.
 * @param d - The drawing.
 * @param ids - The entities to transform.
 * @param t - The similarity transform.
 * @returns The new drawing.
 * @throws {@link DrawOpError} When an entity is on a locked layer.
 */
export function moveEntities(d: Drawing, ids: readonly EntityId[], t: Similarity): Drawing {
  const picked = new Set(selectUnlocked(d, ids).map((e) => e.id));
  return { ...d, entities: d.entities.map((e) => (picked.has(e.id) ? applyToEntity(e, t) : e)) };
}

/**
 * Adds transformed copies of entities, leaving the originals.
 * @param d - The drawing.
 * @param ids - The entities to copy.
 * @param t - The similarity transform applied to each copy.
 * @returns The new drawing and the ids of the copies.
 * @throws {@link DrawOpError} When an entity is on a locked layer.
 */
export function copyEntities(
  d: Drawing,
  ids: readonly EntityId[],
  t: Similarity,
): { drawing: Drawing; ids: EntityId[] } {
  const copies = selectUnlocked(d, ids).map((e) => stripId(applyToEntity(e, t)));
  return replaceEntities(d, [], copies);
}

/**
 * Deletes entities.
 * @param d - The drawing.
 * @param ids - The entities to delete.
 * @returns The new drawing.
 * @throws {@link DrawOpError} When an entity is on a locked layer.
 */
export function deleteEntities(d: Drawing, ids: readonly EntityId[]): Drawing {
  const picked = selectUnlocked(d, ids);
  return replaceEntities(
    d,
    picked.map((e) => e.id),
    [],
  ).drawing;
}

/**
 * Gives an entity's layer and style, for an entity derived from it.
 * @param e - The source entity.
 * @returns The layer and style.
 */
export function baseOf(e: DrawEntity): Pick<DrawEntity, "layer" | "style"> {
  return { layer: e.layer, style: e.style };
}

/**
 * Turns a segment into a line or arc entity (a clockwise arc swaps its angles).
 * @param s - The segment.
 * @param like - The entity whose layer and style the result takes.
 * @returns The new entity.
 */
export function segToEntity(s: Seg, like: DrawEntity): NewEntity {
  const base = baseOf(like);
  if (s.kind === "line") return { ...base, type: "line", a: s.a, b: s.b };
  const [start, end] = s.ccw ? [s.start, s.end] : [s.end, s.start];
  return { ...base, type: "arc", c: s.c, r: s.r, start: normAngle(start), end: normAngle(end) };
}

/**
 * Explodes polylines into lines and arcs; other entities are left unchanged.
 * @param d - The drawing.
 * @param ids - The entities to explode.
 * @returns The new drawing and the ids of the pieces.
 * @throws {@link DrawOpError} When an entity is on a locked layer.
 */
export function explodeEntities(
  d: Drawing,
  ids: readonly EntityId[],
): { drawing: Drawing; ids: EntityId[] } {
  const polylines = selectUnlocked(d, ids).filter((e) => e.type === "polyline");
  const pieces: NewEntity[] = [];
  const removed: EntityId[] = [];
  for (const e of polylines) {
    const segs = entitySegments(e);
    if (segs.length === 0) continue;
    removed.push(e.id);
    for (const s of segs) pieces.push(segToEntity(s, e));
  }
  return replaceEntities(d, removed, pieces);
}

/**
 * Tells whether two points are within {@link EPS}.
 * @param a - The first point.
 * @param b - The second point.
 * @returns `true` when the distance is at most the tolerance.
 */
function meets(a: Vec2, b: Vec2): boolean {
  return nearPt(a, b, EPS);
}

/**
 * Reverses a chain of segments.
 * @param chain - The chain.
 * @returns The chain running the other way.
 */
function reverseChain(chain: readonly Seg[]): Seg[] {
  return chain.map(reverseSeg).reverse();
}

/**
 * Gives the two end points of a non-empty chain.
 * @param chain - The chain.
 * @returns The start and end points.
 * @throws {@link DrawOpError} When the chain is empty.
 */
function chainEnds(chain: readonly Seg[]): [Vec2, Vec2] {
  const head = chain[0];
  const tail = chain[chain.length - 1];
  if (!head || !tail) throw new DrawOpError(NOT_CONNECTED);
  return [segStart(head), segEnd(tail)];
}

/**
 * Gives the segments of an entity that can be joined.
 * @param e - The entity.
 * @returns Its open chain of segments.
 * @throws {@link DrawOpError} When the entity is not an open line, arc or polyline.
 */
function joinableChain(e: DrawEntity): Seg[] {
  const ok = e.type === "line" || e.type === "arc" || (e.type === "polyline" && !e.closed);
  const segs = ok ? entitySegments(e) : [];
  if (segs.length === 0) throw new DrawOpError(NOT_CONNECTED);
  return segs;
}

/**
 * Joins lines, arcs and open polylines that meet end to end, in any order and orientation, into
 * one polyline; closed when the final end meets the start. The result takes the layer and style
 * of the first entity.
 * @param d - The drawing.
 * @param ids - The entities to join (at least two).
 * @returns The new drawing and the id of the joined polyline.
 * @throws {@link DrawOpError} When an entity is on a locked layer, or the objects do not connect
 * end to end within {@link EPS}.
 */
export function joinEntities(
  d: Drawing,
  ids: readonly EntityId[],
): { drawing: Drawing; id: EntityId } {
  const picked = selectUnlocked(d, ids);
  const first = picked[0];
  if (!first || picked.length < 2) throw new DrawOpError(NOT_CONNECTED);
  const rest = picked.slice(1).map(joinableChain);
  let chain = joinableChain(first);
  while (rest.length > 0) {
    const [head, tail] = chainEnds(chain);
    const at = rest.findIndex((c) => {
      const [cs, ce] = chainEnds(c);
      return meets(tail, cs) || meets(tail, ce) || meets(head, cs) || meets(head, ce);
    });
    const piece = rest[at];
    if (!piece) throw new DrawOpError(NOT_CONNECTED);
    rest.splice(at, 1);
    const [ps, pe] = chainEnds(piece);
    if (meets(tail, ps)) chain = [...chain, ...piece];
    else if (meets(tail, pe)) chain = [...chain, ...reverseChain(piece)];
    else if (meets(head, pe)) chain = [...piece, ...chain];
    else chain = [...reverseChain(piece), ...chain];
  }
  const [start, finish] = chainEnds(chain);
  const closed = meets(finish, start);
  const joined: NewEntity = {
    layer: first.layer,
    style: first.style,
    type: "polyline",
    vertices: segmentsToPolyline(chain, closed),
    closed,
  };
  const out = replaceEntities(
    d,
    picked.map((e) => e.id),
    [joined],
  );
  return { drawing: out.drawing, id: out.ids[0] ?? first.id };
}

/**
 * Changes the layer and/or style of entities.
 * @param d - The drawing.
 * @param ids - The entities to change.
 * @param patch - The new layer and/or style.
 * @returns The new drawing.
 * @throws {@link DrawOpError} When an entity is on a locked layer or the new layer is unknown.
 */
export function setEntityProps(
  d: Drawing,
  ids: readonly EntityId[],
  patch: Partial<Pick<DrawEntity, "layer" | "style">>,
): Drawing {
  const picked = new Set(selectUnlocked(d, ids).map((e) => e.id));
  if (patch.layer !== undefined && !d.layers.some((l) => l.name === patch.layer)) {
    throw new DrawOpError(`Layer "${patch.layer}" does not exist.`);
  }
  const clean: Partial<Pick<DrawEntity, "layer" | "style">> = {};
  if (patch.layer !== undefined) clean.layer = patch.layer;
  if (patch.style !== undefined) clean.style = patch.style;
  return { ...d, entities: d.entities.map((e) => (picked.has(e.id) ? { ...e, ...clean } : e)) };
}
