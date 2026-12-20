/**
 * Tessellation of segments into polylines within a chord tolerance.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { sweep } from "./arc";
import { segEnd, segStart, type Seg } from "./segments";

/** Most points produced for one segment. */
const MAX_POINTS = 4096;

/**
 * Approximates a segment by points whose chords stay within a tolerance of the true curve.
 * @param s - The segment.
 * @param chordTol - The largest allowed sagitta (chord-to-arc distance) in metres.
 * @returns The points from the exact start to the exact end point: at least 2 (4 for a sweep
 *   over π) and at most 4096.
 */
export function tessellate(s: Seg, chordTol: number): Vec2[] {
  if (s.kind === "line") return [s.a, s.b];
  const total = s.ccw ? sweep(s.start, s.end) : sweep(s.end, s.start);
  // A chord spanning angle x has sagitta r·(1 − cos(x/2)) = 2r·sin²(x/4).
  const ratio = chordTol > 0 ? Math.min(1, Math.sqrt(chordTol / (2 * s.r))) : 0;
  const maxStep = 4 * Math.asin(ratio);
  const wanted = maxStep > 0 ? Math.ceil(total / maxStep) : MAX_POINTS;
  // Over half a turn needs at least 3 steps so the points do not collapse onto one chord.
  const n = Math.min(MAX_POINTS - 1, Math.max(total > Math.PI ? 3 : 1, wanted));
  const step = (s.ccw ? total : -total) / n;
  const pts: Vec2[] = [segStart(s)];
  for (let i = 1; i < n; i++) {
    const a = s.start + step * i;
    pts.push([s.c[0] + s.r * Math.cos(a), s.c[1] + s.r * Math.sin(a)]);
  }
  pts.push(segEnd(s));
  return pts;
}
