/**
 * The INTERSECT command: keeps the area the selected closed shapes share.
 * @packageDocumentation
 */

import { booleanOp } from "../../../core/draw/ops/boolean";
import type { Command } from "../controller";
import type { Selection } from "../selection";
import { commitModify, createModifyCommand } from "./modify";

/**
 * Creates the INTERSECT command: objects (the selection, else "Select objects", at least two),
 * then, with the first object picked against the rest, keeps their common area as one undo step;
 * refusals end it with the reason.
 * @param selection - The selection; cleared after the change.
 * @returns The command.
 */
export function createIntersectCommand(selection: Selection): Command {
  return createModifyCommand(
    "INTERSECT",
    selection,
    {
      begin: (ids, io) =>
        commitModify(
          io,
          selection,
          () => booleanOp(io.drawing, "intersect", ids.slice(0, 1), ids.slice(1)).drawing,
          "INTERSECT",
        ),
    },
    { minimum: 2 },
  );
}
