/**
 * A spatial index over a clip area's edges, built once per area: a uniform grid of edge lists
 * for finding the edges near a box and for point-in-area tests.
 * @packageDocumentation
 */

import type { Seg } from "../draw/geom/segments";
import { pointOnSegment, rayCrossesSegment } from "../geom/point-in-polygon";
import type { LocalMultiPolygon, Vec2 } from "../types";

/** Most grid cells along one axis. */
const MAX_CELLS = 512;

/** Relative tolerance of the on-edge test (as in `clip.ts`). */
const ON_EDGE_TOL = 1e-9;

/** An axis-aligned box. */
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A boundary edge with its bounding box. */
export interface Edge extends Box {
  seg: Extract<Seg, { kind: "line" }>;
}

/** Indexes built so far, one per area object. */
const CACHE = new WeakMap<LocalMultiPolygon, BoundaryIndex>();

/**
 * Tells whether a point lies on an edge, within a tolerance relative to the edge's length.
 * @param p - The point.
 * @param e - The edge.
 * @returns `true` when the point is on the edge.
 */
function onEdge(p: Vec2, e: Edge): boolean {
  return pointOnSegment(p, e.seg.a, e.seg.b, ON_EDGE_TOL);
}

/** A uniform grid over the edges of a clip area. */
export class BoundaryIndex {
  /** Every non-degenerate edge of every ring. */
  public readonly edges: readonly Edge[];
  readonly #bounds: Box;
  readonly #nx: number;
  readonly #ny: number;
  readonly #cellW: number;
  readonly #cellH: number;
  readonly #cells: number[][];
  /** Per-edge mark of the last query that visited it, so each edge is visited once. */
  readonly #seen: Uint32Array;
  #query = 0;

