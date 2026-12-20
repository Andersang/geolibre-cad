import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { DrawEntity } from "../../../src/core/draw/types";
import {
  ImportError,
  readDxf,
  readDxfWithLimit,
  type ReadDxfResult,
} from "../../../src/core/import/read-dxf";
import type { Vec2 } from "../../../src/core/types";
import { at } from "../../helpers/at";
import { groupsToText, lineGroups, minimalDxf, type Group } from "../../helpers/dxf-text";
import { distanceToPaths, sampleEntity } from "../../helpers/sample-entity";

const FIXTURES = resolve(__dirname, "../../fixtures/import");

/** Reads a fixture as text. */
function fixture(name: string, encoding: BufferEncoding = "utf8"): string {
  return readFileSync(resolve(FIXTURES, name), encoding);
}

interface Described {
  type: string;
  a?: Vec2;
  b?: Vec2;
  c?: Vec2;
  r?: number;
  startPoint?: Vec2;
  endPoint?: Vec2;
}

interface Expected {
  blocks: {
    nest: Described[];
    nonUniform: Described[];
    mirror: Described[];
    mirrorPolyline: { points: Vec2[]; bulges: number[] };
    array: Described[];
    spline: { startPoint: Vec2; endPoint: Vec2; dense: Vec2[] };
    paths: Record<
      string,
      { paths: Vec2[][]; texts: { text: string; at: Vec2; rotation?: number }[] }
    >;
    ellipse: { startPoint: Vec2; endPoint: Vec2; dense: Vec2[] };
  };
}

const EXPECTED = JSON.parse(fixture("expected.json")) as Expected;

function expectPoint(actual: Vec2, expected: Vec2, tol: number): void {
  expect(Math.abs(actual[0] - expected[0])).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual[1] - expected[1])).toBeLessThanOrEqual(tol);
}

function onLayer(read: ReadDxfResult, layer: string): DrawEntity[] {
  return read.entities.filter((e) => e.layer === layer);
}

function arcPoint(e: DrawEntity, which: "start" | "end"): Vec2 {
  if (e.type !== "arc") throw new Error(`not an arc: ${e.type}`);
  const angle = which === "start" ? e.start : e.end;
  return [e.c[0] + e.r * Math.cos(angle), e.c[1] + e.r * Math.sin(angle)];
}

