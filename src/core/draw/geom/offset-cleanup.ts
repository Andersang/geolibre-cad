/**
 * Offset clean-up: turns a raw offset chain, which may fold over itself or stray past its
 * source, into the true offset by cutting it at crossings, keeping the pieces that stay the
 * offset distance away on the offset's side, and stitching them back together.
 * @packageDocumentation
 */

import RBush, { type BBox } from "rbush";
import type { Vec2 } from "../../types";
import { EPS, nearPt } from "./eps";
import { closestOnSeg, intersectSegs } from "./intersect";
import { closedArea, segBounds, segLength } from "./measure";
import type { Seg } from "./segments";
import { paramOf, pointAt, segTangent, subSeg } from "./segments";

/** A chain of segments, open or closed. */
export interface SegChain {
  segs: Seg[];
  closed: boolean;
}

/** An R-tree entry: a segment's bounds and its index. */
interface Item extends BBox {
  i: number;
}

/**
 * Builds an R-tree over segments.
 * @param segs - The segments.
 * @returns The tree; each entry holds its segment's index.
 */
function indexSegs(segs: readonly Seg[]): RBush<Item> {
  const tree = new RBush<Item>();
  tree.load(segs.map((s, i) => ({ ...segBounds(s), i })));
  return tree;
}

/**
 * Gives the boxes of an R-tree entry search around a segment.
 * @param s - The segment.
 * @returns The segment's bounds grown by {@link EPS}.
 */
function searchBox(s: Seg): BBox {
  const box = segBounds(s);
  return {
    minX: box.minX - EPS,
    minY: box.minY - EPS,
    maxX: box.maxX + EPS,
    maxY: box.maxY + EPS,
  };
}

/**
 * Finds where a chain crosses itself or a set of guide segments.
 * @param chain - The chain.
 * @param closed - Whether the chain is closed.
 * @param guides - Further segments to cut the chain at.
 * @returns For each segment, the crossing points on it (meeting points of neighbours excluded).
 */
function crossings(chain: readonly Seg[], closed: boolean, guides: readonly Seg[]): Vec2[][] {
  const n = chain.length;
  const cuts: Vec2[][] = chain.map(() => []);
  const tree = indexSegs(chain);
  for (let i = 0; i < n; i++) {
    const a = chain[i];
    if (!a) continue;
    for (const { i: j } of tree.search(searchBox(a))) {
      const b = chain[j];
      if (j <= i || !b) continue;
      let shared: Vec2 | null = null;
      if (j === i + 1) shared = a.b;
      else if (closed && i === 0 && j === n - 1) shared = a.a;
      for (const p of intersectSegs(a, b)) {
        if (shared && nearPt(p, shared)) continue;
        cuts[i]?.push(p);
        cuts[j]?.push(p);
      }
    }
  }
  for (const g of guides) {
    for (const { i } of tree.search(searchBox(g))) {
      const a = chain[i];
      if (a) for (const p of intersectSegs(a, g)) cuts[i]?.push(p);
    }
  }
  return cuts;
}

/** A piece of a segment between crossings; `cut` marks a crossing at its end. */
interface Atom {
  s: Seg;
  cut: boolean;
  /** The index of the source segment it offsets, −1 for a corner connector. */
  k: number;
}

/** A piece of the raw offset, with the source segment each of its segments offsets. */
interface Piece extends SegChain {
  gens: number[];
}

/**
 * Splits a chain at its self-crossings and its crossings with guide segments into pieces that
 * run from crossing to crossing.
 * @param chain - The chain.
 * @param gens - For each segment of the chain, the index of the source segment it offsets.
 * @param closed - Whether the chain is closed.
 * @param guides - Further segments to cut the chain at.
 * @returns The pieces in chain order; a closed chain without crossings is one closed piece.
 */
