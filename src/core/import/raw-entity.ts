/**
 * DXF entities as read by the import: every group kept in file order, with typed accessors, and
 * the dxf-parser handler that produces them.
 * @packageDocumentation
 */

import type DxfParser from "dxf-parser";
import type { Vec2 } from "../types";

/** A DXF group value as dxf-parser types it. */
export type GroupValue = string | number | boolean;

/** One DXF group: code and value. */
interface Group {
  code: number;
  value: GroupValue;
}

/** The parts of dxf-parser's scanner an entity handler uses. */
interface Scanner {
  next(): Group;
  isEOF(): boolean;
}

/** An entity as read: its type and every group after the `0` group, in file order. */
export interface RawEntity {
  type: string;
  codes: number[];
  values: GroupValue[];
}

/** A block definition as dxf-parser returns it (entities parsed by the raw handler). */
export interface RawBlock {
  position?: { x: number; y: number };
  entities?: RawEntity[];
}

/**
 * Reads the entity groups after a `0` group, up to the next `0` group (dxf-parser's handler
 * contract: the scanner is left on that group).
 * @param scanner - dxf-parser's scanner.
 * @param curr - The entity's `0` group.
 * @returns The raw entity.
 */
function parseRaw(scanner: Scanner, curr: Group): RawEntity {
  const raw: RawEntity = { type: String(curr.value), codes: [], values: [] };
  let group = scanner.next();
  while (!scanner.isEOF()) {
    if (group.code === 0) break;
    raw.codes.push(group.code);
    raw.values.push(group.value);
    group = scanner.next();
  }
  return raw;
}

/** dxf-parser's handler constructor type. */
type HandlerClass = Parameters<DxfParser["registerEntityHandler"]>[0];

/**
 * Builds a dxf-parser entity handler that keeps every group of one entity type.
 * @param name - The DXF entity type name.
 * @returns The handler class.
 */
export function rawHandler(name: string): HandlerClass {
  const handler = class {
    public readonly ForEntityName = name;
    public parseEntity(scanner: Scanner, curr: Group): RawEntity {
      return parseRaw(scanner, curr);
    }
  };
  return handler as unknown as HandlerClass;
}

/**
 * Gives the first value of a numeric group.
 * @param raw - The entity.
 * @param code - The group code.
 * @param fallback - The value when the group is missing or not a finite number.
 * @returns The value.
 */
export function num(raw: RawEntity, code: number, fallback: number): number {
  const i = raw.codes.indexOf(code);
  const v = i < 0 ? undefined : raw.values[i];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/**
 * Gives the first value of a string group.
 * @param raw - The entity.
 * @param code - The group code.
 * @returns The value, or `null` when missing.
 */
export function str(raw: RawEntity, code: number): string | null {
  const i = raw.codes.indexOf(code);
  const v = i < 0 ? undefined : raw.values[i];
  return v === undefined ? null : String(v);
}

/**
 * Gives a point from an x group and the y group 10 codes later.
 * @param raw - The entity.
 * @param code - The x group code (10, 11, …).
 * @returns The point; missing coordinates are 0.
 */
export function point(raw: RawEntity, code: number): Vec2 {
  return [num(raw, code, 0), num(raw, code + 10, 0)];
}

/**
 * Collects every point given by repeated x/y groups, in file order.
 * @param raw - The entity.
 * @param code - The x group code (10, 11, …); the y code is 10 more.
 * @returns The points.
 */
export function points(raw: RawEntity, code: number): [number, number][] {
  const out: [number, number][] = [];
  raw.codes.forEach((c, i) => {
    const v = raw.values[i];
    if (typeof v !== "number") return;
    if (c === code) out.push([v, 0]);
    else if (c === code + 10) {
      const last = out[out.length - 1];
      if (last) last[1] = v;
    }
  });
  return out;
}

/**
 * Collects every value of a repeated numeric group, in file order.
 * @param raw - The entity.
 * @param code - The group code.
 * @returns The values.
 */
export function numbers(raw: RawEntity, code: number): number[] {
  const out: number[] = [];
  raw.codes.forEach((c, i) => {
    const v = raw.values[i];
    if (c === code && typeof v === "number") out.push(v);
  });
  return out;
}
