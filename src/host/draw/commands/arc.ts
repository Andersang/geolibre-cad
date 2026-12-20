/**
 * The ARC command: an arc through three points, from start, centre and end, or from start, end
 * and radius.
 * @packageDocumentation
 */

import { TOO_LARGE } from "../../../core/draw/finite";
import { angleTo } from "../../../core/draw/dim/dim-geom";
import { normAngle } from "../../../core/draw/geom/angle";
import { EPS } from "../../../core/draw/geom/eps";
import type { NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  arcFields,
  arcThrough,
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

const CENTER: CommandOption = { id: "C", label: "Center" };
const RADIUS: CommandOption = { id: "R", label: "Radius" };

/** What the command asks for next. */
type Stage = "start" | "second" | "end" | "center" | "centerEnd" | "radiusEnd" | "radius";

/** The arc's fields without layer and style. */
interface ArcFields {
  c: Vec2;
  r: number;
  start: number;
  end: number;
}

/**
 * Builds the arc from a start point and a centre, counter-clockwise to the end point's angle.
 * @param start - The start point.
 * @param c - The centre.
 * @param end - A point on the end angle.
 * @returns The arc fields.
 * @throws {@link DrawOpError} When the end point is the centre, or the end angle is the start
 *   angle (the sweep is within EPS of 0 or a full turn along the arc).
 */
function centerArc(start: Vec2, c: Vec2, end: Vec2): ArcFields {
  if (samePoint(end, c)) throw fail("The end point is the centre.");
  const r = Math.hypot(start[0] - c[0], start[1] - c[1]);
  const a0 = angleTo(c, start);
  const a1 = angleTo(c, end);
  const sweep = normAngle(a1 - a0);
  if (sweep * r <= EPS || (2 * Math.PI - sweep) * r <= EPS) throw fail("The arc has no length.");
  return { c, r, start: a0, end: a1 };
}

/**
 * Builds the counter-clockwise arc from a start to an end point with a radius.
 * @param start - The start point.
 * @param end - The end point.
 * @param radius - The radius: positive for the minor arc, negative for the major arc.
 * @returns The arc fields.
 * @throws {@link DrawOpError} When the radius is zero or shorter than half the chord.
 */
function radiusArc(start: Vec2, end: Vec2, radius: number): ArcFields {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const chord = Math.hypot(dx, dy);
  const r = Math.abs(radius);
  if (r === 0) throw fail("The radius must not be zero.");
  if (r < chord / 2) throw fail("The radius is too small for these points.");
  // Distance from the chord's midpoint to the centre, to the left for the minor arc.
  const ratio = chord / (2 * r);
  const h = r * Math.sqrt(Math.max(0, 1 - ratio * ratio)) * Math.sign(radius);
  const c: Vec2 = [
    (start[0] + end[0]) / 2 - (dy / chord) * h,
    (start[1] + end[1]) / 2 + (dx / chord) * h,
  ];
  if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) throw fail(TOO_LARGE);
  return { c, r, start: angleTo(c, start), end: angleTo(c, end) };
}

/**
 * Creates the ARC command. By default the arc passes through a start, a second and an end point;
 * after the start point, `C` asks for the centre and an end point (counter-clockwise), `R` for
 * an end point and a radius (positive: minor arc counter-clockwise from start to end; negative:
 * major arc).
 * @returns The command.
 */
export function createArcCommand(): Command {
  let stage: Stage = "start";
  const picked: Vec2[] = [];
  let cursor: Vec2 | null = null;

  const arcEntity = (io: CommandIO, f: ArcFields): NewEntity => ({
    ...entityBase(io),
    type: "arc",
    ...f,
  });

  /** The arc that the given last point (or radius) would complete. */
  const arcFor = (p: Vec2 | number): ArcFields => {
    const [a, b] = picked;
    if (!a) throw fail(INVALID_INPUT);
    if (typeof p === "number") {
      if (stage !== "radius" || !b) throw fail(INVALID_INPUT);
      return radiusArc(a, b, p);
    }
    if (stage === "end" && b) return arcFields(arcThrough(a, b, p));
    if (stage === "centerEnd" && b) return centerArc(a, b, p);
    if (stage === "radius" && b) return radiusArc(a, b, Math.hypot(p[0] - b[0], p[1] - b[1]));
    throw fail(INVALID_INPUT);
  };

  const preview = (io: CommandIO): void => {
    const lastPicked = picked[picked.length - 1];
    if (!cursor || !lastPicked) {
      io.preview([]);
      return;
    }
    try {
      io.preview([arcEntity(io, arcFor(cursor))]);
    } catch {
      io.preview([{ ...entityBase(io), type: "line", a: lastPicked, b: cursor }]);
    }
  };

  const show = (io: CommandIO): void => {
    switch (stage) {
      case "start":
        io.prompt("Start point of arc");
        break;
      case "second":
        io.prompt("Second point of arc or", labels([CENTER, RADIUS]));
        break;
      case "center":
        io.prompt("Center point of arc");
        break;
      case "end":
      case "centerEnd":
      case "radiusEnd":
        io.prompt("End point of arc");
        break;
      case "radius":
        io.prompt("Radius of arc");
        break;
    }
    preview(io);
  };

  const finish = (io: CommandIO, f: ArcFields): "done" => {
    commitEntities(io, [arcEntity(io, f)], "ARC");
    return "done";
  };

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (stage === "end" || stage === "centerEnd" || stage === "radius") {
      return finish(io, arcFor(p));
    }
    const lastPicked = picked[picked.length - 1];
    if (lastPicked && samePoint(lastPicked, p)) {
      throw fail(DIFFERENT_POINT);
    }
    picked.push(p);
    const next: Record<"start" | "second" | "center" | "radiusEnd", Stage> = {
      start: "second",
      second: "end",
      center: "centerEnd",
      radiusEnd: "radius",
    };
    stage = next[stage];
    show(io);
    return "continue";
  };

  return {
    name: "ARC",
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      show(io);
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      switch (input.kind) {
        case "point":
          return take(io, input.p);
        case "distance": {
          if (stage === "radius") return finish(io, arcFor(input.value));
          const from = picked[picked.length - 1];
          if (!from) throw fail(INVALID_INPUT);
          const p = directDistance(from, cursor, input.value);
          const result = take(io, p);
          io.setBasePoint(p);
          return result;
        }
        case "keyword": {
          const option = optionOf(input.value, [CENTER, RADIUS]);
          if (stage !== "second") throw fail(INVALID_INPUT);
          stage = option === CENTER.id ? "center" : "radiusEnd";
          show(io);
          return "continue";
        }
        default:
          throw fail(INVALID_INPUT);
      }
    },
    onMove(p, io) {
      cursor = p;
      preview(io);
    },
  };
}
