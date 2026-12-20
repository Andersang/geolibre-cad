/**
 * The FILLET command, and the frame it shares with CHAMFER: set the size with an option, then
 * pick two objects near the corner.
 * @packageDocumentation
 */

import { DrawOpError } from "../../../core/draw/errors";
import { formatLength } from "../../../core/draw/format";
import { fillet, type CornerPick } from "../../../core/draw/ops/fillet";
import type { Drawing } from "../../../core/draw/types";
import type { Command, CommandIO } from "../controller";
import { fail, INVALID_INPUT, optionOf, type CommandOption } from "./common";
import { NOTHING_FOUND, pickEntity } from "./pick";

/** A size a corner command asks for, such as the fillet radius. */
export interface CornerSize {
  /** The prompt, for example `"Fillet radius"`; the current value is shown as its default. */
  prompt: string;
  /**
   * The current value, for the default.
   * @returns The value in metres.
   */
  get(): number;
  /**
   * Stores a typed value.
   * @param value - The value in metres, zero or more.
   */
  set(value: number): void;
}

/** What a corner command asks and does. */
export interface CornerSpec {
  /** The command name and undo label. */
  name: string;
  /** The first object prompt, without the option, for example `"Select first object"`. */
  first: string;
  /** The second object prompt. */
  second: string;
  /** The option that sets the sizes. */
  option: CommandOption;
  /** The sizes the option asks for, in order. */
  sizes: readonly CornerSize[];
  /** Message for a negative size. */
  negative: string;
  /**
   * Builds the corner.
   * @param d - The drawing.
   * @param a - The first pick.
   * @param b - The second pick.
   * @returns The new drawing.
   */
  apply(d: Drawing, a: CornerPick, b: CornerPick): Drawing;
}

/**
 * Creates a corner command: "<first> or [<option>]" (object mode); the option asks for each size
 * in turn (Enter keeps the shown value); then "<second>" and the corner is built as one undo
 * step. A refused corner ends the command with the reason; a pick that finds nothing asks again;
 * Enter at the first prompt ends. The sizes live in the spec, so they outlast a run.
 * @param spec - What the command asks and does.
 * @returns The command.
 */
export function createCornerCommand(spec: CornerSpec): Command {
  let first: CornerPick | null = null;
  let sizing = -1;

  const askFirst = (io: CommandIO): void => {
    sizing = -1;
    first = null;
    io.prompt(`${spec.first} or`, [spec.option.label], { mode: "object" });
  };

  const askSize = (io: CommandIO, k: number): void => {
    const size = spec.sizes[k];
    if (!size) {
      askFirst(io);
      return;
    }
    sizing = k;
    io.prompt(size.prompt, undefined, {
      default: formatLength(size.get(), io.drawing.dimStyle.decimals),
    });
  };

  return {
    name: spec.name,
    start(io) {
      askFirst(io);
      return "continue";
    },
    onPoint(p, io) {
      if (sizing >= 0) throw fail(INVALID_INPUT);
      const picked = pickEntity(io.drawing, p, io.pickTolerance);
      if (!picked) throw fail(NOTHING_FOUND);
      const pick: CornerPick = { id: picked.entity.id, pick: p };
      if (!first) {
        first = pick;
        io.prompt(spec.second, undefined, { mode: "object" });
        return "continue";
      }
      let next: Drawing;
      try {
        next = spec.apply(io.drawing, first, pick);
      } catch (error) {
        if (!(error instanceof DrawOpError)) throw error;
        io.prompt(error.message);
        return "done";
      }
      io.commit(next, spec.name);
      return "done";
    },
    onInput(input, io) {
      const size = spec.sizes[sizing];
      if (size) {
        if (input.kind === "distance") {
          if (!(input.value >= 0)) throw fail(spec.negative);
          size.set(input.value);
        } else if (input.kind !== "empty") {
          throw fail(INVALID_INPUT);
        }
        askSize(io, sizing + 1);
        return "continue";
      }
      if (input.kind === "empty" && !first) return "done";
      if (input.kind === "keyword" && !first) {
        optionOf(input.value, [spec.option]);
        askSize(io, 0);
        return "continue";
      }
      throw fail(INVALID_INPUT);
    },
  };
}

/**
 * Creates the FILLET command: "Select first object or [Radius]", `R` sets the radius (0 at
 * first, kept from run to run by the command object), then "Select second object"; see
 * {@link createCornerCommand}.
 * @returns The command.
 */
export function createFilletCommand(): Command {
  let radius = 0;
  return createCornerCommand({
    name: "FILLET",
    first: "Select first object",
    second: "Select second object",
    option: { id: "R", label: "Radius" },
    sizes: [
      {
        prompt: "Fillet radius",
        get: () => radius,
        set: (value) => {
          radius = value;
        },
      },
    ],
    negative: "The radius cannot be negative.",
    apply: (d, a, b) => fillet(d, a, b, radius),
  });
}
