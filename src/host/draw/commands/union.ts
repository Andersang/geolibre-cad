/**
 * The UNION command: merges the selected closed shapes into one.
 * @packageDocumentation
 */

import { booleanOp } from "../../../core/draw/ops/boolean";
import type { Command } from "../controller";
import type { Selection } from "../selection";
import { commitModify, createModifyCommand } from "./modify";

/**
 * Creates the UNION command: objects (the selection, else "Select objects", at least two), then,
 * with the first object picked against the rest, merges them as one undo step; refusals end it with
 * the reason.
 * @param selection - The selection; cleared after the change.
 * @returns The command.
 */
export function createUnionCommand(selection: Selection): Command {
  return createModifyCommand(
    "UNION",
    selection,
    {
      begin: (ids, io) =>
        commitModify(
          io,
          selection,
          () => booleanOp(io.drawing, "union", ids.slice(0, 1), ids.slice(1)).drawing,
          "UNION",
        ),
    },
    { minimum: 2 },
  );
}
