/**
 * The survey reference as snap targets for the drawing commands.
 * @packageDocumentation
 */

import { entitySegments } from "../../core/draw/geom/segments";
import { surveyInDrawingCrs } from "../../core/draw/model";
import type { SnapSource } from "../../core/draw/snap/snap";
import type { DrawingStore } from "../../core/draw/store";
import type { SurveyReference } from "../../core/draw/types";

/**
 * Gives the survey reference's objects on survey layers that are on as snap sources. Nothing is
 * given while the survey is hidden in GeoLibre's Layers panel, or in another CRS than the
 * drawing (its coordinates would be wrong in the drawing). The same array is returned while the
 * reference and both checks are unchanged, so the controller's snap index is kept.
 * @param store - The drawing store.
 * @param visible - Whether GeoLibre shows the survey (`gcad-ref`'s own visibility); read on
 *   every call, so it must be cheap.
 * @returns A function giving the sources, read by the controller as needed.
 */
export function createReferenceSnapSources(
  store: DrawingStore,
  visible: () => boolean,
): () => readonly SnapSource[] {
  let cached: { reference: SurveyReference | null; usable: boolean; sources: SnapSource[] } | null =
    null;
  return () => {
    const d = store.get();
    const reference = d.reference;
    const usable = surveyInDrawingCrs(d) && visible();
    if (cached?.reference !== reference || cached.usable !== usable) {
      const sources: SnapSource[] = [];
      if (reference && usable) {
        const on = new Set(reference.layers.filter((l) => l.on).map((l) => l.name));
        for (const [i, e] of reference.entities.entries()) {
          if (!on.has(e.layer)) continue;
          const segs = entitySegments(e);
          if (segs.length > 0) sources.push({ id: `ref:${String(i)}`, segs });
        }
      }
      cached = { reference, usable, sources };
    }
    return cached.sources;
  };
}
