/**
 * The HATCH command: builds CAD hatch entities with island hole detection from closed shapes or
 * closed loops of lines/arcs/polylines.
 * @packageDocumentation
 */

import { DrawOpError } from "../../../core/draw/errors";
import { buildHatchLoops } from "../../../core/draw/ops/hatch";
import type { DrawHatchPattern, NewEntity } from "../../../core/draw/types";
import type { Command, CommandIO } from "../controller";
import type { Selection } from "../selection";
import {
  commitEntities,
  entityBase,
  fail,
  INVALID_INPUT,
  labels,
  refuseLockedLayer,
  type CommandOption,
} from "./common";
import { createObjectSelector } from "./select-objects";

const PATTERN_OPTIONS: readonly (CommandOption & { pattern: DrawHatchPattern })[] = [
  { id: "SOLID", label: "Solid", pattern: "SOLID" },
  { id: "ANSI31", label: "ANSI31", pattern: "ANSI31" },
  { id: "ANSI37", label: "ANSI37", pattern: "ANSI37" },
  { id: "NET", label: "Net", pattern: "NET" },
  { id: "LINE", label: "Line", pattern: "LINE" },
  { id: "DOTS", label: "Dots", pattern: "DOTS" },
];

/** Matches a pattern option by id, full label, or unambiguous short alias. */
function matchPattern(keyword: string): DrawHatchPattern | null {
  const upper = keyword.toUpperCase();
  const exact = PATTERN_OPTIONS.find((o) => o.id === upper || o.label.toUpperCase() === upper);
  if (exact) return exact.pattern;
  const aliases: Readonly<Record<string, DrawHatchPattern>> = {
    S: "SOLID",
    A31: "ANSI31",
    A37: "ANSI37",
    N: "NET",
    L: "LINE",
    D: "DOTS",
  };
  return aliases[upper] ?? null;
}

/**
 * Creates the HATCH command: remembers the last chosen pattern across runs, accepts pre-selected
 * boundaries or gathers them interactively (`includeLocked: true` so locked shapes can act as
 * templates), supports pattern switching keywords `[Solid/ANSI31/ANSI37/Net/Line/Dots]`, and
 * commits one hatch per outer island region in one undo step.
 * @param selection - The active selection.
 * @returns The command.
 */
export function createHatchCommand(selection: Selection): Command {
  let pattern: DrawHatchPattern = "ANSI31";
  let selector = createObjectSelector("Select boundary objects or");
  let preselected = false;

  const promptText = (): string =>
    preselected ? `Hatch pattern <${pattern}> or` : `Select boundary objects (${pattern}) or`;

  const show = (io: CommandIO): void => {
    io.prompt(promptText(), labels(PATTERN_OPTIONS), {
      mode: "object",
      ...(preselected ? { default: pattern } : {}),
    });
    io.highlight(selector.ids());
  };

  const commit = (io: CommandIO): "done" => {
    const ids = selector.ids();
    if (ids.length === 0) {
      io.highlight(selection.ids());
      return "done";
    }
    let groups;
    try {
      groups = buildHatchLoops(io.drawing, ids);
    } catch (error) {
      if (error instanceof DrawOpError) throw error;
      throw error;
    }
    const base = entityBase(io);
    const items: NewEntity[] = groups.map((g) => ({
      ...base,
      type: "hatch",
      loops: g.loops,
      pattern,
      scale: 1,
      angle: 0,
    }));
    commitEntities(io, items, "HATCH");
    selection.clear();
    io.highlight([]);
    return "done";
  };

  return {
    name: "HATCH",
    start(io) {
      if (refuseLockedLayer(io)) return "done";
      const current = selection.ids();
      preselected = current.length > 0;
      selector = createObjectSelector("Select boundary objects or", current, {
        includeLocked: true,
      });
      show(io);
      return "continue";
    },
    onPoint(p, io, info) {
      preselected = false;
      selector.point(p, io, info.shift);
      return "continue";
    },
    onInput(input, io) {
      if (input.kind === "keyword") {
        const chosen = matchPattern(input.value);
        if (!chosen) throw fail(`Unknown option ${input.value}.`);
        pattern = chosen;
        show(io);
        return "continue";
      }
      if (input.kind === "point") {
        preselected = false;
        selector.point(input.p, io, false);
        return "continue";
      }
      if (input.kind === "empty") return commit(io);
      throw fail(INVALID_INPUT);
    },
    onMove(p, io) {
      selector.move(p, io);
    },
    cancel(io) {
      io.preview([]);
      io.highlight(selection.ids());
    },
  };
}
