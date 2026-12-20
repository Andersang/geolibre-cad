/**
 * The EXPLODE command: breaks the selected polylines into lines and arcs.
 * @packageDocumentation
 */

import { explodeEntities } from "../../../core/draw/ops/basic";
import type { Command } from "../controller";
import type { Selection } from "../selection";
import { commitModify, createModifyCommand } from "./modify";

/**
 * Creates the EXPLODE command: objects (the selection, else "Select objects"), then explodes the
 * polylines among them as one undo step; refusals end it with the reason.
 * @param selection - The selection; cleared after the change.
 * @returns The command.
 */
export function createExplodeCommand(selection: Selection): Command {
  return createModifyCommand("EXPLODE", selection, {
    begin: (ids, io) =>
      commitModify(io, selection, () => explodeEntities(io.drawing, ids).drawing, "EXPLODE"),
  });
}
