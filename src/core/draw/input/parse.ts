/**
 * Command-line input parser and length/angle formatters for the drawing commands.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { TOO_LARGE } from "../finite";

/** The result of parsing one line typed at the command line. */
export type ParsedInput =
  | { kind: "point"; p: Vec2 }
  | { kind: "distance"; value: number }
  | { kind: "angle"; value: number }
  | { kind: "keyword"; value: string }
  | { kind: "empty" }
  | { kind: "error"; message: string };

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
/** An option keyword: letter-led (`C`, `TTR`), or one digit and letters (`2P`, `3P`). */
const KEYWORD_PATTERN = /^(?:[a-z][a-z0-9_-]*|\d[a-z][a-z0-9_-]*)$/i;
/** U+2212 MINUS SIGN, which some keyboards and pasted text use for `-`. */
const UNICODE_MINUS = /\u2212/g;
const INVALID_INPUT: ParsedInput = { kind: "error", message: "Invalid input." };
const MISPLACED_AT: ParsedInput = { kind: "error", message: "Use @ for relative entry." };
const NO_PREVIOUS_POINT: ParsedInput = { kind: "error", message: "No previous point." };
const TOO_LARGE_POINT: ParsedInput = { kind: "error", message: TOO_LARGE };

/** Exact unit vectors at 0°, 90°, 180° and 270°. */
const QUARTER_TURNS: readonly Vec2[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/**
 * Parses one token as a finite decimal number.
 * @param token - The text, without surrounding spaces.
 * @returns The number, or `null` when the text is not a finite number.
 */
function parseNumber(token: string): number | null {
  if (!NUMBER_PATTERN.test(token)) {
    return null;
  }
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
}

/**
 * Parses an `x,y` pair; the comma is always the separator, never a decimal mark.
 * @param text - The text of the pair.
 * @returns The pair, or `null` when it is not two finite numbers.
 */
function parsePair(text: string): Vec2 | null {
  const parts = text.split(",");
  if (parts.length !== 2) {
    return null;
  }
  const x = parseNumber((parts[0] ?? "").trim());
  const y = parseNumber((parts[1] ?? "").trim());
  // Adding zero turns -0 into 0.
  return x === null || y === null ? null : [x + 0, y + 0];
}

/**
 * Gives the unit vector of a direction, exact when it is a multiple of 90°.
 * @param degrees - The direction in degrees, counter-clockwise from east.
 * @returns The unit vector.
 */
function unitVector(degrees: number): Vec2 {
  const quarters = degrees / 90;
  if (Number.isInteger(quarters)) {
    const exact = QUARTER_TURNS[((quarters % 4) + 4) % 4];
    if (exact) return exact;
  }
  const angle = (degrees * Math.PI) / 180;
  return [Math.cos(angle), Math.sin(angle)];
}

/**
 * Parses a `length<angle` pair with the angle in degrees.
 * @param text - The text of the pair.
 * @returns The offset it describes from its base point, or `null` when malformed.
 */
function parsePolar(text: string): Vec2 | null {
  const parts = text.split("<");
  if (parts.length !== 2) {
    return null;
  }
  const length = parseNumber((parts[0] ?? "").trim());
  const degrees = parseNumber((parts[1] ?? "").trim());
  if (length === null || degrees === null) {
    return null;
  }
  const [ux, uy] = unitVector(degrees);
  // Adding zero turns a -0 from a zero component into 0.
  return [length * ux + 0, length * uy + 0];
}

/**
 * Parses a relative `@dx,dy` or polar `@length<angle` entry, or a bare `@`.
 * @param text - The text after the `@`.
 * @param last - The previous point, or `null` when there is none.
 * @returns The resolved point or an error.
 */
function parseRelative(text: string, last: Vec2 | null): ParsedInput {
  if (last === null) {
    return NO_PREVIOUS_POINT;
  }
  if (text === "") {
    return { kind: "point", p: [last[0] + 0, last[1] + 0] };
  }
  const delta = text.includes("<") ? parsePolar(text) : parsePair(text);
  if (delta === null) {
    return INVALID_INPUT;
  }
  const p: Vec2 = [last[0] + delta[0] + 0, last[1] + delta[1] + 0];
  return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? { kind: "point", p } : TOO_LARGE_POINT;
}

/**
 * Parses one line typed at the command line.
 *
 * Accepts absolute `x,y`, polar `length<angle` from the origin, relative `@dx,dy`, relative polar
 * `@length<angle` (angles in degrees, counter-clockwise from east; multiples of 90° are exact), a
 * bare `@` (the previous point), a bare number (direct distance), `<angle`, option keywords
 * (letter-led, or one digit and letters such as `2P`) and an empty line. U+2212 reads as `-`;
 * points never hold `-0`.
 * @param text - The typed text.
 * @param last - The previous point that relative entries are measured from, or `null`.
 * @returns The parsed input; malformed text yields an `error` result rather than throwing:
 *   `"No previous point."`, `"Use @ for relative entry."` when an `@` is not in front,
 *   `"The result has coordinates that are too large."` when a relative entry overflows, otherwise
 *   `"Invalid input."`.
 */
export function parseInput(text: string, last: Vec2 | null): ParsedInput {
  const trimmed = text.replace(UNICODE_MINUS, "-").trim();
  if (trimmed === "") {
    return { kind: "empty" };
  }
  if (trimmed.slice(1).includes("@")) {
    return MISPLACED_AT;
  }
  if (trimmed.startsWith("@")) {
    return parseRelative(trimmed.slice(1).trim(), last);
  }
  if (trimmed.startsWith("<")) {
    const degrees = parseNumber(trimmed.slice(1).trim());
    return degrees === null ? INVALID_INPUT : { kind: "angle", value: (degrees * Math.PI) / 180 };
  }
  if (trimmed.includes("<")) {
    const p = parsePolar(trimmed);
    return p === null ? INVALID_INPUT : { kind: "point", p };
  }
  if (trimmed.includes(",")) {
    const p = parsePair(trimmed);
    return p === null ? INVALID_INPUT : { kind: "point", p };
  }
  const value = parseNumber(trimmed);
  if (value !== null) {
    return { kind: "distance", value };
  }
  if (KEYWORD_PATTERN.test(trimmed)) {
    return { kind: "keyword", value: trimmed.toUpperCase() };
  }
  return INVALID_INPUT;
}

export { formatAngle, formatLength } from "../format";
