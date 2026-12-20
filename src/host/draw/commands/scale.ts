/**
 * The SCALE command: scales the selected objects about a base point.
 * @packageDocumentation
 */

import { scaleAbout } from "../../../core/draw/geom/transform";
import { moveEntities } from "../../../core/draw/ops/basic";
import type { EntityId } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import type { Selection } from "../selection";
import { fail, INVALID_INPUT } from "./common";
import { commitModify, createModifyCommand } from "./modify";

/** Message for a scale factor that is zero or negative. */
const FACTOR_NOT_POSITIVE = "The scale factor must be greater than zero.";

/**
 * Creates the SCALE command: objects (the selection, else "Select objects"), "Base point", then
 * a typed "Scale factor" greater than zero; one undo step.
 * @param selection - The selection; cleared after scaling.
 * @returns The command.
 */
export function createScaleCommand(selection: Selection): Command {
  let ids: readonly EntityId[] = [];
  let base: Vec2 | null = null;

  const takeBase = (io: CommandIO, p: Vec2): "continue" => {
    if (base) throw fail(INVALID_INPUT);
    base = p;
    io.prompt("Scale factor");
    return "continue";
  };

  return createModifyCommand("SCALE", selection, {
    begin(picked, io) {
      ids = picked;
      base = null;
      io.prompt("Base point");
      return "continue";
    },
    onPoint(p, io) {
      return takeBase(io, p);
    },
    onInput(input, io) {
      if (input.kind === "point") return takeBase(io, input.p);
      const from = base;
      if (!from || input.kind !== "distance") throw fail(INVALID_INPUT);
      if (!(input.value > 0)) throw fail(FACTOR_NOT_POSITIVE);
      const t = scaleAbout(from, input.value);
      return commitModify(io, selection, () => moveEntities(io.drawing, ids, t), "SCALE");
    },
  });
}
