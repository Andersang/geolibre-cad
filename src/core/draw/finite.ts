/**
 * The guard that keeps coordinates that are not finite numbers out of the drawing: such a value
 * cannot be saved (JSON writes it as `null`), so one of them would cost the entity on reload.
 * @packageDocumentation
 */

import { DrawOpError } from "./errors";
import type { DrawEntity, Drawing } from "./types";

/** Message of a change refused because a result is not finite. */
export const TOO_LARGE = "The result has coordinates that are too large.";

/**
 * Tells whether every number in a plain value (numbers, strings, booleans, `null`, arrays and
 * objects of these) is finite.
 * @param value - The value, such as an entity.
 * @returns `true` when no number in it is infinite or NaN.
 */
function allFinite(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(allFinite);
  if (typeof value === "object" && value !== null) return Object.values(value).every(allFinite);
  return true;
}

/**
 * Tells whether the entities of a list that are not in another list (by identity) are finite.
 * @param before - The entities already accepted.
 * @param after - The entities to check.
 * @returns `true` when every new entity is finite.
 */
function newEntitiesFinite(
  before: readonly DrawEntity[] | undefined,
  after: readonly DrawEntity[],
): boolean {
  const known = new Set(before ?? []);
  return after.every((e) => known.has(e) || allFinite(e));
}

/**
 * Refuses a change to a drawing that puts a number that is not finite into its entities or its
 * survey reference. Entities kept from the previous drawing (the same objects) are not checked
 * again, so the check costs little on large drawings.
 * @param prev - The drawing before the change.
 * @param next - The drawing after it.
 * @throws {@link DrawOpError} {@link TOO_LARGE} when a new or changed entity, or a new survey
 *   reference, has a coordinate (or any other number) that is infinite or NaN.
 */
export function assertFiniteChange(prev: Drawing, next: Drawing): void {
  if (next.entities !== prev.entities && !newEntitiesFinite(prev.entities, next.entities)) {
    throw new DrawOpError(TOO_LARGE);
  }
  const ref = next.reference;
  if (!ref || ref === prev.reference) return;
  const placement = ref.placement;
  if (
    !allFinite(placement) ||
    (ref.entities !== prev.reference?.entities &&
      !newEntitiesFinite(prev.reference?.entities, ref.entities))
  ) {
    throw new DrawOpError(TOO_LARGE);
  }
}
