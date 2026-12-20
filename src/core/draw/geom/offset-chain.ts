/**
 * Offset chains: moves each segment of a chain sideways by a distance (arcs stay arcs), joins
 * neighbouring offsets at their corners (trimmed where they overlap; mitred or rounded where
 * they part) and hands the raw result to the clean-up, which cuts out folds and loops.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { normAngle } from "./angle";
import { EPS, nearPt, PARALLEL_SIN } from "./eps";
import { closestOnSeg, intersectSegs } from "./intersect";
import { closedArea, segLength } from "./measure";
import { keepTrueOffset, type SegChain } from "./offset-cleanup";
import type { Seg } from "./segments";
import { arcSeg, segTangent, subSeg } from "./segments";

export type { SegChain } from "./offset-cleanup";

/** Offsets whose ends at a corner are within this share of the distance are bridged straight. */
const NEAR_CORNER = 1e-5;

/**
 * Overlapping offsets that do not cross, with ends within this share of the distance, are
 * bridged straight (the corner turns by at most about this angle, so the bridge strays by at
 * most about d·angle²/8).
 */
const NEAR_OVERLAP = 1e-2;

/**
 * How offsets meet where they part at a corner: `"miter"` extends both to their crossing (square
 * drafting corners), `"round"` joins them with an arc about the source vertex (a true buffer).
 */
export type OffsetJoin = "miter" | "round";

/**
 * Gives the angle of a point seen from a centre.
 * @param c - The centre.
 * @param p - The point.
 * @returns The angle in `[0, 2π)`.
 */
function angleFrom(c: Vec2, p: Vec2): number {
  return normAngle(Math.atan2(p[1] - c[1], p[0] - c[0]));
}

/**
 * Offsets one segment sideways, without regard to its neighbours.
 * @param s - The segment.
 * @param d - The signed distance: positive to the left of the segment's direction.
 * @returns The offset segment, or `null` when an arc shrinks to its centre. An arc offset past
 *   its centre turns inside out (the points stay `d` from their source points along the
 *   normal); the loop clean-up later discards it.
 */
function rawOffset(s: Seg, d: number): Seg | null {
  if (s.kind === "line") {
    const t = segTangent(s, s.a);
    const n: Vec2 = [-t[1] * d, t[0] * d];
    return { kind: "line", a: [s.a[0] + n[0], s.a[1] + n[1]], b: [s.b[0] + n[0], s.b[1] + n[1]] };
  }
  // Left of a counter-clockwise arc is towards its centre.
  const r = s.ccw ? s.r - d : s.r + d;
  if (Math.abs(r) <= EPS) return null;
  const k = (r - s.r) / s.r;
  const a: Vec2 = [s.a[0] + (s.a[0] - s.c[0]) * k, s.a[1] + (s.a[1] - s.c[1]) * k];
  const b: Vec2 = [s.b[0] + (s.b[0] - s.c[0]) * k, s.b[1] + (s.b[1] - s.c[1]) * k];
  if (r > 0) return { ...s, r, a, b };
  const start = normAngle(s.start + Math.PI);
  const end = normAngle(s.end + Math.PI);
  return { ...s, r: -r, start, end, a, b };
}

/**
 * Builds the round that joins two offsets about their source vertex, or a straight connector
 * when the two ends are not both on one circle about it.
 * @param v - The source vertex.
 * @param p - The end of the first offset.
 * @param q - The start of the second offset.
 * @param ccw - The round's direction.
 * @returns The connecting segment.
 */
function roundJoin(v: Vec2, p: Vec2, q: Vec2, ccw: boolean): Seg {
  const r = Math.hypot(p[0] - v[0], p[1] - v[1]);
  const rq = Math.hypot(q[0] - v[0], q[1] - v[1]);
  if (r <= EPS || Math.abs(r - rq) > EPS) return { kind: "line", a: p, b: q };
  return { kind: "arc", c: v, r, start: angleFrom(v, p), end: angleFrom(v, q), ccw, a: p, b: q };
}

/** A segment's offset together with its source segment. */
interface Raw {
  src: Seg;
  off: Seg;
  /** The source segment's index. */
  k: number;
}

/** A raw offset chain, with the index of the source segment each segment offsets (−1 for a
 * connector at a corner). */
