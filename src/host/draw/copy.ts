/**
 * Copying between the drawing and its surroundings: survey reference objects and GeoLibre map
 * features into the drawing, and drawing objects out to an ordinary GeoLibre layer.
 * @packageDocumentation
 */

import type { Feature, Geometry } from "geojson";
import { createProjector, resolveCrs, type Projector } from "../../core/crs/projector";
import { featuresToEntities } from "../../core/draw/convert/from-geojson";
import { toOrdinaryGeoJson } from "../../core/draw/convert/to-geojson";
import { DrawOpError } from "../../core/draw/errors";
import { addEntities, SURVEY_CRS_DIFFERS, surveyInDrawingCrs } from "../../core/draw/model";
import { stripId } from "../../core/draw/ops/basic";
import type { DrawingStore } from "../../core/draw/store";
import type {
  DrawEntity,
  Drawing,
  EntityId,
  EntityStyle,
  NewEntity,
  ResolvedCrs,
} from "../../core/draw/types";
import { defaultSettings } from "../../core/settings";
import type { HostApp } from "../app-types";

/** Undo label of copying survey objects into the drawing. */
export const COPY_FROM_SURVEY = "Copy from survey";

/** The style of a copied entity: everything by layer. */
const BY_LAYER: EntityStyle = { color: null, linetype: null, lineweight: null };

/**
 * Returns the drawing's current layer name, refusing a locked one.
 * @param d - The drawing.
 * @returns The current layer's name.
 * @throws {@link DrawOpError} When the current layer is locked.
 */
function unlockedCurrentLayer(d: Drawing): string {
  const layer = d.layers.find((l) => l.name === d.currentLayer);
  if (layer?.locked) throw new DrawOpError(`The layer ${layer.name} is locked.`);
  return d.currentLayer;
}

/**
 * Creates the projector of a resolved drawing CRS.
 * @param crs - The drawing's CRS.
 * @returns The projector between longitude / latitude and drawing metres.
 * @throws Error When the CRS cannot be resolved or parsed.
 */
function drawingProjector(crs: ResolvedCrs): Projector {
  return createProjector(resolveCrs(crs, [0, 0]));
}

/**
 * Adds copies of survey reference entities to a drawing, onto the current layer and by layer (the
 * reference's own colours are dropped). A reprojected (approximate) reference copies its
 * tessellated geometry.
 * @param d - The drawing.
 * @param refIndices - Indices into the reference's entities; unknown indices are ignored.
 * @returns The new drawing and the new ids, or `null` when nothing was copied.
 * @throws {@link DrawOpError} When the current layer is locked, or the survey is in another CRS
 *   than the drawing.
 */
export function withReferenceCopies(
  d: Drawing,
  refIndices: readonly number[],
): { drawing: Drawing; ids: EntityId[] } | null {
  if (!surveyInDrawingCrs(d)) throw new DrawOpError(SURVEY_CRS_DIFFERS);
  const layer = unlockedCurrentLayer(d);
  const source = d.reference?.entities ?? [];
  const items: NewEntity[] = [];
  for (const index of refIndices) {
    const e = source[index];
    if (!e) continue;
    items.push({ ...stripId(e), layer, style: BY_LAYER });
  }
  return items.length === 0 ? null : addEntities(d, items);
}

/**
 * Copies survey reference entities into the drawing (see {@link withReferenceCopies}) in one step
 * undoable as {@link COPY_FROM_SURVEY}.
 * @param store - The drawing store.
 * @param refIndices - Indices into the reference's entities; unknown indices are ignored.
 * @returns The ids of the new entities; empty (and the store unchanged) when nothing was copied.
 * @throws {@link DrawOpError} When the current layer is locked, or the survey is in another CRS
 *   than the drawing.
 */
export function copyReferenceIntoDrawing(
  store: DrawingStore,
  refIndices: readonly number[],
): EntityId[] {
  const copied = withReferenceCopies(store.get(), refIndices);
  if (!copied) return [];
  store.apply(copied.drawing, COPY_FROM_SURVEY);
  return copied.ids;
}

