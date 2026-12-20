import { describe, expect, it } from "vitest";
import { writeDxf } from "../../src/core/dxf/write-dxf";
import type { CadColor, CadEntity, CadScene } from "../../src/core/types";

const LAYER = { name: "Trees", color: { trueColor: 0x336699, aci: 5 }, lineweight: 25 };

function scene(overrides: Partial<CadScene> = {}): CadScene {
  return { units: "m", layers: [LAYER], blocks: [], entities: [], skipped: [], ...overrides };
}

/** Splits DXF text into [code, value] pairs. */
function groups(dxf: string): [number, string][] {
  const lines = dxf.split("\n");
  const out: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    out.push([Number((lines[i] ?? "").trim()), (lines[i + 1] ?? "").trim()]);
  }
  return out;
}

function hasGroup(dxf: string, code: number, value: string): boolean {
  return groups(dxf).some(([c, v]) => c === code && v === value);
}

describe("writeDxf", () => {
  it.each([
    ["m", "6"],
    ["mm", "4"],
    ["ft", "2"],
  ] as const)("writes $INSUNITS for %s as %s", (units, code) => {
    const g = groups(writeDxf(scene({ units })));
    const at = g.findIndex(([c, v]) => c === 9 && v === "$INSUNITS");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(g[at + 1]).toEqual([70, code]);
  });

  it("writes AcDbAttribute only when inserts carry attributes", () => {
    const base = scene({
      blocks: [{ name: "M_Trees", entities: [], attributeTags: ["SPECIES"] }],
    });
    const plain = writeDxf(
      scene({
        ...base,
        entities: [
          {
            kind: "insert",
            layer: "Trees",
            block: "M_Trees",
            at: [1, 2, 0],
            scale: 1,
            attributes: [],
          },
        ],
      }),
    );
    expect(plain).not.toContain("AcDbAttribute\n");
    const withAttrib = writeDxf(
      scene({
        ...base,
        entities: [
          {
            kind: "insert",
            layer: "Trees",
            block: "M_Trees",
            at: [1, 2, 0],
            scale: 1,
            attributes: [{ tag: "SPECIES", value: "Rain tree", visible: false }],
          },
        ],
      }),
    );
    expect(withAttrib).toContain("AcDbAttribute\n");
    expect(withAttrib).toContain("AcDbAttributeDefinition");
    // One SEQEND closes the whole ATTRIB list, however many attributes there are.
    expect(groups(withAttrib).filter(([c, v]) => c === 0 && v === "SEQEND")).toHaveLength(1);
  });

  it("writes layer true colour and lineweight", () => {
    const dxf = writeDxf(scene());
    expect(hasGroup(dxf, 420, String(0x336699))).toBe(true);
    expect(hasGroup(dxf, 370, "25")).toBe(true);
  });

  it("replaces control characters in text and attribute values with spaces", () => {
    const dxf = writeDxf(
      scene({
        blocks: [{ name: "B", entities: [], attributeTags: ["NOTE"] }],
        entities: [
          {
            kind: "text",
            layer: "Trees",
            at: [0, 0],
            text: "a\nb\r\nc\td\u0001e",
            height: 1,
            rotationDeg: 0,
          },
          {
            kind: "insert",
            layer: "Trees",
            block: "B",
            at: [0, 0, 0],
            scale: 1,
            attributes: [{ tag: "NOTE", value: "x\ny\u007fz 樹", visible: true }],
          },
        ],
      }),
    );
    expect(hasGroup(dxf, 1, "a b  c d e")).toBe(true);
    expect(hasGroup(dxf, 1, "x y z 樹")).toBe(true);
  });

  it("writes hatch transparency (group 440) from the opacity, none when opaque", () => {
    const hatch = (opacity?: number): CadScene =>
      scene({
        entities: [
          {
            kind: "hatch",
            layer: "Trees",
            rings: [
              [
                [0, 0],
                [1, 0],
                [1, 1],
              ],
            ],
            ...(opacity === undefined ? {} : { opacity }),
          },
        ],
      });
    // 0x02000000 plus alpha: 0.4 opaque is round(0.4 * 255) = 102.
    expect(hasGroup(writeDxf(hatch(0.4)), 440, String(0x02000000 + 102))).toBe(true);
    expect(groups(writeDxf(hatch())).some(([c]) => c === 440)).toBe(false);
  });

  it("sets the IMAGE transparency flag (bit 8) only for transparent images", () => {
    const image = (transparent: boolean): CadScene =>
      scene({
        entities: [
          {
            kind: "image",
            layer: "Trees",
            path: "a.png",
            origin: [0, 0],
            widthPx: 4,
            heightPx: 2,
            pixelSize: 1,
            ...(transparent ? { transparent } : {}),
          },
        ],
      });
    expect(hasGroup(writeDxf(image(true)), 70, "11")).toBe(true);
    expect(hasGroup(writeDxf(image(false)), 70, "3")).toBe(true);
    expect(hasGroup(writeDxf(image(false)), 70, "11")).toBe(false);
  });

  it("writes no true colour for a layer without one, and ACI 7", () => {
    const dxf = writeDxf(
      scene({ layers: [{ name: "Sheet", color: { trueColor: null, aci: 7 }, lineweight: 50 }] }),
    );
    const g = groups(dxf);
    const at = g.findIndex(([c, v]) => c === 2 && v === "Sheet");
    const record = g.slice(at, at + 8).map(([c]) => c);
    expect(record).toContain(62);
    expect(record).not.toContain(420);
  });

  it("uses a TrueType Arial text style so non-Latin labels have glyphs", () => {
    const g = groups(writeDxf(scene({})));
    const at = g.findIndex(([c, v]) => c === 2 && v === "Standard");
    expect(g.slice(at, at + 12)).toContainEqual([3, "arial.ttf"]);
  });
  describe("per-entity colour (keep map colours)", () => {
    const COLOR = { trueColor: 0x3b528b, aci: 5 };
    const ring: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
    ];
    const entities = (color?: CadColor): CadEntity[] => {
      const c = color ? { color } : {};
      return [
        { kind: "point", layer: "Trees", at: [0, 0, 0], ...c },
        {
          kind: "polyline",
          layer: "Trees",
          points: ring.map(([x, y]) => [x, y, 0]),
          closed: true,
          is3d: false,
          ...c,
        },
        {
          kind: "polyline",
          layer: "Trees",
          points: ring.map(([x, y]) => [x, y, 1]),
          closed: false,
          is3d: true,
          ...c,
        },
        { kind: "hatch", layer: "Trees", rings: [ring], ...c },
        { kind: "hatch", layer: "Trees", rings: [ring], opacity: 0.4, ...c },
        {
          kind: "insert",
          layer: "Trees",
          block: "M",
          at: [0, 0, 0],
          scale: 1,
          attributes: [],
          ...c,
        },
      ];
    };
    /** The groups of each model-space entity of the given types, header through the next 0. */
    const entityGroups = (dxf: string): [string, [number, string][]][] => {
      const g = groups(dxf);
      const start = g.findIndex(([c, v]) => c === 2 && v === "ENTITIES");
      const end = g.findIndex(([c, v], i) => i > start && c === 0 && v === "ENDSEC");
      const out: [string, [number, string][]][] = [];
      for (const [c, v] of g.slice(start + 1, end)) {
        if (c === 0) out.push([v, []]);
        else out.at(-1)?.[1].push([c, v]);
      }
      return out.filter(([type]) =>
        ["POINT", "LWPOLYLINE", "POLYLINE", "HATCH", "INSERT"].includes(type),
      );
    };
    const blocks = [{ name: "M", entities: [], attributeTags: [] }];

    it("writes true colour 420 and the nearest ACI 62 on every kind of map entity", () => {
      const found = entityGroups(writeDxf(scene({ blocks, entities: entities(COLOR) })));
      expect(found.map(([type]) => type)).toEqual([
        "POINT",
        "LWPOLYLINE",
        "POLYLINE",
        "HATCH",
        "HATCH",
        "INSERT",
      ]);
      for (const [type, g] of found) {
        expect([type, g.filter(([c]) => c === 420 || c === 62)]).toEqual([
          type,
          expect.arrayContaining([
            [420, String(0x3b528b)],
            [62, "5"],
          ]),
        ]);
        expect(g.filter(([c]) => c === 420)).toHaveLength(1);
      }
    });

    it("writes ByLayer entities without 420 or an explicit colour", () => {
      for (const [, g] of entityGroups(writeDxf(scene({ blocks, entities: entities() })))) {
        expect(g.some(([c]) => c === 420)).toBe(false);
        expect(g.filter(([c]) => c === 62).every(([, v]) => v === "256")).toBe(true);
      }
    });

    it("writes a ByBlock colour as ACI 0 without true colour", () => {
      const found = entityGroups(
        writeDxf(scene({ blocks, entities: entities({ trueColor: null, aci: 0 }) })),
      );
      for (const [, g] of found) {
        expect(g).toContainEqual([62, "0"]);
        expect(g.some(([c]) => c === 420)).toBe(false);
      }
    });
  });
});