interface RawChain {
  segs: Seg[];
  gens: number[];
}

/**
 * Gives the point of a set nearest another point.
 * @param pts - The candidate points.
 * @param v - The reference point.
 * @returns The nearest candidate, or `null` when there are none.
 */
function nearestTo(pts: readonly Vec2[], v: Vec2): Vec2 | null {
  let best: Vec2 | null = null;
  let bestDist = Infinity;
  for (const x of pts) {
    const dist = Math.hypot(x[0] - v[0], x[1] - v[1]);
    if (dist < bestDist) {
      best = x;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Lengthens a segment past its end to a point on its line or circle.
 * @param s - The segment.
 * @param x - The new end point.
 * @returns The lengthened segment, or `null` when `x` is not ahead of the end (an arc may grow
 *   by at most half a turn).
 */
function extendEnd(s: Seg, x: Vec2): Seg | null {
  if (nearPt(x, s.b)) return subSeg(s, s.a, x);
  if (s.kind === "line") {
    const t = segTangent(s, s.a);
    const ahead = (x[0] - s.b[0]) * t[0] + (x[1] - s.b[1]) * t[1];
    return ahead > 0 ? subSeg(s, s.a, x) : null;
  }
  const a = angleFrom(s.c, x);
  const off = normAngle(s.ccw ? a - s.end : s.end - a);
  return off <= Math.PI ? subSeg(s, s.a, x) : null;
}

/**
 * Lengthens a segment back past its start to a point on its line or circle.
 * @param s - The segment.
 * @param x - The new start point.
 * @returns The lengthened segment, or `null` when `x` is not behind the start (an arc may grow
 *   by at most half a turn).
 */
function extendStart(s: Seg, x: Vec2): Seg | null {
  if (nearPt(x, s.a)) return subSeg(s, x, s.b);
  if (s.kind === "line") {
    const t = segTangent(s, s.a);
    const behind = (s.a[0] - x[0]) * t[0] + (s.a[1] - x[1]) * t[1];
    return behind > 0 ? subSeg(s, x, s.b) : null;
  }
  const a = angleFrom(s.c, x);
  const off = normAngle(s.ccw ? s.start - a : a - s.start);
  return off <= Math.PI ? subSeg(s, x, s.b) : null;
}

/**
 * Joins two consecutive offsets at their source vertex.
 * @param p - The first offset and its source.
/**
 * Returns `subSeg(s, a, b)`, or `null` when the points coincide or an arc would wrap past its own
 * span into a near-full circle.
 */
function safeSubSeg(s: Seg, a: Vec2, b: Vec2): Seg | null {
  if (nearPt(a, b)) return null;
  const sub = subSeg(s, a, b);
  if (s.kind === "arc" && segLength(sub) > segLength(s) + EPS) return null;
  return sub;
}

/**
 * Joins the offsets of two consecutive source segments.
 * @param p - The first offset and its source.
 * @param q - The second offset and its source.
 * @param d - The signed offset distance.
 * @param join - How offsets that part are joined.
 * @returns The first offset (end trimmed or lengthened; `null` when trimmed away), the connector
 *   segments, the second offset with its start trimmed or lengthened (`null` when trimmed away),
 *   and the mitre's tip when the corner was mitred.
 */
function joinPair(
  p: Raw,
  q: Raw,
  d: number,
  join: OffsetJoin,
): { left: Seg | null; conn: Seg[]; right: Seg | null; tip?: Vec2 } {
  const pe = p.off.b;
  const qs = q.off.a;
  if (nearPt(pe, qs)) return { left: p.off, conn: [], right: safeSubSeg(q.off, pe, q.off.b) };
  const v = p.src.b;
  const t1 = segTangent(p.src, p.src.b);
  const t2 = segTangent(q.src, q.src.a);
  const cross = t1[0] * t2[1] - t1[1] * t2[0];
  const dot = t1[0] * t2[0] + t1[1] * t2[1];
  // The offsets part where the path turns away from the offset side (or doubles back).
  const parting = Math.abs(cross) <= PARALLEL_SIN ? dot < 0 : cross * d < 0;
  if (!parting) {
    const x = nearestTo(intersectSegs(p.off, q.off), v);
    if (x) {
      const left = safeSubSeg(p.off, p.off.a, x);
      const right = safeSubSeg(q.off, x, q.off.b);
      return { left, conn: [], right };
    }
  } else if (join === "miter") {
    // Extend both (a line to its full line, an arc to its circle) to the crossing nearest the
    // vertex; when they cannot meet ahead of both, round this corner instead.
    const x = nearestTo(intersectSegs(p.off, q.off, { a: true, b: true }), v);
    const left = x ? extendEnd(p.off, x) : null;
    const right = x ? extendStart(q.off, x) : null;
    if (left && right && x) return { left, conn: [], right, tip: x };
  }
  // A corner that barely turns leaves the offsets a hair apart: bridge them straight. Parting,
  // a round between ends this close could flip into a full turn on round-off; overlapping
  // without a crossing (they would cross just behind the corner), the full loop would hide the
  // sliver of overlap from the clean-up.
  if (nearPt(pe, qs, (parting ? NEAR_CORNER : NEAR_OVERLAP) * Math.abs(d))) {
    return { left: p.off, conn: [{ kind: "line", a: pe, b: qs }], right: q.off };
  }
  // Parting corners get a round; overlapping ones that do not cross get the full loop about
  // the vertex (the generalised offset), which the clean-up removes.
  return { left: p.off, conn: [roundJoin(v, pe, qs, d < 0)], right: q.off };
}

/** A mitred corner. */
interface Mitre {
  /** The source vertex. */
  v: Vec2;
  /** The mitre's tip, where the two lengthened offsets meet. */
  tip: Vec2;
  /** The end of the first offset before it was lengthened. */
  pe: Vec2;
  /** The start of the second offset before it was lengthened. */
  qs: Vec2;
  /** The first offset, lengthened to the tip. */
  left: Seg;
  /** The second offset, lengthened back to the tip. */
  right: Seg;
}

/** What {@link rawChain} notes about the corners it joined. */
interface CornerLog {
  /** The source vertices whose corner got a round join. */
  rounds: Vec2[];
  /** The mitred corners. */
  mitres: Mitre[];
}

/**
 * Offsets every segment and joins the offsets into one chain.
 * @param segs - The source chain.
 * @param closed - Whether the source chain is closed.
 * @param d - The signed offset distance.
 * @param join - How offsets that part are joined.
 * @param log - Collects the rounded and the mitred corners.
 * @param roundAt - Source vertices whose corner is rounded whatever the join.
 * @returns The raw offset chain, which may loop over itself, with each segment's source.
 */
function rawChain(
  segs: readonly Seg[],
  closed: boolean,
  d: number,
  join: OffsetJoin,
  log: CornerLog = { rounds: [], mitres: [] },
  roundAt: readonly Vec2[] = [],
): RawChain {
  const joinAt = (p: Raw, q: Raw): ReturnType<typeof joinPair> => {
    const v = p.src.b;
    const j = joinPair(p, q, d, roundAt.some((r) => nearPt(r, v)) ? "round" : join);
    for (const s of j.conn) if (s.kind === "arc") log.rounds.push(s.c);
    if (j.tip && j.left && j.right) {
      log.mitres.push({ v, tip: j.tip, pe: p.off.b, qs: q.off.a, left: j.left, right: j.right });
    }
    return j;
  };
  const raws: Raw[] = [];
  segs.forEach((src, k) => {
    const off = rawOffset(src, d);
    if (off) raws.push({ src, off, k });
  });
  const first = raws[0];
  if (!first) return { segs: [], gens: [] };
  const out: Seg[] = [];
  const gens: number[] = [];
  const put = (s: Seg, k: number): void => {
    out.push(s);
    gens.push(k);
  };
  let cur: Raw | null = first;
  for (let i = 1; i < raws.length; i++) {
    const next = raws[i];
    if (!next) continue;
    if (!cur) {
      cur = next;
      continue;
    }
    const j = joinAt(cur, next);
    if (j.left) put(j.left, cur.k);
    for (const s of j.conn) put(s, -1);
    cur = j.right ? { ...next, off: j.right } : null;
  }
  const head = out[0];
  if (!closed || !head || raws.length < 2) {
    if (cur) put(cur.off, cur.k);
    return { segs: out, gens };
  }
  if (!cur) return { segs: out, gens };
  const j = joinAt(cur, { ...first, off: head });
  if (j.left) put(j.left, cur.k);
  for (const s of j.conn) put(s, -1);
  if (j.right) {
    out[0] = j.right;
  } else {
    out.shift();
    gens.shift();
  }
  return { segs: out, gens };
}

/**
 * Drops segments no longer than {@link EPS}, reconnecting their neighbours.
 * @param chain - The chain, with each segment's source.
 * @param closed - Whether the chain is closed.
 * @returns The chain without slivers, contiguous within {@link EPS}, with each segment's source.
 */
function dropSlivers(chain: RawChain, closed: boolean): RawChain {
  const out: Seg[] = [];
  const gens: number[] = [];
  chain.segs.forEach((s, i) => {
    if (segLength(s) <= EPS) return;
    const prev = out[out.length - 1];
    const next = prev && prev.b !== s.a ? safeSubSeg(s, prev.b, s.b) : s;
    if (!next) return;
    out.push(next);
    gens.push(chain.gens[i] ?? -1);
  });
  const head = out[0];
  const tail = out[out.length - 1];
  if (closed && head && tail && tail.b !== head.a && out.length > 1) {
    const joined = safeSubSeg(head, tail.b, head.b);
    if (joined) {
      out[0] = joined;
    } else {
      out.shift();
      gens.shift();
    }
  }
  return { segs: out, gens };
}

/** An offset: its chains, and how many corners were rounded where mitres were asked for. */
export interface OffsetResult {
  /** The offset chains (a pinched closed shape gives several), in the source direction. */
  chains: SegChain[];
  /**
   * With `"miter"` joins, the corners of the result that are rounded because their extended
   * offsets cannot meet; always 0 with `"round"` joins.
   */
  roundedCorners: number;
}

/**
 * Offsets a chain of segments: each segment moves sideways by the distance; corners where the
 * offsets part are mitred or rounded, corners where they overlap are trimmed to their crossing,
 * and any loops are cut out. No result point is nearer the source than the distance; with round
 * joins every result point is exactly the distance away.
 * @param segs - The source chain, contiguous; zero-length segments are ignored.
 * @param closed - Whether the source chain is closed.
 * @param distance - The signed distance: positive to the left of the chain's direction.
 * @param join - How offsets that part at a corner are joined: `"miter"` (square corners; only a
 *   corner whose extended offsets cannot meet, whose mitre loses a closed chain's outward loop,
 *   or whose cut mitre breaks an open chain's offset where round joins would not, is rounded,
 *   and counted) or `"round"`.
 * @returns The offset chains, none when the offset leaves nothing, and the rounded corners.
 */
export function offsetSegments(
  segs: readonly Seg[],
  closed: boolean,
  distance: number,
  join: OffsetJoin,
): OffsetResult {
  const dist = Math.abs(distance);
  if (!(dist > EPS) || !Number.isFinite(dist)) return { chains: [], roundedCorners: 0 };
  // A repeated vertex gives a zero-length segment, which has no direction to offset along.
  const src = segs.filter((s) => segLength(s) > EPS);
  // A piece of the offset can stray past the source without crossing itself: it then crosses
  // the opposite offset or, near an open chain's ends, the circles about them. Cutting there
  // too lets the distance and side tests settle each piece by sample points. An open chain's
  // mitred offset is also cut where it comes within reach of another part of the source (where
  // it crosses the round offset), so that only the part within reach is dropped.
  const guides = dropSlivers(rawChain(src, closed, -distance, "round"), closed).segs;
  const first = src[0];
  const last = src[src.length - 1];
  if (!closed && first && last) {
    guides.push(
      arcSeg(first.a, dist, 0, 2 * Math.PI, true),
      arcSeg(last.b, dist, 0, 2 * Math.PI, true),
    );
    if (join === "miter") {
      const round = dropSlivers(rawChain(src, closed, distance, "round"), closed);
      for (const g of round.segs) guides.push(g);
    }
  }
  // Mitres that run into another part's reach are dropped with their piece. Where that proves
  // to break the offset, round just those corners and offset again: a closed chain's outward
  // offset always has an outer loop round it (round the corner with the longest dropped mitre),
  // and an open chain's offset must not break at a corner that its round-join offset runs
  // through (round each such corner; if that leaves as many parts as before, it mended
  // nothing and the corners stay mitred).
  const area = closed ? closedArea(src) : 0;
  const outward = area * distance < 0;
  const roundAt: Vec2[] = [];
  let roundChains: SegChain[] | undefined;
  const roundJoined = (): SegChain[] =>
    (roundChains ??= offsetSegments(src, closed, distance, "round").chains);
  let before: OffsetResult | undefined;
  for (;;) {
    const log: CornerLog = { rounds: [], mitres: [] };
    const raw = dropSlivers(rawChain(src, closed, distance, join, log, roundAt), closed);
    const chain = raw.segs;
    if (chain.length === 0) return { chains: [], roundedCorners: 0 };
    const chains = keepTrueOffset(chain, raw.gens, closed, guides, src, distance);
    if (before && chains.length >= before.chains.length) return before;
    const lost =
      outward &&
      !chains.some((c) => {
        const a = closedArea(c.segs);
        return a * area > 0 && Math.abs(a) > Math.abs(area);
      });
    const culprits = lost
      ? [longestDroppedMitre(log.mitres, chain, chains)].filter((v) => v !== undefined)
      : closed
        ? []
        : brokenCorners(log.mitres, chains, roundJoined);
    const roundedCorners = join === "miter" ? countRounds(chains, log.rounds, dist) : 0;
    if (culprits.length === 0) return { chains, roundedCorners };
    if (!closed) before = { chains, roundedCorners };
    for (const v of culprits) roundAt.push(v);
  }
}

/**
 * Finds the corners of an open chain's offset that its mitres left broken. The offset is in
 * more parts than its round-join offset, so a mitre broke it: one that was cut somewhere
 * between the two offsets it joins (it ran into reach of another part of the chain) at a
 * corner the round-join offset runs on through, where rounding the corner mends the break.
 * Where the round-join offset is broken at the corner too, the break is a true one and the
 * corner stays mitred.
 * @param mitres - The mitred corners.
 * @param kept - The offset chains kept.
 * @param round - Gives the chains of the same offset with round joins.
 * @returns The source vertices of those corners.
 */
function brokenCorners(
  mitres: readonly Mitre[],
  kept: readonly SegChain[],
  round: () => readonly SegChain[],
): Vec2[] {
  // Where each kept segment ends with another one after it: a mitre's tip is such a point.
  const joints = new PointIndex<{ segs: readonly Seg[]; i: number }>();
  for (const c of kept) {
    for (let i = 0; i + 1 < c.segs.length; i++) {
      const s = c.segs[i];
      if (s) joints.add(s.b, { segs: c.segs, i });
    }
  }
  const cut = mitres.filter((m) => !joints.near(m.tip).some((j) => mitreIsWhole(j.segs, j.i, m)));
  if (cut.length === 0 || kept.length <= round().length) return [];
  // The rounds that the round-join offset runs on through: some part of the round is in it,
  // with the chain going on at both ends of that part. (Another part of the source may trim a
  // round; where it parts the offset, the round's remains lie at chain ends.)
  const through = new PointIndex<number>();
  for (const c of round()) {
    for (let i = 1; i + 1 < c.segs.length; i++) {
      const s = c.segs[i];
      if (s?.kind === "arc") through.add(s.c, s.r);
    }
  }
  return cut
    .filter((m) => {
      const r = Math.hypot(m.pe[0] - m.v[0], m.pe[1] - m.v[1]);
      return through.near(m.v).some((x) => Math.abs(x - r) <= EPS);
    })
    .map((m) => m.v);
}

/**
 * Tells whether a chain holds a mitre whole: from the tip, the chain runs back along the first
 * lengthened offset as far as that offset's own end, and on along the second as far as its own
 * start, with nothing cut out.
 * @param segs - The chain's segments.
 * @param i - The index of the segment that ends at the mitre's tip; another one follows it.
 * @param m - The mitred corner.
 * @returns `true` when both legs of the mitre are in the chain.
 */
function mitreIsWhole(segs: readonly Seg[], i: number, m: Mitre): boolean {
  let back = false;
  for (let j = i; j >= 0 && !back; j--) {
    const s = segs[j];
    if (!s) break;
    back = onSeg(s, m.pe);
    if (!onSeg(m.left, s.a)) break;
  }
  if (!back) return false;
  for (let j = i + 1; j < segs.length; j++) {
    const s = segs[j];
    if (!s) break;
    if (onSeg(s, m.qs)) return true;
    if (!onSeg(m.right, s.b)) break;
  }
  return false;
}

/** Points with a value each, found again by position within {@link EPS}. */
class PointIndex<T> {
  /** The grid's cell size: twice the tolerance, so a match is in the same or a next cell. */
  private static readonly CELL = 2 * EPS;

  private readonly cells = new Map<string, { p: Vec2; value: T }[]>();

  /**
   * Adds a point.
   * @param p - The point.
   * @param value - Its value.
   */
  add(p: Vec2, value: T): void {
    const key = PointIndex.key(
      Math.floor(p[0] / PointIndex.CELL),
      Math.floor(p[1] / PointIndex.CELL),
    );
    const cell = this.cells.get(key);
    if (cell) cell.push({ p, value });
    else this.cells.set(key, [{ p, value }]);
  }

  /**
   * Finds the points at a position.
   * @param p - The position.
   * @returns The values of the points within {@link EPS} of it.
   */
  near(p: Vec2): T[] {
    const cx = Math.floor(p[0] / PointIndex.CELL);
    const cy = Math.floor(p[1] / PointIndex.CELL);
    const out: T[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const e of this.cells.get(PointIndex.key(cx + dx, cy + dy)) ?? []) {
          if (nearPt(e.p, p)) out.push(e.value);
        }
      }
    }
    return out;
  }

  private static key(cx: number, cy: number): string {
    return `${String(cx)},${String(cy)}`;
  }
}

/**
 * Finds the mitred corner with the longest mitre whose tip did not make it into the offset.
 * @param mitres - The mitred corners: source vertex and tip.
 * @param chain - The raw offset chain.
 * @param kept - The offset chains kept.
 * @returns The corner's source vertex, or `undefined` when every tip was kept.
 */
function longestDroppedMitre(
  mitres: readonly Mitre[],
  chain: readonly Seg[],
  kept: readonly SegChain[],
): Vec2 | undefined {
  let best: Vec2 | undefined;
  let bestLen = -1;
  for (const m of mitres) {
    const len = Math.hypot(m.tip[0] - m.v[0], m.tip[1] - m.v[1]);
    if (len <= bestLen || !chain.some((s) => onSeg(s, m.tip))) continue;
    if (kept.some((c) => c.segs.some((s) => onSeg(s, m.tip)))) continue;
    best = m.v;
    bestLen = len;
  }
  return best;
}

/**
 * Tells whether a point lies on a segment.
 * @param s - The segment.
 * @param p - The point.
 * @returns `true` within {@link EPS}.
 */
function onSeg(s: Seg, p: Vec2): boolean {
  return nearPt(closestOnSeg(s, p), p);
}

/**
 * Counts the round joins left in an offset: those whose circle (about the source vertex, of
 * the offset distance) some arc of the result lies on.
 * @param chains - The offset chains.
 * @param rounds - The source vertices whose corner got a round join.
 * @param dist - The offset distance.
 * @returns How many of the rounds remain.
 */
function countRounds(chains: readonly SegChain[], rounds: readonly Vec2[], dist: number): number {
  if (rounds.length === 0) return 0;
  const arcs: Seg[] = [];
  for (const c of chains) for (const s of c.segs) if (s.kind === "arc") arcs.push(s);
  return rounds.filter((v) =>
    arcs.some((s) => s.kind === "arc" && nearPt(s.c, v) && Math.abs(s.r - dist) <= EPS),
  ).length;
}

/**
 * Offsets a closed ring outward (away from the area it encloses), whichever way it runs, with
 * round joins: a true buffer, every result point exactly the distance from the ring.
 * @param ring - The closed chain.
 * @param distance - The distance, positive.
 * @returns The offset rings; normally one.
 */
export function offsetOutward(ring: readonly Seg[], distance: number): SegChain[] {
  // Outward is to the right of a counter-clockwise ring.
  return offsetSegments(ring, true, closedArea(ring) >= 0 ? -distance : distance, "round").chains;
}
