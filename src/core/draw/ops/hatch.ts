/**
 * Hatch boundary assembly, island hole detection and hatch property updates.
 * @packageDocumentation
 */

import { CHORD_TOL_M } from "../../cad/constants";
import { pointInRing } from "../../geom/point-in-polygon";
import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { normAngle } from "../geom/angle";
import { EPS, near, nearPt } from "../geom/eps";
import { closedArea, segLength } from "../geom/measure";
import { ringCrossesItself } from "../geom/ring-check";
import {
  entitySegments,
  pointAt,
  reverseSeg,
  segEnd,
  segmentsToPolyline,
  segStart,
  type Seg,
} from "../geom/segments";
import { tessellate } from "../geom/tessellate";
import type { DrawEntity, DrawHatchPattern, Drawing, EntityId, PolyVertex } from "../types";
import { selectUnlocked } from "./basic";

const MSG_NO_LOOPS = "Select closed shapes or lines/arcs forming a closed loop.";
const MSG_CROSSING = "Hatch boundaries must not cross themselves.";
const MSG_NO_AREA = "A hatch boundary has no area.";
const MSG_SCALE = "The hatch scale must be greater than zero.";
const MSG_ANGLE = "The hatch angle must be a finite number.";

/** One hatch outer loop together with its immediate island hole loops. */
export interface HatchGroup {
  /** Outer loop first (CCW), followed by zero or more hole loops (CW). */
  loops: readonly (readonly PolyVertex[])[];
}

interface CandidateLoop {
  segs: Seg[];
  ring: Vec2[];
  absArea: number;
  vertices: PolyVertex[];
}

/** Tells whether two segments represent the same curve in either direction within `EPS`. */
function sameSegUnordered(a: Seg, b: Seg): boolean {
  const fwd =
    nearPt(a.a, b.a) &&
    nearPt(a.b, b.b) &&
    a.kind === b.kind &&
    (a.kind === "line" ||
      (b.kind === "arc" && a.ccw === b.ccw && nearPt(a.c, b.c) && near(a.r, b.r)));
  if (fwd) return true;
  const r = reverseSeg(b);
  return (
    nearPt(a.a, r.a) &&
    nearPt(a.b, r.b) &&
    a.kind === r.kind &&
    (a.kind === "line" ||
      (r.kind === "arc" && a.ccw === r.ccw && nearPt(a.c, r.c) && near(a.r, r.r)))
  );
}

/** Tells whether two closed segment loops represent the same loop (up to rotation/reversal). */
function sameLoop(a: readonly Seg[], b: readonly Seg[]): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const first = a[0];
  if (!first) return false;
  const startIdx = b.findIndex((s) => sameSegUnordered(first, s));
  if (startIdx < 0) return false;
  const n = a.length;
  const matchDir = (step: 1 | -1): boolean => {
    for (let i = 0; i < n; i++) {
      const sa = a[i];
      const sb = b[(startIdx + step * i + n) % n];
      if (!sa || !sb || !sameSegUnordered(sa, sb)) return false;
    }
    return true;
  };
  return matchDir(1) || matchDir(-1);
}

/** Tessellates a closed segment loop into a polyline ring in metres. */
function tessellateLoop(segs: readonly Seg[]): Vec2[] {
  const pts: Vec2[] = [];
  for (const s of segs) {
    const run = tessellate(s, CHORD_TOL_M);
    for (let i = pts.length === 0 ? 0 : 1; i < run.length; i++) {
      const p = run[i];
      if (p) pts.push(p);
    }
  }
  const first = pts[0];
  if (first && pts.length > 1) pts[pts.length - 1] = first;
  return pts;
}

