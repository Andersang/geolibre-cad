/**
 * Saving the CAD drawing with the GeoLibre project, through the plugin's `getProjectState` and
 * `applyProjectState` hooks.
 * @packageDocumentation
 */

import { emptyDrawing } from "../../core/draw/model";
import {
  DrawingFormatError,
  parseDrawing,
  parseDrawingLenient,
  serializeDrawing,
} from "../../core/draw/serialize";
import type { DrawingStore } from "../../core/draw/store";
import type { Drawing } from "../../core/draw/types";

/** What applying a project state did. */
export type CadStateResult =
  /** The drawing was restored (or already equal); `dropped` objects could not be read. */
  | { kind: "applied"; dropped: number }
  /** The state could not be read at all; the drawing was emptied. */
  | { kind: "unreadable"; message: string };

/**
 * Builds the plugin's project state: the current drawing in JSON-safe form.
 * @param store - The drawing store.
 * @returns `{ drawing }`, where `drawing` is the serialized current drawing.
 * @throws Never throws.
 */
export function getCadProjectState(store: DrawingStore): unknown {
  return { drawing: serializeDrawing(store.get()) };
}

/**
 * Reads a drawing from the plugin's project state, leaving out the objects that cannot be read.
 * @param state - The state, as read back from the project file; `undefined` (a project without a
 *   drawing) reads as an empty drawing.
 * @returns The drawing and how many objects were left out.
 * @throws DrawingFormatError When the state cannot be read at all (not an object, an unsupported
 *   version, malformed layers, CRS or dimension style).
 */
function readState(state: unknown): { drawing: Drawing; dropped: number } {
  if (state === undefined) return { drawing: emptyDrawing(), dropped: 0 };
  const raw =
    typeof state === "object" && state !== null
      ? (state as { drawing?: unknown }).drawing
      : undefined;
  return parseDrawingLenient(raw);
}

/**
 * Restores the drawing from the plugin's project state, replacing the current drawing and its
 * undo history. A state equal to the current drawing changes nothing (the undo history is kept).
 * An object that cannot be read (a coordinate saved as `null`, an unknown type) is left out and
 * counted; a state that cannot be read at all empties the drawing, so no other project's
 * drawing stays on the map, and logs a warning.
 * @param store - The drawing store.
 * @param state - The state `getCadProjectState` produced, as read back from the project file;
 *   `undefined` for a project without a drawing.
 * @returns What was done: `applied` with the number of objects left out, or `unreadable` with
 *   the reason.
 * @throws Error for failures other than malformed data (bugs).
 */
export function applyCadProjectState(store: DrawingStore, state: unknown): CadStateResult {
  let read: { drawing: Drawing; dropped: number };
  try {
    read = readState(state);
  } catch (error) {
    if (!(error instanceof DrawingFormatError)) throw error;
    console.warn(`[GeoLibre CAD] The saved drawing could not be read: ${error.message}`);
    store.replace(emptyDrawing());
    return { kind: "unreadable", message: error.message };
  }
  // GeoLibre re-applies the live state on a map re-initialisation or renderer swap; leave the
  // drawing, and its undo history, alone when nothing changed.
  if (!sameDrawing(read.drawing, store.get())) store.replace(read.drawing);
  return { kind: "applied", dropped: read.dropped };
}

/**
 * Words the notice about objects left out on load.
 * @param dropped - How many objects were left out.
 * @returns For example `"3 objects could not be read and were left out."`; `null` for none.
 */
export function droppedNotice(dropped: number): string | null {
  if (dropped <= 0) return null;
  return dropped === 1
    ? "1 object could not be read and was left out."
    : `${String(dropped)} objects could not be read and were left out.`;
}

/**
 * Compares two drawings by their serialized form, after passing both through the parser so that
 * key order and arc-angle normalisation agree.
 * @returns Whether the drawings are the same.
 */
function sameDrawing(a: Drawing, b: Drawing): boolean {
  const canonical = (d: Drawing): string =>
    JSON.stringify(serializeDrawing(parseDrawing(serializeDrawing(d))));
  try {
    return canonical(a) === canonical(b);
  } catch {
    return false;
  }
}

/**
 * Gives a key that is equal for two project states exactly when they restore the same drawing
 * (whatever their key order), so a state GeoLibre hands back again can be recognised. No state
 * (`undefined`) has the key of an empty drawing; a state that cannot be read is keyed by its
 * JSON text.
 * @param state - The state, as `getCadProjectState` produced it or as read from a project file.
 * @returns The key.
 */
export function projectStateKey(state: unknown): string {
  try {
    return `drawing:${JSON.stringify(serializeDrawing(readState(state).drawing))}`;
  } catch (error) {
    if (!(error instanceof DrawingFormatError)) throw error;
    try {
      return `unreadable:${JSON.stringify(state)}`;
    } catch {
      return `unreadable:${String(state)}`;
    }
  }
}