function polyPoints(e: DrawEntity): Vec2[] {
  if (e.type !== "polyline") throw new Error(`not a polyline: ${e.type}`);
  return e.vertices.map((v) => v.p);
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

describe("readDxf survey fixtures", () => {
  const versions = ["survey-r12.dxf", "survey-r2000.dxf", "survey-r2018.dxf"];

  it.each(versions)("reads the survey entities from %s", (name) => {
    const read = readDxf(fixture(name));
    const lines = read.entities.filter((e) => e.type === "line");
    expect(lines).toHaveLength(3);
    expect(at(lines, 0)).toMatchObject({ a: [30000, 30000], b: [30040, 30000], layer: "SURVEY" });

    const arc = read.entities.find((e) => e.type === "arc");
    if (arc?.type !== "arc") throw new Error("no arc");
    expect(arc.c).toEqual([30020, 30015]);
    expect(arc.r).toBe(7.5);
    expect(arc.start).toBeCloseTo(Math.PI / 6, 12);
    expect(arc.end).toBeCloseTo((2 * Math.PI) / 3, 12);

    const poly = read.entities.find((e) => e.type === "polyline");
    if (poly?.type !== "polyline") throw new Error("no polyline");
    expect(poly.vertices.map((v) => v.bulge)).toEqual([0.5, 0, 0]);
    expect(poly.vertices.map((v) => v.p)).toEqual([
      [30000, 29990],
      [30010, 29990],
      [30020, 29995],
    ]);
    expect(poly.closed).toBe(false);

    const texts = read.entities.filter((e) => e.type === "text");
    expect(texts.map((t) => t.text)).toEqual(["道路", "Lot 12"]);
    const road = at(texts, 0);
    expect(road.at).toEqual([30005, 30005]);
    expect(road.height).toBe(2.5);
    expect(road.rotation).toBeCloseTo((15 * Math.PI) / 180, 12);

    expect(read.entities.map((e) => e.id)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
    expect(read.entities.every((e) => e.style.color === null)).toBe(true);
    expect(read.layers).toContainEqual({ name: "SURVEY", color: { trueColor: null, aci: 1 } });
    expect(read.layers).toContainEqual({ name: "TEXT", color: { trueColor: null, aci: 3 } });
    expect(read.approximate).toBe(false);
    expect(read.skipped).toEqual({});
  });

  it("yields the same entity set from every version", () => {
    const [r12, r2000, r2018] = versions.map((name) => readDxf(fixture(name)).entities);
    expect(r2000).toEqual(r2018);
    expect(r12).toEqual(r2018);
  });

  it("reads the drawing units from $INSUNITS", () => {
    expect(readDxf(fixture("survey-r2000.dxf")).units).toBe("m");
    expect(readDxf(fixture("survey-r2018.dxf")).units).toBe("m");
    expect(readDxf(fixture("no-insunits.dxf")).units).toBeNull();
  });

  it.each([
    [1, "in"],
    [2, "ft"],
    [4, "mm"],
    [5, "cm"],
    [6, "m"],
    [0, null],
    [21, null],
  ] as const)("maps $INSUNITS %i to %s", (code, units) => {
    expect(readDxf(minimalDxf(lineGroups([0, 0], [1, 0]), code)).units).toBe(units);
  });
});

describe("readDxf refusals", () => {
  it("refuses a binary DXF read as latin1 or UTF-8", () => {
    const message = "This is a binary DXF. Save it as ASCII DXF and try again.";
    expect(() => readDxf(fixture("binary.dxf", "latin1"))).toThrow(new ImportError(message));
    expect(() => readDxf(fixture("binary.dxf"))).toThrow(message);
  });

  it("refuses a DWG", () => {
    expect(() => readDxf(fixture("fake.dwg.dxf", "latin1"))).toThrow(
      new ImportError("This is a DWG file, not a DXF. Save it as DXF from your CAD program."),
    );
  });

  it.each([
    ["plain text", "hello\nworld\n"],
    ["an empty file", ""],
    ["a broken DXF", "0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n"],
  ])("refuses %s", (_label, text) => {
    expect(() => readDxf(text)).toThrow(new ImportError("This file is not a DXF."));
  });

  it("raises ImportError instances", () => {
    try {
      readDxf("nonsense");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ImportError);
    }
  });
});

describe("readDxf text and style", () => {
  it("strips MTEXT formatting codes and decodes unicode escapes", () => {
    const groups: Group[] = [
      [0, "MTEXT"],
      [8, "0"],
      [10, 1],
      [20, 2],
      [40, 0.5],
      [1, "{\\H2.5;\\C1;Lot}\\P12\\~A\\\\B \\U+00B0\\fArial|b1;x"],
      [0, "TEXT"],
      [8, "0"],
      [10, 0],
      [20, 0],
      [40, 1],
      [1, "45\\U+00b0"],
    ];
    const read = readDxf(minimalDxf(groups));
    expect(read.entities.map((e) => (e.type === "text" ? e.text : ""))).toEqual([
      "Lot\n12 A\\B °x",
      "45°",
    ]);
  });

  it("maps ACI, true colour, linetype and lineweight; ByLayer otherwise", () => {
    const groups: Group[] = [
      ...lineGroups([0, 0], [1, 0], "A"),
      [62, 4],
      [6, "DASHED"],
      [370, 50],
      ...lineGroups([0, 0], [1, 0], "A"),
      [420, 0x0ac81e],
      ...lineGroups([0, 0], [1, 0], "A"),
      [62, 256],
      [6, "BYLAYER"],
      [370, -2],
    ];
    const [aci, rgb, byLayer] = readDxf(minimalDxf(groups)).entities;
    expect(aci?.style).toEqual({
      color: { trueColor: null, aci: 4 },
      linetype: "Dashed",
      lineweight: 50,
    });
    expect(rgb?.style.color?.trueColor).toBe(0x0ac81e);
    expect(byLayer?.style).toEqual({ color: null, linetype: null, lineweight: null });
  });

  it("lists layers used by entities but missing from the table with ACI 7", () => {
    const read = readDxf(minimalDxf(lineGroups([0, 0], [1, 0], "NEW")));
    expect(read.layers).toEqual([{ name: "NEW", color: { trueColor: null, aci: 7 } }]);
  });

  it("turns a POINT into a zero-length line and counts unknown types", () => {
    const groups: Group[] = [
      [0, "POINT"],
      [8, "0"],
      [10, 3],
      [20, 4],
      [0, "3DSOLID"],
      [8, "0"],
      [0, "3DSOLID"],
      [8, "0"],
    ];
    const read = readDxf(minimalDxf(groups));
    expect(read.entities).toEqual([
      expect.objectContaining({ id: "r1", type: "line", a: [3, 4], b: [3, 4] }),
    ]);
    expect(read.skipped).toEqual({ "3DSOLID": 2 });
  });
});

describe("readDxf block explode", () => {
  const read = readDxf(fixture("nested-blocks.dxf"));

  it("explodes three nested rotated and scaled inserts like ezdxf", () => {
    const got = onLayer(read, "NEST");
    expect(got.map((e) => e.type)).toEqual(["line", "arc"]);
    const [line, arc] = EXPECTED.blocks.nest;
    const gotLine = at(got, 0);
    if (gotLine.type !== "line" || !line?.a || !line.b) throw new Error("line");
    expectPoint(gotLine.a, line.a, 1e-9);
    expectPoint(gotLine.b, line.b, 1e-9);
    const gotArc = at(got, 1);
    if (gotArc.type !== "arc" || !arc?.c || arc.r === undefined) throw new Error("arc");
    expectPoint(gotArc.c, arc.c, 1e-9);
    expect(gotArc.r).toBeCloseTo(arc.r, 9);
    expectPoint(arcPoint(gotArc, "start"), arc.startPoint ?? [NaN, NaN], 1e-9);
    expectPoint(arcPoint(gotArc, "end"), arc.endPoint ?? [NaN, NaN], 1e-9);
  });

  it("tessellates arcs under a non-uniform scale and flags the result approximate", () => {
    const got = onLayer(read, "NONUNI");
    expect(got.map((e) => e.type)).toEqual(["polyline"]);
    const pts = polyPoints(at(got, 0));
    const ellipse = at(EXPECTED.blocks.nonUniform, 0);
    expectPoint(at(pts, 0), ellipse.startPoint ?? [NaN, NaN], 1e-9);
    expectPoint(at(pts, pts.length - 1), ellipse.endPoint ?? [NaN, NaN], 1e-9);
    for (const p of pts) {
      // On the ellipse x²/4 + y² = 1 around the insert point (0, -100).
      expect(Math.abs((p[0] / 2) ** 2 + (p[1] + 100) ** 2 - 1)).toBeLessThan(2e-3);
    }
    expect(read.approximate).toBe(true);
  });

  it("keeps arcs exact under a mirrored insert, reversing direction and bulge", () => {
    const got = onLayer(read, "MIRROR");
    expect(got.map((e) => e.type)).toEqual(["arc", "polyline"]);
    const arc = at(got, 0);
    const want = at(EXPECTED.blocks.mirror, 0);
    if (arc.type !== "arc" || !want.c) throw new Error("arc");
    expectPoint(arc.c, want.c, 1e-9);
    expect(arc.r).toBeCloseTo(1, 12);
    // Direction reverses: the counter-clockwise start is ezdxf's end and vice versa.
    const ends = [arcPoint(arc, "start"), arcPoint(arc, "end")];
    expectPoint(at(ends, 0), want.endPoint ?? [NaN, NaN], 1e-9);
    expectPoint(at(ends, 1), want.startPoint ?? [NaN, NaN], 1e-9);
    const poly = at(got, 1);
    if (poly.type !== "polyline") throw new Error("polyline");
    const wantPoly = EXPECTED.blocks.mirrorPolyline;
    poly.vertices.forEach((v, i) => {
      expectPoint(v.p, at(wantPoly.points, i), 1e-9);
      expect(v.bulge).toBeCloseTo(at(wantPoly.bulges, i), 12);
    });
  });

  it("expands MINSERT rows and columns", () => {
    const got = onLayer(read, "ARRAY");
    expect(got).toHaveLength(6);
    got.forEach((e, i) => {
      const want = at(EXPECTED.blocks.array, i);
      if (e.type !== "line" || !want.a || !want.b) throw new Error("line");
      expectPoint(e.a, want.a, 1e-9);
      expectPoint(e.b, want.b, 1e-9);
    });
  });

  it("includes ATTRIB values as text but not ATTDEF", () => {
    const got = onLayer(read, "ATTR");
    expect(got.map((e) => e.type).sort()).toEqual(["line", "text"]);
    const text = got.find((e) => e.type === "text");
    expect(text?.type === "text" ? text.text : null).toBe("12A");
  });

  it("stops at 16 levels of nesting and counts the rest as skipped", () => {
    expect(onLayer(read, "DEEP")).toHaveLength(16);
    expect(read.skipped["INSERT (too deeply nested)"]).toBe(1);
  });

  it("gives layer-0 block entities the insert's layer and ByBlock colour the insert's colour", () => {
    const got = onLayer(read, "BYBLOCK");
    expect(got).toHaveLength(1);
    expect(at(got, 0).style.color).toEqual({ trueColor: null, aci: 5 });
    expect(read.entities.some((e) => e.layer === "0")).toBe(false);
  });

  it("tessellates SPLINE and ELLIPSE within 1 mm and keeps true colour", () => {
    const got = onLayer(read, "CURVES");
    expect(got.map((e) => e.type)).toEqual(["line", "polyline", "polyline"]);
    expect(at(got, 0).style.color?.trueColor).toBe(0x0ac81e);
    const curves = [EXPECTED.blocks.spline, EXPECTED.blocks.ellipse];
    curves.forEach((want, i) => {
      const pts = polyPoints(at(got, i + 1));
      expect(pts.length).toBeGreaterThan(8);
      expectPoint(at(pts, 0), want.startPoint, 1e-9);
      expectPoint(at(pts, pts.length - 1), want.endPoint, 1e-9);
      for (const p of pts) expect(distanceToPath(p, want.dense)).toBeLessThan(1e-3);
    });
  });

  it("counts unsupported entity types and numbers entities in file order", () => {
    expect(read.skipped.HATCH).toBe(1);
    expect(read.entities.map((e) => e.id)).toEqual(
      read.entities.map((_e, i) => `r${String(i + 1)}`),
    );
    expect(read.layers.map((l) => l.name)).toEqual(
      expect.arrayContaining(["NEST", "NONUNI", "MIRROR", "ARRAY", "ATTR", "DEEP", "BYBLOCK"]),
    );
  });
});

/**
 * A BLOCKS section with one block, then an ENTITIES section.
 * @param name - The block name.
 * @param blockEntities - The block's entity groups.
 * @param entities - The model-space entity groups.
 * @returns The DXF text.
 */
function withBlock(
  name: string,
  blockEntities: readonly Group[],
  entities: readonly Group[],
): string {
  return groupsToText([
    [0, "SECTION"],
    [2, "BLOCKS"],
    [0, "BLOCK"],
    [8, "0"],
    [2, name],
    [70, 0],
    [10, 0],
    [20, 0],
    ...blockEntities,
    [0, "ENDBLK"],
    [0, "ENDSEC"],
    [0, "SECTION"],
    [2, "ENTITIES"],
    ...entities,
    [0, "ENDSEC"],
    [0, "EOF"],
  ]);
}

function insertGroups(name: string, x: number, extra: readonly Group[] = []): Group[] {
  return [[0, "INSERT"], [8, "0"], [2, name], [10, x], [20, 0], ...extra];
}

describe("readDxf limits", () => {
  it("skips a block that inserts itself instead of recursing", () => {
    const self = [...insertGroups("A", 0), ...insertGroups("A", 1), ...insertGroups("A", 2)];
    const t0 = performance.now();
    const read = readDxf(
      withBlock("A", [...lineGroups([0, 0], [1, 0]), ...self], insertGroups("A", 0)),
    );
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(read.entities).toHaveLength(1);
    expect(read.skipped).toEqual({ "INSERT (circular block)": 3 });
  });

  it("refuses a drawing with more objects than the limit after exploding", () => {
    const array = insertGroups("M", 0, [
      [70, 10],
      [71, 10],
      [44, 1],
      [45, 1],
    ]);
    const text = withBlock("M", lineGroups([0, 0], [1, 0]), array);
    expect(readDxfWithLimit(text, 100).entities).toHaveLength(100);
    expect(() => readDxfWithLimit(text, 99)).toThrow(
      new ImportError(
        "This drawing is too large to import (more than 99 objects after exploding blocks).",
      ),
    );
  });

  it("groups the limit's digits in the message", () => {
    const array = insertGroups("M", 0, [
      [70, 41],
      [71, 50],
    ]);
    const text = withBlock("M", lineGroups([0, 0], [1, 0]), array);
    expect(() => readDxfWithLimit(text, 2_000)).toThrow(
      "This drawing is too large to import (more than 2 000 objects after exploding blocks).",
    );
  });

  it("counts array cells of an empty block against the limit", () => {
    const array = insertGroups("E", 0, [
      [70, 100_000],
      [71, 100_000],
    ]);
    const text = withBlock("E", [], array);
    expect(() => readDxfWithLimit(text, 1_000)).toThrow(ImportError);
  });
});

describe("readDxf text codes", () => {
  it("decodes %% control codes in a survey bearing", () => {
    const read = readDxf(fixture("nested-blocks.dxf"));
    const bearing = onLayer(read, "BEARING");
    expect(bearing.map((e) => (e.type === "text" ? e.text : ""))).toEqual(["N 45°30'15\"E"]);
  });
});

describe("readDxf dimensions, ByBlock and layers", () => {
  const read = readDxf(fixture("nested-blocks.dxf"));

  it("explodes a DIMENSION through its block", () => {
    const got = onLayer(read, "DIM");
    expect(got.filter((e) => e.type === "line").length).toBeGreaterThanOrEqual(3);
    expect(got.filter((e) => e.type === "text").map((e) => e.text)).toEqual(["10"]);
    expect(read.skipped.DIMENSION).toBeUndefined();
  });

  it("counts a DIMENSION whose block is missing", () => {
    const groups: Group[] = [
      [0, "DIMENSION"],
      [8, "0"],
      [2, "*D9"],
    ];
    expect(readDxf(minimalDxf(groups)).skipped).toEqual({ "DIMENSION (no block)": 1 });
  });

  it("resolves ByBlock colour through nested inserts and the insert layer's colour", () => {
    const got = read.entities.filter((e) => e.layer.startsWith("BB"));
    expect(got.map((e) => [e.layer, e.style.color?.aci ?? null])).toEqual([
      ["BBOUT", 3],
      ["BBX", 3],
      ["BBOUT", 6],
      ["BBX", 6],
      ["BBY", null],
      ["BBX", 2],
    ]);
  });

  it("matches layer names case-insensitively, keeping the table's spelling", () => {
    expect(
      read.entities.filter((e) => e.layer.toUpperCase() === "MIXED").map((e) => e.layer),
    ).toEqual(["Mixed"]);
    expect(read.layers.filter((l) => l.name.toUpperCase() === "MIXED")).toEqual([
      { name: "Mixed", color: { trueColor: null, aci: 6 } },
    ]);
  });

  it("counts polylines with fewer than two vertices", () => {
    const groups: Group[] = [
      [0, "LWPOLYLINE"],
      [8, "0"],
      [90, 1],
      [10, 1],
      [20, 2],
      [0, "POLYLINE"],
      [8, "0"],
      [66, 1],
      [70, 0],
      [0, "VERTEX"],
      [8, "0"],
      [10, 1],
      [20, 2],
      [0, "SEQEND"],
    ];
    expect(readDxf(minimalDxf(groups)).skipped).toEqual({
      "LWPOLYLINE (degenerate)": 1,
      "POLYLINE (degenerate)": 1,
    });
  });
});

describe("readDxf geometry against ezdxf flattening", () => {
  const read = readDxf(fixture("nested-blocks.dxf"));

  it.each(["OCS", "OCSINS", "PL"])("matches layer %s both ways within 1 mm", (layer) => {
    const want = EXPECTED.blocks.paths[layer];
    if (!want) throw new Error(layer);
    const ours = onLayer(read, layer)
      .map(sampleEntity)
      .filter((pts) => pts.length > 0);
    expect(ours).toHaveLength(want.paths.length);
    let forward = 0;
    for (const pts of ours)
      for (const p of pts) forward = Math.max(forward, distanceToPaths(p, want.paths));
    let backward = 0;
    for (const path of want.paths)
      for (const p of path) backward = Math.max(backward, distanceToPaths(p, ours));
    // ezdxf paths carry arcs as cubic Béziers, off the true arc by up to about 2.7e-4 × r.
    expect(forward).toBeLessThan(1e-3);
    expect(backward).toBeLessThan(1e-3);
  });

  it("places OCS −Z text mirrored", () => {
    const text = onLayer(read, "OCS").find((e) => e.type === "text");
    const want = at(EXPECTED.blocks.paths.OCS?.texts ?? [], 0);
    if (text?.type !== "text") throw new Error("text");
    expectPoint(text.at, want.at, 1e-9);
    expect(text.rotation).toBeCloseTo(want.rotation ?? NaN, 12);
  });

  it("keeps an arc over 0°, a circle and a closed polyline's bulged closing segment exact", () => {
    const got = onLayer(read, "PL");
    expect(got.map((e) => e.type)).toEqual(["polyline", "arc", "circle"]);
    const poly = at(got, 0);
    if (poly.type !== "polyline") throw new Error("polyline");
    expect(poly.closed).toBe(true);
    expect(poly.vertices.map((v) => v.bulge)).toEqual([0.3, 0, -0.5]);
    const arc = at(got, 1);
    if (arc.type !== "arc") throw new Error("arc");
    expect(arc.start).toBeCloseTo((300 * Math.PI) / 180, 12);
    expect(arc.end).toBeCloseTo((30 * Math.PI) / 180, 12);
    expect(at(got, 2)).toMatchObject({ type: "circle", c: [25, -1150], r: 1.5 });
  });
});
