// @vitest-environment jsdom
import { strFromU8, unzipSync } from "fflate";
import type { Feature } from "geojson";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addEntities, emptyDrawing } from "../../src/core/draw/model";
import { defaultImageOptions, defaultSettings } from "../../src/core/settings";
import type { ExportSettings } from "../../src/core/types";
import type { HostApp, HostLayerSummary } from "../../src/host/app-types";
import {
  EmptyCaptureError,
  type CaptureRasterInput,
  type CaptureResult,
} from "../../src/host/capture-raster";
import { runExport } from "../../src/host/run-export";
import { saveFile } from "../../src/host/save";
import { BY_LAYER } from "../helpers/draw-fixtures";
import { makeMockApp } from "../helpers/mock-app";

const NOW = (): Date => new Date(2026, 11, 19, 9, 0);

const roads: Feature[] = [
  {
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: [
        [103.85, 1.29],
        [103.851, 1.291],
      ],
    },
    properties: { name: "Main" },
  },
];

const layers: HostLayerSummary[] = [
  { id: "roads", name: "Roads", type: "geojson", visible: true, opacity: 1 },
  { id: "ortho", name: "Aerial 2024", type: "cog", visible: true, opacity: 1 },
];

function app(overrides: Partial<HostApp> = {}): HostApp {
  return makeMockApp({
    listLayers: () => layers,
    getLayerFeatures: (id) => (id === "roads" ? roads : []),
    ...overrides,
  });
}

function settings(): ExportSettings {
  return {
    ...defaultSettings(),
    layers: {
      roads: {
        include: true,
        labelField: null,
        heightField: null,
        metadata: false,
        metadataFields: "all",
        pointMode: "block",
        keepMapColours: true,
        export3d: true,
      },
    },
    images: {
      ortho: { ...defaultImageOptions(), include: true, format: "jpeg", metersPerPixel: 1 },
    },
  };
}

const capture = vi.fn((input: CaptureRasterInput): Promise<CaptureResult> =>
  Promise.resolve({
    image: {
      width: input.plan.widthPx,
      height: input.plan.heightPx,
      data: new Uint8ClampedArray(input.plan.widthPx * input.plan.heightPx * 4),
    },
    metersPerPixel: 1.2,
    warnings: ["Aerial 2024 was captured at 1.2 m/px instead of 1 m/px"],
  }),
);
const encode = vi.fn(() => Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff])));

/** The file name (group code 1) of the IMAGEDEF object in DXF text. */
function imageDefPath(dxf: string): string | undefined {
  const lines = dxf.split(/\r?\n/).map((line) => line.trim());
  const start = lines.findIndex((line, i) => line === "0" && lines[i + 1] === "IMAGEDEF");
  for (let i = start + 2; start >= 0 && i < lines.length - 1 && lines[i] !== "0"; i += 2) {
    if (lines[i] === "1") return lines[i + 1];
  }
  return undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
  capture.mockClear();
  encode.mockClear();
});

