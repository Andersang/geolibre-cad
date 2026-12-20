import type { Feature } from "geojson";
import { describe, expect, it } from "vitest";
import { EPSG_CATALOG } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import { MAX_MESH_RECORDS } from "../../src/core/scene/extrusion";
import { buildTerrainMeshes, decodeTerrainMesh } from "../../src/core/scene/terrain-mesh";
import type { CadEntity, SiteBoundary, TerrainMeshData, Vec3 } from "../../src/core/types";
import { collectLayers } from "../../src/host/collect-layers";
import { makeMockApp } from "../helpers/mock-app";

const SVY21 = EPSG_CATALOG.find((c) => c.code === 3414);
const UTM48N = EPSG_CATALOG.find((c) => c.code === 32648);
if (!SVY21 || !UTM48N) throw new Error("missing EPSG definitions");

const NO_BOUNDARY: SiteBoundary = {
  kind: "none",
  area: null,
  drawingScale: 500,
  frameRotationDeg: null,
};

function encodeFloat32Base64(data: Float32Array): string {
  const bytes = new Uint8Array(data.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < data.length; i++) view.setFloat32(i * 4, data[i] ?? Number.NaN, true);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function makeMeshFeature(mesh: TerrainMeshData): Feature {
  return {
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [103.84, 1.29, 0],
          [103.85, 1.29, 0],
          [103.85, 1.3, 0],
          [103.84, 1.3, 0],
          [103.84, 1.29, 0],
        ],
      ],
    },
    properties: {
      dataset: "COP30",
      smoothed: mesh.smoothed,
      __got_terrain_mesh: 1,
      __got_cols: mesh.cols,
      __got_rows: mesh.rows,
      __got_origin_x: mesh.originX,
      __got_origin_y: mesh.originY,
      __got_spacing_m: mesh.spacingM,
      __got_crs_proj4: mesh.crsProj4,
      __got_crs_code: mesh.crsCode,
      __got_mode: mesh.mode,
      __got_plinth_base_m: mesh.plinthBaseM,
      __got_grid_smooth_m: mesh.gridSmoothM,
      __got_mesh_smooth_passes: mesh.meshSmoothPasses,
      __got_smoothed: mesh.smoothed,
      __got_heights_b64: encodeFloat32Base64(mesh.heights),
    },
  };
}

function checkWatertightAndVolume(mesh: Extract<CadEntity, { kind: "mesh" }>): number {
  const edgeCount = new Map<string, number>();
  const addDir = (a: number, b: number) => {
    const k = `${String(a)}:${String(b)}`;
    edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
  };
  let signedVol = 0;
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  for (const face of mesh.faces) {
    const idx = face.indices;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[i];
      const b = idx[(i + 1) % idx.length];
      if (a !== undefined && b !== undefined) addDir(a, b);
    }
    const v0 = mesh.vertices[idx[0] ?? 0];
    if (!v0) continue;
    for (let t = 1; t + 1 < idx.length; t++) {
      const v1 = mesh.vertices[idx[t] ?? 0];
      const v2 = mesh.vertices[idx[t + 1] ?? 0];
      if (!v1 || !v2) continue;
      const c = cross(v1, v2);
      signedVol += (v0[0] * c[0] + v0[1] * c[1] + v0[2] * c[2]) / 6;
    }
  }
  for (const [k, count] of edgeCount) {
    expect(count, `duplicate directed edge ${k}`).toBe(1);
    const [a, b] = k.split(":");
    expect(edgeCount.get(`${b ?? ""}:${a ?? ""}`), `missing reverse for edge ${k}`).toBe(1);
  }
  return signedVol;
}

