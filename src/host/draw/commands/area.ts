/**
 * The AREA command: shows the area and perimeter of picked points, a closed polyline or circle,
 * or a closed chain of lines, arcs and open polylines.
 * @packageDocumentation
 */

import { formatLength } from "../../../core/draw/format";
import { closedChainOf } from "../../../core/draw/geom/chain";
import { areaPerimeter, ringAreaPerimeter } from "../../../core/draw/inquiry";
import type { DrawEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  DIFFERENT_POINT,
  entityBase,
  fail,
  INVALID_INPUT,
  labels,
  optionOf,
  resolvePointInput,
  samePoint,
  type CommandOption,
} from "./common";
import { NOTHING_FOUND, pickEntity } from "./pick";

/** The option that measures a picked object. */
const OBJECT: CommandOption = { id: "O", label: "Object" };

/** Message for an object whose chain does not close. */
const NOT_CLOSED = "The objects do not form a closed shape.";

/** Message for a chain with a corner where more than two objects meet. */
const BRANCHED =
  "Several objects meet at one corner, so the shape is ambiguous. " +
  "Use AREA with corner points instead.";

/**
 * Measures the polygon through points, closed back to the first.
 * @param points - The corners, at least three.
 * @returns The area in m² and the perimeter in metres.
 */
function polygonAreaPerimeter(points: readonly Vec2[]): { area: number; perimeter: number } {
  return ringAreaPerimeter(
    points.map((a, i) => ({ kind: "line", a, b: points[(i + 1) % points.length] ?? a })),
  );
}

/**
 * Measures a picked object: a closed polyline or circle itself, or the closed chain a line, arc
 * or open polyline is part of.
 * @param io - The command's input and output.
 * @param e - The picked entity.
 * @returns The area in m² and the perimeter in metres.
 * @throws {@link DrawOpError} When the object does not close a shape, or a corner of its chain
 *   joins more than two objects.
 */
function objectAreaPerimeter(io: CommandIO, e: DrawEntity): { area: number; perimeter: number } {
  if (e.type === "circle" || e.type === "hatch" || (e.type === "polyline" && e.closed)) {
    return areaPerimeter(e);
  }
  const chain = closedChainOf(io.drawing, e.id);
  if (chain.status === "branched") throw fail(BRANCHED);
  if (chain.status === "open") throw fail(NOT_CLOSED);
  return ringAreaPerimeter(chain.segs);
}

/**
 * Formats a measurement with the dimension style's decimals.
 * @param io - The command's input and output.
 * @param m - The area and perimeter.
 * @returns For example `"Area 6.000, perimeter 12.000"`.
 */
function formatMeasure(io: CommandIO, m: { area: number; perimeter: number }): string {
  const decimals = io.drawing.dimStyle.decimals;
  return `Area ${formatLength(m.area, decimals)}, perimeter ${formatLength(m.perimeter, decimals)}`;
}

/**
 * Creates the AREA command (as AutoCAD): "Specify first corner point or [Object] <Object>".
 * Points: each point adds a corner; from the third the prompt shows the running area and
 * perimeter of the closed polygon, and Enter ends the command showing them ("Pick at least three
 * points." before). Object (`O` or Enter): "Select object" until a closed polyline, a circle, or
 * a line, arc or open polyline in a closed chain of objects joined end to end is picked; the
 * command ends showing "Area <a>, perimeter <p>". Values use the dimension style's decimals.
 * Nothing is committed.
 * @returns The command.
 */
export function createAreaCommand(): Command {
  const points: Vec2[] = [];
  let mode: "first" | "points" | "object" = "first";
  let cursor: Vec2 | null = null;

  const selectObject = (io: CommandIO): "continue" => {
    mode = "object";
    io.prompt("Select object", undefined, { mode: "object" });
    return "continue";
  };

  const showPoints = (io: CommandIO, cursor: Vec2 | null): void => {
    const corners = cursor ? [...points, cursor] : points;
    io.preview(
      corners.length >= 2
        ? [
            {
              ...entityBase(io),
              type: "polyline",
              vertices: corners.map((p) => ({ p, bulge: 0 })),
              closed: true,
            },
          ]
        : [],
    );
  };

  const addPoint = (io: CommandIO, p: Vec2): "continue" => {
    const last = points[points.length - 1];
    if (last && samePoint(last, p)) throw fail(DIFFERENT_POINT);
    points.push(p);
    mode = "points";
    io.prompt(
      points.length >= 3
        ? `${formatMeasure(io, polygonAreaPerimeter(points))}. Specify next point`
        : "Specify next point",
    );
    showPoints(io, null);
    return "continue";
  };

  const pickObject = (io: CommandIO, p: Vec2): "done" => {
    const picked = pickEntity(io.drawing, p, io.pickTolerance);
    if (!picked) throw fail(NOTHING_FOUND);
    io.prompt(formatMeasure(io, objectAreaPerimeter(io, picked.entity)));
    return "done";
  };

  return {
    name: "AREA",
    start(io) {
      points.length = 0;
      mode = "first";
      cursor = null;
      io.prompt("Specify first corner point or", labels([OBJECT]), { default: OBJECT.label });
      return "continue";
    },
    onPoint(p, io) {
      return mode === "object" ? pickObject(io, p) : addPoint(io, p);
    },
    onInput(input, io) {
      if (mode === "object") throw fail(INVALID_INPUT);
      if (input.kind === "point") return addPoint(io, input.p);
      if (mode === "points" && input.kind === "distance") {
        return addPoint(
          io,
          resolvePointInput(input, points[points.length - 1] ?? null, cursor, io),
        );
      }
      if (mode === "first") {
        if (input.kind === "empty") return selectObject(io);
        if (input.kind === "keyword" && optionOf(input.value, [OBJECT]) === OBJECT.id) {
          return selectObject(io);
        }
        throw fail(INVALID_INPUT);
      }
      if (input.kind !== "empty") throw fail(INVALID_INPUT);
      if (points.length < 3) throw fail("Pick at least three points.");
      io.preview([]);
      io.prompt(formatMeasure(io, polygonAreaPerimeter(points)));
      return "done";
    },
    onMove(p, io) {
      cursor = p;
      if (mode === "points") showPoints(io, p);
    },
  };
}
