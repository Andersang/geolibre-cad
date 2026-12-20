/**
 * The TRIM command, and the frame it shares with EXTEND: select cutting edges, then pick the
 * objects to change one after another.
 * @packageDocumentation
 */

import { trimAt } from "../../../core/draw/ops/trim-extend";
import type { Drawing, EntityId } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import type { Selection } from "../selection";
import { fail, INVALID_INPUT } from "./common";
import { quit } from "./modify";
import { NOTHING_FOUND, pickEntity } from "./pick";
import { createObjectSelector, type ObjectSelector } from "./select-objects";

/** Trims or extends one entity at a pick against edges. */
export type EdgeOp = (
  d: Drawing,
  edges: readonly EntityId[] | "all-visible",
  target: EntityId,
  pick: Vec2,
) => Drawing;

/**
 * Keeps a cutting edge that was itself changed in the edge list: when it was replaced by
 * pieces, the pieces (the entities new in the drawing) take its place.
 * @param edges - The cutting edges.
 * @param target - The entity just changed, one of the edges.
 * @param before - The drawing before the change.
 * @param after - The drawing after it.
 * @returns The new cutting edges.
 */
function followPieces(
  edges: readonly EntityId[],
  target: EntityId,
  before: Drawing,
  after: Drawing,
): EntityId[] {
  if (after.entities.some((e) => e.id === target)) return [...edges];
  const old = new Set(before.entities.map((e) => e.id));
  const kept = edges.filter((id) => id !== target);
  for (const e of after.entities) if (!old.has(e.id)) kept.push(e.id);
  return kept;
}

/**
 * Creates a command that cuts or extends objects against edges: "Select cutting edges" (click,
 * window, crossing, locked layers included; Enter with none takes every visible entity), then the
 * target prompt repeatedly (object mode, the raw pick point decides the piece); each change is its
 * own undo step, a refused pick shows the reason and asks again, Enter ends. A cutting edge that is
 * cut into pieces keeps cutting through its pieces. The selection is left as it is; its highlight
 * comes back when the command ends.
 * @param name - The command name and undo label.
 * @param targetPrompt - The prompt for the objects to change.
 * @param op - The operation.
 * @param selection - The selection, whose highlight is restored at the end.
 * @returns The command.
 */
export function createEdgeCommand(
  name: string,
  targetPrompt: string,
  op: EdgeOp,
  selection: Selection,
): Command {
  let selector: ObjectSelector | null = null;
  let edges: readonly EntityId[] | "all-visible" = "all-visible";

  const change = (io: CommandIO, p: Vec2): "continue" => {
    const picked = pickEntity(io.drawing, p, io.pickTolerance);
    if (!picked) throw fail(NOTHING_FOUND);
    const target = picked.entity.id;
    const before = io.drawing;
    const next = op(before, edges, target, p);
    io.commit(next, name);
    if (edges !== "all-visible" && edges.includes(target)) {
      edges = followPieces(edges, target, before, next);
      io.highlight(edges);
    }
    io.prompt(targetPrompt, undefined, { mode: "object" });
    return "continue";
  };

  return {
    name,
    start(io) {
      selector = createObjectSelector("Select cutting edges", [], { includeLocked: true });
      selector.show(io);
      return "continue";
    },
    onPoint(p, io, info) {
      if (!selector) return change(io, p);
      selector.point(p, io, info.shift);
      return "continue";
    },
    onInput(input, io) {
      if (input.kind === "point") {
        if (!selector) return change(io, input.p);
        selector.point(input.p, io, false);
        return "continue";
      }
      if (input.kind !== "empty") throw fail(INVALID_INPUT);
      if (!selector) return quit(io, selection);
      const ids = selector.ids();
      edges = ids.length > 0 ? [...ids] : "all-visible";
      selector = null;
      io.preview([]);
      io.prompt(targetPrompt, undefined, { mode: "object" });
      return "continue";
    },
    onMove(p, io) {
      selector?.move(p, io);
    },
    cancel(io) {
      quit(io, selection);
    },
  };
}

/**
 * Creates the TRIM command: cutting edges, then "Select object to trim" repeatedly; see
 * {@link createEdgeCommand}.
 * @param selection - The selection, whose highlight is restored at the end.
 * @returns The command.
 */
export function createTrimCommand(selection: Selection): Command {
  return createEdgeCommand("TRIM", "Select object to trim", trimAt, selection);
}
