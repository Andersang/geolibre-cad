/**
 * End-to-end export in Chromium: the real plugin on a real MapLibre map exports Parcels, Roads and
 * a raster image through the panel; the zip is checked with ezdxf (DXF), the browser's JPEG
 * decoder (image size and alignment) and pyproj (expected local coordinates), and the map must be
 * left as the user had it.
 */

import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import type { HarnessSnapshot } from "../examples/e2e/main";
import {
  MARKER_LNG_LAT,
  MARKER_SIDE_PX,
  RASTER_BOX,
  RASTER_SIZE,
  SELECTED_RING,
} from "../examples/e2e/scene";
import { runDxfCheck } from "../tests/roundtrip/run-python";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PYTHON = process.env.GCE_PYTHON ?? resolve(REPO_ROOT, "../.tools/pyenv/bin/python");

/** The CRS auto-UTM must pick for the Singapore fixtures. */
const UTM_48N = 32648;
/** The typed base point, in UTM 48N metres, and the rotation in degrees. */
const BASE = { easting: 372000, northing: 142500, rotationDeg: 15 };
/** Ground size of one image pixel, in metres (and drawing units: the units are metres). */
const PIXEL_SIZE = 1;
/** The outer ring of the Lot 1 parcel in the fixture, without the closing vertex. */
const LOT1_VERTICES: readonly [number, number][] = [
  [103.85, 1.29],
  [103.851, 1.29],
  [103.851, 1.291],
  [103.85, 1.291],
];
/** The first road of the fixture, Jalan Besar. */
const JALAN_BESAR: readonly [number, number][] = [
  [103.85, 1.292],
  [103.853, 1.2925],
];

type Xy = [number, number];

/** Projects lon/lat positions to EPSG:32648 with pyproj, independently of the plugin's proj4. */
function projectUtm(lngLats: readonly (readonly [number, number])[]): Xy[] {
  const script = [
    "import json, sys",
    "from pyproj import Transformer",
    `t = Transformer.from_crs(4326, ${String(UTM_48N)}, always_xy=True)`,
    "print(json.dumps([list(t.transform(x, y)) for x, y in json.load(sys.stdin)]))",
  ].join("\n");
  const run = spawnSync(PYTHON, ["-c", script], { input: JSON.stringify(lngLats) });
  if (run.status !== 0) throw new Error(`pyproj failed: ${run.stderr.toString()}`);
  return JSON.parse(run.stdout.toString()) as Xy[];
}

/**
 * Local CAD coordinates per the spec (§6.4): translate by −base point, then rotate
 * counter-clockwise by the rotation; units are metres.
 */
function toLocal(lngLats: readonly (readonly [number, number])[]): Xy[] {
  const theta = (BASE.rotationDeg * Math.PI) / 180;
  return projectUtm(lngLats).map(([e, n]) => {
    const dx = e - BASE.easting;
    const dy = n - BASE.northing;
    return [
      dx * Math.cos(theta) - dy * Math.sin(theta),
      dx * Math.sin(theta) + dy * Math.cos(theta),
    ];
  });
}

/** The camera rounded so float noise from `jumpTo` does not count as a change. */
function rounded(snapshot: HarnessSnapshot): HarnessSnapshot {
  const r = (v: number): number => Math.round(v * 1e9) / 1e9;
  const { center, zoom, bearing, pitch } = snapshot.camera;
  return {
    ...snapshot,
    camera: {
      center: [r(center[0]), r(center[1])],
      zoom: r(zoom),
      bearing: r(bearing),
      pitch: r(pitch),
    },
  };
}

/** Reads the harness map state. */
async function snapshot(page: Page): Promise<HarnessSnapshot> {
  return rounded(
    await page.evaluate(() => {
      if (!window.gceHarness) throw new Error("harness not ready");
      return window.gceHarness.snapshot();
    }),
  );
}

/** Types a value into an input and leaves it, so its `change` event fires. */
async function enter(input: Locator, value: string): Promise<void> {
  await input.fill(value);
  await input.blur();
}

/** Size and red-marker centroid of a decoded image, measured by the browser's own decoder. */
interface DecodedImage {
  width: number;
  height: number;
  /** Count and centroid (pixel-centre indices) of the strongly red pixels. */
  red: { count: number; col: number; row: number };
}

/** Decodes image bytes in the page and finds the red marker. */
async function decode(page: Page, bytes: Uint8Array): Promise<DecodedImage> {
  return page.evaluate(async (base64) => {
    const binary = atob(base64);
    const data = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2D canvas");
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let count = 0;
    let sumCol = 0;
    let sumRow = 0;
    for (let row = 0; row < bitmap.height; row++) {
      for (let col = 0; col < bitmap.width; col++) {
        const i = (row * bitmap.width + col) * 4;
        const [r = 0, g = 0, b = 0] = [pixels[i], pixels[i + 1], pixels[i + 2]];
        if (r > 180 && g < 90 && b < 90) {
          count += 1;
          sumCol += col;
          sumRow += row;
        }
      }
    }
    return {
      width: bitmap.width,
      height: bitmap.height,
      red: { count, col: sumCol / count, row: sumRow / count },
    };
  }, Buffer.from(bytes).toString("base64"));
}

