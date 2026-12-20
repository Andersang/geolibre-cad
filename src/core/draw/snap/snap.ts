/**
 * CAD object snaps (endpoint, midpoint, centre, quadrant, intersection, perpendicular, tangent,
 * nearest) and ortho / polar constraint of the cursor.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { arcQuadrants, isFullTurn } from "../geom/arc";
import { closestOnSeg, intersectSegs, perpendicularFoot, tangentPoints } from "../geom/intersect";
import { segMid, type Seg } from "../geom/segments";

/** A kind of object snap. */
export type SnapKind =
  | "endpoint"
  | "midpoint"
  | "center"
  | "quadrant"
  | "intersection"
  | "perpendicular"
  | "tangent"
  | "nearest";

/** Snap and constraint settings. */
export interface SnapSettings {
  /** Which snap kinds are active. */
  enabled: Readonly<Record<SnapKind, boolean>>;
  /** Lock the cursor to horizontal or vertical from the previous point. */
  ortho: boolean;
  /** Track angles that are multiples of {@link SnapSettings.polarIncrement}. */
  polar: boolean;
  /** The polar tracking increment in radians. */
  polarIncrement: number;
}

/** Default settings: every snap except nearest, polar tracking at 15°, ortho off. */
export const DEFAULT_SNAP_SETTINGS: SnapSettings = {
  enabled: {
    endpoint: true,
    midpoint: true,
    center: true,
    quadrant: true,
    intersection: true,
    perpendicular: true,
    tangent: true,
    nearest: false,
  },
  ortho: false,
  polar: true,
  polarIncrement: Math.PI / 12,
};

/** Something to snap to: CAD entities, reference entities and GeoLibre features alike. */
export interface SnapSource {
  /** The source's id, reported back in hits. */
  id: string;
  /** The source's geometry. */
  segs: readonly Seg[];
}

/** A snap result. */
export interface SnapHit {
  /** The kind of snap. */
  kind: SnapKind;
  /** The snapped point. */
  p: Vec2;
  /** The id of the source the point belongs to (the first of two for an intersection). */
  sourceId: string;
}

/**
 * A ranking bucket: a snap kind, or `"curveCenter"` for a centre offered because the cursor is
 * on its arc rather than near the centre itself.
 */
type Rank = SnapKind | "curveCenter";

/** Ranking buckets from the highest priority to the lowest. */
const PRIORITY: readonly Rank[] = [
  "endpoint",
  "intersection",
  "center",
  "midpoint",
  "quadrant",
  "perpendicular",
  "tangent",
  "curveCenter",
  "nearest",
];

/** Polar tracking captures angles within this many radians (2°) of an increment. */
const POLAR_CAPTURE = Math.PI / 90;

/** A candidate snap with its distance from the cursor. */
interface Candidate {
  p: Vec2;
  d: number;
  sourceId: string;
}

/**
 * Finds the object snap for a cursor position.
 * @param cursor - The cursor position in drawing coordinates.
 * @param tol - The snap aperture in drawing units: only points this close to the cursor count.
 * @param sources - The geometry to snap to (typically pre-filtered by a spatial index).
 * @param settings - The snap settings; disabled kinds are never returned.
 * @param from - The previous point of the command in progress, which perpendicular and tangent
 *   snaps need; `null` disables those two.
 * @returns The hit of the highest-priority kind within `tol` (endpoint, intersection, centre,
 *   midpoint, quadrant, perpendicular, tangent, nearest), nearest to the cursor within that
 *   kind; `null` when nothing is within `tol`. Full circles have no endpoint or midpoint. An
 *   arc's centre also counts when the cursor is within `tol` of the arc itself, but then ranks
 *   just above nearest, below every other kind.
 */