describe("terrain mesh decoding and DXF polyface builder", () => {
  it("decodes __got_* heightfields and hides internal keys from collectLayers fields", () => {
    const raw: TerrainMeshData = {
      cols: 3,
      rows: 3,
      originX: 370000,
      originY: 142000,
      spacingM: 10,
      crsProj4: UTM48N.proj4,
      crsCode: 32648,
      heights: new Float32Array([10, 12, 14, 11, Number.NaN, 15, 12, 14, 16]),
      mode: "plinth",
      plinthBaseM: 5,
      smoothed: true,
      gridSmoothM: 0,
      meshSmoothPasses: 2,
    };
    const feature = makeMeshFeature(raw);
    const decoded = decodeTerrainMesh([feature]);
    expect(decoded).toBeDefined();
    expect(decoded?.cols).toBe(3);
    expect(decoded?.mode).toBe("plinth");
    expect(decoded?.plinthBaseM).toBe(5);
    expect(Number.isNaN(decoded?.heights[4] ?? 0)).toBe(true);

    const app = makeMockApp({
      listLayers: () => [
        { id: "m1", name: "Terrain mesh", type: "geojson", visible: true, opacity: 1 },
      ],
      getLayerFeatures: () => [feature],
    });
    const collected = collectLayers(app);
    expect(collected.vectors[0]?.terrainMesh).toBeDefined();
    expect(collected.vectors[0]?.fields).toEqual(["dataset", "smoothed"]);
    expect(collected.vectors[0]?.fields.some((f) => f.startsWith("__got_"))).toBe(false);
  });

  it("builds open surface mesh with shared vertices, partial 3-corner cells, and rotated mm transform", () => {
    const heights = new Float32Array([10, 12, 14, 11, 13, 15, 12, 14, Number.NaN]);
    const data: TerrainMeshData = {
      cols: 3,
      rows: 3,
      originX: 370000,
      originY: 142000,
      spacingM: 10,
      crsProj4: UTM48N.proj4,
      crsCode: 32648,
      heights,
      mode: "surface",
      plinthBaseM: null,
      smoothed: false,
      gridSmoothM: 0,
      meshSmoothPasses: 0,
    };
    const frame = createLocalFrame(UTM48N, "mm", {
      kind: "point",
      easting: 370000,
      northing: 142000,
      rotationDeg: 90,
      crsKey: "EPSG:32648",
    });
    const built = buildTerrainMeshes(data, frame, NO_BOUNDARY, "exact", "TERRAIN");
    expect(built.warnings).toEqual([]);
    expect(built.meshes).toHaveLength(1);
    const mesh = built.meshes[0];
    if (mesh?.kind !== "mesh") throw new Error("expected mesh entity");
    // 3 full quads (6 tris) + 1 partial 3-corner cell (1 tri) = 7 faces; 8 valid vertices shared.
    expect(mesh.vertices).toHaveLength(8);
    expect(mesh.faces).toHaveLength(7);
    const maxZ = Math.max(...mesh.vertices.map((v) => v[2]));
    const minZ = Math.min(...mesh.vertices.map((v) => v[2]));
    expect(minZ).toBe(10000);
    expect(maxZ).toBe(15000);
  });

  it("builds watertight solid plinths with positive outward volume including interior nodata holes", () => {
    const cols = 5;
    const rows = 5;
    const heights = new Float32Array(cols * rows).fill(20);
    // Punch an interior nodata hole (center vertex missing removes 4 surrounding cells -> interior loop).
    heights[2 * cols + 2] = Number.NaN;
    const data: TerrainMeshData = {
      cols,
      rows,
      originX: 370000,
      originY: 142000,
      spacingM: 10,
      crsProj4: UTM48N.proj4,
      crsCode: 32648,
      heights,
      mode: "plinth",
      plinthBaseM: 0,
      smoothed: false,
      gridSmoothM: 0,
      meshSmoothPasses: 0,
    };
    const frame = createLocalFrame(UTM48N, "m", {
      kind: "point",
      easting: 370000,
      northing: 142000,
      rotationDeg: 0,
      crsKey: "EPSG:32648",
    });
    const built = buildTerrainMeshes(data, frame, NO_BOUNDARY, "exact", "TERRAIN");
    expect(built.warnings).toEqual([]);
    expect(built.meshes).toHaveLength(1);
    const mesh = built.meshes[0];
    if (mesh?.kind !== "mesh") throw new Error("expected mesh entity");
    const volume = checkWatertightAndVolume(mesh);
    // 16 outer cells - 4 hole cells + 4 partial corner triangles = 1400 m² area * 20 m height = 28000 m³.
    expect(volume).toBeCloseTo(28000, 1);
  });

  it("clips cells cleanly in exact and intersecting modes and cross-projects CRS", () => {
    const data: TerrainMeshData = {
      cols: 4,
      rows: 4,
      originX: 370000,
      originY: 142000,
      spacingM: 10,
      crsProj4: UTM48N.proj4,
      crsCode: 32648,
      heights: new Float32Array(16).fill(15),
      mode: "surface",
      plinthBaseM: null,
      smoothed: false,
      gridSmoothM: 0,
      meshSmoothPasses: 0,
    };
    const utmFrame = createLocalFrame(UTM48N, "m", {
      kind: "point",
      easting: 370000,
      northing: 142000,
      rotationDeg: 0,
      crsKey: "EPSG:32648",
    });
    const clipBoundary: SiteBoundary = {
      kind: "shape",
      area: [
        [
          [
            [0, 0],
            [13, 0],
            [13, 13],
            [0, 13],
            [0, 0],
          ],
        ],
      ],
      drawingScale: 500,
      frameRotationDeg: null,
    };
    const exact = buildTerrainMeshes(data, utmFrame, clipBoundary, "exact", "T");
    const inter = buildTerrainMeshes(data, utmFrame, clipBoundary, "intersecting", "T");
    const exactMesh = exact.meshes[0];
    const interMesh = inter.meshes[0];
    if (exactMesh?.kind !== "mesh" || interMesh?.kind !== "mesh") throw new Error("missing meshes");
    expect(exactMesh.faces.length).toBeLessThan(interMesh.faces.length);

    // Cross-CRS projection into SVY21 succeeds cleanly.
    const svyFrame = createLocalFrame(SVY21, "m", { kind: "none" });
    const cross = buildTerrainMeshes(data, svyFrame, NO_BOUNDARY, "exact", "T");
    expect(cross.meshes).toHaveLength(1);
  });

  it("auto-tiles grids exceeding DXF's 32,767-record polyface limit", () => {
    const cols = 130;
    const rows = 130;
    const data: TerrainMeshData = {
      cols,
      rows,
      originX: 370000,
      originY: 142000,
      spacingM: 10,
      crsProj4: UTM48N.proj4,
      crsCode: 32648,
      heights: new Float32Array(cols * rows).fill(12),
      mode: "surface",
      plinthBaseM: null,
      smoothed: false,
      gridSmoothM: 0,
      meshSmoothPasses: 0,
    };
    const frame = createLocalFrame(UTM48N, "m", {
      kind: "point",
      easting: 370000,
      northing: 142000,
      rotationDeg: 0,
      crsKey: "EPSG:32648",
    });
    const built = buildTerrainMeshes(data, frame, NO_BOUNDARY, "exact", "BIG_TERRAIN");
    expect(built.meshes.length).toBeGreaterThan(1);
    expect(built.warnings[0]).toMatch(/tiled meshes/i);
    for (const entity of built.meshes) {
      if (entity.kind !== "mesh") throw new Error("expected mesh");
      expect(entity.vertices.length).toBeLessThanOrEqual(MAX_MESH_RECORDS);
      expect(entity.faces.length).toBeLessThanOrEqual(MAX_MESH_RECORDS);
    }
  });
});