function splitAtCrossings(
  chain: readonly Seg[],
  gens: readonly number[],
  closed: boolean,
  guides: readonly Seg[],
): Piece[] {
  const cuts = crossings(chain, closed, guides);
  const atoms: Atom[] = [];
  let cutAtStart = false;
  for (let i = 0; i < chain.length; i++) {
    const s = chain[i];
    if (!s) continue;
    const k = gens[i] ?? -1;
    const pts = (cuts[i] ?? []).slice().sort((p, q) => paramOf(s, p) - paramOf(s, q));
    let from = s.a;
    let endCut = false;
    for (const p of pts) {
      if (nearPt(p, from)) {
        if (from !== s.a) continue;
        const last = atoms[atoms.length - 1];
        if (last) last.cut = true;
        else cutAtStart = true;
      } else if (nearPt(p, s.b)) {
        endCut = true;
      } else {
        atoms.push({ s: subSeg(s, from, p), cut: true, k });
        from = p;
      }
    }
    atoms.push({ s: from === s.a ? s : subSeg(s, from, s.b), cut: endCut, k });
  }
  const tail = atoms[atoms.length - 1];
  if (closed && cutAtStart && tail) tail.cut = true;
  const firstCut = atoms.findIndex((a) => a.cut);
  if (closed && firstCut < 0) {
    return [{ segs: atoms.map((a) => a.s), gens: atoms.map((a) => a.k), closed: true }];
  }
  const startAt = closed ? firstCut + 1 : 0;
  const pieces: Piece[] = [];
  let piece: Seg[] = [];
  let pieceGens: number[] = [];
  for (let k = 0; k < atoms.length; k++) {
    const atom = atoms[(startAt + k) % atoms.length];
    if (!atom) continue;
    piece.push(atom.s);
    pieceGens.push(atom.k);
    if (atom.cut) {
      pieces.push({ segs: piece, gens: pieceGens, closed: false });
      piece = [];
      pieceGens = [];
    }
  }
  if (piece.length > 0) pieces.push({ segs: piece, gens: pieceGens, closed: false });
  return pieces;
}

/**
 * Finds the source point nearest a point.
 * @param p - The point.
 * @param src - The source segments.
 * @param tree - An R-tree over the source segments.
 * @param reach - A first search radius.
 * @returns The nearest segment's index, the nearest point and its distance.
 */
function nearestSource(
  p: Vec2,
  src: readonly Seg[],
  tree: RBush<Item>,
  reach: number,
): { k: number; q: Vec2; dist: number } {
  let best = { k: -1, q: p, dist: Infinity };
  // Widen the search until it holds a point no farther than its own radius.
  for (let r = Math.max(reach, EPS); ; r *= 2) {
    for (const item of tree.search({
      minX: p[0] - r,
      minY: p[1] - r,
      maxX: p[0] + r,
      maxY: p[1] + r,
    })) {
      // Skip segments whose bounds are already farther than the best so far.
      const bx = Math.max(item.minX - p[0], 0, p[0] - item.maxX);
      const by = Math.max(item.minY - p[1], 0, p[1] - item.maxY);
      if (Math.hypot(bx, by) >= best.dist) continue;
      const i = item.i;
      const s = src[i];
      if (!s) continue;
      const q = closestOnSeg(s, p);
      const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (dist < best.dist) best = { k: i, q, dist };
    }
    if (best.dist <= r || r > 1e12) return best;
  }
}

/**
 * Tells which side of a chain a point lies on, judged at its nearest point on the chain: against
 * the tangent there, or at a vertex against the mean of the two tangents.
 * @param segs - The chain.
 * @param closed - Whether the chain is closed.
 * @param k - The index of the segment holding the nearest point.
 * @param q - The nearest point.
 * @param p - The point.
 * @returns The cross product of the (summed) tangent with `p − q`: positive left, negative right.
 */
export function sideAt(segs: readonly Seg[], closed: boolean, k: number, q: Vec2, p: Vec2): number {
  const s = segs[k];
  if (!s) return 0;
  const n = segs.length;
  let [tx, ty] = segTangent(s, q);
  const prev = k > 0 || closed ? segs[(k - 1 + n) % n] : undefined;
  const next = k < n - 1 || closed ? segs[(k + 1) % n] : undefined;
  if (prev && prev !== s && nearPt(q, s.a)) {
    const t = segTangent(prev, prev.b);
    tx += t[0];
    ty += t[1];
  } else if (next && next !== s && nearPt(q, s.b)) {
    const t = segTangent(next, next.a);
    tx += t[0];
    ty += t[1];
  }
  return tx * (p[1] - q[1]) - ty * (p[0] - q[0]);
}

/**
 * Tells whether a point of an open chain is one of its two ends.
 * @param src - The open chain.
 * @param k - The index of the segment holding the point.
 * @param q - The point.
 * @returns `true` at the chain's start or end.
 */
