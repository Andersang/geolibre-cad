/**
 * Similarity transforms (translation, rotation, uniform scale, mirror) and their application
 * to entities. Arcs stay arcs.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import type { DimensionDef, DrawEntity } from "../types";
import { normAngle } from "./angle";

/** Angular tolerance (radians) for deciding whether mirrored text reads upside down. */
const FLIP_TOL = 1e-12;

/**
 * A similarity transform: `u = a·x − b·y`, `v = b·x + a·y`; when `mirror` is true `v` is
 * negated (a flip about the x-axis); then `x' = u + tx`, `y' = v + ty`.
 */
export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
  mirror: boolean;
}

/**
 * Applies a similarity to a point.
 * @param p - The point.
 * @param t - The transform.
 * @returns The transformed point.
 */
export function applyToPoint(p: Vec2, t: Similarity): Vec2 {
  const u = t.a * p[0] - t.b * p[1];
  const v = t.b * p[0] + t.a * p[1];
  return [u + t.tx, (t.mirror ? -v : v) + t.ty];
}

/**
 * Builds a translation.
 * @param dx - The x offset in metres.
 * @param dy - The y offset in metres.
 * @returns The transform.
 */
export function translation(dx: number, dy: number): Similarity {
  return { a: 1, b: 0, tx: dx, ty: dy, mirror: false };
}

/**
 * Builds the linear-plus-translation transform that keeps a centre point fixed.
 * @param c - The fixed point.
 * @param a - The `a` coefficient.
 * @param b - The `b` coefficient.
 * @returns The transform.
 */
function aboutPoint(c: Vec2, a: number, b: number): Similarity {
  const lin: Similarity = { a, b, tx: 0, ty: 0, mirror: false };
  const m = applyToPoint(c, lin);
  return { a, b, tx: c[0] - m[0], ty: c[1] - m[1], mirror: false };
}

/**
 * Builds a rotation about a point.
 * @param c - The centre of rotation.
 * @param angle - The counter-clockwise angle in radians.
 * @returns The transform.
 */
export function rotationAbout(c: Vec2, angle: number): Similarity {
  return aboutPoint(c, Math.cos(angle), Math.sin(angle));
}

/**
 * Builds a uniform scale about a point.
 * @param c - The fixed point.
 * @param k - The scale factor.
 * @returns The transform.
 * @throws {@link DrawOpError} When `k` is zero or not finite.
 */
export function scaleAbout(c: Vec2, k: number): Similarity {
  if (k === 0 || !Number.isFinite(k)) {
    throw new DrawOpError("The scale factor must be a non-zero number.");
  }
  return aboutPoint(c, k, 0);
}

/**
 * Builds a reflection across the line through two points.
 * @param p1 - A point on the mirror line.
 * @param p2 - Another point on the mirror line.
 * @returns The transform.
 * @throws {@link DrawOpError} When the two points coincide.
 */
export function mirrorAcross(p1: Vec2, p2: Vec2): Similarity {
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  if (dx === 0 && dy === 0) throw new DrawOpError("The mirror line has no length.");
  const theta = Math.atan2(dy, dx);
  // Reflection matrix [[cos 2θ, sin 2θ], [sin 2θ, −cos 2θ]] = flip · [[a, −b], [b, a]].
  const lin: Similarity = {
    a: Math.cos(2 * theta),
    b: -Math.sin(2 * theta),
    tx: 0,
    ty: 0,
    mirror: true,
  };
  const m = applyToPoint(p1, lin);
  return { ...lin, tx: p1[0] - m[0], ty: p1[1] - m[1] };
}

/**
 * Composes two similarities.
 * @param first - The transform applied first.
 * @param then - The transform applied second.
 * @returns The transform equal to applying `first` and then `then`.
 */
export function compose(first: Similarity, then: Similarity): Similarity {
  // Linear parts as matrices: [[a, −b], [s·b, s·a]] with s = −1 when mirrored.
  const s1 = first.mirror ? -1 : 1;
  const s2 = then.mirror ? -1 : 1;
  const m00 = then.a * first.a - then.b * s1 * first.b;
  const m10 = s2 * (then.b * first.a + then.a * s1 * first.b);
  const mirror = first.mirror !== then.mirror;
  const t = applyToPoint([first.tx, first.ty], then);
  return { a: m00, b: mirror ? -m10 : m10, tx: t[0], ty: t[1], mirror };
}

