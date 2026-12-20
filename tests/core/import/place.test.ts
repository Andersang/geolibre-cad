import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EPSG_CATALOG, type CrsDef } from "../../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../../src/core/crs/local-frame";
import type { DrawEntity } from "../../../src/core/draw/types";
import { placeReference, type PlaceOptions } from "../../../src/core/import/place";
import { readDxf } from "../../../src/core/import/read-dxf";
import type { Vec2 } from "../../../src/core/types";
import { at } from "../../helpers/at";
import { lineGroups, minimalDxf, type Group } from "../../helpers/dxf-text";

const FIXTURES = resolve(__dirname, "../../fixtures/import");

function fixture(name: string): string {
  return readFileSync(resolve(FIXTURES, name), "utf8");
}

interface Reprojected {
  points: Vec2[];
  dense: Vec2[][];
  text: Vec2[];
  roadRotation: number;
}

const REPROJECTED = (JSON.parse(fixture("expected.json")) as { reprojected: Reprojected })
  .reprojected;

/** Singapore, inside both EPSG:3414 and UTM zone 48N. */
const SITE: Vec2 = [103.85, 1.3];

function svy21(): CrsDef {
  const def = EPSG_CATALOG.find((d) => d.code === 3414);
  if (!def) throw new Error("missing 3414");
  return def;
}

function options(overrides: Partial<PlaceOptions> = {}): PlaceOptions {
  return {
    units: "m",
    placement: { kind: "as-is" },
    fileCrs: { kind: "epsg", code: 3414 },
    drawingCrs: null,
    siteLngLat: SITE,
    ...overrides,
  };
}

function expectPoint(actual: Vec2, expected: Vec2, tol: number): void {
  expect(Math.abs(actual[0] - expected[0])).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual[1] - expected[1])).toBeLessThanOrEqual(tol);
}

/** Every vertex of an entity (text gives its insertion point). */
function vertices(e: DrawEntity): Vec2[] {
  switch (e.type) {
    case "line":
      return [e.a, e.b];
    case "polyline":
      return e.vertices.map((v) => v.p);
    case "text":
      return [e.at];
    default:
      throw new Error(`unexpected ${e.type}`);
  }
}

/** Distance from a point to the nearest of a set of points. */
function nearestDistance(p: Vec2, points: readonly Vec2[]): number {
  let best = Infinity;
  for (const q of points) best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1]));
  return best;
}

/** Distance from a point to the nearest segment of a path. */
function distanceToPath(p: Vec2, path: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = at(path, i);
    const b = at(path, i + 1);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t =
      len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  }
  return best;
}

