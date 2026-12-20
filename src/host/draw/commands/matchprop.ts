/**
 * The MATCHPROP command: copies layer and style (and hatch pattern/scale/angle between hatches)
 * from a picked source entity to one or more unlocked destination entities.
 * @packageDocumentation
 */

import { DrawOpError } from "../../../core/draw/errors";
import { selectUnlocked } from "../../../core/draw/ops/basic";
import type { DrawEntity, EntityId } from "../../../core/draw/types";
import type { Command, CommandIO } from "../controller";
import { pickAt, type Selection } from "../selection";
import { fail, INVALID_INPUT } from "./common";
import { NOTHING_FOUND } from "./pick";
import { createObjectSelector } from "./select-objects";

/**
 * Creates the MATCHPROP command: pick one source object (may be on a locked layer), then gather
 * destination objects (click, window or crossing; Enter finishes). Copies `layer` and `style`,
 * plus `pattern`, `scale` and `angle` when both source and destination are hatches.
 * @param selection - The active selection.
 * @returns The command.
 */
export function createMatchPropCommand(selection: Selection): Command {
  let source: DrawEntity | null = null;
  let selector = createObjectSelector("Select destination objects");

  const quit = (io: CommandIO): "done" => {
    io.preview([]);
    io.highlight(selection.ids());
    return "done";
  };

  const applyMatch = (io: CommandIO, src: DrawEntity, destIds: readonly EntityId[]): "done" => {
    if (destIds.length === 0) return quit(io);
    let targets: DrawEntity[];
    try {
      targets = selectUnlocked(io.drawing, destIds);
    } catch (error) {
      if (error instanceof DrawOpError) {
        io.prompt(error.message);
        return quit(io);
      }
      throw error;
    }
    const targetIds = new Set(targets.map((e) => e.id));
    const next = {
      ...io.drawing,
      entities: io.drawing.entities.map((e) => {
        if (!targetIds.has(e.id)) return e;
        if (src.type === "hatch" && e.type === "hatch") {
          return {
            ...e,
            layer: src.layer,
            style: src.style,
            pattern: src.pattern,
            scale: src.scale,
            angle: src.angle,
          };
        }
        return { ...e, layer: src.layer, style: src.style };
      }),
    };
    io.preview([]);
    io.commit(next, "MATCHPROP");
    selection.clear();
    io.highlight([]);
    return "done";
  };

  return {
    name: "MATCHPROP",
    start(io) {
      source = null;
      selector = createObjectSelector("Select destination objects");
      io.prompt("Select source object", [], { mode: "object" });
      return "continue";
    },
    onPoint(p, io, info) {
      if (!source) {
        const id = pickAt(io.drawing, p, io.pickTolerance, { includeLocked: true });
        if (id === null) throw fail(NOTHING_FOUND);
        source = io.drawing.entities.find((e) => e.id === id) ?? null;
        if (!source) throw fail(NOTHING_FOUND);
        io.highlight([source.id]);
        selector = createObjectSelector("Select destination objects", [], { includeLocked: true });
        selector.show(io);
        return "continue";
      }
      selector.point(p, io, info.shift);
      return "continue";
    },
    onInput(input, io) {
      if (!source) {
        if (input.kind === "empty") return quit(io);
        if (input.kind === "point") {
          const id = pickAt(io.drawing, input.p, io.pickTolerance, { includeLocked: true });
          if (id === null) throw fail(NOTHING_FOUND);
          source = io.drawing.entities.find((e) => e.id === id) ?? null;
          if (!source) throw fail(NOTHING_FOUND);
          io.highlight([source.id]);
          selector = createObjectSelector("Select destination objects", [], {
            includeLocked: true,
          });
          selector.show(io);
          return "continue";
        }
        throw fail(INVALID_INPUT);
      }
      if (input.kind === "point") {
        selector.point(input.p, io, false);
        return "continue";
      }
      if (input.kind === "empty") return applyMatch(io, source, selector.ids());
      throw fail(INVALID_INPUT);
    },
    onMove(p, io) {
      if (source) selector.move(p, io);
    },
    cancel(io) {
      quit(io);
    },
  };
}
