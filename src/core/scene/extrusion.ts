/**
 * Extrudes a polygon footprint into a closed mesh, the way the map draws a 3D building: walls on
 * every ring edge, a roof and a floor triangulated with earcut.
 * @packageDocumentation
 */

import earcut from "earcut";
import type { CadMeshFace, Vec2, Vec3 } from "../types";

/** A mesh: vertices and the faces that index them. */
export interface Mesh {
  vertices: Vec3[];
  faces: CadMeshFace[];
}

/**
 * The most vertices, and the most faces, a mesh may have: a DXF polyface stores its vertex count
 * (group 71), its face count (group 72) and the face records' vertex indices as 16-bit signed
 * integers, so larger meshes cannot be written.
 */
export const MAX_MESH_RECORDS = 32767;

/** A wall quad shows all four edges. */
const WALL_EDGES: readonly boolean[] = [false, false, false, false];

/** Drops repeated and closing vertices and the Z of a ring. */
function cleanRing(ring: readonly (Vec2 | Vec3)[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (last?.[0] !== p[0] || last[1] !== p[1]) out.push([p[0], p[1]]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && first?.[0] === last?.[0] && first?.[1] === last?.[1]) out.pop();
  return out;
}

/** Twice the signed area of a ring, summed relative to `origin` so large coordinates stay exact. */
function twiceArea(ring: readonly Vec2[], origin: Vec2): number {
  let sum = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length] ?? p;
    sum += (p[0] - origin[0]) * (q[1] - origin[1]) - (q[0] - origin[0]) * (p[1] - origin[1]);
  });
  return sum;
}

/**
 * Extrudes a polygon from `base` to `top`. The outer ring is turned counter-clockwise and holes
 * clockwise, so every face points out of the solid: walls are quads from each ring edge, the
 * roof and floor are earcut triangles (holes left open) whose triangulation diagonals are
 * hidden edges. Bottom vertices come first in ring order, then the top vertices in the same
 * order.
 *
 * @param rings - The outer ring, then the holes, in drawing units; closed or open; Z ignored.
 * @param base - The floor's Z in drawing units.
 * @param top - The roof's Z in drawing units, above `base`.
 * @returns The closed mesh, or an empty one (no vertices, no faces) when the outer ring has no
 *   area or cannot be triangulated. Holes without area are left out.
 */
export function extrudePolygon(
  rings: readonly (readonly (Vec2 | Vec3)[])[],
  base: number,
  top: number,
): Mesh {
  const [outer, ...holes] = rings.map(cleanRing);
  const origin = outer?.[0];
  if (!outer || !origin || outer.length < 3 || twiceArea(outer, origin) === 0) {
    return { vertices: [], faces: [] };
  }
  const kept = [outer, ...holes.filter((h) => h.length >= 3 && twiceArea(h, origin) !== 0)];
  const oriented = kept.map((ring, k) =>
    twiceArea(ring, origin) > 0 === (k === 0) ? ring : [...ring].reverse(),
  );
  const plan = oriented.flat();
  const n = plan.length;
  const starts: number[] = [];
  const next: number[] = [];
  for (const ring of oriented) {
    const start = next.length;
    starts.push(start);
    ring.forEach((_, i) => next.push(start + ((i + 1) % ring.length)));
  }

  const coords = plan.flatMap((p) => [p[0] - origin[0], p[1] - origin[1]]);
  const triangles = earcut(coords, starts.slice(1), 2);
  if (triangles.length === 0) return { vertices: [], faces: [] };

  const faces: CadMeshFace[] = [];
  next.forEach((b, a) => {
    faces.push({ indices: [a, b, b + n, a + n], hiddenEdges: WALL_EDGES });
  });
  const hidden = (a: number, b: number): boolean => next[a] !== b && next[b] !== a;
  const at = (i: number): Vec2 => plan[i] ?? origin;
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const i = triangles[t] ?? 0;
    let j = triangles[t + 1] ?? 0;
    let k = triangles[t + 2] ?? 0;
    if (twiceArea([at(i), at(j), at(k)], origin) < 0) [j, k] = [k, j];
    faces.push({
      indices: [i + n, j + n, k + n],
      hiddenEdges: [hidden(i, j), hidden(j, k), hidden(k, i)],
    });
    faces.push({ indices: [k, j, i], hiddenEdges: [hidden(k, j), hidden(j, i), hidden(i, k)] });
  }
  const vertices: Vec3[] = [
    ...plan.map((p): Vec3 => [p[0], p[1], base]),
    ...plan.map((p): Vec3 => [p[0], p[1], top]),
  ];
  return { vertices, faces };
}
