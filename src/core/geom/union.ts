/**
 * Union of many polygons without spreading them as call arguments.
 * @packageDocumentation
 */

import { union, type Geom, type MultiPolygon } from "polygon-clipping";

/** Most polygons passed to one polygon-clipping call. */
const BATCH = 32;

/**
 * Unites polygons in batches of at most {@link BATCH}, then unites the batch results the same
 * way, so the call depth stays small and no argument list grows with the input.
 *
 * @param parts - The polygons to unite.
 * @returns The union, empty when there are no parts.
 * @throws Error when polygon-clipping rejects the geometry.
 */
export function unionAll(parts: readonly Geom[]): MultiPolygon {
  let level: Geom[] = [...parts];
  if (level.length === 0) return [];
  do {
    const next: Geom[] = [];
    for (let i = 0; i < level.length; i += BATCH) {
      const [first, ...rest] = level.slice(i, i + BATCH);
      if (first) next.push(union(first, ...rest));
    }
    level = next;
  } while (level.length > 1);
  const only = level[0];
  return only ? union(only) : [];
}
