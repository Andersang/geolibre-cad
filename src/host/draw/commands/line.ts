/**
 * The LINE command: straight segments from point to point, committed together on Enter, Close
 * or Esc.
 * @packageDocumentation
 */

import type { NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  commitEntities,
  DIFFERENT_POINT,
  directDistance,
  entityBase,
  fail,
  INVALID_INPUT,
  labels,
  optionOf,
  refuseLockedLayer,
  samePoint,
  type CommandOption,
} from "./common";

const UNDO: CommandOption = { id: "U", label: "Undo" };
const CLOSE: CommandOption = { id: "C", label: "Close" };

/**
 * Creates the LINE command. Points come from clicks, typed coordinates or a direct distance
 * towards the cursor; a point equal to the previous one is ignored. `U` undoes the last segment,
 * `C` closes back to the first point (from two segments on; when the last point already is the
 * first, it just ends), Enter ends; all segments are committed as one undo step. Esc, or
 * starting another command, keeps the segments drawn so far the same way.
 * @returns The command.
 */
export function createLineCommand(): Command {
  const points: Vec2[] = [];
  let cursor: Vec2 | null = null;

  const segments = (io: CommandIO, extra: Vec2 | null): NewEntity[] => {
    const all = extra ? [...points, extra] : points;
    const base = entityBase(io);
    const out: NewEntity[] = [];
    for (let i = 1; i < all.length; i++) {
      const a = all[i - 1];
      const b = all[i];
      if (a && b) out.push({ ...base, type: "line", a, b });
    }
    return out;
  };

  const show = (io: CommandIO): void => {
    if (points.length === 0) io.prompt("First point");
    else io.prompt("Next point or", labels(points.length >= 3 ? [UNDO, CLOSE] : [UNDO]));
    io.preview(segments(io, cursor && points.length > 0 ? cursor : null));
  };

  const add = (io: CommandIO, p: Vec2): void => {
    const last = points[points.length - 1];
    if (last && samePoint(last, p)) throw fail(DIFFERENT_POINT);
    points.push(p);
    show(io);
  };

  const finish = (io: CommandIO): "done" => {
    if (points.length >= 2) commitEntities(io, segments(io, null), "LINE");
    return "done";
  };

  return {
    name: "LINE",
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      show(io);
      return "continue";
    },
    onPoint(p, io) {
      add(io, p);
      return "continue";
    },
    onInput(input, io) {
      switch (input.kind) {
        case "point":
          add(io, input.p);
          return "continue";
        case "distance": {
          const last = points[points.length - 1];
          if (!last) throw fail(INVALID_INPUT);
          const p = directDistance(last, cursor, input.value);
          add(io, p);
          io.setBasePoint(p);
          return "continue";
        }
        case "empty":
          return finish(io);
        case "keyword": {
          if (optionOf(input.value, [UNDO, CLOSE]) === CLOSE.id) {
            const first = points[0];
            const last = points[points.length - 1];
            if (points.length < 3 || !first || !last) throw fail(INVALID_INPUT);
            // Already back at the start: end without a zero-length segment.
            if (!samePoint(first, last)) points.push(first);
            return finish(io);
          }
          if (points.length < 2) throw fail("Nothing to undo.");
          points.pop();
          io.setBasePoint(points[points.length - 1] ?? null);
          show(io);
          return "continue";
        }
        default:
          throw fail(INVALID_INPUT);
      }
    },
    onMove(p, io) {
      cursor = p;
      if (points.length > 0) io.preview(segments(io, p));
    },
    cancel(io) {
      // Esc or another command keeps the segments drawn so far (as AutoCAD does).
      finish(io);
    },
  };
}