test("exports parcels, roads and a raster image through the panel", async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
  });
  await page.goto("/");
  await page.waitForFunction(() => window.gceHarness?.ready === true, undefined, {
    timeout: 30_000,
  });

  await page.getByRole("button", { name: "Open CAD panel" }).click();
  const panel = page.locator(".gce-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("tab", { name: "Export" }).click();

  // Layers: Parcels with metadata, Roads labelled by name; Trees (hidden on the map) stays off.
  const layerRow = (name: string): Locator =>
    panel.locator("[data-gce-layer]").filter({ has: page.getByText(name, { exact: true }) });
  await layerRow("Parcels").locator('input[name="include"]').check();
  await layerRow("Parcels").locator('input[name="metadata"]').check();
  await layerRow("Roads").locator('input[name="include"]').check();
  await layerRow("Roads").locator('select[name="labelField"]').selectOption("name");
  await expect(layerRow("Trees").locator('input[name="include"]')).not.toBeChecked();

  // Images: the Grid raster as JPEG, quality 80, 1 m/px.
  const imageRow = panel
    .locator("[data-gce-image]")
    .filter({ has: page.getByText("Grid", { exact: true }) });
  await imageRow.locator('input[name="include"]').check();
  await imageRow.locator('select[name="format"]').selectOption("jpeg");
  await enter(imageRow.locator('input[name="quality"]'), "80");
  await enter(imageRow.locator('input[name="metersPerPixel"]'), String(PIXEL_SIZE));

  // Site: the preselected polygon. Coordinates: typed base point, rotated 15°.
  await panel.locator('select[name="boundary"]').selectOption("selected");
  await panel.locator('select[name="basePointMode"]').selectOption("typed");
  await enter(panel.locator('input[name="easting"]'), String(BASE.easting));
  await enter(panel.locator('input[name="northing"]'), String(BASE.northing));
  await enter(panel.locator('input[name="rotation"]'), String(BASE.rotationDeg));
  await expect(panel.locator(".gce-crs-note")).toContainText(`EPSG:${String(UTM_48N)}`);

  // The plan the panel shows, and the same plan computed here from the selected polygon.
  const ring = toLocal(SELECTED_RING);
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const origin: Xy = [Math.min(...xs), Math.min(...ys)];
  const width = Math.ceil((Math.max(...xs) - origin[0]) / PIXEL_SIZE);
  const height = Math.ceil((Math.max(...ys) - origin[1]) / PIXEL_SIZE);
  const sizeText = (await imageRow.locator(".gce-size").textContent()) ?? "";
  const shown = /^(\d+) × (\d+) px/.exec(sizeText);
  expect(shown, sizeText).not.toBeNull();
  const planned = { width: Number(shown?.[1]), height: Number(shown?.[2]) };
  expect(planned).toEqual({ width, height });

  const before = await snapshot(page);
  expect(before.camera.bearing).not.toBe(0);
  expect(Object.values(before.appVisibility)).toContain(false);

  const downloading = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Export…" }).click();
  const download = await downloading;
  await expect(panel.locator(".gce-result")).toHaveText(/^Saved site_\d{4}-\d{2}-\d{2}\.zip\.$/);
  expect(download.suggestedFilename()).toMatch(/^site_\d{4}-\d{2}-\d{2}\.zip$/);

  // The map is back as the user had it: camera, app layers and every style layer.
  await expect.poll(() => snapshot(page), { timeout: 2000 }).toEqual(before);
  // And it stays that way: no late frame from the export changes it again.
  await page.waitForTimeout(500);
  expect(await snapshot(page)).toEqual(before);

  const zipPath = await download.path();
  const entries = unzipSync(new Uint8Array(await readFile(zipPath)));
  expect(Object.keys(entries).sort()).toEqual([
    "README.txt",
    "images/grid.jgw",
    "images/grid.jpg",
    "site.cad-origin.json",
    "site.dxf",
    "site.prj",
  ]);
  const entry = (name: string): Uint8Array => {
    const bytes = entries[name];
    if (!bytes) throw new Error(`missing ${name}`);
    return bytes;
  };

  // DXF: layers, a Lot 1 vertex, Jalan Besar, its label and the image, checked by ezdxf.
  // The block of a clipped polygon is inserted at its ring's first vertex. polygon-clipping (used
  // by the plugin to clip to the boundary) emits each output ring starting at its leftmost vertex
  // (lowest local x, then lowest y), so that is the expected insert point; if the clipper's ring
  // order ever changes, update `insertAt`. The block outline, relative to the insert point, is
  // checked too, so together they pin all of Lot 1 whatever vertex is first.
  const lot1 = toLocal(LOT1_VERTICES);
  const insertAt = lot1.reduce((left, p) => (p[0] < left[0] ? p : left));
  const road = toLocal(JALAN_BESAR);
  const expected = {
    insunits: 6,
    tolerance: 0.001,
    layers: {
      Parcels: {},
      Roads: {},
      "Roads-TEXT": {},
      BOUNDARY: {},
      "00_REFERENCE": {},
      IMAGES: {},
    },
    entities: [
      {
        type: "INSERT",
        layer: "Parcels",
        block: "F_Parcels_1",
        points: [insertAt],
        attribs: { NAME: "Lot 1" },
      },
      { type: "LWPOLYLINE", layer: "Roads", points: road },
      { type: "TEXT", layer: "Roads-TEXT", text: "Jalan Besar" },
      {
        type: "IMAGE",
        layer: "IMAGES",
        points: [origin],
        image: { path: "images/grid.jpg", width: width * PIXEL_SIZE, height: height * PIXEL_SIZE },
      },
    ],
    blocks: {
      F_Parcels_1: {
        attdefs: { NAME: true, AREA: true, GL_ID: true },
        entities: [
          {
            type: "LWPOLYLINE",
            layer: "Parcels",
            closed: true,
            points: lot1.map(([x, y]) => [x - insertAt[0], y - insertAt[1]]),
          },
        ],
      },
    },
  };
  const dxfPath = testInfo.outputPath("site.dxf");
  const expectedPath = testInfo.outputPath("expected.json");
  await writeFile(dxfPath, entry("site.dxf"));
  await writeFile(expectedPath, JSON.stringify(expected, null, 2));
  const check = await runDxfCheck(dxfPath, expectedPath);
  expect(check.ok, check.report).toBe(true);
  // The hidden, unticked Trees layer is nowhere in the DXF: no layer entry, no entity on it.
  const dxfLines = strFromU8(entry("site.dxf")).split(/\r?\n/);
  const treesRefs = dxfLines.filter(
    (value, i) => value.trim() === "Trees" && ["2", "8"].includes(dxfLines[i - 1]?.trim() ?? ""),
  );
  expect(treesRefs).toEqual([]);

  // JPEG: decodes to the planned size, and the marker sits where the world file says.
  const jpeg = entry("images/grid.jpg");
  expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  const image = await decode(page, jpeg);
  expect({ width: image.width, height: image.height }).toEqual(planned);
  // World file lines: A (x pixel size), D, B (rotation terms), E (y pixel size), C, F (centre of
  // the top-left pixel). C and F must match the box computed here from the selected polygon.
  const [a = NaN, d = NaN, b = NaN, e = NaN, c = NaN, f = NaN] = strFromU8(entry("images/grid.jgw"))
    .trim()
    .split("\n")
    .map(Number);
  expect(a).toBeCloseTo(PIXEL_SIZE, 9);
  expect(e).toBeCloseTo(-PIXEL_SIZE, 9);
  expect(d).toBe(0);
  expect(b).toBe(0);
  expect(Math.abs(c - (origin[0] + a / 2))).toBeLessThanOrEqual(0.001);
  expect(Math.abs(f - (origin[1] + height * PIXEL_SIZE - Math.abs(e) / 2))).toBeLessThanOrEqual(
    0.001,
  );
  const [marker = [0, 0] as Xy] = toLocal([MARKER_LNG_LAT]);
  const predicted = { col: (marker[0] - c) / a, row: (marker[1] - f) / e };
  // The red pixels are the marker alone (no vector layer leaked into the capture): their count
  // is the marker's ground area in output pixels, within 25%.
  const [west, south, east, north] = RASTER_BOX;
  const [w, e2, s2, n2] = projectUtm([
    [west, MARKER_LNG_LAT[1]],
    [east, MARKER_LNG_LAT[1]],
    [MARKER_LNG_LAT[0], south],
    [MARKER_LNG_LAT[0], north],
  ]);
  const distance = (p: Xy = [0, 0], q: Xy = [0, 0]): number => Math.hypot(q[0] - p[0], q[1] - p[1]);
  const markerArea =
    ((distance(w, e2) / RASTER_SIZE.width) *
      MARKER_SIDE_PX *
      ((distance(s2, n2) / RASTER_SIZE.height) * MARKER_SIDE_PX)) /
    PIXEL_SIZE ** 2;
  expect(image.red.count).toBeGreaterThanOrEqual(markerArea * 0.75);
  expect(image.red.count).toBeLessThanOrEqual(markerArea * 1.25);
  expect(Math.abs(image.red.col - predicted.col)).toBeLessThanOrEqual(2);
  expect(Math.abs(image.red.row - predicted.row)).toBeLessThanOrEqual(2);

  expect(pageErrors).toEqual([]);
});
