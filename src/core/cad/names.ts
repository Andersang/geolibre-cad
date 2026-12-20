/**
 * DXF-safe layer names and attribute tags/values.
 * @packageDocumentation
 */

import { ID_TAG } from "./constants";

/** Maximum length of DXF names (layers, blocks), attribute tags and values. */
export const DXF_NAME_MAX = 255;

/** Layer names reserved for plugin-generated layers (compared lower-case). */
const RESERVED_LAYERS: readonly string[] = [
  "BOUNDARY",
  "SHEET",
  "00_REFERENCE",
  "IMAGES",
  "0",
  "DEFPOINTS",
];

/**
 * Cuts text to at most `max` UTF-16 units without splitting a surrogate pair.
 *
 * @param text - Any text.
 * @param max - The most UTF-16 units to keep.
 * @returns The text, shortened by one more unit when the cut would leave half a pair.
 */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max);
}

/**
 * Replaces characters that are illegal in DXF symbol names with `_` and trims whitespace.
 *
 * @param text - Any text.
 * @returns The sanitised text (may be empty); non-ASCII characters are preserved.
 */
export function sanitizeDxfName(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[<>/\\":;?*|=`\u0000-\u001f\u007f]/g, "_").trim();
}

/**
 * Builds a unique DXF layer name from a layer name. Names are flat: the host gives no group path.
 *
 * Replaces illegal characters with `_`, trims, caps at 255 UTF-16 units (never
 * splitting a surrogate pair) and
 * appends `-2`, `-3`... on a case-insensitive collision. Reserved names never reach users.
 *
 * @param name - The layer name.
 * @param used - Lower-cased names already taken; the single source of truth, mutated here.
 * @returns The unique layer name.
 */
export function layerNameFor(name: string, used: Set<string>): string {
  let base = sanitizeDxfName(name);
  if (base === "") base = "Layer";
  base = truncateText(base, DXF_NAME_MAX).trim();
  const taken = (n: string): boolean =>
    used.has(n.toLowerCase()) || RESERVED_LAYERS.includes(n.toUpperCase());
  let candidate = base;
  for (let i = 2; taken(candidate); i++) {
    const suffix = `-${String(i)}`;
    candidate = truncateText(base, DXF_NAME_MAX - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Maps property keys to unique DXF attribute tags.
 *
 * Upper-cases, replaces characters outside `[A-Z0-9_]` with `_`, prefixes `F_` when the tag
 * starts with a digit, caps at 255 characters and appends `_2`, `_3`... on collisions.
 * `GL_ID` is reserved for the feature id.
 *
 * @param keys - Property keys in order.
 * @returns A map from each original key to its tag.
 */
export function attributeTagsFor(keys: readonly string[]): Map<string, string> {
  const result = new Map<string, string>();
  const used = new Set<string>([ID_TAG]);
  for (const key of keys) {
    if (result.has(key)) continue;
    let base = key.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    if (/^[0-9]/.test(base) || base === "") base = `F_${base}`;
    base = truncateText(base, DXF_NAME_MAX);
    let tag = base;
    for (let i = 2; used.has(tag); i++) {
      const suffix = `_${String(i)}`;
      tag = truncateText(base, DXF_NAME_MAX - suffix.length) + suffix;
    }
    used.add(tag);
    result.set(key, tag);
  }
  return result;
}

function jsonOrString(v: unknown): string {
  try {
    const json = JSON.stringify(v) as string | undefined;
    if (json !== undefined) return json;
  } catch {
    // Not JSON-encodable: fall through to String().
  }
  try {
    return String(v);
  } catch {
    return "";
  }
}

/**
 * Converts a property value to attribute text.
 *
 * Never throws: when JSON cannot encode a value (functions, symbols, circular structures, bigint
 * members) it falls back to `String(v)`, and to `""` when that throws too.
 *
 * @param v - Any property value.
 * @returns Strings as is, numbers, booleans and bigints via `String`, null/undefined as `""`,
 *   objects and arrays as JSON, truncated to 255 characters ending in `…`.
 */
export function attributeValue(v: unknown): string {
  let text: string;
  if (v === null || v === undefined) text = "";
  else if (typeof v === "string") text = v;
  else if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") {
    text = String(v);
  } else text = jsonOrString(v);
  return text.length > DXF_NAME_MAX ? `${truncateText(text, DXF_NAME_MAX - 1)}…` : text;
}
