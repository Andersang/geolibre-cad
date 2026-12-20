/**
 * The MOVE command: moves the selected objects from a base point to a second point.
 * @packageDocumentation
 */

import { translation, type Similarity } from "../../../core/draw/geom/transform";
import { moveEntities } from "../../../core/draw/ops/basic";
import type { EntityId } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import type { Selection } from "../selection";
import { directDistance, fail, INVALID_INPUT } from "./common";
import { commitModify, createModifyCommand, transformedPreview } from "./modify";

/**
 * Builds the translation from one point to another.
 * @param from - The base point.
 * @param to - The second point.
 * @returns The transform.
 */
export function displacement(from: Vec2, to: Vec2): Similarity {
  return translation(to[0] - from[0], to[1] - from[1]);
}

/**
 * Creates the MOVE command: objects (the selection, else "Select objects"), "Base point", then
 * "Second point" (clicked, typed, or a direct distance towards the cursor); one undo step.
 * @param selection - The selection; cleared after the move.
 * @returns The command.
 */
export function createMoveCommand(selection: Selection): Command {
  let ids: readonly EntityId[] = [];
  let base: Vec2 | null = null;
  let cursor: Vec2 | null = null;

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (!base) {
      base = p;
      io.prompt("Second point");
      return "continue";
    }
    const t = displacement(base, p);
    return commitModify(io, selection, () => moveEntities(io.drawing, ids, t), "MOVE");
  };

  return createModifyCommand("MOVE", selection, {
    begin(picked, io) {
      ids = picked;
      base = null;
      cursor = null;
      io.prompt("Base point");
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      if (input.kind === "point") return take(io, input.p);
      if (input.kind === "distance" && base) {
        return take(io, directDistance(base, cursor, input.value));
      }
      throw fail(INVALID_INPUT);
    },
    onMove(p, io) {
      cursor = p;
      if (base) io.preview(transformedPreview(io.drawing, ids, displacement(base, p)));
    },
  });
}
