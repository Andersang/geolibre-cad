/**
 * The MIRROR command: mirrors the selected objects across a line, keeping or erasing the
 * source objects.
 * @packageDocumentation
 */

import { mirrorAcross } from "../../../core/draw/geom/transform";
import { copyEntities, moveEntities } from "../../../core/draw/ops/basic";
import type { EntityId } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import type { Selection } from "../selection";
import {
  DIFFERENT_POINT,
  fail,
  INVALID_INPUT,
  optionOf,
  resolvePointInput,
  samePoint,
  type CommandOption,
} from "./common";
import { commitModify, createModifyCommand, transformedPreview } from "./modify";

const YES: CommandOption = { id: "Y", label: "Yes" };
const NO: CommandOption = { id: "N", label: "No" };

/**
 * Creates the MIRROR command: objects (the selection, else "Select objects"), "First point of
 * mirror line", "Second point of mirror line", then "Erase source objects? [Yes/No] <No>"
 * (Enter means No); one undo step.
 * @param selection - The selection; cleared after mirroring.
 * @returns The command.
 */
export function createMirrorCommand(selection: Selection): Command {
  let ids: readonly EntityId[] = [];
  let first: Vec2 | null = null;
  let second: Vec2 | null = null;
  let cursor: Vec2 | null = null;

  const take = (io: CommandIO, p: Vec2): "continue" => {
    if (second) throw fail(INVALID_INPUT);
    if (!first) {
      first = p;
      io.prompt("Second point of mirror line");
      return "continue";
    }
    if (samePoint(first, p)) throw fail(DIFFERENT_POINT);
    second = p;
    io.preview(transformedPreview(io.drawing, ids, mirrorAcross(first, p)));
    io.prompt("Erase source objects?", [YES.label, NO.label], { default: NO.label });
    return "continue";
  };

  const finish = (io: CommandIO, a: Vec2, b: Vec2, erase: boolean): "done" => {
    const t = mirrorAcross(a, b);
    const op = erase
      ? () => moveEntities(io.drawing, ids, t)
      : () => copyEntities(io.drawing, ids, t).drawing;
    return commitModify(io, selection, op, "MIRROR");
  };

  return createModifyCommand("MIRROR", selection, {
    begin(picked, io) {
      ids = picked;
      first = null;
      second = null;
      cursor = null;
      io.prompt("First point of mirror line");
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      if (!second && (input.kind === "point" || (input.kind === "distance" && first !== null))) {
        return take(io, resolvePointInput(input, first, cursor, io));
      }
      if (!first || !second) throw fail(INVALID_INPUT);
      if (input.kind === "empty") return finish(io, first, second, false);
      if (input.kind !== "keyword") throw fail(INVALID_INPUT);
      return finish(io, first, second, optionOf(input.value, [YES, NO]) === YES.id);
    },
    onMove(p, io) {
      cursor = p;
      if (first && !second && !samePoint(first, p)) {
        io.preview(transformedPreview(io.drawing, ids, mirrorAcross(first, p)));
      }
    },
  });
}
