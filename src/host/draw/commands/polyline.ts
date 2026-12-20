/**
 * The PLINE command: one polyline of line and tangent arc segments.
 * @packageDocumentation
 */

import { arcToBulge } from "../../../core/draw/geom/arc";
import { segTangent } from "../../../core/draw/geom/segments";
import type { NewEntity, PolyVertex } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  arcThrough,
  cleanBulge,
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

const ARC: CommandOption = { id: "A", label: "Arc" };
const LINE: CommandOption = { id: "L", label: "Line" };
const CLOSE: CommandOption = { id: "C", label: "Close" };
const UNDO: CommandOption = { id: "U", label: "Undo" };
const OPTIONS: readonly CommandOption[] = [ARC, LINE, CLOSE, UNDO];

/** A segment to add: the bulge of its start vertex and the direction it ends in. */
interface Step {
  bulge: number;
  dir: Vec2;
}

/**
 * Gives the unit vector from one point to another.
 * @param a - The start.
 * @param b - The end, not equal to `a`.
 * @returns The unit vector.
 */
function unit(a: Vec2, b: Vec2): Vec2 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  return [dx / length, dy / length];
}

/**
 * Builds the arc that leaves a point in a given direction and ends at another point.
 * @param from - The start point.
 * @param dir - The unit start tangent.
 * @param to - The end point, not equal to `from`.
 * @returns The bulge and the end tangent (the start tangent mirrored in the chord).
 * @throws {@link DrawOpError} When the end point lies straight behind the start.
 */
function tangentArc(from: Vec2, dir: Vec2, to: Vec2): Step {
  const cx = to[0] - from[0];
  const cy = to[1] - from[1];
  const turn = Math.atan2(dir[0] * cy - dir[1] * cx, dir[0] * cx + dir[1] * cy);
  if (Math.abs(turn) > Math.PI - 1e-9) {
    throw fail("The arc cannot end straight behind its start.");
  }
  const length = Math.hypot(cx, cy);
  const ux = cx / length;
  const uy = cy / length;
  const along = 2 * (dir[0] * ux + dir[1] * uy);
  return {
    bulge: cleanBulge(Math.tan(turn / 2)),
    dir: [along * ux - dir[0], along * uy - dir[1]],
  };
}

/**
 * Builds the arc from a point through a second point to an end point.
 * @param from - The start point.
 * @param through - A point on the arc.
 * @param to - The end point.
 * @returns The bulge and the end tangent.
 * @throws {@link DrawOpError} When the three points are on one line.
 */
function threePointArc(from: Vec2, through: Vec2, to: Vec2): Step {
  const arc = arcThrough(from, through, to);
  return { bulge: cleanBulge(arcToBulge(arc)), dir: segTangent(arc, arc.b) };
}

/**
 * Creates the PLINE command. `A` switches to tangent arcs (the first segment's arc takes a second
 * point instead), `L` back to lines, `C` closes in the current mode (when the last point already
 * is the first, it marks the polyline closed and drops the duplicate vertex), `U` undoes the last
 * segment, Enter, Esc or another command ends the polyline open. A point equal to the previous one is ignored; bulges
 * within 1e-12 of zero are stored as 0. Commits one polyline; a single vertex commits nothing.
 * @returns The command.
 */
