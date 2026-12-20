/**
 * The DIST command: shows the distance between two points.
 * @packageDocumentation
 */

import { formatLength } from "../../../core/draw/format";
import { distance } from "../../../core/draw/inquiry";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandIO } from "../controller";
import { BY_LAYER_STYLE, resolvePointInput } from "./common";

/**
 * Creates the DIST command: "First point", "Second point", then the command ends showing
 * "Distance <d>" with the dimension style's decimals. Nothing is committed.
 * @returns The command.
 */
export function createDistCommand(): Command {
  let first: Vec2 | null = null;
  let cursor: Vec2 | null = null;

  const take = (io: CommandIO, p: Vec2): "continue" | "done" => {
    if (!first) {
      first = p;
      io.prompt("Second point");
      return "continue";
    }
    io.preview([]);
    io.prompt(`Distance ${formatLength(distance(first, p), io.drawing.dimStyle.decimals)}`);
    return "done";
  };

  return {
    name: "DIST",
    start(io) {
      first = null;
      cursor = null;
      io.prompt("First point");
      return "continue";
    },
    onPoint(p, io) {
      return take(io, p);
    },
    onInput(input, io) {
      return take(io, resolvePointInput(input, first, cursor, io));
    },
    onMove(p, io) {
      cursor = p;
      if (!first) return;
      io.preview([
        { type: "line", layer: io.drawing.currentLayer, style: BY_LAYER_STYLE, a: first, b: p },
      ]);
    },
  };
}