function atOpenEnd(src: readonly Seg[], k: number, q: Vec2): boolean {
  const first = src[0];
  const last = src[src.length - 1];
  return (
    (k === 0 && !!first && nearPt(q, first.a)) ||
    (k === src.length - 1 && !!last && nearPt(q, last.b))
  );
}

/**
 * Tells whether a piece of the raw offset belongs to the true offset: every segment's ends and
 * quarter points must be at least the offset distance from the source, and the quarter points
 * on the offset's side of it, judged at their nearest source point (unless they lie past an
 * open chain's end, where there is no side). Of an open chain folded back on itself, the
 * offset of one part may run into the region on the far side of another, clear of both: there
 * it is judged against its own source segment instead (see {@link seesOwnSource}).
 * @param piece - The piece, with the source segment each of its segments offsets.
 * @param src - The source segments.
 * @param closed - Whether the source is closed.
 * @param tree - An R-tree over the source segments.
 * @param distance - The signed offset distance.
 * @returns `true` when the piece belongs to the offset.
 */
function isValid(
  piece: Piece,
  src: readonly Seg[],
  closed: boolean,
  tree: RBush<Item>,
  distance: number,
): boolean {
  const dist = Math.abs(distance);
  const sign = Math.sign(distance);
  const first = piece.segs[0];
  if (first && nearestSource(first.a, src, tree, dist).dist < dist - EPS) return false;
  for (let i = 0; i < piece.segs.length; i++) {
    const s = piece.segs[i];
    if (!s) continue;
    const k = piece.gens[i] ?? -1;
    // Ends too: a mitred corner can poke into another part's reach while its middles stay clear.
    if (nearestSource(s.b, src, tree, dist).dist < dist - EPS) return false;
    for (const t of [0.25, 0.5, 0.75]) {
      const m = pointAt(s, t);
      const near = nearestSource(m, src, tree, dist);
      if (near.dist < dist - EPS) return false;
      // A loop round a vertex can sit exactly the distance away on the wrong side, and a long
      // mitre can run on past another part of the source to its other side. Past an open
      // chain's end there is no side: an offset may run on there (a mitre beyond the end).
      if (!closed && atOpenEnd(src, near.k, near.q)) continue;
      if (sideAt(src, closed, near.k, near.q, m) * sign >= -EPS) continue;
      if (closed || k < 0) return false;
      if (!seesOwnSource(m, k, src, tree, sign)) return false;
    }
  }
  return true;
}

/**
 * Tells whether a point of an open chain's offset lies on the offset's side of the source
 * segment it offsets, with no other part of the source between them: then it belongs to that
 * segment's offset, even if it is on the far side of some other part of a folded chain.
 * @param m - The point.
 * @param k - The index of the source segment it offsets.
 * @param src - The source segments.
 * @param tree - An R-tree over the source segments.
 * @param sign - The sign of the offset distance.
 * @returns `true` when the point sees its own source segment from the offset's side.
 */
function seesOwnSource(
  m: Vec2,
  k: number,
  src: readonly Seg[],
  tree: RBush<Item>,
  sign: number,
): boolean {
  const own = src[k];
  if (!own) return false;
  const q = closestOnSeg(own, m);
  const t = segTangent(own, q);
  if ((t[0] * (m[1] - q[1]) - t[1] * (m[0] - q[0])) * sign <= EPS) return false;
  const sight: Seg = { kind: "line", a: m, b: q };
  for (const { i } of tree.search(searchBox(sight))) {
    const s = src[i];
    if (!s || i === k) continue;
    if (intersectSegs(sight, s).some((x) => !nearPt(x, q))) return false;
  }
  return true;
}

/** An R-tree entry for a piece endpoint: its position, piece index and which end. */
interface EndpointItem extends BBox {
  pieceIdx: number;
  end: 0 | 1;
}

/** Builds an R-tree over open pieces' start and end points. */
function indexEndpoints(pieces: readonly SegChain[]): {
  starts: RBush<EndpointItem>;
  ends: RBush<EndpointItem>;
} {
  const startItems: EndpointItem[] = [];
  const endItems: EndpointItem[] = [];
  pieces.forEach((p, pieceIdx) => {
    const a = p.segs[0]?.a;
    const b = p.segs[p.segs.length - 1]?.b;
    if (p.closed || !a || !b) return;
    startItems.push({ minX: a[0], minY: a[1], maxX: a[0], maxY: a[1], pieceIdx, end: 0 });
    endItems.push({ minX: b[0], minY: b[1], maxX: b[0], maxY: b[1], pieceIdx, end: 1 });
  });
  const starts = new RBush<EndpointItem>();
  const ends = new RBush<EndpointItem>();
  starts.load(startItems);
  ends.load(endItems);
  return { starts, ends };
}

