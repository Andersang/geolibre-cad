/**
 * Picking an entity under a click, shared by the commands that select objects.
 * @packageDocumentation
 */

import { closestOnSeg } from "../../../core/draw/geom/intersect";
import { entitySegments, type Seg } from "../../../core/draw/geom/segments";
import type { DrawEntity, Drawing } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";

/** Message shown when a pick finds no entity. */
export const NOTHING_FOUND = "Nothing found there.";

/** An entity found under a click, with its segment nearest to the click. */
export interface Picked {
  /** The entity. */
  entity: DrawEntity;
  /** The entity's segment nearest to the click. */
  seg: Seg;
}

/** Options of {@link pickEntity}. */
export interface PickOptions {
  /** Whether to skip entities on locked layers (selection); they are found by default. */
  skipLocked?: boolean;
  /**
   * The geometry to measure the distance to; `entitySegments` by default, which gives text and
   * dimensions none.
   */
  segments?: (e: DrawEntity) => readonly Seg[];
}

/**
 * Finds the entity nearest to a point within a tolerance, on layers that are on. By default text
 * and dimensions have no segments and are not found, and entities on locked layers are (the
 * operation then refuses them with its own message).
 * @param d - The drawing.
 * @param p - The picked point in drawing coordinates.
 * @param tolerance - The largest distance in metres, normally `CommandIO.pickTolerance`.
 * @param opts - Whether to skip locked layers and which geometry to measure to.
 * @returns The nearest entity and segment, the first in drawing order on a tie, or `null`.
 */
export function pickEntity(
  d: Drawing,
  p: Vec2,
  tolerance: number,
  opts: PickOptions = {},
): Picked | null {
  const usable = d.layers.filter((l) => l.on && !(opts.skipLocked === true && l.locked));
  const layers = new Set(usable.map((l) => l.name));
  const segmentsOf = opts.segments ?? entitySegments;
  let best: Picked | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const entity of d.entities) {
    if (!layers.has(entity.layer)) continue;
    for (const seg of segmentsOf(entity)) {
      const q = closestOnSeg(seg, p);
      const distance = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (distance <= tolerance && distance < bestDistance) {
        best = { entity, seg };
        bestDistance = distance;
      }
    }
  }
  return best;
}
