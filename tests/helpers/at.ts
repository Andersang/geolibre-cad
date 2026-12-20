/**
 * Indexes an array in a test, failing loudly when the element is missing.
 * @param items - The array.
 * @param index - The index.
 * @returns The element.
 * @throws When there is no element at the index.
 */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`No element at index ${String(index)}`);
  return item;
}
