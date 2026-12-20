/**
 * The RECTANG command: a closed rectangular polyline from two opposite corners.
 * @packageDocumentation
 */

import { EPS } from "../../../core/draw/geom/eps";
import type { NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  commitEntities,
  directDistance,
  entityBase,
  fail,
  INVALID_INPUT,
  refuseLockedLayer,
} from "./common";

/**
 * Builds the rectangle between two opposite corners.
 * @param io - The command's input and output.
 * @param a - One corner.
 * @param b - The opposite corner.
 * @returns A closed polyline, counter-clockwise from the lower-left corner, or `null` when the
 *   width or height is zero (within EPS).
 */
function rectangle(io: CommandIO, a: Vec2, b: Vec2): NewEntity | null {
  const x0 = Math.min(a[0], b[0]);
  const x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  const y1 = Math.max(a[1], b[1]);
  if (x1 - x0 <= EPS || y1 - y0 <= EPS) return null;
  return {
    ...entityBase(io),
    type: "polyline",
    vertices: [
      { p: [x0, y0], bulge: 0 },
      { p: [x1, y0], bulge: 0 },
      { p: [x1, y1], bulge: 0 },
      { p: [x0, y1], bulge: 0 },
    ],
    closed: true,
  };
}

/**
 * Creates the RECTANG command: a first corner, then the opposite corner (picked, typed, for
 * example `@10,5`, or a direct distance towards the cursor).
 * @returns The command.
 */
export function createRectangleCommand(): Command {
  let first: Vec2 | null = null;
  let cursor: Vec2 | null = null;

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (!first) {
      first = p;
      io.prompt("Other corner");
      return "continue";
    }
    const rect = rectangle(io, first, p);
    if (!rect) throw fail("The rectangle has no area.");
    commitEntities(io, [rect], "RECTANG");
    return "done";
  };

  return {
    name: "RECTANG",
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      io.prompt("First corner");
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      if (input.kind === "point") return take(io, input.p);
      if (input.kind === "distance" && first) {
        const p = directDistance(first, cursor, input.value);
        const result = take(io, p);
        io.setBasePoint(p);
        return result;
      }
      throw fail(input.kind === "keyword" ? `Unknown option ${input.value}.` : INVALID_INPUT);
    },
    onMove(p, io) {
      cursor = p;
      const rect = first ? rectangle(io, first, p) : null;
      io.preview(rect ? [rect] : []);
    },
  };
}
