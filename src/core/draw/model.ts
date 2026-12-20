/**
 * Immutable helpers over the drawing model. Every function returns a new drawing and never
 * mutates its input.
 * @packageDocumentation
 */

import { DrawOpError } from "./errors";
import type { DimStyle, DrawEntity, DrawLayer, Drawing, EntityId, NewEntity } from "./types";

/** Default dimension style, in paper millimetres. */
export const DEFAULT_DIM_STYLE: DimStyle = {
  textHeight: 2.5,
  arrowSize: 2.5,
  extOffset: 1.25,
  extBeyond: 1.25,
  decimals: 3,
};

/** The layer every DXF has. The drawing keeps it, but never draws on it. */
export const LAYER_ZERO = "0";

/** The layer a new drawing draws on. */
const FIRST_LAYER_NAME = "Layer 1";

/** Refusal of removing a drawing's last layer that can be drawn on. */
const LAST_LAYER_REFUSED = "A drawing needs at least one layer.";

/**
 * Builds a layer with the default properties: ACI 7, Continuous, Default lineweight, on and
 * unlocked.
 * @param name - The layer name.
 * @returns The layer.
 */
export function defaultLayer(name: string): DrawLayer {
  return {
    name,
    color: { aci: 7, trueColor: null },
    linetype: "Continuous",
    lineweight: -3,
    on: true,
    locked: false,
  };
}

/**
 * Creates an empty drawing with layer "0" and the current layer "Layer 1".
 * @returns A new drawing with no entities, no CRS and `nextId` 1.
 */
export function emptyDrawing(): Drawing {
  return {
    version: 1,
    crs: null,
    layers: [defaultLayer(LAYER_ZERO), defaultLayer(FIRST_LAYER_NAME)],
    currentLayer: FIRST_LAYER_NAME,
    entities: [],
    dimStyle: { ...DEFAULT_DIM_STYLE },
    nextId: 1,
    reference: null,
  };
}

function assignIds(
  nextId: number,
  items: readonly NewEntity[],
): { entities: DrawEntity[]; ids: EntityId[]; nextId: number } {
  const entities: DrawEntity[] = [];
  const ids: EntityId[] = [];
  let counter = nextId;
  for (const item of items) {
    const id = `e${String(counter)}`;
    counter += 1;
    entities.push({ ...item, id });
    ids.push(id);
  }
  return { entities, ids, nextId: counter };
}

/**
 * Appends entities, giving each the next free id.
 * @param d - The drawing.
 * @param items - The entities to add, without ids.
 * @returns The new drawing and the ids assigned, in order.
 */
export function addEntities(
  d: Drawing,
  items: readonly NewEntity[],
): { drawing: Drawing; ids: EntityId[] } {
  return replaceEntities(d, [], items);
}

/**
 * Removes entities and appends new ones in a single step.
 * @param d - The drawing.
 * @param removed - Ids of the entities to remove; unknown ids are ignored.
 * @param added - The entities to add, without ids.
 * @returns The new drawing and the ids assigned to the added entities, in order.
 */
export function replaceEntities(
  d: Drawing,
  removed: readonly EntityId[],
  added: readonly NewEntity[],
): { drawing: Drawing; ids: EntityId[] } {
  const gone = new Set(removed);
  const assigned = assignIds(d.nextId, added);
  const kept = d.entities.filter((e) => !gone.has(e.id));
  return {
    drawing: { ...d, entities: [...kept, ...assigned.entities], nextId: assigned.nextId },
    ids: assigned.ids,
  };
}

/**
 * Adds a layer or replaces an existing one; when renaming, moves its entities.
 * @param d - The drawing.
 * @param layer - The new or updated layer definition.
 * @param renameFrom - The previous name when the layer is being renamed.
 * @returns The new drawing.
 * @throws DrawOpError When renaming layer "0", renaming from an unknown layer, or onto a name
 * already used by another layer.
 */
export function upsertLayer(d: Drawing, layer: DrawLayer, renameFrom?: string): Drawing {
  const from = renameFrom ?? layer.name;
  if (from !== layer.name) {
    if (from === LAYER_ZERO) throw new DrawOpError('Layer "0" cannot be renamed.');
    if (!d.layers.some((l) => l.name === from)) {
      throw new DrawOpError(`Layer "${from}" does not exist.`);
    }
    if (d.layers.some((l) => l.name === layer.name)) {
      throw new DrawOpError(`A layer named "${layer.name}" already exists.`);
    }
  }
  const exists = d.layers.some((l) => l.name === from);
  const layers = exists ? d.layers.map((l) => (l.name === from ? layer : l)) : [...d.layers, layer];
  const entities =
    from === layer.name
      ? d.entities
      : d.entities.map((e) => (e.layer === from ? { ...e, layer: layer.name } : e));
  return {
    ...d,
    layers,
    entities,
    currentLayer: d.currentLayer === from ? layer.name : d.currentLayer,
  };
}

