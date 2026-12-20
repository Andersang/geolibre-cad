/**
 * The OFFSET command: parallel copies of picked objects at a distance or through a point.
 * @packageDocumentation
 */

import { formatLength } from "../../../core/draw/format";
import { offsetEntity, offsetThrough, type OffsetOutcome } from "../../../core/draw/ops/offset";
import type { EntityId } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import { fail, INVALID_INPUT, optionOf, type CommandOption } from "./common";
import { NOTHING_FOUND, pickEntity } from "./pick";

const THROUGH: CommandOption = { id: "T", label: "Through" };

/** Prompt for the object to offset. */
const SELECT_OBJECT = "Select object to offset";

/**
 * Creates the OFFSET command: "Offset distance or [Through] <last>" (Enter keeps the last
 * choice, Through at first), then repeatedly an object (object mode) and the side to offset to
 * or, with Through, the point to pass through; each offset is its own undo step. Errors are
 * shown and the next object is asked for; Enter ends. Corners rounded by a polyline offset are
 * reported as "Some corners were rounded (<n>)." in front of the next prompt. The command
 * object keeps the last distance from run to run, so reuse it to remember the distance.
 * @returns The command.
 */
export function createOffsetCommand(): Command {
  let last: number | "through" = "through";
  let phase: "distance" | "object" | "side" = "distance";
  let target: EntityId | null = null;

  const askObject = (io: CommandIO, note?: string): void => {
    phase = "object";
    target = null;
    io.prompt(SELECT_OBJECT, undefined, note ? { mode: "object", note } : { mode: "object" });
  };

  const offset = (io: CommandIO, id: EntityId, p: Vec2): "continue" => {
    let outcome: OffsetOutcome;
    try {
      outcome =
        last === "through"
          ? offsetThrough(io.drawing, id, p)
          : offsetEntity(io.drawing, id, last, p);
    } catch (error) {
      askObject(io);
      throw error;
    }
    io.commit(outcome.drawing, "OFFSET");
    const n = outcome.roundedCorners;
    askObject(io, n > 0 ? `Some corners were rounded (${String(n)}).` : undefined);
    return "continue";
  };

  return {
    name: "OFFSET",
    start(io) {
      phase = "distance";
      const shown =
        last === "through" ? THROUGH.label : formatLength(last, io.drawing.dimStyle.decimals);
      io.prompt("Offset distance or", [THROUGH.label], { default: shown });
      return "continue";
    },
    onPoint(p, io) {
      if (phase === "object") {
        const picked = pickEntity(io.drawing, p, io.pickTolerance);
        if (!picked) throw fail(NOTHING_FOUND);
        target = picked.entity.id;
        phase = "side";
        io.prompt(last === "through" ? "Through point" : "Side to offset");
        return "continue";
      }
      if (phase === "side" && target !== null) return offset(io, target, p);
      throw fail(INVALID_INPUT);
    },
    onInput(input, io) {
      if (phase === "distance") {
        if (input.kind === "distance") {
          if (!(input.value > 0)) throw fail("The offset distance must be greater than zero.");
          last = input.value;
        } else if (input.kind === "keyword") {
          optionOf(input.value, [THROUGH]);
          last = "through";
        } else if (input.kind !== "empty") {
          throw fail(INVALID_INPUT);
        }
        askObject(io);
        return "continue";
      }
      if (input.kind === "empty") {
        if (phase === "object") return "done";
        askObject(io);
        return "continue";
      }
      if (input.kind === "point" && phase === "side" && target !== null) {
        return offset(io, target, input.p);
      }
      throw fail(INVALID_INPUT);
    },
  };
}