  /**
   * Indexes an area.
   * @param area - The clip area; its polygons must not overlap (as `resolveSiteBoundary` makes
   *   them), since containment is even-odd over all rings.
   */
  public constructor(area: LocalMultiPolygon) {
    const edges: Edge[] = [];
    const bounds: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const rings of area) {
      for (const ring of rings) {
        for (let i = 0; i + 1 < ring.length; i++) {
          const a = ring[i];
          const b = ring[i + 1];
          if (!a || !b || (a[0] === b[0] && a[1] === b[1])) continue;
          const e: Edge = {
            seg: { kind: "line", a, b },
            minX: Math.min(a[0], b[0]),
            minY: Math.min(a[1], b[1]),
            maxX: Math.max(a[0], b[0]),
            maxY: Math.max(a[1], b[1]),
          };
          edges.push(e);
          bounds.minX = Math.min(bounds.minX, e.minX);
          bounds.minY = Math.min(bounds.minY, e.minY);
          bounds.maxX = Math.max(bounds.maxX, e.maxX);
          bounds.maxY = Math.max(bounds.maxY, e.maxY);
        }
      }
    }
    this.edges = edges;
    this.#bounds = bounds;
    const n = Math.min(MAX_CELLS, Math.max(1, Math.ceil(Math.sqrt(edges.length))));
    this.#nx = n;
    this.#ny = n;
    this.#cellW = edges.length > 0 ? (bounds.maxX - bounds.minX) / n || 1 : 1;
    this.#cellH = edges.length > 0 ? (bounds.maxY - bounds.minY) / n || 1 : 1;
    this.#cells = [];
    for (let i = 0; i < n * n; i++) this.#cells.push([]);
    this.#seen = new Uint32Array(edges.length);
    edges.forEach((e, k) => {
      this.#forCells(e, (cell) => {
        cell.push(k);
      });
    });
  }

  /**
   * Gives the index of an area, building it on first use.
   * @param area - The clip area.
   * @returns The index, shared by every call with the same area object.
   */
  public static of(area: LocalMultiPolygon): BoundaryIndex {
    let index = CACHE.get(area);
    if (!index) {
      index = new BoundaryIndex(area);
      CACHE.set(area, index);
    }
    return index;
  }

  /**
   * Calls a function for each grid cell a box overlaps.
   * @param box - The box.
   * @param visit - Receives each cell's edge list.
   */
  #forCells(box: Box, visit: (cell: number[]) => void): void {
    const b = this.#bounds;
    const clamp = (v: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor(v)));
    const i0 = clamp((box.minX - b.minX) / this.#cellW, this.#nx);
    const i1 = clamp((box.maxX - b.minX) / this.#cellW, this.#nx);
    const j0 = clamp((box.minY - b.minY) / this.#cellH, this.#ny);
    const j1 = clamp((box.maxY - b.minY) / this.#cellH, this.#ny);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const cell = this.#cells[j * this.#nx + i];
        if (cell) visit(cell);
      }
    }
  }

  /**
   * Advances the deduplication query stamp, resetting marks before Uint32 wraparound.
   * @returns The fresh non-zero query stamp.
   */
  #nextQuery(): number {
    if (this.#query === 0xffffffff) {
      this.#seen.fill(0);
      this.#query = 0;
    }
    this.#query += 1;
    return this.#query;
  }

  /**
   * Calls a function once for each edge whose box overlaps a box, until it returns `true`.
   * @param box - The box (callers widen it by their tolerance).
   * @param visit - Receives each edge; returning `true` stops the search.
   * @returns `true` when a call returned `true`.
   */
  public edgesNear(box: Box, visit: (e: Edge) => boolean): boolean {
    const b = this.#bounds;
    if (box.maxX < b.minX || box.minX > b.maxX || box.maxY < b.minY || box.minY > b.maxY) {
      return false;
    }
    const mark = this.#nextQuery();
    let stopped = false;
    this.#forCells(box, (cell) => {
      for (const k of cell) {
        if (stopped) return;
        if (this.#seen[k] === mark) continue;
        this.#seen[k] = mark;
        const e = this.edges[k];
        if (
          e &&
          e.maxX >= box.minX &&
          e.minX <= box.maxX &&
          e.maxY >= box.minY &&
          e.minY <= box.maxY
        ) {
          stopped = visit(e);
        }
      }
    });
    return stopped;
  }

  /**
   * Computes all sorted X crossings of the horizontal scanline `y` with boundary edges using the
   * strict straddle rule `(ay > y) !== (by > y)`.
   * @param y - Scanline Y coordinate.
   * @returns Ascending list of X crossing coordinates.
   */
  public scanlineX(y: number): number[] {
    const b = this.#bounds;
    if (this.edges.length === 0 || y < b.minY || y > b.maxY) return [];
    const mark = this.#nextQuery();
    const xs: number[] = [];
    const row: Box = { minX: b.minX, minY: y, maxX: b.maxX, maxY: y };
    this.#forCells(row, (cell) => {
      for (const k of cell) {
        if (this.#seen[k] === mark) continue;
        this.#seen[k] = mark;
        const e = this.edges[k];
        if (!e) continue;
        const [a, end] = [e.seg.a, e.seg.b];
        if (a[1] > y !== end[1] > y) {
          xs.push(a[0] + ((y - a[1]) * (end[0] - a[0])) / (end[1] - a[1]));
        }
      }
    });
    xs.sort((p, q) => p - q);
    return xs;
  }

  /**
   * Tells whether a point lies in the area: even-odd over all rings, boundary points inside.
   * @param p - The point.
   * @returns `true` when the point is inside or on the boundary.
   */
  public contains(p: Vec2): boolean {
    const t = ON_EDGE_TOL;
    const near: Box = { minX: p[0] - t, minY: p[1] - t, maxX: p[0] + t, maxY: p[1] + t };
    if (this.edgesNear(near, (e) => onEdge(p, e))) return true;
    let inside = false;
    // Cast a ray towards +x: only edges in the cells from p's column to the right can cross it.
    const ray: Box = { minX: p[0], minY: p[1], maxX: this.#bounds.maxX, maxY: p[1] };
    this.edgesNear(ray, (e) => {
      if (rayCrossesSegment(p[0], p[1], e.seg.a, e.seg.b)) {
        inside = !inside;
      }
      return false;
    });
    return inside;
  }
}
