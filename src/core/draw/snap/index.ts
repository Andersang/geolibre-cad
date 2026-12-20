/**
 * Spatial index of snap sources: an R-tree (rbush) over segment bounds, so the snap search only
 * looks at geometry near the cursor.
 * @packageDocumentation
 */

import RBush, { type BBox } from "rbush";
import type { Vec2 } from "../../types";
import { segBounds } from "../geom/measure";
import type { SnapSource } from "./snap";

/** A spatial index answering "which sources lie near this point". */
export interface SnapIndex {
  /**
   * Finds the sources with a segment, or an arc centre, whose bounds lie within a distance.
   * @param cursor - The point.
   * @param tol - The distance in drawing units.
   * @returns The candidate sources, each once; a superset of those within `tol`.
   */
  query(cursor: Vec2, tol: number): SnapSource[];
}

/** An index entry: one segment's bounds (or an arc centre) and its source. */
interface Item extends BBox {
  source: SnapSource;
}

/**
 * Builds a spatial index over snap sources.
 * @param sources - The sources.
 * @returns The index, bulk-loaded with one entry per segment plus one per arc centre (so a
 *   centre snap is found even when the cursor is far from the arc itself).
 */
export function buildSnapIndex(sources: readonly SnapSource[]): SnapIndex {
  const items: Item[] = [];
  for (const source of sources) {
    for (const seg of source.segs) {
      items.push({ ...segBounds(seg), source });
      if (seg.kind === "arc") {
        const [cx, cy] = seg.c;
        items.push({ minX: cx, minY: cy, maxX: cx, maxY: cy, source });
      }
    }
  }
  const tree = new RBush<Item>();
  tree.load(items);
  return {
    query(cursor: Vec2, tol: number): SnapSource[] {
      const found = tree.search({
        minX: cursor[0] - tol,
        minY: cursor[1] - tol,
        maxX: cursor[0] + tol,
        maxY: cursor[1] + tol,
      });
      const seen = new Set<SnapSource>();
      const out: SnapSource[] = [];
      for (const item of found) {
        if (seen.has(item.source)) continue;
        seen.add(item.source);
        out.push(item.source);
      }
      return out;
    },
  };
}
