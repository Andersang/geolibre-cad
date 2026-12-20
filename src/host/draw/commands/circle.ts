/**
 * The CIRCLE command: a circle from its centre and radius or diameter, from two diameter end
 * points, or through three points.
 * @packageDocumentation
 */

import type { NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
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

const THREE_POINTS: CommandOption = { id: "3P", label: "3P" };
const TWO_POINTS: CommandOption = { id: "2P", label: "2P" };
const DIAMETER: CommandOption = { id: "D", label: "Diameter" };
const OPTIONS: readonly CommandOption[] = [THREE_POINTS, TWO_POINTS, DIAMETER];

/** What the command asks for next. */
type Stage = "center" | "radius" | "diameter" | "2p" | "3p";

/** A circle's centre and radius. */
interface Circle {
  c: Vec2;
  r: number;
}

/** Prompts of the point stages of 2P and 3P, by the number of points picked. */
const POINT_PROMPTS: Record<"2p" | "3p", readonly string[]> = {
  "2p": ["First end point of diameter", "Second end point of diameter"],
  "3p": ["First point on circle", "Second point on circle", "Third point on circle"],
};

/**
 * Measures the distance between two points.
 * @param a - The first point.
 * @param b - The second point.
 * @returns The distance.
 */
function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/**
 * Creates the CIRCLE command: a centre, then a radius (typed or picked). `D` takes a diameter
 * instead, `2P` two diameter end points, `3P` three points on the circle.
 * @returns The command.
 */
export function createCircleCommand(): Command {
  let stage: Stage = "center";
  const picked: Vec2[] = [];
  let cursor: Vec2 | null = null;

  /** The circle the given point or value would complete, or `null` when more is needed. */
  const circleFor = (p: Vec2 | number): Circle | null => {
    const [a, b] = picked;
    if (stage === "radius" || stage === "diameter") {
      if (!a) throw fail(INVALID_INPUT);
      const value = typeof p === "number" ? p : distance(a, p);
      const r = stage === "diameter" ? value / 2 : value;
      if (!(r > 0)) throw fail("The radius must be positive.");
      return { c: a, r };
    }
    if (typeof p === "number") throw fail(INVALID_INPUT);
    if (stage === "2p" && a) {
      if (samePoint(a, p)) throw fail(DIFFERENT_POINT);
      return { c: [(a[0] + p[0]) / 2, (a[1] + p[1]) / 2], r: distance(a, p) / 2 };
    }
    if (stage === "3p" && a && b) {
      const arc = arcThrough(a, b, p);
      return { c: arc.c, r: arc.r };
    }
    return null;
  };

  const circleEntity = (io: CommandIO, c: Circle): NewEntity => ({
    ...entityBase(io),
    type: "circle",
    ...c,
  });

  const preview = (io: CommandIO): void => {
    let shown: Circle | null = null;
    if (cursor) {
      try {
        shown = circleFor(cursor);
      } catch {
        shown = null;
      }
    }
    io.preview(shown ? [circleEntity(io, shown)] : []);
  };

  const show = (io: CommandIO): void => {
    if (stage === "center") io.prompt("Center point or", labels([THREE_POINTS, TWO_POINTS]));
    else if (stage === "radius") io.prompt("Radius or", labels([DIAMETER]));
    else if (stage === "diameter") io.prompt("Diameter");
    else io.prompt(POINT_PROMPTS[stage][picked.length] ?? "");
    preview(io);
  };

  const take = (io: CommandIO, p: Vec2 | number): "continue" | "done" => {
    const circle = circleFor(p);
    if (circle) {
      commitEntities(io, [circleEntity(io, circle)], "CIRCLE");
      return "done";
    }
    if (typeof p === "number") throw fail(INVALID_INPUT);
    const last = picked[picked.length - 1];
    if (last && samePoint(last, p)) throw fail(DIFFERENT_POINT);
    picked.push(p);
    if (stage === "center") stage = "radius";
    show(io);
    return "continue";
  };

  return {
    name: "CIRCLE",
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
          if (stage === "radius" || stage === "diameter") return take(io, input.value);
          const from = picked[picked.length - 1];
          if (!from) throw fail(INVALID_INPUT);
          const p = directDistance(from, cursor, input.value);
          const result = take(io, p);
          io.setBasePoint(p);
          return result;
        }
        case "keyword": {
          const option = optionOf(input.value, OPTIONS);
          if (option === DIAMETER.id ? stage !== "radius" : stage !== "center") {
            throw fail(INVALID_INPUT);
          }
          stage = option === DIAMETER.id ? "diameter" : option === TWO_POINTS.id ? "2p" : "3p";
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
