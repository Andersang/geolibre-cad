import { describe, expect, it, vi } from "vitest";
import { addEntities, emptyDrawing } from "../../../src/core/draw/model";
import { createDrawingStore } from "../../../src/core/draw/store";
import type { Drawing } from "../../../src/core/draw/types";
import { ImportError, type ReadDxfResult } from "../../../src/core/import/read-dxf";
import type { PlaceOptions } from "../../../src/core/import/place";
import { importSurvey, reloadSurvey } from "../../../src/host/draw/import";
import { BY_LAYER } from "../../helpers/draw-fixtures";
import { lineGroups, minimalDxf } from "../../helpers/dxf-text";
import { makeMockApp } from "../../helpers/mock-app";

/** Two lines on layers A and B in SVY21 metres, `$INSUNITS` metres. */
const TWO_LINES = minimalDxf(
  [
    ...lineGroups([30000, 30000], [30010, 30000], "A"),
    ...lineGroups([30000, 30000], [30000, 30010], "B"),
  ],
  6,
);

/** One line in millimetres, `$INSUNITS` millimetres. */
const ONE_LINE_MM = minimalDxf(lineGroups([0, 0], [1000, 0], "C"), 4);

const SVY21: PlaceOptions = {
  units: "m",
  placement: { kind: "as-is" },
  fileCrs: { kind: "epsg", code: 3414 },
  drawingCrs: null,
  siteLngLat: [103.85, 1.3],
};

/** A host whose file picker returns `texts` in turn (`null` = cancel). */
function appPicking(...texts: (string | null)[]) {
  const importTextFile =
    vi.fn<(o?: { description?: string; extensions?: string[] }) => Promise<string | null>>();
  for (const t of texts) importTextFile.mockResolvedValueOnce(t);
  return { app: makeMockApp({ importTextFile }), importTextFile };
}

describe("importSurvey", () => {
  it("returns null and leaves the store unchanged when the file pick is cancelled", async () => {
    const store = createDrawingStore(emptyDrawing());
    const before = store.get();
    const { app } = appPicking(null);
    const ask = vi.fn(() => Promise.resolve(SVY21));
    await expect(importSurvey(app, store, ask)).resolves.toBeNull();
    expect(store.get()).toBe(before);
    expect(store.canUndo()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it("returns null when the host cannot open files", async () => {
    const store = createDrawingStore(emptyDrawing());
    const ask = vi.fn(() => Promise.resolve(SVY21));
    await expect(importSurvey(makeMockApp(), store, ask)).resolves.toBeNull();
    expect(store.canUndo()).toBe(false);
  });

  it("returns null and leaves the store unchanged when the placement dialog is cancelled", async () => {
    const store = createDrawingStore(emptyDrawing());
    const { app } = appPicking(TWO_LINES);
    const ask = vi.fn(() => Promise.resolve(null));
    await expect(importSurvey(app, store, ask)).resolves.toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(store.canUndo()).toBe(false);
  });

  it("throws the ImportError of a file that is not a DXF", async () => {
    const store = createDrawingStore(emptyDrawing());
    const { app } = appPicking("hello");
    await expect(importSurvey(app, store, () => Promise.resolve(SVY21))).rejects.toBeInstanceOf(
      ImportError,
    );
    expect(store.canUndo()).toBe(false);
  });

  it("explains a file the host cannot decode as UTF-8", async () => {
    const store = createDrawingStore(emptyDrawing());
    const app = makeMockApp({
      importTextFile: () => Promise.reject(new Error("stream did not contain valid UTF-8")),
    });
    const error: unknown = await importSurvey(app, store, () => Promise.resolve(SVY21)).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).message).toBe(
      "The file could not be read as UTF-8 text. Save it as DXF R2007 or later and try again.",
    );
    expect(store.canUndo()).toBe(false);
  });

  it("reports any other read failure with its cause", async () => {
    const store = createDrawingStore(emptyDrawing());
    const failure = new Error("permission denied");
    const app = makeMockApp({ importTextFile: () => Promise.reject(failure) });
    const error: unknown = await importSurvey(app, store, () => Promise.resolve(SVY21)).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).message).toBe("The file could not be read.");
    expect((error as ImportError).cause).toBe(failure);
  });

  it("sets the CRS of an empty drawing from the file CRS", async () => {
    const store = createDrawingStore(emptyDrawing());
    const { app, importTextFile } = appPicking(TWO_LINES);
    const ask = vi.fn<(read: ReadDxfResult, fileName: string) => Promise<PlaceOptions | null>>(() =>
      Promise.resolve(SVY21),
    );
    const result = await importSurvey(app, store, ask);
    expect(result).toEqual({ imported: 2, skipped: {} });
    expect(importTextFile).toHaveBeenCalledWith({ description: "DXF", extensions: ["dxf"] });
    expect(ask.mock.calls[0]?.[0].units).toBe("m");
    expect(ask.mock.calls[0]?.[1]).toBe("survey.dxf");
    const d = store.get();
    expect(d.crs).toEqual({ kind: "epsg", code: 3414 });
    expect(d.reference?.crs).toEqual({ kind: "epsg", code: 3414 });
    expect(d.reference?.fileCrs).toEqual({ kind: "epsg", code: 3414 });
    expect(d.reference?.approximate).toBe(false);
    expect(d.reference?.entities).toHaveLength(2);
    expect(store.undoLabel()).toBe("Import survey");
    store.undo();
    expect(store.get().crs).toBeNull();
    expect(store.get().reference).toBeNull();
  });

  it("names the survey as the user chose", async () => {
    const store = createDrawingStore(emptyDrawing());
    const { app } = appPicking(TWO_LINES);
    await importSurvey(app, store, () => Promise.resolve({ ...SVY21, name: "Lot 12 survey" }));
    expect(store.get().reference?.fileName).toBe("Lot 12 survey");
  });

  it("keeps the CRS of a drawing that has entities", async () => {
    const withLine = addEntities(emptyDrawing(), [
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [1, 0] },
    ]).drawing;
    const store = createDrawingStore(withLine);
    const { app } = appPicking(TWO_LINES);
    await importSurvey(app, store, () => Promise.resolve(SVY21));
    expect(store.get().crs).toBeNull();
    expect(store.get().reference?.crs).toEqual({ kind: "epsg", code: 3414 });
  });

  it("gives a drawing without objects the file CRS, even when it has a CRS (spec 6.8.2)", async () => {
    const store = createDrawingStore({ ...emptyDrawing(), crs: { kind: "epsg", code: 32648 } });
    const { app } = appPicking(TWO_LINES);
    await importSurvey(app, store, () => Promise.resolve({ ...SVY21, drawingCrs: null }));
    const ref = store.get().reference;
    expect(store.get().crs).toEqual({ kind: "epsg", code: 3414 });
    expect(ref?.crs).toEqual({ kind: "epsg", code: 3414 });
    expect(ref?.fileCrs).toEqual({ kind: "epsg", code: 3414 });
    expect(ref?.approximate).toBe(false);
    store.undo();
    expect(store.get().crs).toEqual({ kind: "epsg", code: 32648 });
  });

  it("reprojects into the CRS of a drawing that has entities, keeping that CRS", async () => {
    const withLine = addEntities({ ...emptyDrawing(), crs: { kind: "epsg", code: 32648 } }, [
      { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [1, 0] },
    ]).drawing;
    const store = createDrawingStore(withLine);
    const { app } = appPicking(TWO_LINES);
    await importSurvey(app, store, () => Promise.resolve(SVY21));
    const d = store.get();
    expect(d.crs).toEqual({ kind: "epsg", code: 32648 });
    expect(d.entities).toBe(withLine.entities);
    expect(d.reference?.crs).toEqual({ kind: "epsg", code: 32648 });
    expect(d.reference?.fileCrs).toEqual({ kind: "epsg", code: 3414 });
    expect(d.reference?.approximate).toBe(true);
    const line = d.reference?.entities[0];
    // SVY21 (30000, 30000) is about 103.8513 E, 1.2876 N: UTM 48N easting ~372 km.
    expect(line?.type === "line" ? line.a[0] : 0).toBeGreaterThan(370000);
    expect(line?.type === "line" ? line.a[0] : 0).toBeLessThan(375000);
  });

  it("replaces the previous reference in one undoable step", async () => {
    const store = createDrawingStore(emptyDrawing());
    const { app } = appPicking(TWO_LINES, ONE_LINE_MM);
    await importSurvey(app, store, () => Promise.resolve(SVY21));
    const first = store.get().reference;
    const result = await importSurvey(app, store, () =>
      Promise.resolve({ ...SVY21, units: "mm" as const }),
    );
    expect(result?.imported).toBe(1);
    const second = store.get().reference;
    expect(second?.layers.map((l) => l.name)).toEqual(["C"]);
    expect(second?.units).toBe("mm");
    expect(store.undoLabel()).toBe("Import survey");
    store.undo();
    expect(store.get().reference).toBe(first);
  });
});