describe("placeReference", () => {
  const survey = readDxf(fixture("survey-r2018.dxf"));

  it("keeps a metre file placed as-is unchanged", () => {
    const ref = placeReference(survey, "survey.dxf", options());
    expect(ref.fileName).toBe("survey.dxf");
    expect(ref.crs).toEqual({ kind: "epsg", code: 3414 });
    expect(ref.units).toBe("m");
    expect(ref.placement).toEqual({ kind: "as-is" });
    expect(ref.entities).toEqual(survey.entities);
    expect(ref.approximate).toBe(false);
    expect(ref.skipped).toEqual({});
    expect(ref.layers).toContainEqual({
      name: "SURVEY",
      color: { trueColor: null, aci: 1 },
      on: true,
    });
  });

  it("scales a millimetre file by 0.001", () => {
    const ref = placeReference(survey, "survey.dxf", options({ units: "mm" }));
    expect(ref.units).toBe("mm");
    expect(ref.entities.map((e) => e.type)).toEqual([
      "line",
      "line",
      "line",
      "arc",
      "polyline",
      "text",
      "text",
    ]);
    const lines = ref.entities.slice(0, 3) as Extract<DrawEntity, { type: "line" }>[];
    const srcLines = survey.entities.slice(0, 3) as Extract<DrawEntity, { type: "line" }>[];
    lines.forEach((e, i) => {
      const src = at(srcLines, i);
      expectPoint(e.a, [src.a[0] * 0.001, src.a[1] * 0.001], 1e-12);
      expectPoint(e.b, [src.b[0] * 0.001, src.b[1] * 0.001], 1e-12);
    });
    const arc = at(ref.entities, 3) as Extract<DrawEntity, { type: "arc" }>;
    expectPoint(arc.c, [30.02, 30.015], 1e-12);
    expect(arc.r).toBeCloseTo(0.0075, 15);
    expect(arc.start).toBeCloseTo(Math.PI / 6, 12);
    const poly = at(ref.entities, 4) as Extract<DrawEntity, { type: "polyline" }>;
    expectPoint(at(poly.vertices, 0).p, [30, 29.99], 1e-12);
    expect(at(poly.vertices, 0).bulge).toBe(0.5);
    const road = at(ref.entities, 5) as Extract<DrawEntity, { type: "text" }>;
    expectPoint(road.at, [30.005, 30.005], 1e-12);
    expect(road.height).toBeCloseTo(0.0025, 15);
  });

  it("resolves an automatic UTM file CRS", () => {
    const ref = placeReference(survey, "s.dxf", options({ fileCrs: { kind: "auto-utm" } }));
    expect(ref.crs).toEqual({ kind: "epsg", code: 32648 });
  });

  it("inverts createLocalFrame for a local placement", () => {
    const base = { easting: 30000, northing: 30000, rotationDeg: 15 };
    const frame = createLocalFrame(svy21(), "m", { kind: "point", ...base, crsKey: "EPSG:3414" });
    const projected: Vec2[] = [
      [30012.345678, 29987.654321],
      [30111.5, 30222.25],
      [29950.125, 30001.875],
      [30000, 30000],
    ];
    const local = projected.map((p) => frame.projectedToLocal(p));
    const groups: Group[] = [];
    for (let i = 0; i + 1 < local.length; i++)
      groups.push(...lineGroups(at(local, i), at(local, i + 1)));
    groups.push([0, "ARC"], [8, "0"], [10, 0], [20, 0], [40, 2], [50, 0], [51, 90]);
    const read = readDxf(minimalDxf(groups, 6));
    const ref = placeReference(
      read,
      "local.dxf",
      options({ placement: { kind: "local", ...base } }),
    );
    expect(ref.placement).toEqual({ kind: "local", ...base });
    for (let i = 0; i + 1 < projected.length; i++) {
      const e = at(ref.entities, i);
      if (e.type !== "line") throw new Error("line");
      expectPoint(e.a, at(projected, i), 1e-9);
      expectPoint(e.b, at(projected, i + 1), 1e-9);
    }
    const arc = at(ref.entities, 3);
    if (arc.type !== "arc") throw new Error("arc");
    expectPoint(arc.c, [30000, 30000], 1e-9);
    expect(arc.start).toBeCloseTo(2 * Math.PI - (15 * Math.PI) / 180, 12);
    expect(arc.end).toBeCloseTo((75 * Math.PI) / 180, 12);
  });

  it("reprojects to a different drawing CRS within 1 cm of PROJ", () => {
    const ref = placeReference(
      survey,
      "survey.dxf",
      options({ drawingCrs: { kind: "epsg", code: 32648 } }),
    );
    expect(ref.crs).toEqual({ kind: "epsg", code: 32648 });
    expect(ref.approximate).toBe(true);
    expect(ref.entities.some((e) => e.type === "arc" || e.type === "circle")).toBe(false);
    expect(ref.entities.map((e) => e.id)).toEqual(survey.entities.map((e) => e.id));

    const all = ref.entities.flatMap(vertices);
    const named = [...REPROJECTED.points, ...REPROJECTED.text];
    for (const want of named) expect(nearestDistance(want, all)).toBeLessThan(0.01);
    for (const p of all) {
      let near = nearestDistance(p, named);
      for (const path of REPROJECTED.dense) near = Math.min(near, distanceToPath(p, path));
      expect(near).toBeLessThan(0.01);
    }
    const road = ref.entities.find((e) => e.type === "text");
    if (road?.type !== "text") throw new Error("text");
    expect(road.rotation).toBeCloseTo(REPROJECTED.roadRotation, 5);
    const poly = ref.entities.find((e) => e.type === "polyline");
    if (poly?.type !== "polyline") throw new Error("polyline");
    expect(poly.vertices.every((v) => v.bulge === 0)).toBe(true);
  });

  it("does not reproject when the drawing CRS equals the file CRS", () => {
    const ref = placeReference(
      survey,
      "survey.dxf",
      options({ drawingCrs: { kind: "epsg", code: 3414 } }),
    );
    expect(ref.approximate).toBe(false);
    expect(ref.entities).toEqual(survey.entities);
  });

  it("reads and places 100 000 lines in under 5 s", () => {
    const parts: string[] = ["0\nSECTION\n2\nENTITIES\n"];
    for (let i = 0; i < 100_000; i++) {
      parts.push(
        `0\nLINE\n8\nL${String(i % 7)}\n10\n${String(i)}\n20\n0\n11\n${String(i)}\n21\n1\n`,
      );
    }
    parts.push("0\nENDSEC\n0\nEOF\n");
    const text = parts.join("");
    const t0 = performance.now();
    const read = readDxf(text);
    const ref = placeReference(
      read,
      "big.dxf",
      options({ placement: { kind: "local", easting: 1, northing: 2, rotationDeg: 3 } }),
    );
    const elapsed = performance.now() - t0;
    expect(ref.entities).toHaveLength(100_000);
    expect(elapsed).toBeLessThan(5000);
  });
});
