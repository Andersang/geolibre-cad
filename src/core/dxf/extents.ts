/**
 * Drawing extents of a CadScene, computed from the scene itself.
 * @packageDocumentation
 */

import { bulgeToArc } from "../draw/geom/arc";
import { segBounds } from "../draw/geom/measure";
import { arcSeg, type Seg } from "../draw/geom/segments";
import type { DimensionDef } from "../draw/types";
import type { CadBlock, CadEntity, CadScene, Vec2, Vec3 } from "../types";

/** An axis-aligned 3D box. */
export interface Extents {
  /** Lower corner. */
  min: Vec3;
  /** Upper corner. */
  max: Vec3;
}

/** A mutable box that grows to include points; `null` corners until the first point. */
class Box {
  min: [number, number, number] = [Infinity, Infinity, Infinity];
  max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  add(x: number, y: number, z: number): void {
    this.min = [Math.min(this.min[0], x), Math.min(this.min[1], y), Math.min(this.min[2], z)];
    this.max = [Math.max(this.max[0], x), Math.max(this.max[1], y), Math.max(this.max[2], z)];
  }

  get empty(): boolean {
    return this.min[0] > this.max[0];
  }
}

/** A point `p` of a block's entity placed by an insert at `at` with a uniform `scale`. */
type Place = (x: number, y: number, z: number) => void;

/** Radians per degree. */
const RAD = Math.PI / 180;

/** Places the bounding box of a segment. */
function placeSeg(s: Seg, place: Place): void {
  const b = segBounds(s);
  place(b.minX, b.minY, 0);
  place(b.maxX, b.maxY, 0);
}

/** The points that span a dimension: its definition points and, for round ones, the rim. */
function dimensionPoints(d: DimensionDef): Vec2[] {
  switch (d.kind) {
    case "linear":
    case "aligned":
      return [d.p1, d.p2, d.at];
    case "angular":
      return [d.vertex, d.p1, d.p2, d.at];
    case "radius":
    case "diameter":
      return [
        [d.c[0] - d.r, d.c[1] - d.r],
        [d.c[0] + d.r, d.c[1] + d.r],
      ];
  }
}

function addEntity(
  entity: CadEntity,
  place: Place,
  blocks: ReadonlyMap<string, CadBlock>,
  depth: number,
): void {
  switch (entity.kind) {
    case "point":
      place(entity.at[0], entity.at[1], entity.at[2]);
      break;
    case "polyline":
      for (const p of entity.points) place(p[0], p[1], entity.is3d ? p[2] : 0);
      break;
    case "hatch":
      for (const ring of entity.rings) for (const p of ring) place(p[0], p[1], 0);
      if (entity.loops) {
        for (const loop of entity.loops) {
          for (const p of loop) place(p.p[0], p.p[1], 0);
          for (let i = 0; i < loop.length; i++) {
            const from = loop[i];
            const to = loop[(i + 1) % loop.length];
            if (from && to && from.bulge !== 0) {
              placeSeg(bulgeToArc(from.p, to.p, from.bulge), place);
            }
          }
        }
      }
      break;
    case "mesh":
      for (const p of entity.vertices) place(p[0], p[1], p[2]);
      break;
    case "text":
      place(entity.at[0], entity.at[1], 0);
      break;
    case "line":
      place(entity.a[0], entity.a[1], 0);
      place(entity.b[0], entity.b[1], 0);
      break;
    case "arc":
      placeSeg(arcSeg(entity.c, entity.r, entity.startDeg * RAD, entity.endDeg * RAD, true), place);
      break;
    case "circle":
      place(entity.c[0] - entity.r, entity.c[1] - entity.r, 0);
      place(entity.c[0] + entity.r, entity.c[1] + entity.r, 0);
      break;
    case "lwpolyline": {
      const v = entity.vertices;
      const n = entity.closed ? v.length : v.length - 1;
      for (const p of v) place(p.p[0], p.p[1], 0);
      for (let i = 0; i < n; i++) {
        const from = v[i];
        const to = v[(i + 1) % v.length];
        if (from && to && from.bulge !== 0) placeSeg(bulgeToArc(from.p, to.p, from.bulge), place);
      }
      break;
    }
    case "dimension":
      for (const p of dimensionPoints(entity.dim)) place(p[0], p[1], 0);
      for (const line of entity.graphics.lines) for (const q of line) place(q[0], q[1], 0);
      place(entity.graphics.text.at[0], entity.graphics.text.at[1], 0);
      break;
    case "image": {
      const width = entity.widthPx * entity.pixelSize;
      const height = entity.heightPx * entity.pixelSize;
      place(entity.origin[0], entity.origin[1], 0);
      place(entity.origin[0] + width, entity.origin[1] + height, 0);
      break;
    }
    case "insert": {
      const [x, y, z] = entity.at;
      place(x, y, z);
      const block = blocks.get(entity.block);
      // Blocks never insert blocks; the depth guard keeps a malformed scene from recursing.
      if (!block || depth > 0) break;
      const scale = entity.scale;
      for (const inner of block.entities) {
        addEntity(
          inner,
          (px, py, pz) => {
            place(x + px * scale, y + py * scale, z + pz * scale);
          },
          blocks,
          depth + 1,
        );
      }
      break;
    }
  }
}

/**
 * Computes the extents of everything a scene draws: every entity's world vertices (arcs and
 * bulges by their true bounds, circles and round dimensions by their circle), block contents
 * transformed by their insert, and the corners of images.
 *
 * @param scene - The scene.
 * @returns The box, or `null` when the scene has no entities.
 */
export function sceneExtents(scene: CadScene): Extents | null {
  const blocks = new Map(scene.blocks.map((b) => [b.name, b]));
  const box = new Box();
  const place: Place = (x, y, z) => {
    box.add(x, y, z);
  };
  for (const entity of scene.entities) addEntity(entity, place, blocks, 0);
  return box.empty ? null : { min: box.min, max: box.max };
}