/**
 * Transforms a direction angle.
 * @param angle - The angle in radians.
 * @param t - The transform.
 * @returns The transformed angle in `[0, 2π)`.
 */
function mapAngle(angle: number, t: Similarity): number {
  const rho = Math.atan2(t.b, t.a);
  return normAngle(t.mirror ? -(angle + rho) : angle + rho);
}

/**
 * Transforms a text rotation, keeping mirrored text readable (like DXF MIRRTEXT=0): a reflected
 * rotation that would read upside down, in `(π/2, 3π/2]` (decided within 1e-12 rad so rounding
 * does not flip an exact π/2), is turned by π.
 * @param rotation - The text rotation in radians.
 * @param t - The transform.
 * @returns The transformed rotation in `[0, 2π)`.
 */
function mapTextRotation(rotation: number, t: Similarity): number {
  const r = mapAngle(rotation, t);
  const upsideDown = r > Math.PI / 2 + FLIP_TOL && r <= (3 * Math.PI) / 2 + FLIP_TOL;
  return t.mirror && upsideDown ? normAngle(r + Math.PI) : r;
}

/**
 * Transforms a dimension definition.
 * @param d - The dimension.
 * @param t - The transform.
 * @param k - The transform's scale factor.
 * @returns The transformed dimension.
 */
function mapDimension(d: DimensionDef, t: Similarity, k: number): DimensionDef {
  const p = (q: Vec2): Vec2 => applyToPoint(q, t);
  switch (d.kind) {
    case "linear":
      return { ...d, p1: p(d.p1), p2: p(d.p2), at: p(d.at), rotation: mapAngle(d.rotation, t) };
    case "aligned":
      return { ...d, p1: p(d.p1), p2: p(d.p2), at: p(d.at) };
    case "angular": {
      // A mirror reverses orientation: swapping the legs keeps the measured region.
      const [p1, p2] = t.mirror ? [p(d.p2), p(d.p1)] : [p(d.p1), p(d.p2)];
      return { ...d, vertex: p(d.vertex), p1, p2, at: p(d.at) };
    }
    case "radius":
    case "diameter":
      return { ...d, c: p(d.c), r: d.r * k, angle: mapAngle(d.angle, t) };
  }
}

/**
 * Applies a similarity to an entity. Arcs stay arcs; a mirror swaps arc start and end, negates
 * polyline bulges, keeps text readable and swaps angular dimension legs; radii and text height
 * scale; dimensions transform all points and a linear dimension's rotation turns with them.
 * @param e - The entity.
 * @param t - The transform.
 * @returns The transformed entity, with the same id, layer and style.
 */
export function applyToEntity(e: DrawEntity, t: Similarity): DrawEntity {
  const k = Math.hypot(t.a, t.b);
  const p = (q: Vec2): Vec2 => applyToPoint(q, t);
  switch (e.type) {
    case "line":
      return { ...e, a: p(e.a), b: p(e.b) };
    case "arc": {
      const start = mapAngle(e.start, t);
      const end = mapAngle(e.end, t);
      return t.mirror
        ? { ...e, c: p(e.c), r: e.r * k, start: end, end: start }
        : { ...e, c: p(e.c), r: e.r * k, start, end };
    }
    case "circle":
      return { ...e, c: p(e.c), r: e.r * k };
    case "polyline":
      return {
        ...e,
        vertices: e.vertices.map((v) => ({
          p: p(v.p),
          bulge: t.mirror && v.bulge !== 0 ? -v.bulge : v.bulge,
        })),
      };
    case "hatch":
      return {
        ...e,
        loops: e.loops.map((loop) =>
          loop.map((v) => ({
            p: p(v.p),
            bulge: t.mirror && v.bulge !== 0 ? -v.bulge : v.bulge,
          })),
        ),
        scale: e.scale * k,
        angle: mapAngle(e.angle, t),
      };
    case "text":
      return { ...e, at: p(e.at), height: e.height * k, rotation: mapTextRotation(e.rotation, t) };
    case "dimension":
      return { ...e, dim: mapDimension(e.dim, t, k) };
  }
}
