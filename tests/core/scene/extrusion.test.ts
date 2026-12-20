import { describe, expect, it } from "vitest";
import { cadColor } from "../../../src/core/cad/color";
import { EPSG_CATALOG, type CrsDef } from "../../../src/core/crs/epsg-catalog";
import { createLocalFrame, localHeight, type LocalFrame } from "../../../src/core/crs/local-frame";
import { buildScene } from "../../../src/core/scene/build-scene";
import { extrudePolygon } from "../../../src/core/scene/extrusion";
import { defaultSettings } from "../../../src/core/settings";
import type {
  CadEntity,
  CadMeshFace,
  CadScene,
  Extrusion,
  LayerExportOptions,
  SiteBoundary,
  SourceLayer,
  Vec2,
  Vec3,
} from "../../../src/core/types";

function crs(code: number): CrsDef {
  const def = EPSG_CATALOG.find((d) => d.code === code);
  if (!def) throw new Error(`missing EPSG:${String(code)}`);
  return def;
}

const SVY21 = crs(3414);
const M_FRAME = createLocalFrame(SVY21, "m", { kind: "none" });
const MM_FRAME = createLocalFrame(SVY21, "mm", { kind: "none" });
/** A rotated, shifted millimetre frame: heights must not see the horizontal transform. */
const ROTATED_MM_FRAME = createLocalFrame(SVY21, "mm", {
  kind: "point",
  easting: 29990,
  northing: 29990,
  rotationDeg: 30,
  crsKey: "EPSG:3414",
});

const NO_BOUNDARY: SiteBoundary = {
  kind: "none",
  area: null,
  drawingScale: 500,
  frameRotationDeg: null,
};

const OPTIONS: LayerExportOptions = {
  include: true,
  labelField: null,
  heightField: null,
  metadata: false,
  metadataFields: "all",
  pointMode: "block",
  keepMapColours: true,
  export3d: true,
};

/** The vertices and faces of a mesh, from `extrudePolygon` or a scene entity. */
interface MeshLike {
  vertices: readonly Vec3[];
  faces: readonly CadMeshFace[];
}

/** The vertex at an index of a mesh; throws when there is none. */
function vertexAt(mesh: MeshLike, index: number): Vec3 {
  const v = mesh.vertices[index];
  if (!v) throw new Error(`no vertex ${String(index)}`);
  return v;
}

/** Signed volume of a mesh (divergence theorem); positive when every face points outward. */
function volume(mesh: MeshLike): number {
  let sum = 0;
  for (const face of mesh.faces) {
    const [a, ...rest] = face.indices.map((i) => vertexAt(mesh, i));
    if (!a) continue;
    for (let k = 0; k + 1 < rest.length; k++) {
      const b = rest[k];
      const c = rest[k + 1];
      if (!b || !c) continue;
      sum +=
        (a[0] * (b[1] * c[2] - b[2] * c[1]) -
          a[1] * (b[0] * c[2] - b[2] * c[0]) +
          a[2] * (b[0] * c[1] - b[1] * c[0])) /
        6;
    }
  }
  return sum;
}