/**
 * Removes a layer together with its entities.
 * @param d - The drawing.
 * @param name - The layer to remove.
 * @returns The new drawing; if the current layer was removed, the first remaining unlocked
 *   layer other than "0" becomes current, or the first one other than "0" when all are locked.
 * @throws DrawOpError When the layer is "0", does not exist, or is the last layer other than
 *   "0" ({@link LAST_LAYER_REFUSED}).
 */
export function removeLayer(d: Drawing, name: string): Drawing {
  if (name === LAYER_ZERO) throw new DrawOpError('Layer "0" cannot be removed.');
  if (!d.layers.some((l) => l.name === name)) {
    throw new DrawOpError(`Layer "${name}" does not exist.`);
  }
  const layers = d.layers.filter((l) => l.name !== name);
  const next = layerToDrawOn(layers);
  if (next === undefined) throw new DrawOpError(LAST_LAYER_REFUSED);
  return {
    ...d,
    layers,
    entities: d.entities.filter((e) => e.layer !== name),
    currentLayer: d.currentLayer === name ? next : d.currentLayer,
  };
}

/**
 * Picks the layer to make current: the first unlocked layer other than "0", else the first
 * layer other than "0".
 * @param layers - The layers, in drawing order.
 * @returns The layer name, or `undefined` when there is no layer other than "0".
 */
function layerToDrawOn(layers: readonly DrawLayer[]): string | undefined {
  const drawable = layers.filter((l) => l.name !== LAYER_ZERO);
  return (drawable.find((l) => !l.locked) ?? drawable[0])?.name;
}

/**
 * Makes a layer the current layer, the one new objects are drawn on.
 * @param d - The drawing.
 * @param name - The layer.
 * @returns The new drawing.
 * @throws DrawOpError When the layer is "0" or does not exist.
 */
export function setCurrentLayer(d: Drawing, name: string): Drawing {
  if (name === LAYER_ZERO) throw new DrawOpError('Layer "0" cannot be the current layer.');
  if (!d.layers.some((l) => l.name === name)) {
    throw new DrawOpError(`Layer "${name}" does not exist.`);
  }
  return { ...d, currentLayer: name };
}

/**
 * Moves a drawing off layer "0": when "0" is current (a drawing saved before layer "0" was
 * hidden), "Layer 1" becomes current, added with the default properties unless the drawing
 * already has it. When the drawing's own "Layer 1" is locked, the first unlocked layer other
 * than "0" becomes current instead, or the first one other than "0" when all are locked.
 * Objects stay on their layers.
 * @param d - The drawing.
 * @returns The drawing itself when its current layer is not "0"; otherwise the new drawing.
 */
export function normaliseCurrentLayer(d: Drawing): Drawing {
  if (d.currentLayer !== LAYER_ZERO) return d;
  const first = d.layers.find((l) => l.name === FIRST_LAYER_NAME);
  if (!first) {
    return {
      ...d,
      layers: [...d.layers, defaultLayer(FIRST_LAYER_NAME)],
      currentLayer: FIRST_LAYER_NAME,
    };
  }
  return {
    ...d,
    currentLayer: first.locked ? (layerToDrawOn(d.layers) ?? FIRST_LAYER_NAME) : FIRST_LAYER_NAME,
  };
}

/**
 * Lists the layers to show to the user: every layer but "0", and "0" too while it holds
 * objects, so they stay manageable.
 * @param d - The drawing.
 * @returns The layers, in drawing order.
 */
export function shownLayers(d: Drawing): DrawLayer[] {
  const zeroUsed = d.entities.some((e) => e.layer === LAYER_ZERO);
  return d.layers.filter((l) => zeroUsed || l.name !== LAYER_ZERO);
}

/** Message of a survey operation refused because the survey and the drawing CRS differ. */
export const SURVEY_CRS_DIFFERS =
  "The survey is in a different coordinate system from the drawing.";

/**
 * Tells whether a drawing's survey reference is in the drawing's CRS, so its coordinates can be
 * used as drawing coordinates (snapped to, copied). A survey is placed in the drawing's CRS on
 * import; they differ only for drawings saved before the CRS picker was locked by a survey.
 * @param d - The drawing.
 * @returns `true` without a survey, or when both CRSs are the same EPSG code or proj4 string;
 *   `false` when the drawing has no CRS but a survey.
 */
export function surveyInDrawingCrs(d: Drawing): boolean {
  const ref = d.reference?.crs;
  const crs = d.crs;
  if (!ref) return true;
  if (ref.kind === "epsg") return crs?.kind === "epsg" && crs.code === ref.code;
  return crs?.kind === "custom" && crs.proj4 === ref.proj4;
}
