import { describe, expect, it } from "vitest";
import { sceneExtents } from "../../src/core/dxf/extents";
import { writeDxf } from "../../src/core/dxf/write-dxf";
import type { CadScene } from "../../src/core/types";

const LAYER = { name: "L", color: { trueColor: 0xff0000, aci: 1 }, lineweight: 25 };

function scene(overrides: Partial<CadScene>): CadScene {
  return { units: "m", layers: [LAYER], blocks: [], entities: [], skipped: [], ...overrides };
}

describe("sceneExtents", () => {
  it("is null for an empty scene", () => {
    expect(sceneExtents(scene({}))).toBeNull();
  });

  it("covers every entity kind, block contents at their insert and image corners", () => {
    const extents = sceneExtents(
      scene({
        blocks: [
          {
            name: "B",
            attributeTags: [],
            entities: [
              {
                kind: "polyline",
                layer: "L",
                points: [
                  [0, 0, 0],
                  [4, 2, 0],
                ],
                closed: false,
                is3d: false,
              },
            ],
          },
        ],
        entities: [
          { kind: "point", layer: "L", at: [100, 200, 5] },
          { kind: "insert", layer: "L", block: "B", at: [1000, 2000, 0], scale: 2, attributes: [] },
          {
            kind: "image",
            layer: "L",
            path: "a.png",
            origin: [-10, -20],
            widthPx: 10,
            heightPx: 20,
            pixelSize: 0.5,
          },
        ],
      }),
    );
    expect(extents).toEqual({ min: [-10, -20, 0], max: [1008, 2004, 5] });
  });
});

describe("writeDxf framing", () => {
  it("writes EXTMIN, EXTMAX, VIEWCTR and VIEWSIZE from the scene, not from the origin", () => {
    const dxf = writeDxf(
      scene({
        entities: [
          { kind: "point", layer: "L", at: [500000, 5538000, 0] },
          { kind: "point", layer: "L", at: [500100, 5538100, 0] },
        ],
      }),
    );
    const lines = dxf.split("\n").map((l) => l.trim());
    const after = (name: string): string[] => {
      const at = lines.indexOf(name);
      return lines.slice(at + 1, at + 7);
    };
    expect(after("$EXTMIN").slice(0, 4)).toEqual(["10", "500000", "20", "5538000"]);
    expect(after("$EXTMAX").slice(0, 4)).toEqual(["10", "500100", "20", "5538100"]);
    expect(after("$VIEWCTR").slice(0, 4)).toEqual(["10", "500050", "20", "5538050"]);
    expect(Number(after("$VIEWSIZE")[1])).toBeCloseTo(110, 6);
  });
});