export function resolveSnap(
  cursor: Vec2,
  tol: number,
  sources: readonly SnapSource[],
  settings: SnapSettings,
  from: Vec2 | null,
): SnapHit | null {
  const { enabled } = settings;
  const best = new Map<Rank, Candidate>();
  const consider = (rank: Rank, p: Vec2, sourceId: string, dist?: number): void => {
    if (!enabled[rank === "curveCenter" ? "center" : rank]) return;
    const d = dist ?? Math.hypot(p[0] - cursor[0], p[1] - cursor[1]);
    if (d > tol) return;
    const prev = best.get(rank);
    if (!prev || d < prev.d) best.set(rank, { p, d, sourceId });
  };
  const near: { seg: Seg; id: string }[] = [];
  for (const src of sources) {
    for (const seg of src.segs) {
      const closest = closestOnSeg(seg, cursor);
      const curveDist = Math.hypot(closest[0] - cursor[0], closest[1] - cursor[1]);
      if (curveDist <= tol) {
        near.push({ seg, id: src.id });
      }
      consider("nearest", closest, src.id);
      const fullCircle = seg.kind === "arc" && isFullTurn(seg.start, seg.end);
      if (!fullCircle) {
        consider("endpoint", seg.a, src.id);
        consider("endpoint", seg.b, src.id);
        consider("midpoint", segMid(seg), src.id);
      }
      if (seg.kind === "arc") {
        consider("center", seg.c, src.id);
        // Hovering the curve also offers its centre, below every kind but nearest.
        consider("curveCenter", seg.c, src.id, curveDist);
        for (const q of arcQuadrants(seg)) consider("quadrant", q, src.id);
      }
      if (from) {
        const foot = perpendicularFoot(seg, from);
        if (foot) consider("perpendicular", foot, src.id);
        if (seg.kind === "arc") {
          for (const t of tangentPoints(seg, from)) consider("tangent", t, src.id);
        }
      }
    }
  }
  if (enabled.intersection) {
    for (let i = 0; i < near.length; i++) {
      const first = near[i];
      if (!first) continue;
      for (let j = i + 1; j < near.length; j++) {
        const second = near[j];
        if (!second) continue;
        for (const p of intersectSegs(first.seg, second.seg)) consider("intersection", p, first.id);
      }
    }
  }
  for (const rank of PRIORITY) {
    const hit = best.get(rank);
    if (hit) {
      return { kind: rank === "curveCenter" ? "center" : rank, p: hit.p, sourceId: hit.sourceId };
    }
  }
  return null;
}

/**
 * Constrains the cursor by ortho or polar tracking from the previous point; apply it only when
 * {@link resolveSnap} found no hit.
 * @param from - The previous point.
 * @param cursor - The cursor position.
 * @param settings - The snap settings. Ortho wins over polar.
 * @returns With ortho, the cursor locked to the dominant axis through `from`; with polar, the
 *   cursor turned onto the nearest multiple of the increment at the same distance when within 2°
 *   of it; otherwise the cursor unchanged.
 */
export function constrain(from: Vec2, cursor: Vec2, settings: SnapSettings): Vec2 {
  const dx = cursor[0] - from[0];
  const dy = cursor[1] - from[1];
  if (dx === 0 && dy === 0) return cursor;
  if (settings.ortho) {
    return Math.abs(dx) >= Math.abs(dy) ? [cursor[0], from[1]] : [from[0], cursor[1]];
  }
  const inc = settings.polarIncrement;
  if (!settings.polar || !(inc > 0)) return cursor;
  const rawAngle = Math.atan2(dy, dx);
  const angle = rawAngle < 0 ? rawAngle + 2 * Math.PI : rawAngle;
  const twoPi = 2 * Math.PI;
  const lower = Math.floor(angle / inc) * inc;
  const upper = Math.min(twoPi, lower + inc);
  const target = angle - lower <= upper - angle ? lower : upper;
  const snapped = target === twoPi ? 0 : target;
  const diff = Math.abs(angle - target);
  if (diff > Math.min(POLAR_CAPTURE, inc / 2)) return cursor;
  const dist = Math.hypot(dx, dy);
  return [from[0] + dist * Math.cos(snapped), from[1] + dist * Math.sin(snapped)];
}
