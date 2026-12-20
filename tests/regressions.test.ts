// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseCssColor } from "../src/core/cad/color";
import { createLocalFrame } from "../src/core/crs/local-frame";
import { parseOriginFile } from "../src/core/crs/origin-file";
import { resolveCrs } from "../src/core/crs/projector";
import { addEntities, emptyDrawing, upsertLayer } from "../src/core/draw/model";
import { joinEntities, setEntityProps } from "../src/core/draw/ops/basic";
import { chamfer, fillet } from "../src/core/draw/ops/fillet";
import { trimAt } from "../src/core/draw/ops/trim-extend";
import { parseDrawing, serializeDrawing } from "../src/core/draw/serialize";
import { constrain, DEFAULT_SNAP_SETTINGS } from "../src/core/draw/snap/snap";
import { createDrawingStore } from "../src/core/draw/store";
import { writeDxf } from "../src/core/dxf/write-dxf";
import { isSimilarity } from "../src/core/import/affine";
import type { WalkState } from "../src/core/import/emit";
import { walk } from "../src/core/import/explode";
import type { RawEntity } from "../src/core/import/raw-entity";
import { mtextPlain } from "../src/core/import/text-codes";
import { EmptyImageExtentError, planImage } from "../src/core/raster/capture-plan";
import { labelEntity } from "../src/core/scene/labels";
import { createArcCommand } from "../src/host/draw/commands/arc";
import { collectLayers } from "../src/host/collect-layers";
import { createCopySurveyCommand } from "../src/host/draw/commands/copy-survey";
import { createController } from "../src/host/draw/controller";
import { createSelection } from "../src/host/draw/selection";
import { runExport } from "../src/host/run-export";
import { defaultSettings } from "../src/core/settings";
import { mountPanel } from "../src/ui/panel";
import { BY_LAYER } from "./helpers/draw-fixtures";
import { runCommand } from "./helpers/fake-command-io";
import { makeMockApp, makeMockMap } from "./helpers/mock-app";

const SVY21 = { kind: "epsg", code: 3414 } as const;

