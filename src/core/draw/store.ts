/**
 * Undo/redo store holding the current drawing.
 * @packageDocumentation
 */

import { assertFiniteChange } from "./finite";
import type { Drawing } from "./types";

/** What kind of change a store notification reports. */
export type StoreChange = "apply" | "undo" | "redo" | "replace" | "untracked";

/** A store of the current drawing with bounded undo/redo history. */
export interface DrawingStore {
  /** Returns the current drawing. */
  get(): Drawing;
  /**
   * Makes `next` current and records the previous state for undo; clears redo. This is the one
   * way changes enter the drawing (commands, import, copy, CRS and layer edits), so it refuses
   * coordinates that could not be saved.
   * @throws DrawOpError "The result has coordinates that are too large." when a new or changed
   *   entity or survey reference holds a number that is not finite; the store is then unchanged.
   */
  apply(next: Drawing, label: string): void;
  /** Steps back one change; returns false when there is nothing to undo. */
  undo(): boolean;
  /** Steps forward one undone change; returns false when there is nothing to redo. */
  redo(): boolean;
  /** Whether `undo` would succeed. */
  canUndo(): boolean;
  /** Whether `redo` would succeed. */
  canRedo(): boolean;
  /** The label of the change `undo` would revert, or null. */
  undoLabel(): string | null;
  /** Replaces the drawing and resets history (project load). */
  replace(d: Drawing): void;
  /**
   * Applies `update` to the current drawing and to every undo and redo snapshot, records nothing
   * and notifies listeners. For state mirrored from outside the drawing (a layer's visibility in
   * GeoLibre) that undo and redo must neither revert nor lose.
   */
  setUntracked(update: (d: Drawing) => Drawing): void;
  /**
   * Registers a change listener, called with the new drawing and the kind of change; returns the
   * unsubscribe function.
   */
  subscribe(listener: (d: Drawing, change: StoreChange) => void): () => void;
}

interface HistoryEntry {
  drawing: Drawing;
  label: string;
}

/**
 * Creates a drawing store.
 * @param initial - The starting drawing.
 * @param historyLimit - The maximum number of undo steps kept.
 * @returns The store.
 */
export function createDrawingStore(initial: Drawing, historyLimit = 200): DrawingStore {
  let current = initial;
  let past: HistoryEntry[] = [];
  let future: HistoryEntry[] = [];
  const listeners = new Set<(d: Drawing, change: StoreChange) => void>();

  const notify = (change: StoreChange): void => {
    for (const listener of [...listeners]) listener(current, change);
  };

  return {
    get: () => current,
    apply(next, label) {
      assertFiniteChange(current, next);
      past.push({ drawing: current, label });
      if (past.length > historyLimit) past = past.slice(past.length - historyLimit);
      future = [];
      current = next;
      notify("apply");
    },
    undo() {
      const entry = past.pop();
      if (!entry) return false;
      future.push({ drawing: current, label: entry.label });
      current = entry.drawing;
      notify("undo");
      return true;
    },
    redo() {
      const entry = future.pop();
      if (!entry) return false;
      past.push({ drawing: current, label: entry.label });
      current = entry.drawing;
      notify("redo");
      return true;
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    undoLabel: () => past[past.length - 1]?.label ?? null,
    replace(d) {
      current = d;
      past = [];
      future = [];
      notify("replace");
    },
    setUntracked(update) {
      const entry = (e: HistoryEntry): HistoryEntry => ({
        drawing: update(e.drawing),
        label: e.label,
      });
      past = past.map(entry);
      future = future.map(entry);
      current = update(current);
      notify("untracked");
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