describe("runExport", () => {
  it("saves one zip holding the ticked files and reports capture warnings", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("/tmp/site.zip"),
    );
    const progress: string[] = [];
    const result = await runExport(app({ saveBinaryFile }), settings(), {
      now: NOW,
      capture,
      encode,
      onProgress: (msg) => progress.push(msg),
    });

    expect(result.saved).toBe(true);
    expect(result.fileName).toBe("site_2026-12-19.zip");
    expect(saveBinaryFile).toHaveBeenCalledTimes(1);
    const [name, data, options] = saveBinaryFile.mock.calls[0] ?? [];
    expect(name).toBe("site_2026-12-19.zip");
    expect(options).toEqual({
      description: "Zip archive",
      extensions: ["zip"],
      mimeType: "application/zip",
      promptName: true,
    });
    const entries = unzipSync(data as Uint8Array);
    expect(Object.keys(entries).sort()).toEqual([
      "README.txt",
      "images/aerial-2024.jgw",
      "images/aerial-2024.jpg",
      "site.cad-origin.json",
      "site.dxf",
      "site.prj",
    ]);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(result.warnings).toEqual(["Aerial 2024 was captured at 1.2 m/px instead of 1 m/px"]);
    const readme = strFromU8(entries["README.txt"] ?? new Uint8Array());
    expect(readme).toContain("Aerial 2024 was captured at 1.2 m/px instead of 1 m/px");
    expect(progress.length).toBeGreaterThan(0);
  });

  it("references each image in the DXF by its zip entry path", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("x"),
    );
    await runExport(app({ saveBinaryFile }), settings(), { now: NOW, capture, encode });
    const entries = unzipSync(saveBinaryFile.mock.calls[0]?.[1] as Uint8Array);
    const ref = imageDefPath(strFromU8(entries["site.dxf"] ?? new Uint8Array()));
    expect(ref).toBe("images/aerial-2024.jpg");
    expect(Object.keys(entries)).toContain(ref);
  });

  it("puts scene skip lines in the README and the warnings", async () => {
    const broken: Feature[] = [
      ...roads,
      { type: "Feature", geometry: { type: "LineString", coordinates: [] }, properties: {} },
    ];
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("x"),
    );
    const s = { ...settings(), images: {} };
    const result = await runExport(
      app({ saveBinaryFile, getLayerFeatures: (id) => (id === "roads" ? broken : []) }),
      s,
      { now: NOW, capture, encode },
    );
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/^Skipped 1 features in Roads/);
    const entries = unzipSync(saveBinaryFile.mock.calls[0]?.[1] as Uint8Array);
    expect(strFromU8(entries["README.txt"] ?? new Uint8Array())).toContain(result.warnings[0]);
  });

  it("lists visible unexportable layers in the README and the warnings", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("x"),
    );
    const withTiles: HostLayerSummary[] = [
      ...layers,
      { id: "tiles", name: "Buildings", type: "vector-tiles", visible: true, opacity: 1 },
      { id: "cloud", name: "Scan", type: "lidar", visible: false, opacity: 1 },
    ];
    const result = await runExport(
      app({ saveBinaryFile, listLayers: () => withTiles }),
      { ...settings(), images: {} },
      { now: NOW, capture, encode },
    );
    const line = "Not exported: Buildings (vector-tiles layers can't be exported yet)";
    expect(result.warnings).toEqual([line]);
    const entries = unzipSync(saveBinaryFile.mock.calls[0]?.[1] as Uint8Array);
    expect(strFromU8(entries["README.txt"] ?? new Uint8Array())).toContain(line);
  });

  it("skips ticked images on the globe and says so", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("x"),
    );
    const result = await runExport(
      app({ saveBinaryFile, getMapProjection: () => "globe" }),
      settings(),
      { now: NOW, capture, encode },
    );
    expect(capture).not.toHaveBeenCalled();
    expect(result.warnings).toEqual([
      "Images skipped: image export needs the flat 2D Web Mercator map. " +
        "Switch the map to 2D Web Mercator and export again.",
    ]);
    const entries = unzipSync(saveBinaryFile.mock.calls[0]?.[1] as Uint8Array);
    expect(Object.keys(entries).some((name) => name.startsWith("images/"))).toBe(false);
    expect(Object.keys(entries)).toContain("site.dxf");
  });

  it("reports a cancelled save dialog without throwing", async () => {
    const saveBinaryFile = vi.fn(() => Promise.resolve(null));
    const result = await runExport(app({ saveBinaryFile }), settings(), {
      now: NOW,
      capture,
      encode,
    });
    expect(result).toMatchObject({ saved: false, fileName: "site_2026-12-19.zip" });
  });

  it("falls back to a download link without saveBinaryFile", async () => {
    const createObjectURL = vi.fn(() => "blob:gce-test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
      // jsdom does not navigate.
    });
    const result = await runExport(app(), settings(), { now: NOW, capture, encode });
    expect(result.saved).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("site_2026-12-19.zip");
    await vi.waitFor(() => {
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:gce-test");
    });
    expect(document.querySelector("a[download]")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("stops with an AbortError when cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const saveBinaryFile = vi.fn(() => Promise.resolve("x"));
    await expect(
      runExport(app({ saveBinaryFile }), settings(), {
        now: NOW,
        capture,
        encode,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(saveBinaryFile).not.toHaveBeenCalled();
  });

  it("chooses the UTM zone from the ticked layers", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("x"),
    );
    await runExport(app({ saveBinaryFile }), { ...settings(), images: {} }, { now: NOW });
    const entries = unzipSync(saveBinaryFile.mock.calls[0]?.[1] as Uint8Array);
    const origin = JSON.parse(strFromU8(entries["site.cad-origin.json"] ?? new Uint8Array())) as {
      epsg: number;
    };
    expect(origin.epsg).toBe(32648);
  });
});

describe("saveFile", () => {
  it("returns false when the host dialog is cancelled", async () => {
    const host = makeMockApp({ saveBinaryFile: () => Promise.resolve(null) });
    await expect(saveFile(host, "a.zip", new Uint8Array([1]))).resolves.toBe(false);
  });
});

