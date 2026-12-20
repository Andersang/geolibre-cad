/**
 * Helpers shared by the draw and dimension commands: the current layer and style, option
 * keywords, direct distance entry, commits and the user-facing messages.
 * @packageDocumentation
 */

import { arcFrom3Points } from "../../../core/draw/geom/arc";
import { DrawOpError } from "../../../core/draw/errors";
import { TOO_LARGE } from "../../../core/draw/finite";
import { EPS, nearPt } from "../../../core/draw/geom/eps";
import type { Seg } from "../../../core/draw/geom/segments";
import { addEntities } from "../../../core/draw/model";
import type { DrawEntity, EntityStyle, NewEntity } from "../../../core/draw/types";
import type { Vec2 } from "../../../core/types";
import type { CommandInput, CommandIO } from "../controller";

/** An arc segment. */
type ArcSeg = Extract<Seg, { kind: "arc" }>;

/** Message for input the prompt does not take. */
export const INVALID_INPUT = "Invalid input.";

/** Message for a point equal to the previous one, which is ignored. */
export const DIFFERENT_POINT = "Pick a different point.";

/** ByLayer style: every new entity takes its layer's colour, linetype and lineweight. */
export const BY_LAYER_STYLE: EntityStyle = { color: null, linetype: null, lineweight: null };

/** An option a command offers: its short keyword and the word shown in the prompt. */
export interface CommandOption {
  /** The short keyword, for example `"C"`. */
  id: string;
  /** The word shown in brackets, for example `"Close"`; typing it in full works too. */
  label: string;
}

/**
 * Builds a DrawOpError, which the controller shows in front of the prompt.
 * @param message - The message.
 * @returns The error, for throwing.
 */
export function fail(message: string): DrawOpError {
  return new DrawOpError(message);
}

/**
 * Refuses to start on a locked current layer: shows why as the prompt.
 * @param io - The command's input and output.
 * @returns `true` when the current layer is locked and the command must end.
 */
export function refuseLockedLayer(io: CommandIO): boolean {
  const d = io.drawing;
  const layer = d.layers.find((l) => l.name === d.currentLayer);
  if (!layer?.locked) return false;
  io.prompt(`The layer ${layer.name} is locked.`);
  return true;
}

/**
 * Gives a new entity's layer and style: the current layer, ByLayer.
 * @param io - The command's input and output.
 * @returns The layer and style fields.
 */
export function entityBase(io: CommandIO): Pick<DrawEntity, "layer" | "style"> {
  return { layer: io.drawing.currentLayer, style: BY_LAYER_STYLE };
}

/**
 * Adds entities to the drawing as one undo step.
 * @param io - The command's input and output.
 * @param items - The new entities.
 * @param label - The undo label, the command name.
 */
export function commitEntities(io: CommandIO, items: readonly NewEntity[], label: string): void {
  io.commit(addEntities(io.drawing, items).drawing, label);
}

/**
 * Finds which of a command's options a typed keyword means: its short keyword or its full word.
 * @param value - The typed keyword, upper case.
 * @param options - Every option of the command.
 * @returns The option's short keyword.
 * @throws {@link DrawOpError} `"Unknown option <X>."` when it matches none.
 */
export function optionOf(value: string, options: readonly CommandOption[]): string {
  const option = options.find((o) => o.id === value || o.label.toUpperCase() === value);
  if (!option) throw fail(`Unknown option ${value}.`);
  return option.id;
}

/**
 * Gives the prompt words of options.
 * @param options - The options to offer.
 * @returns Their labels.
 */
export function labels(options: readonly CommandOption[]): string[] {
  return options.map((o) => o.label);
}

/**
 * Resolves a direct distance entry: the point at a distance from the base point towards the
 * cursor.
 * @param base - The base point.
 * @param cursor - The cursor (snapped or constrained), or `null` when it has not moved yet.
 * @param distance - The distance in metres.
 * @returns The point.
 * @throws {@link DrawOpError} When the cursor gives no direction, or the point is not finite.
 */
export function directDistance(base: Vec2, cursor: Vec2 | null, distance: number): Vec2 {
  const dx = cursor ? cursor[0] - base[0] : 0;
  const dy = cursor ? cursor[1] - base[1] : 0;
  const length = Math.hypot(dx, dy);
  if (length === 0) throw fail("Move the cursor to show the direction.");
  const p: Vec2 = [base[0] + (dx * distance) / length, base[1] + (dy * distance) / length];
  if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw fail(TOO_LARGE);
  return p;
}

/**
 * Resolves a command input that names a point: a typed/clicked point, or a direct distance
 * from a base point towards the cursor (updating the base point when resolved by distance).
 * @param input - The command input.
 * @param base - The base point for direct distance entry, or `null`.
 * @param cursor - The current cursor position, or `null`.
 * @param io - The command's input and output.
 * @returns The resolved point.
 * @throws DrawOpError When the input does not name a valid point.
 */
export function resolvePointInput(
  input: CommandInput,
  base: Vec2 | null,
  cursor: Vec2 | null,
  io: CommandIO,
): Vec2 {
  if (input.kind === "point") return input.p;
  if (input.kind === "distance" && base) {
    const p = directDistance(base, cursor, input.value);
    io.setBasePoint(p);
    return p;
  }
  if (input.kind === "keyword") throw fail(`Unknown option ${input.value}.`);
  throw fail(INVALID_INPUT);
}

/**
 * Tells whether two points are the same point, within EPS.
 * @param a - The first point.
 * @param b - The second point.
 * @returns `true` when the points are at most EPS apart.
 */
export function samePoint(a: Vec2, b: Vec2): boolean {
  return nearPt(a, b, EPS);
}

/**
 * Snaps a bulge that is zero but for rounding to exactly zero.
 * @param bulge - The bulge.
 * @returns The bulge, or 0 when its magnitude is at most 1e-12.
 */
export function cleanBulge(bulge: number): number {
  return Math.abs(bulge) <= 1e-12 ? 0 : bulge;
}

/**
 * Builds the arc through three points.
 * @param p1 - The start point.
 * @param p2 - A point on the arc.
 * @param p3 - The end point.
 * @returns The arc segment, clockwise when the points turn right.
 * @throws {@link DrawOpError} `"Pick three different points."` when two coincide (within EPS),
 *   `"The three points are on one line."` when they are collinear.
 */
export function arcThrough(p1: Vec2, p2: Vec2, p3: Vec2): ArcSeg {
  if (samePoint(p1, p2) || samePoint(p2, p3) || samePoint(p1, p3)) {
    throw fail("Pick three different points.");
  }
  try {
    return arcFrom3Points(p1, p2, p3);
  } catch (error) {
    if (error instanceof DrawOpError) throw fail("The three points are on one line.");
    throw error;
  }
}

/**
 * Turns an arc segment into the fields of an arc entity, which always runs counter-clockwise.
 * @param s - The arc segment.
 * @returns The centre, radius and start and end angles.
 */
export function arcFields(s: ArcSeg): { c: Vec2; r: number; start: number; end: number } {
  return s.ccw
    ? { c: s.c, r: s.r, start: s.start, end: s.end }
    : { c: s.c, r: s.r, start: s.end, end: s.start };
}