describe("0.1.2 regressions: core draw", () => {
  it("snaps polar tracking in the lower half-plane to multiples from east", () => {
    const settings = {
      ...DEFAULT_SNAP_SETTINGS,
      polar: true,
      polarIncrement: (25 * Math.PI) / 180,
    };
    const ang = (-150 * Math.PI) / 180; // 210° is 10° from 200° and 15° from 225°
    const cursor: [number, number] = [10 * Math.cos(ang), 10 * Math.sin(ang)];
    expect(constrain([0, 0], cursor, settings)).toEqual(cursor);
    const near200 = (201 * Math.PI) / 180;
    const snapped = constrain([0, 0], [10 * Math.cos(near200), 10 * Math.sin(near200)], settings);
    expect(Math.atan2(snapped[1], snapped[0]) + 2 * Math.PI).toBeCloseTo((200 * Math.PI) / 180, 9);
  });

  it("inherits layer and style from caller ids order in joinEntities", () => {
    let d = emptyDrawing();
    d = upsertLayer(d, {
      name: "A",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: 25,
      on: true,
      locked: false,
    });
    d = upsertLayer(d, {
      name: "B",
      color: { aci: 2, trueColor: null },
      linetype: "Continuous",
      lineweight: 25,
      on: true,
      locked: false,
    });
    const added = addEntities(d, [
      { layer: "A", style: BY_LAYER, type: "line", a: [0, 0], b: [10, 0] },
      { layer: "B", style: BY_LAYER, type: "line", a: [10, 0], b: [20, 0] },
    ]);
    const [idA, idB] = added.ids;
    if (!idA || !idB) throw new Error("missing ids");
    const joined = joinEntities(added.drawing, [idB, idA]);
    const result = joined.drawing.entities.find((e) => e.id === joined.id);
    expect(result?.layer).toBe("B");
  });

  it("does not silently delete an open polyline whose kept piece is sub-EPS segments", () => {
    const added = addEntities(emptyDrawing(), [
      {
        layer: "0",
        style: BY_LAYER,
        type: "polyline",
        closed: false,
        vertices: [
          { p: [0, 0], bulge: 0 },
          { p: [0.5e-6, 0], bulge: 0 },
          { p: [10, 0], bulge: 0 },
        ],
      },
      { layer: "0", style: BY_LAYER, type: "line", a: [1.2e-6, -5], b: [1.2e-6, 5] },
    ]);
    const [polyId, cutterId] = added.ids;
    if (!polyId || !cutterId) throw new Error("missing ids");
    expect(() => trimAt(added.drawing, [cutterId], polyId, [5, 0])).toThrow();
  });

  it("rejects Infinity in fillet and chamfer", () => {
    const added = addEntities(emptyDrawing(), [
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [10, 0] },
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [0, 10] },
    ]);
    const [a, b] = added.ids;
    if (!a || !b) throw new Error("missing ids");
    expect(() =>
      fillet(added.drawing, { id: a, pick: [5, 0] }, { id: b, pick: [0, 5] }, Infinity),
    ).toThrow();
    expect(() =>
      chamfer(added.drawing, { id: a, pick: [5, 0] }, { id: b, pick: [0, 5] }, Infinity, 1),
    ).toThrow();
  });

  it("does not overwrite entity layer with undefined in setEntityProps", () => {
    const added = addEntities(emptyDrawing(), [
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [10, 0] },
    ]);
    const id = added.ids[0];
    if (!id) throw new Error("missing id");
    const next = setEntityProps(added.drawing, [id], {
      layer: undefined as unknown as string,
    });
    expect(next.entities[0]?.layer).toBe("0");
  });

  it("validates dimStyle decimals, CadColor bounds, duplicate reference layers, and null fileCrs", () => {
    const base = serializeDrawing(emptyDrawing()) as Record<string, unknown>;
    expect(() =>
      parseDrawing({ ...base, dimStyle: { ...(base.dimStyle as object), decimals: 101 } }),
    ).toThrow();
    expect(() =>
      parseDrawing({
        ...base,
        layers: [
          {
            name: "0",
            color: { aci: 7, trueColor: 0x1000000 },
            linetype: "Continuous",
            lineweight: -3,
            on: true,
            locked: false,
          },
        ],
      }),
    ).toThrow();
    const ref = {
      fileName: "a.dxf",
      crs: SVY21,
      fileCrs: null,
      units: "m",
      placement: { kind: "as-is" },
      layers: [{ name: "L1", color: { aci: 7, trueColor: null }, on: true }],
      entities: [],
      approximate: false,
      skipped: {},
    };
    expect(() => parseDrawing({ ...base, reference: ref })).not.toThrow();
    expect(() =>
      parseDrawing({
        ...base,
        reference: {
          ...ref,
          layers: [
            { name: "L1", color: { aci: 7, trueColor: null }, on: true },
            { name: "L1", color: { aci: 1, trueColor: null }, on: true },
          ],
        },
      }),
    ).toThrow();
  });
});