describe("runExport: image with an empty extent (M6)", () => {
  it("skips that image with a warning and carries on with the rest", async () => {
    const dot: Feature[] = [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [103.85, 1.29] },
        properties: {},
      },
    ];
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("/tmp/site.zip"),
    );
    const result = await runExport(
      app({ getLayerFeatures: () => dot, saveBinaryFile }),
      settings(),
      { now: NOW, capture, encode },
    );
    expect(result.saved).toBe(true);
    expect(capture).not.toHaveBeenCalled();
    expect(result.warnings).toEqual(["Aerial 2024 skipped: the image extent is empty"]);
    const [, data] = saveBinaryFile.mock.calls[0] ?? [];
    const entries = unzipSync(data as Uint8Array);
    expect(Object.keys(entries).sort()).toEqual([
      "README.txt",
      "site.cad-origin.json",
      "site.dxf",
      "site.prj",
    ]);
    expect(strFromU8(entries["README.txt"] ?? new Uint8Array())).toContain(
      "Aerial 2024 skipped: the image extent is empty",
    );
  });
});

describe("runExport: an image that comes out empty", () => {
  it("leaves the image out, notes it and still writes the DXF", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("/tmp/site.zip"),
    );
    const empty = vi.fn(() => Promise.reject(new EmptyCaptureError()));
    const result = await runExport(app({ saveBinaryFile }), settings(), {
      now: NOW,
      capture: empty,
      encode,
    });
    const note =
      "The Aerial 2024 image came out empty and was left out. " +
      "Check that the layer is visible, wait for the map to finish loading, and export again.";
    expect(result.saved).toBe(true);
    expect(result.warnings).toEqual([note]);
    expect(encode).not.toHaveBeenCalled();
    const entries = unzipSync(saveBinaryFile.mock.calls[0]?.[1] as Uint8Array);
    expect(Object.keys(entries).sort()).toEqual([
      "README.txt",
      "site.cad-origin.json",
      "site.dxf",
      "site.prj",
    ]);
    const dxf = strFromU8(entries["site.dxf"] ?? new Uint8Array());
    expect(dxf).toContain("LWPOLYLINE");
    expect(imageDefPath(dxf)).toBeUndefined();
    expect(strFromU8(entries["README.txt"] ?? new Uint8Array())).toContain(note);
  });

  it("still stops the export on any other capture error", async () => {
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("/tmp/site.zip"),
    );
    const failing = vi.fn(() => Promise.reject(new Error("Map did not finish rendering")));
    await expect(
      runExport(app({ saveBinaryFile }), settings(), { now: NOW, capture: failing, encode }),
    ).rejects.toThrow("Map did not finish rendering");
    expect(saveBinaryFile).not.toHaveBeenCalled();
  });
});

describe("runExport: the drawing as the only ticked content", () => {
  it("plans ticked images over the drawing's extent", async () => {
    const { drawing } = addEntities({ ...emptyDrawing(), crs: { kind: "epsg", code: 32648 } }, [
      { layer: "0", style: BY_LAYER, type: "line", a: [372000, 142500], b: [372040, 142530] },
    ]);
    const saveBinaryFile = vi.fn<NonNullable<HostApp["saveBinaryFile"]>>(() =>
      Promise.resolve("/tmp/site.zip"),
    );
    const result = await runExport(
      app({ saveBinaryFile }),
      { ...settings(), layers: {}, crs: { kind: "epsg", code: 32648 } },
      { now: NOW, capture, encode, drawing },
    );
    expect(result.saved).toBe(true);
    const plan = capture.mock.calls.at(-1)?.[0].plan;
    if (!plan) throw new Error("no image captured");
    // Units m, no base point: local coordinates are UTM metres; the plan covers the line (to
    // 1 µm: the extent goes through lon/lat and back).
    const [x, y] = plan.localOrigin;
    expect(x).toBeLessThanOrEqual(372000 + 1e-6);
    expect(x).toBeGreaterThan(371999);
    expect(y).toBeLessThanOrEqual(142500 + 1e-6);
    expect(y).toBeGreaterThan(142499);
    expect(x + plan.widthPx * plan.pixelSize).toBeGreaterThanOrEqual(372040 - 1e-6);
    expect(y + plan.heightPx * plan.pixelSize).toBeGreaterThanOrEqual(142530 - 1e-6);
  });
});
