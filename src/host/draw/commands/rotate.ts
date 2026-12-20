/**
 * The ROTATE command: turns the selected objects about a base point.
 * @packageDocumentation
 */

import { angleTo } from "../../../core/draw/dim/dim-geom";
import { rotationAbout } from "../../../core/draw/geom/transform";
import { moveEntities } from "../../../core/draw/ops/basic";
import type { EntityId } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import type { Selection } from "../selection";
import { fail, INVALID_INPUT, samePoint } from "./common";
import { commitModify, createModifyCommand, transformedPreview } from "./modify";

/**
 * Creates the ROTATE command: objects (the selection, else "Select objects"), "Base point",
 * then "Rotation angle": typed degrees (`90` or `<90`), or a picked point giving the angle from
 * the base point; one undo step.
 * @param selection - The selection; cleared after the rotation.
 * @returns The command.
 */
export function createRotateCommand(selection: Selection): Command {
  let ids: readonly EntityId[] = [];
  let base: Vec2 | null = null;

  const rotate = (io: CommandIO, from: Vec2, angle: number): "done" => {
    const t = rotationAbout(from, angle);
    return commitModify(io, selection, () => moveEntities(io.drawing, ids, t), "ROTATE");
  };

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (!base) {
      base = p;
      io.prompt("Rotation angle");
      return "continue";
    }
    if (samePoint(base, p)) throw fail("Pick a point away from the base point.");
    return rotate(io, base, angleTo(base, p));
  };

  return createModifyCommand("ROTATE", selection, {
    begin(picked, io) {
      ids = picked;
      base = null;
      io.prompt("Base point");
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      if (input.kind === "point") return take(io, input.p);
      if (base && input.kind === "distance") return rotate(io, base, (input.value * Math.PI) / 180);
      if (base && input.kind === "angle") return rotate(io, base, input.value);
      throw fail(INVALID_INPUT);
    },
    onMove(p, io) {
      if (!base || samePoint(base, p)) return;
      io.preview(transformedPreview(io.drawing, ids, rotationAbout(base, angleTo(base, p))));
    },
  });
}
