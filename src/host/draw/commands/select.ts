/**
 * The SELECT command: gathers objects on the map and makes them the selection, which the
 * Properties section and the modify commands act on.
 * @packageDocumentation
 */

import type { Command } from "../controller";
import type { Selection } from "../selection";
import { fail, INVALID_INPUT } from "./common";
import { quit, SELECT_OBJECTS } from "./modify";
import { createObjectSelector } from "./select-objects";

/**
 * Creates the SELECT command: "Select objects" starting from the current selection (click,
 * window, crossing, Shift removes); Enter makes the gathered objects the selection, Esc keeps the
 * old one. Nothing is committed.
 * @param selection - The selection.
 * @returns The command.
 */
export function createSelectCommand(selection: Selection): Command {
  let selector = createObjectSelector(SELECT_OBJECTS);
  return {
    name: "SELECT",
    start(io) {
      selector = createObjectSelector(SELECT_OBJECTS, selection.ids());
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
      selection.set(selector.ids());
      return quit(io, selection);
    },
    onMove(p, io) {
      selector.move(p, io);
    },
    cancel(io) {
      quit(io, selection);
    },
  };
}
