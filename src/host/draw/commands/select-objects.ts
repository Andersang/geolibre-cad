/**
 * The "Select objects" step shared by the commands that act on a set of objects: clicks add
 * the entity under them (Shift removes it), a click on empty space starts a window or crossing.
 * @packageDocumentation
 */

import type { EntityId, NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { CommandIO } from "../controller";
import { pickAt, pickWindow, type PickSetOptions } from "../selection";
import { BY_LAYER_STYLE } from "./common";

/** Prompt while the opposite corner of a window is awaited. */
const OPPOSITE_CORNER = "Opposite corner";

/** Gathers objects at a "Select objects" prompt. */
export interface ObjectSelector {
  /**
   * Shows the prompt (object mode) and highlights the objects gathered so far.
   * @param io - The command's input and output.
   */
  show(io: CommandIO): void;
  /**
   * Takes a click or typed point: adds (Shift: removes) the entity under it, or starts or
   * finishes a window.
   * @param p - The point in drawing coordinates, unsnapped.
   * @param io - The command's input and output.
   * @param shift - Whether Shift was held.
   */
  point(p: Vec2, io: CommandIO, shift: boolean): void;
  /**
   * Follows the cursor: previews the window while its first corner is set.
   * @param p - The cursor.
   * @param io - The command's input and output.
   */
  move(p: Vec2, io: CommandIO): void;
  /**
   * Gives the gathered ids.
   * @returns The ids, in the order they were added.
   */
  ids(): readonly EntityId[];
}

/**
 * Builds the rectangle previewing a window, dashed when it is a crossing (dragged right to left).
 * @param io - The command's input and output.
 * @param a - The first corner.
 * @param b - The cursor.
 * @returns The preview entity.
 */
function windowPreview(io: CommandIO, a: Vec2, b: Vec2): NewEntity {
  const corners: Vec2[] = [a, [b[0], a[1]], b, [a[0], b[1]]];
  return {
    type: "polyline",
    layer: io.drawing.currentLayer,
    style: { ...BY_LAYER_STYLE, linetype: b[0] < a[0] ? "Dashed" : null },
    vertices: corners.map((p) => ({ p, bulge: 0 })),
    closed: true,
  };
}

/**
 * Creates an object selector.
 * @param text - The prompt, for example `"Select objects"`.
 * @param initial - Objects already gathered.
 * @param opts - Whether entities on locked layers can be gathered (cutting edges).
 * @returns The selector.
 */
export function createObjectSelector(
  text: string,
  initial: readonly EntityId[] = [],
  opts: PickSetOptions = {},
): ObjectSelector {
  const gathered: EntityId[] = [...initial];
  let corner: Vec2 | null = null;

  const apply = (ids: readonly EntityId[], remove: boolean): void => {
    for (const id of ids) {
      const at = gathered.indexOf(id);
      if (remove && at >= 0) gathered.splice(at, 1);
      else if (!remove && at < 0) gathered.push(id);
    }
  };

  const show = (io: CommandIO): void => {
    io.prompt(text, undefined, { mode: "object" });
    io.highlight(gathered);
  };

  return {
    show,
    point(p, io, shift) {
      if (corner) {
        apply(pickWindow(io.drawing, corner, p, opts), shift);
        corner = null;
        io.preview([]);
        show(io);
        return;
      }
      const id = pickAt(io.drawing, p, io.pickTolerance, opts);
      if (id !== null) {
        apply([id], shift);
        show(io);
        return;
      }
      corner = p;
      io.prompt(OPPOSITE_CORNER, undefined, { mode: "object" });
    },
    move(p, io) {
      if (corner) io.preview([windowPreview(io, corner, p)]);
    },
    ids: () => gathered,
  };
}
