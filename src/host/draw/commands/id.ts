/**
 * The ID command: shows the drawing coordinates of a point.
 * @packageDocumentation
 */

import { formatLength } from "../../../core/draw/format";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import { fail, INVALID_INPUT } from "./common";

/**
 * Shows a point's coordinates and ends.
 * @param io - The command's input and output.
 * @param p - The point.
 * @returns `"done"`.
 */
function show(io: CommandIO, p: Vec2): "done" {
  const decimals = io.drawing.dimStyle.decimals;
  io.prompt(`X ${formatLength(p[0], decimals)}, Y ${formatLength(p[1], decimals)}`);
  return "done";
}

/**
 * Creates the ID command: "Point" (clicked, snapped, or typed), then the command ends showing
 * "X <x>, Y <y>" in drawing coordinates with the dimension style's decimals. Nothing is
 * committed.
 * @returns The command.
 */
export function createIdCommand(): Command {
  return {
    name: "ID",
    start(io) {
      io.prompt("Point");
      return "continue";
    },
    onPoint(p, io) {
      return show(io, p);
    },
    onInput(input, io) {
      if (input.kind === "point") return show(io, input.p);
      throw fail(INVALID_INPUT);
    },
  };
}