/** Validates a closed loop and builds its candidate record. */
function validateLoop(segs: readonly Seg[]): CandidateLoop {
  if (segs.length === 0) throw new DrawOpError(MSG_NO_LOOPS);
  if (ringCrossesItself(segs)) throw new DrawOpError(MSG_CROSSING);
  let len = 0;
  for (const s of segs) len += segLength(s);
  const area = closedArea(segs);
  const absArea = Math.abs(area);
  if (absArea <= EPS * len) throw new DrawOpError(MSG_NO_AREA);
  const oriented = area < 0 ? segs.map(reverseSeg).reverse() : segs.slice();
  return {
    segs: oriented,
    ring: tessellateLoop(oriented),
    absArea,
    vertices: segmentsToPolyline(oriented, true),
  };
}

/** Assembles disjoint closed loops exclusively from open selected entities. */
function assembleOpenLoops(openEntities: readonly DrawEntity[]): Seg[][] {
  interface Piece {
    segs: Seg[];
    head: Vec2;
    tail: Vec2;
  }
  const pieces: Piece[] = [];
  for (const e of openEntities) {
    const segs = entitySegments(e);
    const first = segs[0];
    const last = segs[segs.length - 1];
    if (!first || !last) continue;
    const head = segStart(first);
    const tail = segEnd(last);
    if (segs.length === 1 && first.kind === "line" && nearPt(head, tail)) continue;
    pieces.push({ segs, head, tail });
  }
  const used = new Uint8Array(pieces.length);
  const loops: Seg[][] = [];
  for (let startIdx = 0; startIdx < pieces.length; startIdx++) {
    if (used[startIdx]) continue;
    const start = pieces[startIdx];
    if (!start) continue;
    used[startIdx] = 1;
    const chain = start.segs.slice();
    let end = start.tail;
    let closed = nearPt(end, start.head);
    while (!closed) {
      let nextIdx = -1;
      let reversed = false;
      for (let i = 0; i < pieces.length; i++) {
        if (used[i]) continue;
        const p = pieces[i];
        if (!p) continue;
        if (nearPt(p.head, end)) {
          nextIdx = i;
          reversed = false;
          break;
        }
        if (nearPt(p.tail, end)) {
          nextIdx = i;
          reversed = true;
          break;
        }
      }
      if (nextIdx < 0) break;
      const next = pieces[nextIdx];
      if (!next) break;
      used[nextIdx] = 1;
      if (reversed) {
        chain.push(...next.segs.map(reverseSeg).reverse());
        end = next.head;
      } else {
        chain.push(...next.segs);
        end = next.tail;
      }
      closed = nearPt(end, start.head);
    }
    if (closed) loops.push(chain);
  }
  return loops;
}

/** Sample point guaranteed to lie on the first segment of a loop. */
function sampleLoopPoint(loop: CandidateLoop): Vec2 {
  const first = loop.segs[0];
  return first ? pointAt(first, 0.5) : (loop.ring[0] ?? [0, 0]);
}

/**
 * Builds hatch boundary groups (`[outer, ...holes]`) from selected entities: closed polylines,
 * circles (exact 2-vertex `bulge: 1` loops), and open lines/arcs/polylines forming closed loops.
 * Supports reading boundary entities on locked layers without modifying them.
 *
 * Nested loops follow odd-even island detection: even-depth loops are outer boundaries, and
 * their immediate odd-depth children become holes.
 * @param d - The drawing.
 * @param ids - The selected boundary entity ids.
 * @returns One or more hatch groups ready to be committed as `hatch` entities.
 * @throws DrawOpError When no valid closed loops are selected, a loop crosses itself, or a loop
 *   has no area.
 */
