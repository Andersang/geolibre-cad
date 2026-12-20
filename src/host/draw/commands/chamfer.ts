/**
 * The CHAMFER command: cuts the corner between two lines at two distances.
 * @packageDocumentation
 */

import { chamfer } from "../../../core/draw/ops/fillet";
import type { Command } from "../controller";
import { createCornerCommand } from "./fillet";

/**
 * Creates the CHAMFER command: "Select first line or [Distance]", `D` sets the first and the
 * second distance (the second defaults to the first; both 0 at first and kept from run to run
 * by the command object), then "Select second line"; see {@link createCornerCommand}.
 * @returns The command.
 */
export function createChamferCommand(): Command {
  let d1 = 0;
  let d2 = 0;
  return createCornerCommand({
    name: "CHAMFER",
    first: "Select first line",
    second: "Select second line",
    option: { id: "D", label: "Distance" },
    sizes: [
      {
        prompt: "First chamfer distance",
        get: () => d1,
        set: (value) => {
          d1 = value;
          d2 = value;
        },
      },
      {
        prompt: "Second chamfer distance",
        get: () => d2,
        set: (value) => {
          d2 = value;
        },
      },
    ],
    negative: "The distances cannot be negative.",
    apply: (d, a, b) => chamfer(d, a, b, d1, d2),
  });
}
