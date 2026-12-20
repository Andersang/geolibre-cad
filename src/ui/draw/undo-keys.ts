/**
 * Ctrl+Z / Ctrl+Y undo and redo of the drawing while the CAD panel or the map has focus (ruling
 * R-18a), and the focus rule the Delete key shares. GeoLibre's own undo listens on the window in
 * the bubble phase and skips prevented events, so this listener runs first (capture phase) and
 * prevents only the keys it takes.
 * @packageDocumentation
 */

import type { DrawingStore } from "../../core/draw/store";

/** Marks the command line, the one text field where Ctrl+Z may undo the drawing. */
export const COMMAND_LINE_ATTRIBUTE = "data-gce-command-line";

/** Input types that take no text, so Ctrl+Z there means the drawing. */
const NON_TEXT_INPUTS: ReadonlySet<string> = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
]);

/** Where the drawing's keys (undo, redo, Delete) count, read on every key. */
export interface KeyScopes {
  /** The mounted CAD panels. */
  panels(): readonly Element[];
  /** The map's canvas container, or `null` without the 2D map. */
  mapBox(): Element | null;
  /** Whether a GeoLibre map tool (Identify, feature selection, Geo Editor) owns the map. */
  mapToolActive(): boolean;
}

/**
 * Tells whether a key event asks for undo or redo: Ctrl (or Cmd) with Z undoes, with Y or
 * Shift+Z redoes; Alt never counts.
 * @param event - The key event.
 * @returns `"undo"`, `"redo"` or `null`.
 */
function undoAction(event: KeyboardEvent): "undo" | "redo" | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const k = event.key.toLowerCase();
  if (k === "z") return event.shiftKey ? "redo" : "undo";
  if (k === "y" && !event.shiftKey) return "redo";
  return null;
}

/**
 * Tells whether a key goes to text entry, whose own editing keys the browser runs: text-like
 * inputs, text areas and editable content. The command line counts as text entry only while it
 * holds text.
 * @param target - The event target.
 * @returns `true` for text entry.
 */
function isTextEntry(target: Element): boolean {
  if (target instanceof HTMLInputElement) {
    if (target.hasAttribute(COMMAND_LINE_ATTRIBUTE)) return target.value !== "";
    return !NON_TEXT_INPUTS.has(target.type);
  }
  if (target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

/**
 * Tells whether a key is meant for the drawing: it comes from inside a CAD panel, or from the
 * map while no GeoLibre map tool is active, and not from text entry.
 * @param event - The key event.
 * @param scopes - The panels, the map and whether a map tool owns the map.
 * @returns `true` when the drawing may take the key.
 */
export function isDrawingKey(event: KeyboardEvent, scopes: KeyScopes): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  const inPanel = scopes.panels().some((panel) => panel.contains(target));
  const inMap = !inPanel && (scopes.mapBox()?.contains(target) ?? false);
  if (!inPanel && !(inMap && !scopes.mapToolActive())) return false;
  return !isTextEntry(target);
}

/**
 * Undoes and redoes the drawing with Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z (Cmd on macOS).
 *
 * A key counts when {@link isDrawingKey} says so. Such a key is prevented and does nothing while
 * a command runs; otherwise it undoes or redoes the drawing, and is prevented, only when the
 * drawing has something to undo or redo. Every other key is left alone, so GeoLibre's own undo
 * runs.
 * @param store - The drawing store.
 * @param controller - Tells whether a command runs.
 * @param scopes - The panels, the map and whether a map tool owns the map.
 * @returns The function that stops listening.
 */
export function bindUndoKeys(
  store: DrawingStore,
  controller: { isRunning(): boolean },
  scopes: KeyScopes,
): () => void {
  const onKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    const action = undoAction(event);
    if (!action || !isDrawingKey(event, scopes)) return;
    if (controller.isRunning()) {
      event.preventDefault();
      return;
    }
    if (action === "undo" ? !store.canUndo() : !store.canRedo()) return;
    event.preventDefault();
    if (action === "undo") store.undo();
    else store.redo();
  };
  window.addEventListener("keydown", onKey, true);
  return () => {
    window.removeEventListener("keydown", onKey, true);
  };
}
