/**
 * The ERASE command: deletes the selected objects.
 * @packageDocumentation
 */

import { deleteEntities } from "../../../core/draw/ops/basic";
import type { Command } from "../controller";
import type { Selection } from "../selection";
import { commitModify, createModifyCommand } from "./modify";

/**
 * Creates the ERASE command: objects (the selection, else "Select objects"), then deletes them as
 * one undo step; refusals end it with the reason.
 * @param selection - The selection; cleared after the change.
 * @returns The command.
 */
export function createEraseCommand(selection: Selection): Command {
  return createModifyCommand("ERASE", selection, {
    begin: (ids, io) => commitModify(io, selection, () => deleteEntities(io.drawing, ids), "ERASE"),
  });
}
