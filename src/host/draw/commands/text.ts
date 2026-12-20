/**
 * The TEXT command: one line of text at a point, with a height and a rotation.
 * @packageDocumentation
 */

import { normAngle } from "../../../core/draw/geom/angle";
import { formatLength } from "../../../core/draw/format";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  commitEntities,
  DIFFERENT_POINT,
  entityBase,
  fail,
  INVALID_INPUT,
  refuseLockedLayer,
  samePoint,
} from "./common";

/**
 * Creates the TEXT command: the start point, the height (Enter takes the dimension style's text
 * height at the drawing scale, a picked point the distance to it), the rotation in degrees
 * (Enter takes 0, a picked point the direction to it), then the text itself, taken as typed. An
 * empty text ends the command without adding anything.
 * @returns The command.
 */
export function createTextCommand(): Command {
  let at: Vec2 | null = null;
  let height: number | null = null;
  let rotation: number | null = null;

  const defaultHeight = (io: CommandIO): number =>
    (io.drawing.dimStyle.textHeight * io.drawingScale) / 1000;

  const show = (io: CommandIO): void => {
    if (!at) io.prompt("Start point of text");
    else if (height === null) io.prompt(`Height <${formatLength(defaultHeight(io), 3)}>`);
    else if (rotation === null) io.prompt("Rotation angle <0>");
    else io.prompt("Text", [], { mode: "text" });
  };

  const setHeight = (io: CommandIO, value: number): void => {
    if (!(value > 0)) throw fail("The height must be positive.");
    height = value;
    show(io);
  };

  const setRotation = (io: CommandIO, radians: number): void => {
    rotation = normAngle(radians);
    io.preview([]);
    show(io);
  };

  const takePoint = (io: CommandIO, p: Vec2): void => {
    if (!at) {
      at = p;
      show(io);
    } else if (height === null) {
      setHeight(io, Math.hypot(p[0] - at[0], p[1] - at[1]));
    } else if (rotation === null) {
      if (samePoint(p, at)) throw fail(DIFFERENT_POINT);
      setRotation(io, Math.atan2(p[1] - at[1], p[0] - at[0]));
    } else {
      throw fail(INVALID_INPUT);
    }
  };

  return {
    name: "TEXT",
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      show(io);
      return "continue";
    },
    onPoint(p, io) {
      takePoint(io, p);
      return "continue";
    },
    onInput(input, io) {
      if (input.kind === "text") {
        if (!at || height === null || rotation === null) throw fail(INVALID_INPUT);
        if (input.value.trim() === "") return "done";
        const text = { type: "text" as const, at, height, rotation, text: input.value };
        commitEntities(io, [{ ...entityBase(io), ...text }], "TEXT");
        return "done";
      }
      if (input.kind === "point") {
        takePoint(io, input.p);
        return "continue";
      }
      if (input.kind === "keyword") throw fail(`Unknown option ${input.value}.`);
      if (at && height === null) {
        if (input.kind === "empty") setHeight(io, defaultHeight(io));
        else if (input.kind === "distance") setHeight(io, input.value);
        else throw fail(INVALID_INPUT);
        return "continue";
      }
      if (at && rotation === null) {
        if (input.kind === "empty") setRotation(io, 0);
        else if (input.kind === "distance") setRotation(io, (input.value * Math.PI) / 180);
        else setRotation(io, input.value);
        return "continue";
      }
      throw fail(INVALID_INPUT);
    },
    onMove(p, io) {
      if (at && (height === null || rotation === null)) {
        io.preview([{ ...entityBase(io), type: "line", a: at, b: p }]);
      }
    },
  };
}