describe("0.1.2 regressions: core export/import", () => {
  it("resolves DXF lineweight ByLayer (-1) vs ByBlock (-2) and guards prototype block names", () => {
    const state: WalkState = {
      blocks: {
        B: {
          entities: [
            {
              type: "LINE",
              codes: [8, 10, 20, 11, 21, 370],
              values: ["0", 0, 0, 1, 0, -1],
            },
            {
              type: "LINE",
              codes: [8, 10, 20, 11, 21, 370],
              values: ["0", 0, 0, 1, 0, -2],
            },
          ],
        },
      },
      layers: [],
      layerIndex: new Map(),
      stack: new Set(),
      tol: 0.001,
      limit: 100,
      cells: 0,
      entities: [],
      skipped: {},
      approximate: false,
      nextId: 0,
    };
    const list: RawEntity[] = [
      {
        type: "INSERT",
        codes: [2, 8, 370],
        values: ["B", "L", 50],
      },
      {
        type: "INSERT",
        codes: [2, 8],
        values: ["toString", "L"],
      },
    ];
    walk(state, list, { identity: true, a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 }, null, 0);
    expect(state.entities[0]?.style.lineweight).toBeNull();
    expect(state.entities[1]?.style.lineweight).toBe(50);
    expect(state.skipped["INSERT (missing block)"]).toBe(1);
  });

  it("returns false for zero-scale matrix in isSimilarity", () => {
    expect(isSimilarity({ identity: false, a: 0, b: 0, c: 5, d: 0, e: 0, f: 6 })).toBe(false);
  });

  it("keeps trailing text on unterminated MTEXT argument code", () => {
    expect(mtextPlain("Hello \\Cworld")).toBe("Hello world");
  });

  it("computes polygon label centroid accurately at large UTM-mm coordinates", () => {
    const x0 = 5e8;
    const y0 = 5e9;
    const entity = labelEntity(
      [
        {
          type: "polygon",
          polygons: [
            [
              [
                [x0, y0, 0],
                [x0 + 10000, y0, 0],
                [x0 + 10000, y0 + 10000, 0],
                [x0, y0 + 10000, 0],
                [x0, y0, 0],
              ],
            ],
          ],
        },
      ],
      "Lot",
      2,
      "TEXT",
    );
    expect(entity?.kind).toBe("text");
    if (entity?.kind === "text") {
      expect(entity.at[0]).toBeCloseTo(x0 + 5000, 2);
      expect(entity.at[1]).toBeCloseTo(y0 + 5000, 2);
    }
  });

  it("sets FlaggedAttrib ownerBlockRecord to its INSERT handle", () => {
    const dxf = writeDxf({
      units: "m",
      layers: [{ name: "Trees", color: { aci: 3, trueColor: null }, lineweight: 25 }],
      blocks: [{ name: "B1", entities: [], attributeTags: ["ID"] }],
      entities: [
        {
          kind: "insert",
          layer: "Trees",
          block: "B1",
          at: [0, 0, 0],
          scale: 1,
          attributes: [{ tag: "ID", value: "T1", visible: false }],
        },
      ],
      skipped: [],
    });
    const lines = dxf.split(/\r?\n/);
    const insertIdx = lines.findIndex((l, i) => l === "INSERT" && lines[i - 1] === "0");
    const insertHandle = lines[insertIdx + 2];
    const attribIdx = lines.findIndex((l, i) => l === "ATTRIB" && lines[i - 1] === "0");
    const ownerIdx = lines.findIndex((l, i) => i > attribIdx && l === "330");
    expect(lines[ownerIdx + 1]).toBe(insertHandle);
  });

  it("rejects NaN extent in planImage, bad epsg in origin file, and invalid rgba alpha", () => {
    const frame = createLocalFrame(resolveCrs(SVY21, [0, 0]), "m", { kind: "none" });
    expect(() =>
      planImage({
        frame,
        boundary: { kind: "none", area: null, drawingScale: 500, frameRotationDeg: null },
        dataExtentLocal: [NaN, 0, 10, 10],
        options: { include: true, format: "png", quality: 85, lossless: false, metersPerPixel: 1 },
      }),
    ).toThrow(EmptyImageExtentError);
    expect(() =>
      parseOriginFile(
        JSON.stringify({
          epsg: -1,
          proj4Def: "+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs",
          units: "m",
          originProjected: null,
          originWgs84: null,
          northAngleDeg: 0,
        }),
      ),
    ).toThrow();
    expect(parseCssColor("rgba(255, 0, 0, bogus)")).toBeNull();
  });
});