describe("reloadSurvey", () => {
  async function imported(): Promise<{
    store: ReturnType<typeof createDrawingStore>;
    first: Drawing;
  }> {
    const store = createDrawingStore(emptyDrawing());
    const { app } = appPicking(ONE_LINE_MM);
    await importSurvey(app, store, () =>
      Promise.resolve({
        ...SVY21,
        units: "mm",
        placement: { kind: "local", easting: 30000, northing: 30000, rotationDeg: 0 },
      }),
    );
    return { store, first: store.get() };
  }

  it("returns false without a reference", async () => {
    const store = createDrawingStore(emptyDrawing());
    const { app, importTextFile } = appPicking(TWO_LINES);
    await expect(reloadSurvey(app, store)).resolves.toBe(false);
    expect(importTextFile).not.toHaveBeenCalled();
  });

  it("returns false and changes nothing when the file pick is cancelled", async () => {
    const { store, first } = await imported();
    const { app } = appPicking(null);
    await expect(reloadSurvey(app, store)).resolves.toBe(false);
    expect(store.get()).toBe(first);
  });

  it("re-reads the file with the stored units, placement and CRS", async () => {
    const { store } = await imported();
    store.setUntracked((d) =>
      d.reference
        ? {
            ...d,
            reference: {
              ...d.reference,
              layers: d.reference.layers.map((l) => ({ ...l, on: false })),
            },
          }
        : d,
    );
    const { app, importTextFile } = appPicking(minimalDxf(lineGroups([0, 0], [2000, 0], "C"), 4));
    await expect(reloadSurvey(app, store)).resolves.toBe(true);
    expect(importTextFile).toHaveBeenCalledWith({
      description: "DXF",
      extensions: ["dxf"],
    });
    const ref = store.get().reference;
    expect(ref?.units).toBe("mm");
    expect(ref?.placement).toEqual({
      kind: "local",
      easting: 30000,
      northing: 30000,
      rotationDeg: 0,
    });
    expect(ref?.layers).toEqual([{ name: "C", color: { aci: 7, trueColor: null }, on: false }]);
    const line = ref?.entities[0];
    expect(line?.type).toBe("line");
    if (line?.type !== "line") return;
    expect(line.a[0]).toBeCloseTo(30000, 6);
    expect(line.b[0]).toBeCloseTo(30002, 6);
    expect(store.undoLabel()).toBe("Reload survey");
  });
});
