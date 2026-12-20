/**
 * The JOIN command: joins lines, arcs and open polylines that meet end to end into one polyline.
 * @packageDocumentation
 */

import { joinEntities } from "../../../core/draw/ops/basic";
import type { Command } from "../controller";
import type { Selection } from "../selection";
import { commitModify, createModifyCommand } from "./modify";

/**
 * Creates the JOIN command: objects (the selection, else "Select objects", at least two), then
 * joins them as one undo step; refusals end it with the reason.
 * @param selection - The selection; cleared after the change.
 * @returns The command.
 */
export function createJoinCommand(selection: Selection): Command {
  return createModifyCommand(
    "JOIN",
    selection,
    {
      begin: (ids, io) =>
        commitModify(io, selection, () => joinEntities(io.drawing, ids).drawing, "JOIN"),
    },
    { minimum: 2 },
  );
}