export function buildHatchLoops(d: Drawing, ids: readonly EntityId[]): HatchGroup[] {
  const byId = new Map(d.entities.map((e) => [e.id, e]));
  const visibleLayers = new Set(d.layers.filter((l) => l.on).map((l) => l.name));
  const seen = new Set<EntityId>();
  const openEntities: DrawEntity[] = [];
  const rawLoops: Seg[][] = [];

  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = byId.get(id);
    if (!e || !visibleLayers.has(e.layer)) continue;
    if (e.type === "circle") {
      if (e.r <= EPS) throw new DrawOpError(MSG_NO_AREA);
      const circleLoop: PolyVertex[] = [
        { p: [e.c[0] + e.r, e.c[1]], bulge: 1 },
        { p: [e.c[0] - e.r, e.c[1]], bulge: 1 },
      ];
      rawLoops.push(entitySegments({ ...e, type: "polyline", vertices: circleLoop, closed: true }));
    } else if (e.type === "polyline" && e.closed && e.vertices.length >= 2) {
      rawLoops.push(entitySegments(e));
    } else if (e.type === "line" || e.type === "arc" || (e.type === "polyline" && !e.closed)) {
      openEntities.push(e);
    }
  }

  for (const chain of assembleOpenLoops(openEntities)) rawLoops.push(chain);

  const uniqueRaw: Seg[][] = [];
  for (const segs of rawLoops) {
    if (!uniqueRaw.some((existing) => sameLoop(existing, segs))) uniqueRaw.push(segs);
  }
  if (uniqueRaw.length === 0) throw new DrawOpError(MSG_NO_LOOPS);

  const candidates = uniqueRaw.map(validateLoop).sort((a, b) => b.absArea - a.absArea);
  const n = candidates.length;
  const depth = new Array<number>(n).fill(0);
  const parent = new Array<number>(n).fill(-1);

  for (let i = 0; i < n; i++) {
    const inner = candidates[i];
    if (!inner) continue;
    const sample = sampleLoopPoint(inner);
    let count = 0;
    let immediateParent = -1;
    // Candidates are sorted largest-first, so the last containing loop is the tightest parent.
    for (let j = 0; j < i; j++) {
      const outer = candidates[j];
      if (!outer || outer.absArea <= inner.absArea) continue;
      if (pointInRing(sample, outer.ring)) {
        count += 1;
        immediateParent = j;
      }
    }
    depth[i] = count;
    parent[i] = immediateParent;
  }

  const groups: HatchGroup[] = [];
  for (let i = 0; i < n; i++) {
    if ((depth[i] ?? 0) % 2 !== 0) continue;
    const outer = candidates[i];
    if (!outer) continue;
    const loops: (readonly PolyVertex[])[] = [outer.vertices];
    for (let j = i + 1; j < n; j++) {
      if (parent[j] !== i) continue;
      const hole = candidates[j];
      if (!hole) continue;
      const cwSegs = hole.segs.map(reverseSeg).reverse();
      loops.push(segmentsToPolyline(cwSegs, true));
    }
    groups.push({ loops });
  }
  return groups;
}

/**
 * Updates `pattern`, `scale` and/or `angle` on unlocked hatch entities.
 * @param d - The drawing.
 * @param ids - The entity ids to update.
 * @param patch - The hatch properties to change.
 * @returns The updated drawing.
 * @throws DrawOpError When an entity is on a locked layer, `scale` is not positive, or `angle`
 *   is not finite.
 */
export function setHatchProps(
  d: Drawing,
  ids: readonly EntityId[],
  patch: Partial<{ pattern: DrawHatchPattern; scale: number; angle: number }>,
): Drawing {
  const picked = new Set(selectUnlocked(d, ids).map((e) => e.id));
  if (patch.scale !== undefined && (!(patch.scale > 0) || !Number.isFinite(patch.scale))) {
    throw new DrawOpError(MSG_SCALE);
  }
  if (patch.angle !== undefined && !Number.isFinite(patch.angle)) {
    throw new DrawOpError(MSG_ANGLE);
  }
  const normalizedAngle = patch.angle !== undefined ? normAngle(patch.angle) : undefined;
  return {
    ...d,
    entities: d.entities.map((e) => {
      if (!picked.has(e.id) || e.type !== "hatch") return e;
      return {
        ...e,
        ...(patch.pattern !== undefined ? { pattern: patch.pattern } : {}),
        ...(patch.scale !== undefined ? { scale: patch.scale } : {}),
        ...(normalizedAngle !== undefined ? { angle: normalizedAngle } : {}),
      };
    }),
  };
}
