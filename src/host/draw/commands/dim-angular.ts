/**
 * The DIMANGULAR command.
 * @packageDocumentation
 */

import {
  crossing,
  linesAngle,
  pointsAngle,
  sameRay,
  type LineSeg,
} from "../../../core/draw/dim/dim-geom";
import type { DimensionDef, NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  commitEntities,
  DIFFERENT_POINT,
  entityBase,
  fail,
  INVALID_INPUT,
  refuseLockedLayer,
  resolvePointInput,
  samePoint,
} from "./common";
import { NOTHING_FOUND, pickEntity } from "./pick";

/** Builds a dimension entity on the current layer. */
function dimEntity(io: CommandIO, dim: DimensionDef): NewEntity {
  return { ...entityBase(io), type: "dimension", dim };
}

/** Picks a line, or a straight segment of a polyline, at a point. */
function pickLine(io: CommandIO, p: Vec2): LineSeg {
  const hit = pickEntity(io.drawing, p, io.pickTolerance);
  if (!hit) throw fail(NOTHING_FOUND);
  const { entity, seg } = hit;
  if (seg.kind !== "line" || (entity.type !== "line" && entity.type !== "polyline")) {
    throw fail("Select a line or a straight polyline segment.");
  }
  return seg;
}

/**
 * Creates the DIMANGULAR command: two picked lines (or Enter, then a vertex and two points),
 * then the arc location, which chooses the sector measured.
 * @returns The command.
 */
export function createDimAngularCommand(): Command {
  let stage: "line1" | "line2" | "vertex" | "end1" | "end2" | "location" = "line1";
  const lines: LineSeg[] = [];
  const points: Vec2[] = [];
  let cursor: Vec2 | null = null;

  const dimFor = (at: Vec2): DimensionDef => {
    const [l1, l2] = lines;
    if (l1 && l2) return linesAngle(l1, l2, at);
    const [vertex, e1, e2] = points;
    if (!vertex || !e1 || !e2) throw fail(INVALID_INPUT);
    return pointsAngle(vertex, e1, e2, at);
  };

  const preview = (io: CommandIO): void => {
    if (!cursor || stage !== "location") {
      io.preview([]);
      return;
    }
    try {
      io.preview([dimEntity(io, dimFor(cursor))]);
    } catch {
      io.preview([]);
    }
  };

  const show = (io: CommandIO): void => {
    const prompts: Record<typeof stage, string> = {
      line1: "Select first line or <specify vertex>",
      line2: "Select second line",
      vertex: "Angle vertex",
      end1: "First angle end point",
      end2: "Second angle end point",
      location: "Arc location",
    };
    const objectMode = stage === "line1" || stage === "line2";
    io.prompt(prompts[stage], [], objectMode ? { mode: "object" } : {});
    preview(io);
  };

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (stage === "line1" || stage === "line2") {
      const line = pickLine(io, p);
      const first = lines[0];
      if (first) crossing(first, line);
      lines.push(line);
      stage = stage === "line1" ? "line2" : "location";
    } else if (stage === "location") {
      commitEntities(io, [dimEntity(io, dimFor(p))], "DIMANGULAR");
      return "done";
    } else {
      const [vertex, e1] = points;
      if (vertex && samePoint(vertex, p)) throw fail(DIFFERENT_POINT);
      if (vertex && e1 && sameRay(vertex, e1, p)) throw fail("The angle is zero.");
      points.push(p);
      stage = stage === "vertex" ? "end1" : stage === "end1" ? "end2" : "location";
      // The second end point measures from the vertex (ortho, @ entries, direct distance).
      if (stage === "end2" && vertex) io.setBasePoint(vertex);
    }
    show(io);
    return "continue";
  };

  return {
    name: "DIMANGULAR",
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      show(io);
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      if (input.kind === "empty" && stage === "line1") {
        stage = "vertex";
        show(io);
        return "continue";
      }
      const base = stage === "end1" || stage === "end2" ? (points[0] ?? null) : null;
      return take(io, resolvePointInput(input, base, cursor, io));
    },
    onMove(p, io) {
      cursor = p;
      preview(io);
    },
  };
}
