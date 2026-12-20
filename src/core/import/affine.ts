/**
 * Affine maps in the plane, used to carry block entities into their INSERT's coordinates and to
 * apply a DXF object coordinate system (OCS).
 * @packageDocumentation
 */

import { normAngle } from "../draw/geom/angle";
import type { Vec2 } from "../types";

/** An affine map `x' = a·x + b·y + c`, `y' = d·x + e·y + f`. */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  /** Set only on {@link IDENTITY}, so callers can keep values bit-exact. */
  identity: boolean;
}

/** The identity map. */
export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0, identity: true };

/**
 * The OCS of an extrusion pointing down (0, 0, −1): x is mirrored. Tilted extrusions are treated
 * as ±Z by the sign of their z component.
 */
export const FLIP_X: Affine = { a: -1, b: 0, c: 0, d: 0, e: 1, f: 0, identity: false };

/**
 * Composes two affine maps.
 * @param m - The outer map.
 * @param n - The inner map, applied first.
 * @returns `m ∘ n`.
 */
export function compose(m: Affine, n: Affine): Affine {
  if (m.identity) return n;
  if (n.identity) return m;
  return {
    a: m.a * n.a + m.b * n.d,
    b: m.a * n.b + m.b * n.e,
    c: m.a * n.c + m.b * n.f + m.c,
    d: m.d * n.a + m.e * n.d,
    e: m.d * n.b + m.e * n.e,
    f: m.d * n.c + m.e * n.f + m.f,
    identity: false,
  };
}

/**
 * Applies an affine map to a point.
 * @param m - The map.
 * @param p - The point.
 * @returns The mapped point (the same object under the identity).
 */
export function apply(m: Affine, p: Vec2): Vec2 {
  if (m.identity) return p;
  return [m.a * p[0] + m.b * p[1] + m.c, m.d * p[0] + m.e * p[1] + m.f];
}

/**
 * Gives the determinant of an affine map's linear part.
 * @param m - The map.
 * @returns `a·e − b·d`; negative for a mirroring map.
 */
export function det(m: Affine): number {
  return m.a * m.e - m.b * m.d;
}

/**
 * Tells whether an affine map is a similarity (rotation, uniform scale, mirror, translation).
 * @param m - The map.
 * @returns `true` when circles stay circles.
 */
export function isSimilarity(m: Affine): boolean {
  if (m.identity) return true;
  const d = det(m);
  if (d === 0) return false;
  const tol = 1e-9 * Math.sqrt(Math.abs(d));
  return d > 0
    ? Math.abs(m.a - m.e) <= tol && Math.abs(m.b + m.d) <= tol
    : Math.abs(m.a + m.e) <= tol && Math.abs(m.b - m.d) <= tol;
}

/**
 * Gives the largest factor by which an affine map stretches a length.
 * @param m - The map.
 * @returns The largest singular value of the linear part.
 */
export function maxStretch(m: Affine): number {
  const p = m.a * m.a + m.b * m.b + m.d * m.d + m.e * m.e;
  const q = det(m);
  return Math.sqrt((p + Math.sqrt(Math.max(0, p * p - 4 * q * q))) / 2);
}

/**
 * Maps a direction angle through an affine map's linear part.
 * @param m - The map.
 * @param angle - The angle in radians.
 * @returns The mapped direction's angle in `[0, 2π)`.
 */
export function mapAngle(m: Affine, angle: number): number {
  if (m.identity) return normAngle(angle);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return normAngle(Math.atan2(m.d * cos + m.e * sin, m.a * cos + m.b * sin));
}

/**
 * Gives the map of an entity's OCS inside a container.
 * @param m - The container's map.
 * @param extrusionZ - The z component of the entity's extrusion (group 230; 1 when missing).
 * @returns `m`, or `m` with x mirrored first when the extrusion points down.
 */
export function withOcs(m: Affine, extrusionZ: number): Affine {
  return extrusionZ < 0 ? compose(m, FLIP_X) : m;
}