/** Query box of radius {@link EPS} centred on a point. */
function pointBox(p: Vec2): BBox {
  return { minX: p[0] - EPS, minY: p[1] - EPS, maxX: p[0] + EPS, maxY: p[1] + EPS };
}

/**
 * Joins pieces end to start into chains. When a chain comes back to a point it already passed
 * (where two loops touch), the loop it just completed is split off as a chain of its own.
 * @param pieces - The pieces, each from crossing to crossing.
 * @param closable - Whether chains that come back to their start are closed.
 * @returns The chains.
 */
function stitch(pieces: readonly SegChain[], closable: boolean): SegChain[] {
  const n = pieces.length;
  const used = new Uint8Array(n);
  const { starts } = indexEndpoints(pieces);
  const out: SegChain[] = [];
  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    const piece = pieces[i];
    if (!piece) continue;
    used[i] = 1;
    if (piece.closed) {
      out.push(piece);
      continue;
    }
    // The chain so far, as pieces; `runStarts` holds each piece's first point.
    const run: Seg[][] = [piece.segs];
    const runStarts: Vec2[] = [];
    if (piece.segs[0]) runStarts.push(piece.segs[0].a);
    let closed = false;
    for (;;) {
      const end = run[run.length - 1]?.at(-1)?.b;
      if (!end) break;
      const back = closable ? runStarts.findIndex((p) => nearPt(p, end)) : -1;
      if (back === 0) {
        closed = true;
        break;
      }
      if (back > 0) {
        out.push({ segs: run.splice(back).flat(), closed: true });
        runStarts.splice(back);
      }
      let nextIdx = -1;
      for (const hit of starts.search(pointBox(end))) {
        if (!used[hit.pieceIdx] && (nextIdx === -1 || hit.pieceIdx < nextIdx)) {
          nextIdx = hit.pieceIdx;
        }
      }
      if (nextIdx === -1) break;
      const next = pieces[nextIdx];
      if (!next?.segs[0]) break;
      used[nextIdx] = 1;
      run.push(next.segs);
      runStarts.push(next.segs[0].a);
    }
    out.push({ segs: run.flat(), closed });
  }
  return out;
}

/**
 * Drops pieces that cannot be part of a loop: those with no piece starting where they end or
 * none ending where they start, repeatedly, so that dangling stubs do not mislead the stitching.
 * @param pieces - The pieces.
 * @returns The pieces that can lie on loops.
 */
function pruneStubs(pieces: readonly SegChain[]): SegChain[] {
  const n = pieces.length;
  const alive = new Uint8Array(n);
  const queued = new Uint8Array(n);
  const { starts, ends } = indexEndpoints(pieces);

  const hasOnward = (i: number): boolean => {
    const p = pieces[i];
    const b = p?.segs[p.segs.length - 1]?.b;
    if (!p || p.closed || !b) return true;
    return starts.search(pointBox(b)).some((hit) => alive[hit.pieceIdx] === 1);
  };
  const hasBack = (i: number): boolean => {
    const p = pieces[i];
    const a = p?.segs[0]?.a;
    if (!p || p.closed || !a) return true;
    return ends.search(pointBox(a)).some((hit) => alive[hit.pieceIdx] === 1);
  };

  for (let i = 0; i < n; i++) alive[i] = 1;
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = pieces[i];
    if (!p || p.closed || !p.segs[0] || !p.segs[p.segs.length - 1]) continue;
    if (!hasOnward(i) || !hasBack(i)) {
      queued[i] = 1;
      queue.push(i);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const i = queue[head++];
    if (i === undefined || !alive[i]) continue;
    const p = pieces[i];
    if (!p || p.closed) continue;
    if (hasOnward(i) && hasBack(i)) {
      queued[i] = 0;
      continue;
    }
    alive[i] = 0;
    const a = p.segs[0]?.a;
    const b = p.segs[p.segs.length - 1]?.b;
    if (a) {
      for (const hit of ends.search(pointBox(a))) {
        if (alive[hit.pieceIdx] && !queued[hit.pieceIdx]) {
          queued[hit.pieceIdx] = 1;
          queue.push(hit.pieceIdx);
        }
      }
    }
    if (b) {
      for (const hit of starts.search(pointBox(b))) {
        if (alive[hit.pieceIdx] && !queued[hit.pieceIdx]) {
          queued[hit.pieceIdx] = 1;
          queue.push(hit.pieceIdx);
        }
      }
    }
  }

  const kept: SegChain[] = [];
  for (let i = 0; i < n; i++) {
    const p = pieces[i];
    if (alive[i] && p) kept.push(p);
  }
  return kept;
}