/**
 * Copies features of a GeoLibre layer into the drawing as polylines on the current layer (spec
 * section 6.8, call 1), projected into the drawing's CRS, in one step undoable as "Copy
 * features". Points and degenerate parts are skipped.
 * @param app - The host API; uses `getLayerFeatures`.
 * @param store - The drawing store.
 * @param layerId - The GeoLibre layer's id.
 * @param featureIds - The features to copy, by feature id or, for a feature without one, by its
 *   index in the layer (as GeoLibre's selection names them); `"all"` copies every feature.
 * @returns How many entities were added and how many parts were skipped; nothing is applied when
 *   no entity was added.
 * @throws {@link DrawOpError} When the drawing has no CRS, the current layer is locked, the host
 *   cannot read layer features, the layer is not found, or it has no inline features (a raster,
 *   tile or remote layer).
 */
export function copyFeaturesIntoDrawing(
  app: HostApp,
  store: DrawingStore,
  layerId: string,
  featureIds: readonly (string | number)[] | "all",
): { added: number; skipped: number } {
  const d = store.get();
  if (!d.crs) throw new DrawOpError("Set the drawing coordinate system first.");
  const layer = unlockedCurrentLayer(d);
  let features: Feature<Geometry | null>[] | undefined;
  try {
    features = app.getLayerFeatures?.(layerId);
  } catch {
    throw new DrawOpError("That GeoLibre layer was not found.");
  }
  if (!features) throw new DrawOpError("This GeoLibre version cannot read layer features.");
  if (features.length === 0) throw new DrawOpError("That layer has no features to copy.");
  if (featureIds !== "all") {
    const wanted = new Set(featureIds.map(String));
    features = features.filter((f, index) => wanted.has(String(f.id ?? index)));
  }
  const projector = drawingProjector(d.crs);
  const { entities, skipped } = featuresToEntities(features, (p) => projector.forward(p), layer);
  if (entities.length > 0) store.apply(addEntities(d, entities).drawing, "Copy features");
  return { added: entities.length, skipped };
}

/**
 * Copies drawing entities to a new ordinary GeoLibre GeoJSON layer (spec section 6.8, call 3);
 * the features carry `cadLayer` and `cadType`. The drawing is not changed.
 * @param app - The host API; uses `addGeoJsonLayer`.
 * @param store - The drawing store.
 * @param ids - The entities to copy, or `{ layer }` for every entity on that drawing layer.
 * @param name - The new GeoLibre layer's name.
 * @param drawingScale - The scale denominator, for dimension sizes; defaults to the export
 *   settings' default.
 * @returns The new layer's id and how many closed polylines without area were left out (see
 *   `toOrdinaryGeoJson`), or `null` when the host lacks `addGeoJsonLayer`, the drawing has no CRS,
 *   or nothing is left to copy.
 * @throws Error When the drawing CRS cannot be resolved or parsed.
 */
export function copyToGeoLibreLayer(
  app: HostApp,
  store: DrawingStore,
  ids: readonly EntityId[] | { layer: string },
  name: string,
  drawingScale = defaultSettings().drawingScale,
): { id: string; skipped: number } | null {
  const d = store.get();
  if (!d.crs) return null;
  let entities: DrawEntity[];
  if ("layer" in ids) {
    const layer = ids.layer;
    entities = d.entities.filter((e) => e.layer === layer);
  } else {
    const chosen = new Set(ids);
    entities = d.entities.filter((e) => chosen.has(e.id));
  }
  if (entities.length === 0) return null;
  const projector = drawingProjector(d.crs);
  const { data, skipped } = toOrdinaryGeoJson(
    entities,
    (p) => projector.inverse(p),
    d.dimStyle,
    drawingScale,
  );
  if (data.features.length === 0) return null;
  // The host's own contract types `addGeoJsonLayer` with a GeoJSON FeatureCollection; the
  // template's structural copy has no optional `id`, so the id-less features are rebuilt.
  const features = data.features.map((f) => ({
    type: "Feature" as const,
    geometry: f.geometry,
    properties: f.properties,
  }));
  const id = app.addGeoJsonLayer?.(name, { type: "FeatureCollection", features });
  return id === undefined ? null : { id, skipped };
}
