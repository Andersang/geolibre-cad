/**
 * The DIMLINEAR and DIMALIGNED commands.
 * @packageDocumentation
 */

import { angleTo, autoRotation, type LineSeg } from "../../../core/draw/dim/dim-geom";
import { normAngle } from "../../../core/draw/geom/angle";
import type { DimensionDef, NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  commitEntities,
  DIFFERENT_POINT,
  entityBase,
  fail,
  INVALID_INPUT,
  labels,
  optionOf,
  refuseLockedLayer,
  resolvePointInput,
  samePoint,
  type CommandOption,
} from "./common";
import { NOTHING_FOUND, pickEntity } from "./pick";

const HORIZONTAL: CommandOption = { id: "H", label: "Horizontal" };
const VERTICAL: CommandOption = { id: "V", label: "Vertical" };
const ROTATED: CommandOption = { id: "R", label: "Rotated" };
const LINEAR_OPTIONS: readonly CommandOption[] = [HORIZONTAL, VERTICAL, ROTATED];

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

/** Creates DIMLINEAR or DIMALIGNED. */
function createTwoPointDimCommand(kind: "linear" | "aligned"): Command {
  const name = kind === "linear" ? "DIMLINEAR" : "DIMALIGNED";
  let stage: "first" | "object" | "second" | "location" | "angle" = "first";
  let p1: Vec2 | null = null;
  let p2: Vec2 | null = null;
  let rotation: number | null = null;
  let cursor: Vec2 | null = null;

  const dimFor = (at: Vec2): DimensionDef | null => {
    if (!p1 || !p2) return null;
    if (kind === "aligned") return { kind, p1, p2, at, text: null };
    return { kind, p1, p2, at, rotation: rotation ?? autoRotation(p1, p2, at), text: null };
  };

  const preview = (io: CommandIO): void => {
    const dim = cursor && stage === "location" ? dimFor(cursor) : null;
    if (dim) io.preview([dimEntity(io, dim)]);
    else if (cursor && p1 && stage === "second") {
      io.preview([{ ...entityBase(io), type: "line", a: p1, b: cursor }]);
    } else io.preview([]);
  };

  const show = (io: CommandIO): void => {
    switch (stage) {
      case "first":
        io.prompt("First extension line origin or <select object>");
        break;
      case "object":
        io.prompt("Select object", [], { mode: "object" });
        break;
      case "second":
        io.prompt("Second extension line origin");
        break;
      case "location":
        if (kind === "linear") io.prompt("Dimension line location or", labels(LINEAR_OPTIONS));
        else io.prompt("Dimension line location");
        break;
      case "angle":
        io.prompt("Dimension line angle");
        break;
    }
    preview(io);
  };

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (stage === "first") {
      p1 = p;
      stage = "second";
    } else if (stage === "second") {
      if (p1 && samePoint(p1, p)) throw fail(DIFFERENT_POINT);
      p2 = p;
      stage = "location";
    } else if (stage === "object") {
      const seg = pickLine(io, p);
      p1 = seg.a;
      p2 = seg.b;
      stage = "location";
    } else if (stage === "angle") {
      if (!p1) throw fail(INVALID_INPUT);
      if (samePoint(p1, p)) throw fail(DIFFERENT_POINT);
      rotation = angleTo(p1, p);
      stage = "location";
    } else {
      const dim = dimFor(p);
      if (!dim) throw fail(INVALID_INPUT);
      commitEntities(io, [dimEntity(io, dim)], name);
      return "done";
    }
    show(io);
    return "continue";
  };

  return {
    name,
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      show(io);
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      if (input.kind === "empty" && stage === "first") {
        stage = "object";
        show(io);
        return "continue";
      }
      if (input.kind === "keyword" && kind === "linear") {
        const option = optionOf(input.value, LINEAR_OPTIONS);
        if (stage !== "location") throw fail(INVALID_INPUT);
        if (option === ROTATED.id) stage = "angle";
        else rotation = option === HORIZONTAL.id ? 0 : Math.PI / 2;
        show(io);
        return "continue";
      }
      if (stage === "angle" && (input.kind === "distance" || input.kind === "angle")) {
        const radians = input.kind === "angle" ? input.value : (input.value * Math.PI) / 180;
        rotation = normAngle(radians);
        stage = "location";
        show(io);
        return "continue";
      }
      const base = stage === "second" ? p1 : stage === "location" ? p2 : null;
      return take(io, resolvePointInput(input, base, cursor, io));
    },
    onMove(p, io) {
      cursor = p;
      preview(io);
    },
  };
}

/**
 * Creates the DIMLINEAR command: a horizontal or vertical dimension, chosen by where the
 * dimension line goes unless `H`, `V` or `R` (rotated, by a typed angle in degrees) fixes it.
 * @returns The command.
 */
export function createDimLinearCommand(): Command {
  return createTwoPointDimCommand("linear");
}

/**
 * Creates the DIMALIGNED command: a dimension parallel to the two points.
 * @returns The command.
 */
export function createDimAlignedCommand(): Command {
  return createTwoPointDimCommand("aligned");
}
