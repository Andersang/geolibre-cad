/**
 * The COPY command: copies the selected objects from a base point to any number of second
 * points.
 * @packageDocumentation
 */

import { copyEntities } from "../../../core/draw/ops/basic";
import type { Drawing, EntityId, NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import type { Selection } from "../selection";
import { directDistance, fail, INVALID_INPUT } from "./common";
import { commitModify, createModifyCommand, quit, transformedPreview } from "./modify";
import { displacement } from "./move";

/**
 * Creates the COPY command: objects (the selection, else "Select objects"), "Base point", then
 * "Second point" repeatedly (clicked, typed, or a direct distance towards the cursor), measured
 * from the base point. Enter, or Esc once copies are placed, commits every copy as one undo
 * step.
 * @param selection - The selection; cleared after the copy.
 * @returns The command.
 */
export function createCopyCommand(selection: Selection): Command {
  let ids: readonly EntityId[] = [];
  let base: Vec2 | null = null;
  let cursor: Vec2 | null = null;
  let targets: Vec2[] = [];
  /** The preview of the copies placed so far, grown one target at a time. */
  let placed: NewEntity[] = [];

  const withCursor = (io: CommandIO, from: Vec2, p: Vec2): NewEntity[] => {
    const out = [...placed];
    for (const e of transformedPreview(io.drawing, ids, displacement(from, p))) out.push(e);
    return out;
  };

  const take = (io: CommandIO, p: Vec2): "continue" => {
    if (!base) {
      base = p;
    } else {
      targets.push(p);
      placed = withCursor(io, base, p);
      io.preview(placed);
      // Every copy is measured from the base point, also for ortho and polar.
      io.setBasePoint(base);
    }
    io.prompt("Second point");
    return "continue";
  };

  const finish = (io: CommandIO): "done" => {
    const from = base;
    if (!from || targets.length === 0) return quit(io, selection);
    const op = (): Drawing => {
      let d = io.drawing;
      for (const p of targets) d = copyEntities(d, ids, displacement(from, p)).drawing;
      return d;
    };
    return commitModify(io, selection, op, "COPY");
  };

  return createModifyCommand("COPY", selection, {
    begin(picked, io) {
      ids = picked;
      base = null;
      cursor = null;
      targets = [];
      placed = [];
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
      if (input.kind === "empty" && base) return finish(io);
      throw fail(INVALID_INPUT);
    },
    onMove(p, io) {
      cursor = p;
      if (base) io.preview(withCursor(io, base, p));
    },
    cancel(io) {
      finish(io);
    },
  });
}