/**
 * Merges consecutive lines that run on in one straight line.
 * @param c - The chain.
 * @returns The chain with each straight run as one line.
 */
function mergeCollinear(c: SegChain): SegChain {
  const out: Seg[] = [];
  const straight = (a: Seg, b: Seg): boolean => {
    if (a.kind !== "line" || b.kind !== "line") return false;
    const dx = b.b[0] - a.a[0];
    const dy = b.b[1] - a.a[1];
    const len = Math.hypot(dx, dy);
    if (len <= EPS) return false;
    const off = Math.abs(dx * (a.b[1] - a.a[1]) - dy * (a.b[0] - a.a[0])) / len;
    const along = (a.b[0] - a.a[0]) * (b.b[0] - b.a[0]) + (a.b[1] - a.a[1]) * (b.b[1] - b.a[1]);
    return off <= EPS && along > 0;
  };
  for (const s of c.segs) {
    const prev = out[out.length - 1];
    if (prev && straight(prev, s)) out[out.length - 1] = { kind: "line", a: prev.a, b: s.b };
    else out.push(s);
  }
  const head = out[0];
  const tail = out[out.length - 1];
  if (c.closed && out.length > 2 && head && tail && straight(tail, head)) {
    out[0] = { kind: "line", a: tail.a, b: head.b };
    out.pop();
  }
  return { segs: out, closed: c.closed };
}

/**
 * Keeps the part of a raw offset chain that belongs to the true offset: the chain is cut where
 * it crosses itself or a guide, pieces nearer the source than the distance or on its other side
 * are dropped, and the rest is stitched back into chains with straight runs merged.
 * @param chain - The raw offset chain.
 * @param gens - For each segment of the chain, the index of the source segment it offsets (−1
 *   for a corner connector).
 * @param closed - Whether the source (and so the chain) is closed.
 * @param guides - Further segments to cut the chain at: the opposite offset and, for an open
 *   source, the circles of the distance about its ends.
 * @param src - The source segments.
 * @param distance - The signed offset distance: positive to the left of the source.
 * @returns The offset chains; for a closed source only loops that enclose an area.
 */
export function keepTrueOffset(
  chain: readonly Seg[],
  gens: readonly number[],
  closed: boolean,
  guides: readonly Seg[],
  src: readonly Seg[],
  distance: number,
): SegChain[] {
  const tree = indexSegs(src);
  const pieces = splitAtCrossings(chain, gens, closed, guides);
  const valid: SegChain[] = [];
  let ranOn = false;
  for (const p of pieces) {
    const ok = isValid(p, src, closed, tree, distance);
    const last = valid[valid.length - 1];
    // Of an open chain, pieces that follow one another stay together: at a crossing, a stray
    // piece that ends there (a mitre leg cut off from its corner) must not take the offset's
    // onward piece and so break the offset in two.
    if (ok && ranOn && !closed && last) for (const s of p.segs) last.segs.push(s);
    else if (ok) valid.push({ segs: p.segs.slice(), closed: p.closed });
    ranOn = ok;
  }
  const out: SegChain[] = [];
  for (const c of stitch(closed ? pruneStubs(valid) : valid, closed)) {
    const length = c.segs.reduce((t, s) => t + segLength(s), 0);
    if (length <= EPS) continue;
    // The offset of a closed chain is made of loops enclosing an area: an open run left over is
    // a scrap of a loop that was cut out, a flat loop is a shape that shrank to a line.
    if (closed && (!c.closed || Math.abs(closedArea(c.segs)) <= EPS * length)) continue;
    out.push(mergeCollinear(c));
  }
  return out;
}