describe("writeDxf: polyface meshes", () => {
  /** A 10 x 6 x 12 box: 8 vertices, 4 wall quads, roof and floor triangles. */
  const box: Extract<CadEntity, { kind: "mesh" }> = {
    kind: "mesh",
    layer: "Trees",
    vertices: [
      [0, 0, 0],
      [10, 0, 0],
      [10, 6, 0],
      [0, 6, 0],
      [0, 0, 12],
      [10, 0, 12],
      [10, 6, 12],
      [0, 6, 12],
    ],
    faces: [
      { indices: [0, 1, 5, 4], hiddenEdges: [false, false, false, false] },
      { indices: [1, 2, 6, 5], hiddenEdges: [false, false, false, false] },
      { indices: [2, 3, 7, 6], hiddenEdges: [false, false, false, false] },
      { indices: [3, 0, 4, 7], hiddenEdges: [false, false, false, false] },
      { indices: [4, 5, 6], hiddenEdges: [false, false, true] },
      { indices: [6, 7, 4], hiddenEdges: [false, false, true] },
      { indices: [2, 1, 0], hiddenEdges: [false, false, true] },
      { indices: [0, 3, 2], hiddenEdges: [false, false, true] },
    ],
  };

  /** The model-space records from the POLYLINE through its SEQEND, as [type, groups]. */
  const records = (dxf: string): [string, [number, string][]][] => {
    const g = groups(dxf);
    const start = g.findIndex(([c, v]) => c === 0 && v === "POLYLINE");
    const out: [string, [number, string][]][] = [];
    for (const [c, v] of g.slice(start)) {
      if (c === 0) {
        if (out.at(-1)?.[0] === "SEQEND") break;
        out.push([v, []]);
      } else out.at(-1)?.[1].push([c, v]);
    }
    return out;
  };
  const value = (g: [number, string][], code: number): string | undefined =>
    g.find(([c]) => c === code)?.[1];

  it("writes a POLYLINE with flag 64, its vertex and face counts, then VERTEX records", () => {
    const found = records(writeDxf(scene({ entities: [box] })));
    const [header, ...rest] = found;
    expect(header?.[0]).toBe("POLYLINE");
    const h = header?.[1] ?? [];
    expect(h).toContainEqual([100, "AcDbPolyFaceMesh"]);
    expect(value(h, 70)).toBe("64");
    expect(value(h, 71)).toBe("8");
    expect(value(h, 72)).toBe("8");
    expect(value(h, 8)).toBe("Trees");
    expect(rest.map(([type]) => type)).toEqual([...Array<string>(16).fill("VERTEX"), "SEQEND"]);
    const positions = rest.slice(0, 8).map(([, g]) => g);
    for (const [i, g] of positions.entries()) {
      expect(value(g, 70)).toBe("192");
      expect(g).toContainEqual([100, "AcDbPolyFaceMeshVertex"]);
      expect([10, 20, 30].map((c) => Number(value(g, c)))).toEqual(box.vertices[i]);
      expect(value(g, 8)).toBe("Trees");
    }
  });

  it("writes 1-based face indices with a negative index before each hidden edge", () => {
    const faces = records(writeDxf(scene({ entities: [box] })))
      .slice(9, 17)
      .map(([, g]) => g);
    for (const g of faces) {
      expect(value(g, 70)).toBe("128");
      expect(g).toContainEqual([100, "AcDbFaceRecord"]);
    }
    const indices = faces.map((g) => [71, 72, 73, 74].map((c) => value(g, c)));
    expect(indices[0]).toEqual(["1", "2", "6", "5"]);
    expect(indices[4]).toEqual(["5", "6", "-7", undefined]);
    expect(indices[6]).toEqual(["3", "2", "-1", undefined]);
  });

  it("writes the mesh colour on the POLYLINE and its records", () => {
    const color: CadColor = { trueColor: 0xff0000, aci: 1 };
    const found = records(writeDxf(scene({ entities: [{ ...box, color }] })));
    for (const [type, g] of found.filter(([t]) => t !== "SEQEND")) {
      expect(type).toMatch(/^(POLYLINE|VERTEX)$/);
      expect(value(g, 62)).toBe("1");
      expect(value(g, 420)).toBe(String(0xff0000));
    }
  });

  it("frames the view on the mesh's extents, its height included", () => {
    const g = groups(writeDxf(scene({ entities: [box] })));
    const at = g.findIndex(([c, v]) => c === 9 && v === "$EXTMAX");
    expect(g.slice(at + 1, at + 4)).toEqual([
      [10, "10"],
      [20, "6"],
      [30, "12"],
    ]);
  });
});
