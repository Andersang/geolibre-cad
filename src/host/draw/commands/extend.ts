/**
 * The EXTEND command: extends picked objects to boundary edges.
 * @packageDocumentation
 */

import { extendTo } from "../../../core/draw/ops/trim-extend";
import type { Command } from "../controller";
import type { Selection } from "../selection";
import { createEdgeCommand } from "./trim";

/**
 * Creates the EXTEND command: "Select cutting edges" (the boundaries; Enter with none takes
 * every visible entity), then "Select object to extend" repeatedly; see
 * {@link createEdgeCommand}.
 * @param selection - The selection, whose highlight is restored at the end.
 * @returns The command.
 */
export function createExtendCommand(selection: Selection): Command {
  return createEdgeCommand("EXTEND", "Select object to extend", extendTo, selection);
}
