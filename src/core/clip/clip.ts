import { intersection, type MultiPolygon } from "polygon-clipping";
import RBush, { type BBox } from "rbush";
import { toClippingMulti } from "../geom/clipping-input";
import { pointInRings } from "../geom/point-in-polygon";
import type { ClipMode, LocalMultiPolygon, Vec2, Vec3 } from "../types";
import { BoundaryIndex } from "./boundary-index";

/** Geometry of one feature in local coordinates, reduced to the three CAD-relevant kinds. */
export type LocalGeometry =
  | { type: "point"; coords: Vec3[] }
  | { type: "line"; parts: Vec3[][] }
  | { type: "polygon"; polygons: Vec3[][][] };

/** Thrown when polygon geometry cannot be clipped because it is invalid (NaN, degenerate). */
export class InvalidGeometryError extends Error {
  /**
   * Creates the error.
   *
   * @param detail - The underlying failure message.
   * @param cause - The original thrown value.
   */
  constructor(detail: string, cause: unknown) {
    super(`Invalid geometry: ${detail}`, { cause });
    this.name = "InvalidGeometryError";
  }
}

const EPS = 1e-9;

function safeIntersection(polygons: Vec3[][][], area: LocalMultiPolygon): MultiPolygon {
  try {
    return intersection(toClippingMulti(polygons), toClippingMulti(area));
  } catch (error) {
    throw new InvalidGeometryError(error instanceof Error ? error.message : String(error), error);
  }
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

interface VertexItem extends BBox {
  x: number;
  y: number;
  z: number;
}

/** Builds a Z-lookup helper: `null` when every polygon vertex has `z === 0`. */
function buildZLookup(
  polygons: readonly (readonly (readonly Vec3[])[])[],
): ((x: number, y: number) => number) | null {
  let hasNonZeroZ = false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const items: VertexItem[] = [];
  for (const rings of polygons) {
    for (const ring of rings) {
      for (const p of ring) {
        if (p[2] !== 0) hasNonZeroZ = true;
        minX = Math.min(minX, p[0]);
        minY = Math.min(minY, p[1]);
        maxX = Math.max(maxX, p[0]);
        maxY = Math.max(maxY, p[1]);
        items.push({ minX: p[0], minY: p[1], maxX: p[0], maxY: p[1], x: p[0], y: p[1], z: p[2] });
      }
    }
  }
  if (!hasNonZeroZ || items.length === 0) return null;
  const tree = new RBush<VertexItem>();
  tree.load(items);
  const diag = Math.hypot(maxX - minX, maxY - minY);
  const baseRadius = Math.max(EPS, diag / Math.sqrt(items.length));
  return (x: number, y: number): number => {
    let bestD2 = Infinity;
    let bestZ = 0;
    for (let r = baseRadius; ; r *= 2) {
      const hits = tree.search({ minX: x - r, minY: y - r, maxX: x + r, maxY: y + r });
      for (const item of hits) {
        const d2 = (item.x - x) ** 2 + (item.y - y) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestZ = item.z;
        }
      }
      if (bestD2 <= r * r || r > Math.max(diag * 2, 1e12)) return bestZ;
    }
  };
}

