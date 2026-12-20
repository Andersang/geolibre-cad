/**
 * Label placement: anchor point and rotation for points, lines and polygons.
 * @packageDocumentation
 */

import type { LocalGeometry } from "../clip/clip";
import { pointInRings } from "../geom/point-in-polygon";
import type { CadEntity, Vec2, Vec3 } from "../types";

/** Label height on paper in millimetres. */
const LABEL_HEIGHT_MM = 2.5;

/**
 * Computes the label text height in drawing units.
 *
 * @param drawingScale - Drawing scale denominator.
 * @param unitsPerMeter - Drawing units per metre.
 * @returns 2.5 mm on paper at the drawing scale, in drawing units.
 */
export function labelHeight(drawingScale: number, unitsPerMeter: number): number {
  return ((LABEL_HEIGHT_MM * drawingScale) / 1000) * unitsPerMeter;
}

/** Signed area and area-weighted centroid sums of a closed ring relative to `origin`. */
function ringMoments(
  ring: readonly Vec2[],
  origin: Vec2,
): { area: number; cx: number; cy: number } {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const p = ring[i];
    const q = ring[i + 1];
    if (!p || !q) continue;
    const px = p[0] - origin[0];
    const py = p[1] - origin[1];
    const qx = q[0] - origin[0];
    const qy = q[1] - origin[1];
    const c = px * qy - qx * py;
    a += c;
    cx += (px + qx) * c;
    cy += (py + qy) * c;
  }
  return { area: a / 2, cx, cy };
}

/** Area-weighted centroid of an outer ring minus its holes, or `null` when the area is zero. */
function centroid(rings: readonly (readonly Vec2[])[]): Vec2 | null {
  const origin = rings[0]?.[0];
  if (!origin) return null;
  let area = 0;
  let sx = 0;
  let sy = 0;
  rings.forEach((ring, i) => {
    const m = ringMoments(ring, origin);
    // Orientation is not guaranteed: the outer ring adds, holes subtract.
    const sign = (i === 0 ? 1 : -1) * Math.sign(m.area);
    area += sign * m.area;
    sx += (sign * m.cx) / 6;
    sy += (sign * m.cy) / 6;
  });
  return area > 0 ? [origin[0] + sx / area, origin[1] + sy / area] : null;
}

/** Midpoint of the longest inside interval of the horizontal line `y` (even-odd rule). */
function longestChordMidpoint(rings: readonly (readonly Vec2[])[], y: number): Vec2 | null {
  const xs: number[] = [];
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      if (!a || !b) continue;
      if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
  }
  xs.sort((p, q) => p - q);
  let best: Vec2 | null = null;
  let bestLength = -1;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const x0 = xs[i] ?? 0;
    const x1 = xs[i + 1] ?? 0;
    if (x1 - x0 > bestLength) {
      bestLength = x1 - x0;
      best = [(x0 + x1) / 2, y];
    }
  }
  return best;
}

/**
 * Finds a point inside a polygon for its label.
 *
 * @param rings - Closed rings: the outer ring followed by holes.
 * @returns The centroid when it lies inside, else the midpoint of the longest horizontal chord
 *   through the bounding-box centre, else the first vertex (degenerate polygons).
 */
export function interiorPoint(rings: readonly (readonly Vec2[])[]): Vec2 {
  const c = centroid(rings);
  if (c && pointInRings(c, rings)) return c;
  const outer = rings[0] ?? [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of outer) {
    minY = Math.min(minY, p[1]);
    maxY = Math.max(maxY, p[1]);
  }
  const mid = longestChordMidpoint(rings, (minY + maxY) / 2);
  return mid ?? outer[0] ?? [0, 0];
}

/**
 * Normalises a text angle so the text never reads upside down.
 *
 * @param deg - An angle in degrees within (−180, 180].
 * @returns The angle, turned by 180° when needed, within (−90, 90].
 */
function uprightAngle(deg: number): number {
  if (deg > 90) return deg - 180;
  if (deg <= -90) return deg + 180;
  return deg;
}

function length(part: readonly Vec3[]): number {
  let total = 0;
  for (let i = 0; i + 1 < part.length; i++) {
    const a = part[i];
    const b = part[i + 1];
    if (a && b) total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

/**
 * Places a line label at the midpoint by length, rotated to the segment there and kept upright.
 *
 * @param part - The line vertices.
 * @returns Anchor and rotation in degrees.
 */
function lineLabelPlacement(part: readonly Vec3[]): { at: Vec2; z: number; rotationDeg: number } {
  let remaining = length(part) / 2;
  for (let i = 0; i + 1 < part.length; i++) {
    const a = part[i];
    const b = part[i + 1];
    if (!a || !b) continue;
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (seg === 0) continue;
    if (remaining <= seg) {
      const t = remaining / seg;
      const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      return {
        at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        z: a[2] + (b[2] - a[2]) * t,
        rotationDeg: uprightAngle(angle),
      };
    }
    remaining -= seg;
  }
  const first = part[0] ?? [0, 0, 0];
  return { at: [first[0], first[1]], z: first[2], rotationDeg: 0 };
}

function polygonArea(rings: readonly (readonly Vec3[])[]): number {
  const outer = (rings[0] ?? []).map((p): Vec2 => [p[0], p[1]]);
  const origin = outer[0];
  return origin ? Math.abs(ringMoments(outer, origin).area) : 0;
}

function longest<T>(items: readonly T[], measure: (item: T) => number): T | undefined {
  let best: T | undefined;
  let bestValue = -Infinity;
  for (const item of items) {
    const v = measure(item);
    if (v > bestValue) {
      bestValue = v;
      best = item;
    }
  }
  return best;
}

/**
 * Creates the label of one feature.
 *
 * Polygons win over lines and lines over points: the largest polygon is labelled at its interior
 * point, else the longest line at its midpoint, else the first point.
 *
 * @param geometries - The feature's (clipped) local geometries.
 * @param text - Label text; empty text gives no label.
 * @param height - Text height in drawing units.
 * @param layer - The text layer.
 * @returns The text entity, or `null` when there is nothing to label.
 */
export function labelEntity(
  geometries: readonly LocalGeometry[],
  text: string,
  height: number,
  layer: string,
): CadEntity | null {
  if (text === "") return null;
  const make = (at: Vec2, rotationDeg: number, z?: number): CadEntity => ({
    kind: "text",
    layer,
    at,
    ...(z !== undefined && z !== 0 ? { z } : {}),
    text,
    height,
    rotationDeg,
  });
  const polygons = geometries.flatMap((g) => (g.type === "polygon" ? g.polygons : []));
  const largest = longest(polygons, polygonArea);
  if (largest) return make(interiorPoint(largest.map((r) => r.map((p): Vec2 => [p[0], p[1]]))), 0);
  const lines = geometries.flatMap((g) => (g.type === "line" ? g.parts : []));
  const line = longest(lines, length);
  if (line) {
    const { at, z, rotationDeg } = lineLabelPlacement(line);
    return make(at, rotationDeg, z);
  }
  const point = geometries.flatMap((g) => (g.type === "point" ? g.coords : []))[0];
  return point ? make([point[0], point[1]], 0, point[2]) : null;
}
