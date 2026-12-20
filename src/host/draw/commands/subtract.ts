/**
 * The SUBTRACT command: removes the area of some closed shapes from others.
 * @packageDocumentation
 */

import { booleanOp } from "../../../core/draw/ops/boolean";
import type { EntityId } from "../../../core/draw/types";
import type { Command } from "../controller";
import type { Selection } from "../selection";
import { fail, INVALID_INPUT } from "./common";
import { commitModify, createModifyCommand, quit } from "./modify";
import { createObjectSelector, type ObjectSelector } from "./select-objects";

/**
 * Creates the SUBTRACT command: "Select objects to subtract from" (the selection when there is
 * one), then "Select objects to subtract" (click, window, crossing; Enter finishes, an empty
 * Enter ends without a change); one undo step, refusals end it with the reason.
 * @param selection - The selection; cleared after the change.
 * @returns The command.
 */
export function createSubtractCommand(selection: Selection): Command {
  let from: readonly EntityId[] = [];
  let selector: ObjectSelector = createObjectSelector("Select objects to subtract");
  return createModifyCommand(
    "SUBTRACT",
    selection,
    {
      begin(ids, io) {
        from = ids;
        selector = createObjectSelector("Select objects to subtract");
        selector.show(io);
        return "continue";
      },
      onPoint(p, io, info) {
        selector.point(p, io, info.shift);
        return "continue";
      },
      onInput(input, io) {
        if (input.kind === "point") {
          selector.point(input.p, io, false);
          return "continue";
        }
        if (input.kind !== "empty") throw fail(INVALID_INPUT);
        const taken = new Set(from);
        const cut = selector.ids().filter((id) => !taken.has(id));
        if (cut.length === 0) return quit(io, selection);
        return commitModify(
          io,
          selection,
          () => booleanOp(io.drawing, "subtract", from, cut).drawing,
          "SUBTRACT",
        );
      },
      onMove(p, io) {
        selector.move(p, io);
      },
    },
    { prompt: "Select objects to subtract from" },
  );
}