/** Parameters t in (0,1) along a to b where the segment meets any boundary ring. */
function splitParams(a: Vec3, b: Vec3, area: LocalMultiPolygon): number[] {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const len2 = rx * rx + ry * ry;
  const ts: number[] = [];
  for (const rings of area) {
    for (const ring of rings) {
      for (let i = 0; i + 1 < ring.length; i++) {
        const q = ring[i];
        const q2 = ring[i + 1];
        if (!q || !q2) continue;
        const sx = q2[0] - q[0];
        const sy = q2[1] - q[1];
        const denom = cross(rx, ry, sx, sy);
        const qpx = q[0] - a[0];
        const qpy = q[1] - a[1];
        if (Math.abs(denom) <= EPS * Math.sqrt(len2 * (sx * sx + sy * sy))) {
          if (len2 === 0 || Math.abs(cross(qpx, qpy, rx, ry)) > EPS * Math.sqrt(len2)) continue;
          for (const e of [q, q2]) {
            ts.push(((e[0] - a[0]) * rx + (e[1] - a[1]) * ry) / len2);
          }
          continue;
        }
        const t = cross(qpx, qpy, sx, sy) / denom;
        const u = cross(qpx, qpy, rx, ry) / denom;
        if (u >= -EPS && u <= 1 + EPS) ts.push(t);
      }
    }
  }
  return ts.filter((t) => t > EPS && t < 1 - EPS);
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function samePoint(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function clipLinePart(
  part: readonly Vec3[],
  area: LocalMultiPolygon,
  boundary: BoundaryIndex,
): Vec3[][] {
  const out: Vec3[][] = [];
  let current: Vec3[] | null = null;
  const first = part[0];
  if (part.length === 1 && first && boundary.contains([first[0], first[1]])) return [[first]];
  for (let i = 0; i + 1 < part.length; i++) {
    const a = part[i];
    const b = part[i + 1];
    if (!a || !b) continue;
    const ts = [...new Set([0, ...splitParams(a, b, area), 1])].sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k] ?? 0;
      const t1 = ts[k + 1] ?? 1;
      const p0 = t0 === 0 ? a : lerp(a, b, t0);
      const p1 = t1 === 1 ? b : lerp(a, b, t1);
      const mid: Vec2 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
      if (!boundary.contains(mid)) {
        current = null;
        continue;
      }
      const tail: Vec3 | undefined = current?.[current.length - 1];
      if (current && tail && samePoint(tail, p0)) {
        current.push(p1);
      } else {
        current = [p0, p1];
        out.push(current);
      }
    }
  }
  return out;
}

function polygonsTouchArea(
  polygons: Vec3[][][],
  area: LocalMultiPolygon,
  boundary: BoundaryIndex,
): boolean {
  if (safeIntersection(polygons, area).length > 0) return true;
  const anyVertexIn = polygons.some((rings) =>
    rings.some((ring) => ring.some((p) => boundary.contains([p[0], p[1]]))),
  );
  if (anyVertexIn) return true;
  return area.some((rings) =>
    rings.some((ring) =>
      ring.some((p) => polygons.some((rings2) => pointInRings([p[0], p[1]], rings2, true))),
    ),
  );
}

/**
 * Clips a feature geometry to the export area.
 *
 * In `exact` mode points outside are removed, lines are cut at the boundary (Z interpolated) and
 * polygons are intersected with the area (Z of new vertices comes from the nearest original
 * vertex). In `intersecting` mode the whole geometry is kept when any part touches the area.
 *
 * @param g - The geometry in local coordinates.
 * @param area - The clip area, or `null` for no clipping.
 * @param mode - `exact` to cut geometry, `intersecting` to keep whole features.
 * @throws InvalidGeometryError when polygon geometry is invalid (for example a NaN vertex).
 * @returns The clipped geometry, `g` itself when unchanged or when `area` is `null`, or `null` when
 * nothing is left.
 */
export function clipGeometry(
  g: LocalGeometry,
  area: LocalMultiPolygon | null,
  mode: ClipMode,
): LocalGeometry | null {
  if (area === null) return g;
  const boundary = BoundaryIndex.of(area);
  switch (g.type) {
    case "point": {
      const coords = g.coords.filter((p) => boundary.contains([p[0], p[1]]));
      if (coords.length === 0) return null;
      if (mode === "intersecting") return g;
      return { type: "point", coords };
    }
    case "line": {
      const parts = g.parts.flatMap((part) => clipLinePart(part, area, boundary));
      if (parts.length === 0) return null;
      return mode === "intersecting" ? g : { type: "line", parts };
    }
    case "polygon": {
      if (mode === "intersecting") return polygonsTouchArea(g.polygons, area, boundary) ? g : null;
      const result = safeIntersection(g.polygons, area);
      if (result.length === 0) return null;
      const zOf = buildZLookup(g.polygons);
      return {
        type: "polygon",
        polygons: result.map((rings) =>
          rings.map((ring) => ring.map(([x, y]): Vec3 => [x, y, zOf ? zOf(x, y) : 0])),
        ),
      };
    }
  }
}