/** Every undirected edge of the mesh, counted per direction: a closed mesh pairs each one. */
function unpairedEdges(mesh: Pick<MeshLike, "faces">): number {
  const directed = new Map<string, number>();
  for (const face of mesh.faces) {
    const n = face.indices.length;
    face.indices.forEach((a, k) => {
      const b = face.indices[(k + 1) % n] ?? -1;
      const key = `${String(a)}>${String(b)}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    });
  }
  let unpaired = 0;
  for (const [key, count] of directed) {
    const [a, b] = key.split(">");
    if ((directed.get(`${String(b)}>${String(a)}`) ?? 0) !== count) unpaired++;
  }
  return unpaired;
}

/** The ring of an axis-aligned rectangle, counter-clockwise and closed. */
function rect(x: number, y: number, w: number, h: number): Vec2[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
    [x, y],
  ];
}

describe("extrudePolygon", () => {
  it("builds a closed box from a 10 x 6 m footprint: 8 vertices, 4 walls, roof and floor", () => {
    const mesh = extrudePolygon([rect(0, 0, 10, 6)], 0, 12);
    expect(mesh.vertices).toHaveLength(8);
    const quads = mesh.faces.filter((f) => f.indices.length === 4);
    const triangles = mesh.faces.filter((f) => f.indices.length === 3);
    expect(quads).toHaveLength(4);
    expect(triangles).toHaveLength(4);
    expect(new Set(mesh.vertices.map((v) => v[2]))).toEqual(new Set([0, 12]));
    expect(volume(mesh)).toBeCloseTo(720, 9);
    expect(unpairedEdges(mesh)).toBe(0);
  });

  it("orients every face outward whatever the ring direction", () => {
    const clockwise = [...rect(0, 0, 10, 6)].reverse();
    expect(volume(extrudePolygon([clockwise], 0, 12))).toBeCloseTo(720, 9);
  });

  it("hides the triangulation diagonals of roof and floor and shows every outline edge", () => {
    const mesh = extrudePolygon([rect(0, 0, 10, 6)], 0, 12);
    const visible = new Set<string>();
    const hidden = new Set<string>();
    for (const face of mesh.faces) {
      const n = face.indices.length;
      face.indices.forEach((a, k) => {
        const b = face.indices[(k + 1) % n] ?? -1;
        const key = [a, b].sort((p, q) => p - q).join("-");
        (face.hiddenEdges[k] ? hidden : visible).add(key);
      });
    }
    // Two diagonals, one on the floor and one on the roof; nothing else hidden.
    expect(hidden.size).toBe(2);
    for (const key of hidden) expect(visible.has(key)).toBe(false);
    // Walls keep all four edges.
    for (const face of mesh.faces.filter((f) => f.indices.length === 4)) {
      expect(face.hiddenEdges).toEqual([false, false, false, false]);
    }
  });

  it("puts walls on a hole and leaves the hole open in roof and floor", () => {
    const hole = [...rect(4, 2, 2, 2)].reverse();
    const mesh = extrudePolygon([rect(0, 0, 10, 6), hole], 3, 9);
    expect(mesh.vertices).toHaveLength(16);
    expect(mesh.faces.filter((f) => f.indices.length === 4)).toHaveLength(8);
    expect(volume(mesh)).toBeCloseTo((60 - 4) * 6, 9);
    expect(unpairedEdges(mesh)).toBe(0);
    expect(new Set(mesh.vertices.map((v) => v[2]))).toEqual(new Set([3, 9]));
  });

  it("accepts a hole given counter-clockwise and open rings", () => {
    const outer = rect(0, 0, 10, 6).slice(0, -1);
    const hole = rect(4, 2, 2, 2).slice(0, -1);
    expect(volume(extrudePolygon([outer, hole], 0, 1))).toBeCloseTo(56, 9);
  });

  it("drops repeated vertices and keeps projected coordinates exact", () => {
    const x0 = 371234.5;
    const y0 = 142987.25;
    const ring: Vec2[] = [
      [x0, y0],
      [x0 + 10, y0],
      [x0 + 10, y0],
      [x0 + 10, y0 + 6],
      [x0, y0 + 6],
      [x0, y0],
    ];
    const mesh = extrudePolygon([ring], 0, 12);
    expect(mesh.vertices).toHaveLength(8);
    expect(mesh.vertices.filter((v) => v[2] === 0).map((v) => [v[0], v[1]])).toEqual([
      [x0, y0],
      [x0 + 10, y0],
      [x0 + 10, y0 + 6],
      [x0, y0 + 6],
    ]);
    expect(volume(mesh)).toBeCloseTo(720, 3);
  });

  it("returns an empty mesh for a footprint without area", () => {
    const flat: Vec2[] = [
      [0, 0],
      [1, 1],
      [2, 2],
      [0, 0],
    ];
    expect(extrudePolygon([flat], 0, 5).faces).toEqual([]);
  });
});

describe("localHeight", () => {
  it("scales metres by the unit factor only", () => {
    expect(localHeight(M_FRAME, 12)).toBe(12);
    expect(localHeight(MM_FRAME, 12)).toBe(12000);
    expect(localHeight(ROTATED_MM_FRAME, 12)).toBe(12000);
  });
});

describe("buildScene: 3D buildings", () => {
  /** A feature whose footprint is the local-metre rectangle at (x, y), given in WGS84. */
  const building = (
    x: number,
    y: number,
    w: number,
    h: number,
    properties: Record<string, unknown>,
    holes: Vec2[][] = [],
  ): GeoJSON.Feature => ({
    type: "Feature",
    properties,
    geometry: {
      type: "Polygon",
      coordinates: [rect(x, y, w, h), ...holes].map((ring) =>
        ring.map((p) => [...M_FRAME.toLngLat(p)]),
      ),
    },
  });
  const height: Extrusion["height"] = (f) => {
    const value: unknown = f.properties?.height;
    return typeof value === "number" ? value : null;
  };
  const base: Extrusion["base"] = (f) => {
    const value: unknown = f.properties?.base;
    return typeof value === "number" ? value : 0;
  };
  const source = (features: GeoJSON.Feature[], extra: Partial<SourceLayer> = {}): SourceLayer => ({
    id: "buildings",
    name: "Buildings",
    features,
    style: {
      strokeColor: "#333333",
      fillColor: null,
      strokeWidthPx: 1,
      markerShape: "circle",
      iconName: null,
      markerSizePx: 8,
    },
    hostLabelField: null,
    fields: [],
    extrusion: { height, base, color: "#aabbcc" },
    ...extra,
  });
  const build = (
    layer: SourceLayer,
    options: Partial<LayerExportOptions> = {},
    frame: LocalFrame = M_FRAME,
    boundary: SiteBoundary = NO_BOUNDARY,
  ): CadScene =>
    buildScene({
      layers: [layer],
      settings: { ...defaultSettings(), layers: { [layer.id]: { ...OPTIONS, ...options } } },
      frame,
      boundary,
      images: [],
    });
  const meshes = (scene: CadScene): Extract<CadEntity, { kind: "mesh" }>[] =>
    scene.entities.filter((e): e is Extract<CadEntity, { kind: "mesh" }> => e.kind === "mesh");
  const box = (m: Extract<CadEntity, { kind: "mesh" }>) => {
    const axis = (i: 0 | 1 | 2) => m.vertices.map((v) => v[i]);
    return {
      min: [Math.min(...axis(0)), Math.min(...axis(1)), Math.min(...axis(2))],
      max: [Math.max(...axis(0)), Math.max(...axis(1)), Math.max(...axis(2))],
    };
  };

  it("adds a closed mesh on <layer>-3D and keeps the 2D footprint", () => {
    const scene = build(source([building(30000, 30000, 10, 6, { height: 12 })]));
    expect(scene.layers.map((l) => l.name)).toEqual(["Buildings", "Buildings-3D"]);
    expect(scene.layers[1]?.color).toEqual(cadColor("#aabbcc", 0, false));
    const [mesh] = meshes(scene);
    expect(mesh?.layer).toBe("Buildings-3D");
    expect(mesh?.vertices).toHaveLength(8);
    expect(mesh?.faces.filter((f) => f.indices.length === 4)).toHaveLength(4);
    expect(new Set(mesh?.vertices.map((v) => v[2]))).toEqual(new Set([0, 12]));
    if (!mesh) throw new Error("no mesh");
    expect(volume(mesh)).toBeCloseTo(720, 4);
    expect(unpairedEdges(mesh)).toBe(0);
    const footprint = scene.entities.filter((e) => e.kind === "polyline");
    expect(footprint).toHaveLength(1);
    expect(footprint[0]?.layer).toBe("Buildings");
  });

  it("writes heights in millimetres for mm units, untouched by the base point rotation", () => {
    for (const frame of [MM_FRAME, ROTATED_MM_FRAME]) {
      const scene = build(source([building(30000, 30000, 10, 6, { height: 12 })]), {}, frame);
      const [mesh] = meshes(scene);
      expect(new Set(mesh?.vertices.map((v) => v[2]))).toEqual(new Set([0, 12000]));
      if (!mesh) throw new Error("no mesh");
      expect(volume(mesh) / 1e9).toBeCloseTo(720, 4);
    }
  });

  it("extrudes from the base to the height", () => {
    const scene = build(source([building(30000, 30000, 10, 6, { height: 12, base: 3 })]));
    expect(new Set(meshes(scene)[0]?.vertices.map((v) => v[2]))).toEqual(new Set([3, 12]));
  });

  it("walls the hole of a footprint and leaves it open in the roof", () => {
    const hole = [...rect(30004, 30002, 2, 2)].reverse();
    const scene = build(source([building(30000, 30000, 10, 6, { height: 10 }, [hole])]));
    const [mesh] = meshes(scene);
    if (!mesh) throw new Error("no mesh");
    expect(mesh.vertices).toHaveLength(16);
    expect(mesh.faces.filter((f) => f.indices.length === 4)).toHaveLength(8);
    expect(volume(mesh)).toBeCloseTo(560, 4);
    expect(unpairedEdges(mesh)).toBe(0);
  });

  it("writes one mesh per polygon of a MultiPolygon", () => {
    const a = building(30000, 30000, 10, 6, {});
    const b = building(30020, 30000, 5, 5, {});
    const multi: GeoJSON.Feature = {
      type: "Feature",
      properties: { height: 8 },
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          (a.geometry as GeoJSON.Polygon).coordinates,
          (b.geometry as GeoJSON.Polygon).coordinates,
        ],
      },
    };
    const found = meshes(build(source([multi])));
    expect(found).toHaveLength(2);
    expect(found.map((m) => Math.round(volume(m)))).toEqual([480, 200]);
  });

  it("skips and counts buildings whose height is not above their base", () => {
    const scene = build(
      source([
        building(30000, 30000, 10, 6, { height: 12 }),
        building(30020, 30000, 10, 6, { height: 0 }),
        building(30040, 30000, 10, 6, { height: 5, base: 5 }),
        building(30060, 30000, 10, 6, { height: 4, base: 6 }),
        building(30080, 30000, 10, 6, { height: -3 }),
        building(30100, 30000, 10, 6, {}),
      ]),
    );
    expect(meshes(scene)).toHaveLength(1);
    expect(scene.skipped).toContain(
      "Skipped 5 features in Buildings-3D: height not above the base",
    );
    // Every footprint stays in 2D.
    expect(scene.entities.filter((e) => e.kind === "polyline")).toHaveLength(6);
  });

  it("clamps a negative base to the ground, as the map does", () => {
    const scene = build(source([building(30000, 30000, 10, 6, { height: 6, base: -2 })]));
    expect(new Set(meshes(scene)[0]?.vertices.map((v) => v[2]))).toEqual(new Set([0, 6]));
  });

  it("cuts the footprint to the site before extruding", () => {
    const site: SiteBoundary = {
      kind: "shape",
      area: [[rect(29990, 29990, 15, 20)]],
      drawingScale: 500,
      frameRotationDeg: null,
    };
    const scene = build(source([building(30000, 30000, 10, 6, { height: 12 })]), {}, M_FRAME, site);
    const [mesh] = meshes(scene);
    if (!mesh) throw new Error("no mesh");
    const b = box(mesh);
    expect(b.min[0]).toBeCloseTo(30000, 6);
    expect(b.max[0]).toBeCloseTo(30005, 6);
    expect(b.max[2]).toBe(12);
    expect(volume(mesh)).toBeCloseTo(5 * 6 * 12, 4);
    expect(unpairedEdges(mesh)).toBe(0);
  });

  it("writes no -3D layer with export3d off, or without extrusion, or without polygons", () => {
    const feature = building(30000, 30000, 10, 6, { height: 12 });
    const off = build(source([feature]), { export3d: false });
    expect(off.layers.map((l) => l.name)).toEqual(["Buildings"]);
    expect(meshes(off)).toEqual([]);
    const withoutExtrusion = source([feature]);
    delete withoutExtrusion.extrusion;
    const flat = build(withoutExtrusion);
    expect(flat.layers.map((l) => l.name)).toEqual(["Buildings"]);
    const point: GeoJSON.Feature = {
      type: "Feature",
      properties: { height: 3 },
      geometry: { type: "Point", coordinates: [...M_FRAME.toLngLat([30000, 30000])] },
    };
    expect(build(source([point])).layers.map((l) => l.name)).not.toContain("Buildings-3D");
  });

  it("gives each mesh its feature's fill-extrusion-color with Map colours on", () => {
    const red = building(30000, 30000, 10, 6, { height: 12, colour: "#ff0000" });
    const same = building(30020, 30000, 10, 6, { height: 12, colour: "#aabbcc" });
    const layer = source([red, same], {
      mapColors: { extrusion: (f) => String(f.properties?.colour) },
    });
    const [first, second] = meshes(build(layer));
    expect(first?.color).toEqual(cadColor("#ff0000", 0, false));
    expect(second?.color).toBeUndefined();
    const off = meshes(build(layer, { keepMapColours: false }));
    expect(off.every((m) => m.color === undefined)).toBe(true);
  });

  it("gives footprints and meshes the building colour from the map", () => {
    const red = building(30000, 30000, 10, 6, { height: 12, colour: "#ff0000" });
    const colour = (f: GeoJSON.Feature): string => String(f.properties?.colour);
    const layer = source([red], { mapColors: { line: colour, extrusion: colour } });
    const scene = build({ ...layer, style: { ...layer.style, strokeColor: "" } });
    const footprint = scene.entities.find((e) => e.kind === "polyline");
    expect(footprint && "color" in footprint ? footprint.color : null).toEqual(
      cadColor("#ff0000", 0),
    );
    expect(meshes(scene)[0]?.color).toEqual(cadColor("#ff0000", 0, false));
  });

  /** A feature whose footprint is a closed ring of n vertices on a 50 m circle, in WGS84. */
  const circle = (n: number, cx: number): GeoJSON.Feature => {
    const ring = Array.from({ length: n + 1 }, (_, i) => {
      const a = (2 * Math.PI * (i % n)) / n;
      return [...M_FRAME.toLngLat([cx + 50 * Math.cos(a), 30000 + 50 * Math.sin(a)])];
    });
    return {
      type: "Feature",
      properties: { height: 10 },
      geometry: { type: "Polygon", coordinates: [ring] },
    };
  };

  it("keeps a mesh of exactly 32765 faces and leaves flat one of 32768 (faces = 3n - 4)", () => {
    const scene = build(source([circle(10923, 30000), circle(10924, 30200)]));
    const found = meshes(scene);
    expect(found).toHaveLength(1);
    expect(found[0]?.faces).toHaveLength(32765);
    expect(found[0]?.vertices).toHaveLength(21846);
    expect(scene.skipped).toContain(
      "1 building in Buildings-3D was too detailed for a 3D mesh and was left flat.",
    );
    expect(scene.entities.filter((e) => e.kind === "polyline")).toHaveLength(2);
  });

  it("leaves flat, and counts, meshes over 32767 vertices", () => {
    const scene = build(source([circle(16384, 30000), circle(10924, 30200)]));
    expect(meshes(scene)).toEqual([]);
    expect(scene.skipped).toContain(
      "2 buildings in Buildings-3D were too detailed for a 3D mesh and were left flat.",
    );
  });
});
