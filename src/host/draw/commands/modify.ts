/**
 * The frame of the modify commands that act on a set of objects: take the current selection or
 * gather one at "Select objects", run the command's own steps, then commit and clear the
 * selection, or end with the reason the operation refused.
 * @packageDocumentation
 */

import { DrawOpError } from "../../../core/draw/errors";
import { applyToEntity, type Similarity } from "../../../core/draw/geom/transform";
import { selectUnlocked, stripId } from "../../../core/draw/ops/basic";
import type { Drawing, EntityId, NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { Command, CommandInput, CommandIO, PickInfo } from "../controller";
import type { Selection } from "../selection";
import { fail, INVALID_INPUT } from "./common";
import { createObjectSelector } from "./select-objects";

/** The prompt that gathers the objects. */
export const SELECT_OBJECTS = "Select objects";

/** What a modify command does once it has its objects. */
export interface ModifySteps {
  /**
   * Starts on the objects: shows the next prompt, or acts at once.
   * @param ids - The objects, at least the command's minimum, none on a locked layer.
   * @param io - The command's input and output.
   * @returns `"done"` to end the command.
   */
  begin(ids: readonly EntityId[], io: CommandIO): "continue" | "done";
  /**
   * Receives a picked point after `begin`; refused as invalid input when absent.
   * @param p - The point.
   * @param io - The command's input and output.
   * @param info - The raw cursor and the Shift state.
   * @returns `"done"` to end the command.
   */
  onPoint?(p: Vec2, io: CommandIO, info: PickInfo): "continue" | "done";
  /**
   * Receives typed input after `begin`; refused as invalid input when absent.
   * @param input - The input.
   * @param io - The command's input and output.
   * @returns `"done"` to end the command.
   */
  onInput?(input: CommandInput, io: CommandIO): "continue" | "done";
  /**
   * Follows the cursor after `begin`.
   * @param p - The cursor.
   * @param io - The command's input and output.
   */
  onMove?(p: Vec2, io: CommandIO): void;
  /**
   * Called when the command is cancelled after `begin`, before the preview is cleared and the
   * selection highlight restored.
   * @param io - The command's input and output.
   */
  cancel?(io: CommandIO): void;
}

/**
 * Ends a modify command without a change: clears the preview and restores the selection
 * highlight.
 * @param io - The command's input and output.
 * @param selection - The selection.
 * @returns `"done"`.
 */
export function quit(io: CommandIO, selection: Selection): "done" {
  io.preview([]);
  io.highlight(selection.ids());
  return "done";
}

/**
 * Ends a modify command with a message on the command line, restoring the selection highlight.
 * @param io - The command's input and output.
 * @param selection - The selection.
 * @param message - The message, for example why the operation refused.
 * @returns `"done"`.
 */
function endWith(io: CommandIO, selection: Selection, message: string): "done" {
  io.prompt(message);
  return quit(io, selection);
}

/**
 * Runs a modify operation and commits its result as one undo step, clearing the selection; a
 * DrawOpError ends the command with its message instead.
 * @param io - The command's input and output.
 * @param selection - The selection.
 * @param op - Computes the new drawing.
 * @param label - The undo label, the command name.
 * @returns `"done"`.
 * @throws Any error from `op` other than a DrawOpError.
 */
export function commitModify(
  io: CommandIO,
  selection: Selection,
  op: () => Drawing,
  label: string,
): "done" {
  let next: Drawing;
  try {
    next = op();
  } catch (error) {
    if (error instanceof DrawOpError) return endWith(io, selection, error.message);
    throw error;
  }
  io.preview([]);
  io.commit(next, label);
  selection.clear();
  io.highlight([]);
  return "done";
}

/**
 * Builds a preview of entities under a transform.
 * @param d - The drawing.
 * @param ids - The entities.
 * @param t - The transform.
 * @returns The transformed entities, without ids.
 */
export function transformedPreview(
  d: Drawing,
  ids: readonly EntityId[],
  t: Similarity,
): NewEntity[] {
  const wanted = new Set(ids);
  const out: NewEntity[] = [];
  for (const e of d.entities) {
    if (!wanted.has(e.id)) continue;
    out.push(stripId(applyToEntity(e, t)));
  }
  return out;
}

/**
 * Creates a modify command: it uses the current selection when it holds at least `minimum`
 * objects, else prompts "Select objects" (click, window, crossing, Shift removes, Enter
 * finishes; an empty Enter ends without a change). Objects on a locked layer end the command
 * with the layer's message. Cancelling restores the selection highlight.
 * @param name - The command name.
 * @param selection - The selection.
 * @param steps - The command's own steps.
 * @param opts - The prompt and the least number of objects (1 by default; 2 asks "Select at
 *   least two objects.").
 * @returns The command.
 */
export function createModifyCommand(
  name: string,
  selection: Selection,
  steps: ModifySteps,
  opts: { prompt?: string; minimum?: 1 | 2 } = {},
): Command {
  const minimum = opts.minimum ?? 1;
  let selector = createObjectSelector(opts.prompt ?? SELECT_OBJECTS);
  let gathering = true;

  const begin = (ids: readonly EntityId[], io: CommandIO): "continue" | "done" => {
    gathering = false;
    io.preview([]);
    io.highlight(ids);
    try {
      selectUnlocked(io.drawing, ids);
    } catch (error) {
      if (error instanceof DrawOpError) return endWith(io, selection, error.message);
      throw error;
    }
    return steps.begin(ids, io);
  };

  return {
    name,
    start(io) {
      const current = selection.ids();
      if (current.length >= minimum) return begin(current, io);
      selector = createObjectSelector(opts.prompt ?? SELECT_OBJECTS, current);
      gathering = true;
      selector.show(io);
      return "continue";
    },
    onPoint(p, io, info) {
      if (!gathering) {
        if (!steps.onPoint) throw fail(INVALID_INPUT);
        return steps.onPoint(p, io, info);
      }
      selector.point(p, io, info.shift);
      return "continue";
    },
    onInput(input, io) {
      if (!gathering) {
        if (!steps.onInput) throw fail(INVALID_INPUT);
        return steps.onInput(input, io);
      }
      if (input.kind === "point") {
        selector.point(input.p, io, false);
        return "continue";
      }
      if (input.kind !== "empty") throw fail(INVALID_INPUT);
      const ids = selector.ids();
      if (ids.length === 0) return quit(io, selection);
      if (ids.length < minimum) throw fail("Select at least two objects.");
      return begin(ids, io);
    },
    onMove(p, io) {
      if (gathering) selector.move(p, io);
      else steps.onMove?.(p, io);
    },
    cancel(io) {
      if (!gathering) steps.cancel?.(io);
      quit(io, selection);
    },
  };
}
