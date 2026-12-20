/**
 * The DIMRADIUS and DIMDIAMETER commands.
 * @packageDocumentation
 */

import { angleTo } from "../../../core/draw/dim/dim-geom";
import type { DimensionDef, NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import {
  commitEntities,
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

/** Creates DIMRADIUS or DIMDIAMETER. */
function createCircularDimCommand(kind: "radius" | "diameter"): Command {
  const name = kind === "radius" ? "DIMRADIUS" : "DIMDIAMETER";
  let circle: { c: Vec2; r: number } | null = null;
  let cursor: Vec2 | null = null;

  const dimFor = (at: Vec2): DimensionDef | null => {
    if (!circle) return null;
    const angle = samePoint(at, circle.c) ? 0 : angleTo(circle.c, at);
    return { kind, c: circle.c, r: circle.r, angle, text: null };
  };

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (!circle) {
      const hit = pickEntity(io.drawing, p, io.pickTolerance);
      if (!hit) throw fail(NOTHING_FOUND);
      if (hit.seg.kind !== "arc") throw fail("Select an arc or a circle.");
      circle = { c: hit.seg.c, r: hit.seg.r };
      io.setBasePoint(circle.c);
      io.prompt("Dimension line location");
      return "continue";
    }
    const dim = dimFor(p);
    if (!dim) throw fail(INVALID_INPUT);
    commitEntities(io, [dimEntity(io, dim)], name);
    return "done";
  };

  return {
    name,
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      circle = null;
      cursor = null;
      io.prompt("Select arc or circle", [], { mode: "object" });
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      return take(io, resolvePointInput(input, circle?.c ?? null, cursor, io));
    },
    onMove(p, io) {
      cursor = p;
      const dim = dimFor(p);
      io.preview(dim ? [dimEntity(io, dim)] : []);
    },
  };
}

/**
 * Creates the DIMRADIUS command.
 * @returns The command.
 */
export function createDimRadiusCommand(): Command {
  return createCircularDimCommand("radius");
}

/**
 * Creates the DIMDIAMETER command.
 * @returns The command.
 */
export function createDimDiameterCommand(): Command {
  return createCircularDimCommand("diameter");
}
