/**
 * Array helper that is safe for geometry-sized inputs.
 * @packageDocumentation
 */

/**
 * Appends every item to an array with a loop. Unlike `target.push(...items)`, it does not pass
 * the items as call arguments, so it cannot overflow the stack on very large arrays.
 *
 * @param target - The array to append to; mutated.
 * @param items - The items to append, in order.
 */
export function appendAll<T>(target: T[], items: readonly T[]): void {
  for (const item of items) target.push(item);
}
