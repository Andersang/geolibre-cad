/**
 * Decodes and builds 3D terrain mesh `CadEntity` objects from GeoLibre OpenTopography heightfield
 * layers (`__got_*` feature properties), supporting open surfaces, watertight solid plinths,
 * site-boundary clipping, cross-CRS projection, and automatic DXF polyface tiling.
 * @packageDocumentation
 */

import type { Feature } from "geojson";
import proj4 from "proj4";
import { localHeight, type LocalFrame } from "../crs/local-frame";
import { pointInRings } from "../geom/point-in-polygon";
import type {
  CadColor,
  CadEntity,
  CadMeshFace,
  ClipMode,
  LocalMultiPolygon,
  SiteBoundary,
  TerrainMeshData,
  Vec2,
  Vec3,
} from "../types";
import { MAX_MESH_RECORDS } from "./extrusion";

/** Prefix of internal heightfield properties written by `geolibre-opentopography`. */
export const TERRAIN_MESH_PROP_PREFIX = "__got_";

/** Initial cell span per polyface tile when a mesh exceeds DXF's 16-bit polyface limit. */
const SURFACE_TILE_CELLS = 100;
const PLINTH_TILE_CELLS = 85;

/** Decodes little-endian IEEE 754 Float32 base64 bytes into a `Float32Array`. */
function decodeFloat32Base64(b64: string, expectedLength: number): Float32Array | null {
  let binary: string;
  try {
    binary = atob(b64);
  } catch {
    return null;
  }
  const expectedBytes = expectedLength * 4;
  if (binary.length !== expectedBytes) return null;
  const bytes = new Uint8Array(expectedBytes);
  for (let i = 0; i < expectedBytes; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(expectedLength);
  for (let i = 0; i < expectedLength; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/**
 * Extracts a {@link TerrainMeshData} heightfield from a GeoJSON layer's features, if present.
 *
 * @param features - Inline GeoJSON features of a layer.
 * @returns Decoded heightfield metadata + Float32 elevations, or `undefined` if not a mesh layer.
 */
export function decodeTerrainMesh(features: readonly Feature[]): TerrainMeshData | undefined {
  for (const feature of features) {
    const props = feature.properties;
    if (props?.__got_terrain_mesh !== 1) continue;
    const cols: unknown = props.__got_cols;
    const rows: unknown = props.__got_rows;
    const originX: unknown = props.__got_origin_x;
    const originY: unknown = props.__got_origin_y;
    const spacingM: unknown = props.__got_spacing_m;
    const crsProj4: unknown = props.__got_crs_proj4;
    const b64: unknown = props.__got_heights_b64;
    if (
      typeof cols !== "number" ||
      typeof rows !== "number" ||
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols < 2 ||
      rows < 2 ||
      typeof originX !== "number" ||
      typeof originY !== "number" ||
      typeof spacingM !== "number" ||
      !Number.isFinite(originX) ||
      !Number.isFinite(originY) ||
      !Number.isFinite(spacingM) ||
      spacingM <= 0 ||
      typeof crsProj4 !== "string" ||
      crsProj4.trim() === "" ||
      typeof b64 !== "string"
    ) {
      return undefined;
    }
    const heights = decodeFloat32Base64(b64, cols * rows);
    if (!heights) return undefined;
    const crsCode =
      typeof props.__got_crs_code === "number" && Number.isInteger(props.__got_crs_code)
        ? props.__got_crs_code
        : null;
    const mode = props.__got_mode === "plinth" ? "plinth" : "surface";
    const plinthBaseM =
      typeof props.__got_plinth_base_m === "number" && Number.isFinite(props.__got_plinth_base_m)
        ? props.__got_plinth_base_m
        : null;
    const gridSmoothM =
      typeof props.__got_grid_smooth_m === "number" && Number.isFinite(props.__got_grid_smooth_m)
        ? props.__got_grid_smooth_m
        : 0;
    const meshSmoothPasses =
      typeof props.__got_mesh_smooth_passes === "number" &&
      Number.isFinite(props.__got_mesh_smooth_passes)
        ? props.__got_mesh_smooth_passes
        : 0;
    const smoothed = props.__got_smoothed === true;
    return {
      cols,
      rows,
      originX,
      originY,
      spacingM,
      crsProj4,
      crsCode,
      heights,
      mode,
      plinthBaseM,
      smoothed,
      gridSmoothM,
      meshSmoothPasses,
    };
  }
  return undefined;
}

function twiceArea2d(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
}

function insideBoundary(p: Vec2, area: LocalMultiPolygon): boolean {
  return area.some((rings) => pointInRings(p, rings));
}

interface RawTileMesh {
  vertices: Vec3[];
  faces: CadMeshFace[];
}

function buildTileMesh(
  mesh: TerrainMeshData,
  frame: LocalFrame,
  xyLocal: readonly (Vec2 | null)[],
  cStart: number,
  cEnd: number,
  rStart: number,
  rEnd: number,
  boundaryArea: LocalMultiPolygon | null,
  clipMode: ClipMode,
  baseZM: number | null,
): RawTileMesh | null {
  const { cols, heights } = mesh;
  const vertIndex = new Map<number, number>();
  const vertices: Vec3[] = [];
  const faces: CadMeshFace[] = [];
  const edgeCounts = new Map<string, { from: number; to: number; count: number }>();

  const getVert = (gridIdx: number): number => {
    const existing = vertIndex.get(gridIdx);
    if (existing !== undefined) return existing;
    const xy = xyLocal[gridIdx];
    const zM = heights[gridIdx] ?? Number.NaN;
    if (!xy || !Number.isFinite(zM)) return -1;
    const id = vertices.length;
    vertices.push([xy[0], xy[1], localHeight(frame, zM)]);
    vertIndex.set(gridIdx, id);
    return id;
  };

  const trackEdge = (a: number, b: number): void => {
    const k = `${String(a)}:${String(b)}`;
    const rev = `${String(b)}:${String(a)}`;
    const opp = edgeCounts.get(rev);
    if (opp && opp.count > 0) {
      opp.count -= 1;
      if (opp.count === 0) edgeCounts.delete(rev);
      return;
    }
    const existing = edgeCounts.get(k);
    if (existing) existing.count += 1;
    else edgeCounts.set(k, { from: a, to: b, count: 1 });
  };

  const addTri = (
    a: number,
    b: number,
    c: number,
    hidden: readonly [boolean, boolean, boolean],
  ): void => {
    const va = vertices[a];
    const vb = vertices[b];
    const vc = vertices[c];
    if (!va || !vb || !vc) return;
    const i = a;
    let j = b;
    let k = c;
    let h = hidden;
    if (twiceArea2d([va[0], va[1]], [vb[0], vb[1]], [vc[0], vc[1]]) < 0) {
      j = c;
      k = b;
      h = [hidden[2], hidden[1], hidden[0]];
    }
    faces.push({ indices: [i, j, k], hiddenEdges: h });
    if (baseZM !== null) {
      trackEdge(i, j);
      trackEdge(j, k);
      trackEdge(k, i);
    }
  };

  for (let r = rStart; r < rEnd; r++) {
    const r0 = r * cols;
    const r1 = (r + 1) * cols;
    for (let c = cStart; c < cEnd; c++) {
      const i00 = r0 + c;
      const i10 = r0 + c + 1;
      const i11 = r1 + c + 1;
      const i01 = r1 + c;
      const p00 = xyLocal[i00];
      const p10 = xyLocal[i10];
      const p11 = xyLocal[i11];
      const p01 = xyLocal[i01];
      const z00 = heights[i00] ?? Number.NaN;
      const z10 = heights[i10] ?? Number.NaN;
      const z11 = heights[i11] ?? Number.NaN;
      const z01 = heights[i01] ?? Number.NaN;

      const corners: { idx: number; xy: Vec2; z: number }[] = [];
      if (p00 && Number.isFinite(z00)) corners.push({ idx: i00, xy: p00, z: z00 });
      if (p10 && Number.isFinite(z10)) corners.push({ idx: i10, xy: p10, z: z10 });
      if (p11 && Number.isFinite(z11)) corners.push({ idx: i11, xy: p11, z: z11 });
      if (p01 && Number.isFinite(z01)) corners.push({ idx: i01, xy: p01, z: z01 });
      if (corners.length < 3) continue;

      if (boundaryArea !== null) {
        if (clipMode === "exact") {
          const cx = corners.reduce((s, v) => s + v.xy[0], 0) / corners.length;
          const cy = corners.reduce((s, v) => s + v.xy[1], 0) / corners.length;
          if (!insideBoundary([cx, cy], boundaryArea)) continue;
        } else {
          if (!corners.some((v) => insideBoundary(v.xy, boundaryArea))) continue;
        }
      }

      if (corners.length === 4) {
        const v00 = getVert(i00);
        const v10 = getVert(i10);
        const v11 = getVert(i11);
        const v01 = getVert(i01);
        if (Math.abs(z00 - z11) <= Math.abs(z10 - z01)) {
          addTri(v00, v10, v11, [false, false, true]);
          addTri(v00, v11, v01, [true, false, false]);
        } else {
          addTri(v00, v10, v01, [false, true, false]);
          addTri(v10, v11, v01, [false, false, true]);
        }
      } else {
        const [c0, c1, c2] = corners;
        if (c0 && c1 && c2) {
          addTri(getVert(c0.idx), getVert(c1.idx), getVert(c2.idx), [false, false, false]);
        }
      }
    }
  }

  if (faces.length === 0 || vertices.length < 3) return null;

  if (baseZM !== null) {
    const baseZLocal = localHeight(frame, baseZM);
    const topVertexCount = vertices.length;
    const topFaceCount = faces.length;
    for (let idx = 0; idx < topVertexCount; idx++) {
      const vt = vertices[idx];
      if (vt) vertices.push([vt[0], vt[1], baseZLocal]);
    }
    for (const entry of edgeCounts.values()) {
      for (let k = 0; k < entry.count; k++) {
        faces.push({
          indices: [entry.to, entry.from, entry.from + topVertexCount, entry.to + topVertexCount],
          hiddenEdges: [false, false, false, false],
        });
      }
    }
    // Mirror top triangles downward (CW, -Z) so every boundary/hole/pinch edge matches the skirt identically.
    for (let f = 0; f < topFaceCount; f++) {
      const top = faces[f];
      const a = top?.indices[0];
      const b = top?.indices[1];
      const c = top?.indices[2];
      if (!top || a === undefined || b === undefined || c === undefined) continue;
      const h0 = top.hiddenEdges[0] ?? false;
      const h1 = top.hiddenEdges[1] ?? false;
      const h2 = top.hiddenEdges[2] ?? false;
      faces.push({
        indices: [a + topVertexCount, c + topVertexCount, b + topVertexCount],
        hiddenEdges: [h2, h1, h0],
      });
    }
  }

  return { vertices, faces };
}

function projectGridXY(mesh: TerrainMeshData, frame: LocalFrame): (Vec2 | null)[] {
  const { cols, rows, originX, originY, spacingM, crsCode, crsProj4 } = mesh;
  const sameCrs = (crsCode !== null && crsCode === frame.crs.code) || crsProj4 === frame.crs.proj4;
  const conv = sameCrs ? null : proj4(crsProj4, frame.crs.proj4);
  const out: (Vec2 | null)[] = new Array<Vec2 | null>(cols * rows).fill(null);
  for (let r = 0; r < rows; r++) {
    const wy = originY + r * spacingM;
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      if (!Number.isFinite(mesh.heights[idx] ?? Number.NaN)) continue;
      const wx = originX + c * spacingM;
      const proj = conv ? conv.forward([wx, wy]) : [wx, wy];
      const px = proj[0];
      const py = proj[1];
      if (px === undefined || py === undefined || !Number.isFinite(px) || !Number.isFinite(py)) {
        continue;
      }
      out[idx] = frame.projectedToLocal([px, py]);
    }
  }
  return out;
}

/**
 * Builds one or more DXF polyface mesh entities from an embedded terrain heightfield, aligned to
 * `frame` (CRS, base point, rotation, units) and clipped to `boundary` when present.
 *
 * Automatically tiles meshes that exceed DXF's 32,767-vertex / face polyface limit.
 *
 * @param mesh - Decoded heightfield from a terrain mesh layer.
 * @param frame - Active local CAD export frame.
 * @param boundary - Resolved site clipping boundary.
 * @param clipMode - Exact (centroid inside) or intersecting (any corner inside).
 * @param layerName - Target DXF layer name.
 * @param color - Optional layer colour override.
 * @returns Emitted `mesh` entities and any tiling warnings.
 */
export function buildTerrainMeshes(
  mesh: TerrainMeshData,
  frame: LocalFrame,
  boundary: SiteBoundary,
  clipMode: ClipMode,
  layerName: string,
  color?: CadColor,
): { meshes: CadEntity[]; warnings: string[] } {
  const xyLocal = projectGridXY(mesh, frame);
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < mesh.heights.length; i++) {
    const z = mesh.heights[i] ?? Number.NaN;
    if (!xyLocal[i] || !Number.isFinite(z)) continue;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    return {
      meshes: [],
      warnings: [`${layerName}: no valid terrain cells inside the export CRS.`],
    };
  }

  const baseZM =
    mesh.mode === "plinth"
      ? mesh.plinthBaseM !== null
        ? Math.min(mesh.plinthBaseM, minZ - 0.5)
        : minZ - Math.max(5, (maxZ - minZ) * 0.15)
      : null;

  const toEntity = (tile: RawTileMesh): CadEntity => ({
    kind: "mesh",
    layer: layerName,
    vertices: tile.vertices,
    faces: tile.faces,
    ...(color ? { color } : {}),
  });

  const full = buildTileMesh(
    mesh,
    frame,
    xyLocal,
    0,
    mesh.cols - 1,
    0,
    mesh.rows - 1,
    boundary.area,
    clipMode,
    baseZM,
  );
  if (!full) {
    return { meshes: [], warnings: [`${layerName}: no terrain cells inside the boundary`] };
  }
  if (full.vertices.length <= MAX_MESH_RECORDS && full.faces.length <= MAX_MESH_RECORDS) {
    return { meshes: [toEntity(full)], warnings: [] };
  }

  const meshes: CadEntity[] = [];
  const emitTile = (c0: number, c1: number, r0: number, r1: number): void => {
    const built = buildTileMesh(
      mesh,
      frame,
      xyLocal,
      c0,
      c1,
      r0,
      r1,
      boundary.area,
      clipMode,
      baseZM,
    );
    if (!built) return;
    if (built.vertices.length <= MAX_MESH_RECORDS && built.faces.length <= MAX_MESH_RECORDS) {
      meshes.push(toEntity(built));
      return;
    }
    const dc = c1 - c0;
    const dr = r1 - r0;
    if (dc <= 1 && dr <= 1) return;
    if (dc >= dr) {
      const mid = c0 + Math.floor(dc / 2);
      emitTile(c0, mid, r0, r1);
      emitTile(mid, c1, r0, r1);
    } else {
      const mid = r0 + Math.floor(dr / 2);
      emitTile(c0, c1, r0, mid);
      emitTile(c0, c1, mid, r1);
    }
  };

  const tileCells = mesh.mode === "plinth" ? PLINTH_TILE_CELLS : SURFACE_TILE_CELLS;
  for (let r0 = 0; r0 < mesh.rows - 1; r0 += tileCells) {
    const r1 = Math.min(mesh.rows - 1, r0 + tileCells);
    for (let c0 = 0; c0 < mesh.cols - 1; c0 += tileCells) {
      const c1 = Math.min(mesh.cols - 1, c0 + tileCells);
      emitTile(c0, c1, r0, r1);
    }
  }

  return {
    meshes,
    warnings: [
      `${layerName} exceeded DXF's 32,767-vertex polyface limit and was exported as ${String(meshes.length)} tiled meshes.`,
    ],
  };
}