describe("0.1.2 regressions: host and UI", () => {
  it("guards ARC radius overflow against NaN centres", () => {
    const run = runCommand(createArcCommand());
    run.click([0, 0]);
    run.type("R");
    run.click([10, 0]);
    run.type("1e200");
    const entity = run.commits[0]?.drawing.entities[0];
    expect(entity?.type).toBe("arc");
    if (entity?.type === "arc") {
      expect(Number.isFinite(entity.c[0])).toBe(true);
      expect(Number.isFinite(entity.c[1])).toBe(true);
      expect(Number.isFinite(entity.start)).toBe(true);
      expect(Number.isFinite(entity.end)).toBe(true);
    }
  });

  it("refuses COPYSURVEY on a locked current layer in start()", () => {
    let d = emptyDrawing();
    d = {
      ...d,
      crs: SVY21,
      layers: d.layers.map((l) => (l.name === d.currentLayer ? { ...l, locked: true } : l)),
      reference: {
        fileName: "s.dxf",
        crs: SVY21,
        units: "m",
        placement: { kind: "as-is" },
        layers: [{ name: "0", color: { aci: 7, trueColor: null }, on: true }],
        entities: [],
        approximate: false,
        skipped: {},
      },
    };
    const run = runCommand(createCopySurveyCommand(), d);
    expect(run.done()).toBe(true);
    expect(run.prompt()).toContain("locked");
  });

  it("places Export button inside sticky .gce-export-bar and preserves snap settings on reopen", () => {
    const map = makeMockMap();
    const host = makeMockApp({ getMap: () => map, listLayers: () => [] });
    const store = createDrawingStore({ ...emptyDrawing(), crs: SVY21 });
    const controller = createController(
      host,
      store,
      { forward: (p) => p, inverse: (p) => p },
      () => [],
    );
    const selection = createSelection(() => store.get());
    const container = document.createElement("div");
    document.body.append(container);
    const unmount1 = mountPanel(container, host, {
      formats: () => Promise.resolve({ png: true, jpeg: true, webp: true, webpLossless: true }),
      draw: { store, controller, selection },
    });
    const exportBtn = container.querySelector('button[name="export"]');
    expect(exportBtn).not.toBeNull();
    expect(exportBtn?.closest(".gce-export-bar")).not.toBeNull();
    const polar = container.querySelector<HTMLInputElement>('input[name="polar"]');
    if (!polar) throw new Error("missing polar");
    polar.checked = true;
    polar.dispatchEvent(new Event("change", { bubbles: true }));
    unmount1();

    const unmount2 = mountPanel(container, host, {
      formats: () => Promise.resolve({ png: true, jpeg: true, webp: true, webpLossless: true }),
      draw: { store, controller, selection },
    });
    expect(container.querySelector<HTMLInputElement>('input[name="polar"]')?.checked).toBe(true);
    unmount2();
    controller.dispose();
    container.remove();
  });

  it("collects type='raster' layers under Images and omits hidden-only basemaps", () => {
    const map = makeMockMap([
      { id: "bg", type: "background", layout: { visibility: "none" } },
      { id: "layer-wi-raster", type: "raster", layout: { visibility: "visible" } },
    ]);
    const host = makeMockApp({
      getMap: () => map,
      listLayers: () => [
        { id: "wi", name: "World Imagery", type: "raster", visible: true, opacity: 1 },
      ],
    });
    const collected = collectLayers(host);
    expect(collected.rasters).toEqual([{ id: "wi", name: "World Imagery", isBasemap: false }]);
    expect(collected.unexportable).toEqual([]);
  });

  it("combines ticked basemaps and rasters into one capture when combineImages is true", async () => {
    const map = makeMockMap([
      { id: "bg", type: "background", layout: { visibility: "visible" } },
      { id: "layer-wi-raster", type: "raster", layout: { visibility: "visible" } },
    ]);
    const host = makeMockApp({
      getMap: () => map,
      getMapProjection: () => "mercator",
      getMapCrs: () => null,
      getViewBounds: () => [103.84, 1.28, 103.86, 1.3],
      listLayers: () => [
        { id: "wi", name: "World Imagery", type: "raster", visible: true, opacity: 0.7 },
      ],
      saveBinaryFile: () => Promise.resolve(null),
    });
    const calls: { id: string; name: string; keepIds?: readonly string[] }[] = [];
    const base = defaultSettings();
    const settings = {
      ...base,
      boundary: { kind: "view" as const },
      combineImages: true,
      images: {
        wi: {
          include: true,
          format: "jpeg" as const,
          quality: 85,
          lossless: false,
          metersPerPixel: 50,
        },
        __basemap__: {
          include: true,
          format: "png" as const,
          quality: 85,
          lossless: false,
          metersPerPixel: 50,
        },
      },
    };
    await runExport(host, settings, {
      capture: (input) => {
        calls.push({
          id: input.source.id,
          name: input.source.name,
          ...(input.keepIds ? { keepIds: [...input.keepIds].sort() } : {}),
        });
        return Promise.resolve({
          image: {
            width: input.plan.widthPx,
            height: input.plan.heightPx,
            data: new Uint8ClampedArray(input.plan.widthPx * input.plan.heightPx * 4).fill(255),
          },
          metersPerPixel: 50,
          warnings: [],
        });
      },
      encode: () => Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff])),
    });
    expect(calls).toEqual([
      { id: "__combined__", name: "Basemap", keepIds: ["__basemap__", "wi"] },
    ]);
  });
});