export function createPolylineCommand(): Command {
  const vertices: PolyVertex[] = [];
  /** The direction each vertex is reached in; `null` for the first. */
  const dirs: (Vec2 | null)[] = [];
  let mode: "line" | "arc" = "line";
  let second: Vec2 | null = null;
  let cursor: Vec2 | null = null;

  const last = (): PolyVertex | undefined => vertices[vertices.length - 1];
  const lastDir = (): Vec2 | null => dirs[dirs.length - 1] ?? null;

  /** The segment from the last vertex to a point in the current mode. */
  const stepTo = (from: Vec2, p: Vec2): Step => {
    if (mode === "line") return { bulge: 0, dir: unit(from, p) };
    const dir = lastDir();
    if (dir) return tangentArc(from, dir, p);
    if (!second) throw fail(INVALID_INPUT);
    return threePointArc(from, second, p);
  };

  const entity = (io: CommandIO, vs: readonly PolyVertex[], closed: boolean): NewEntity => ({
    ...entityBase(io),
    type: "polyline",
    vertices: vs,
    closed,
  });

  const preview = (io: CommandIO): void => {
    const end = last();
    if (!end || !cursor || samePoint(end.p, cursor)) {
      io.preview(vertices.length > 1 ? [entity(io, [...vertices], false)] : []);
      return;
    }
    let bulge = 0;
    if (mode === "arc" && (lastDir() !== null || second !== null)) {
      try {
        bulge = stepTo(end.p, cursor).bulge;
      } catch {
        bulge = 0;
      }
    }
    const vs = [...vertices.slice(0, -1), { p: end.p, bulge }, { p: cursor, bulge: 0 }];
    io.preview([entity(io, vs, false)]);
  };

  const show = (io: CommandIO): void => {
    const segments = vertices.length - 1;
    if (vertices.length === 0) io.prompt("Start point");
    else if (mode === "line") {
      io.prompt("Next point or", labels(segments >= 2 ? [ARC, CLOSE, UNDO] : [ARC, UNDO]));
    } else if (lastDir()) io.prompt("Arc end point or", labels([LINE, CLOSE, UNDO]));
    else if (second) io.prompt("Arc end point or", labels([UNDO]));
    else io.prompt("Second point of arc or", labels([LINE, UNDO]));
    preview(io);
  };

  const add = (io: CommandIO, p: Vec2): void => {
    const end = last();
    if (!end) {
      vertices.push({ p, bulge: 0 });
      dirs.push(null);
    } else {
      if (samePoint(end.p, p) || (second && samePoint(second, p))) {
        throw fail(DIFFERENT_POINT);
      }
      if (mode === "arc" && !lastDir() && !second) {
        second = p;
      } else {
        const step = stepTo(end.p, p);
        vertices[vertices.length - 1] = { p: end.p, bulge: step.bulge };
        vertices.push({ p, bulge: 0 });
        dirs.push(step.dir);
        second = null;
      }
    }
    show(io);
  };

  const finish = (io: CommandIO, closed: boolean): "done" => {
    if (vertices.length >= 2) commitEntities(io, [entity(io, vertices, closed)], "PLINE");
    return "done";
  };

  const close = (io: CommandIO): "done" => {
    const first = vertices[0];
    const end = last();
    const segments = vertices.length - 1;
    if (!first || !end || second || segments < (mode === "line" ? 2 : 1)) {
      throw fail(INVALID_INPUT);
    }
    if (samePoint(end.p, first.p)) {
      // Already back at the start: the last segment closes it; drop the duplicate vertex.
      const kept = vertices.slice(0, -1);
      if (kept.length < 2 || (kept.length === 2 && kept.every((v) => v.bulge === 0))) {
        throw fail(INVALID_INPUT);
      }
      vertices.pop();
      return finish(io, true);
    }
    const bulge = mode === "line" ? 0 : stepTo(end.p, first.p).bulge;
    vertices[vertices.length - 1] = { p: end.p, bulge };
    return finish(io, true);
  };

  const undo = (io: CommandIO): void => {
    if (second) {
      second = null;
    } else {
      if (vertices.length < 2) throw fail("Nothing to undo.");
      vertices.pop();
      dirs.pop();
      const end = last();
      if (end) vertices[vertices.length - 1] = { p: end.p, bulge: 0 };
    }
    io.setBasePoint(last()?.p ?? null);
    show(io);
  };

  return {
    name: "PLINE",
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
          const from = second ?? last()?.p;
          if (!from) throw fail(INVALID_INPUT);
          const p = directDistance(from, cursor, input.value);
          add(io, p);
          io.setBasePoint(p);
          return "continue";
        }
        case "empty":
          return finish(io, false);
        case "keyword": {
          const option = optionOf(input.value, OPTIONS);
          if (vertices.length === 0) throw fail(INVALID_INPUT);
          if (option === CLOSE.id) return close(io);
          if (option === UNDO.id) {
            undo(io);
          } else {
            mode = option === ARC.id ? "arc" : "line";
            second = null;
            show(io);
          }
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
    cancel(io) {
      // Esc or another command keeps the polyline drawn so far, open (as AutoCAD does).
      finish(io, false);
    },
  };
}
