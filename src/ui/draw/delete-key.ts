/**
 * The Delete key erases the selection (ruling C-2), with the same focus scope as the undo keys.
 * @packageDocumentation
 */

import { createEraseCommand } from "../../host/draw/commands/erase";
import type { Command } from "../../host/draw/controller";
import type { Selection } from "../../host/draw/selection";
import { isDrawingKey, type KeyScopes } from "./undo-keys";

/**
 * Erases the selection with Delete, as the ERASE command does: one undo step "ERASE", the
 * selection cleared, and a refusal (an object on a locked layer) shown on the command line.
 *
 * Delete counts when {@link isDrawingKey} says so, without Ctrl, Alt or Cmd, while no command
 * runs and something is selected; it is then prevented. Every other key, Backspace included, is
 * left alone.
 * @param selection - The selection to erase.
 * @param controller - Runs the ERASE command and tells whether a command runs.
 * @param scopes - The panels, the map and whether a map tool owns the map.
 * @returns The function that stops listening.
 */
export function bindDeleteKey(
  selection: Selection,
  controller: { isRunning(): boolean; run(cmd: Command): void },
  scopes: KeyScopes,
): () => void {
  const onKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.key !== "Delete") return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (!isDrawingKey(event, scopes) || controller.isRunning()) return;
    if (selection.ids().length === 0) return;
    event.preventDefault();
    controller.run(createEraseCommand(selection));
  };
  window.addEventListener("keydown", onKey, true);
  return () => {
    window.removeEventListener("keydown", onKey, true);
  };
}
