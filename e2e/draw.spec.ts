/**
 * End-to-end drawing in Chromium: the real plugin on a real MapLibre map draws a line from a
 * click and a typed polar entry, a circle, an offset and an aligned dimension through the panel's
 * tools, command line and map clicks; the drawing survives a project save and reload; the export
 * is checked with ezdxf; a survey DXF is imported and snapped to, and so is a GeoLibre layer;
 * hiding a CAD layer through the host hides its MapLibre layers; Esc gives the map its mouse
 * handling back; and a drawn line is selected by clicking it and erased with Delete.
 */

import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { DRAW_CAMERA, PROJECT_STATE_KEY } from "../examples/e2e/scene";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PYTHON = process.env.GCE_PYTHON ?? resolve(REPO_ROOT, "../.tools/pyenv/bin/python");
const SURVEY_PATH = resolve(REPO_ROOT, "tests/fixtures/import/survey-r2018.dxf");

/** The drawing CRS: UTM zone 48N. */
const UTM_48N = 32648;
/** The survey file's CRS: SVY21. */
const SVY21 = 3414;
/** Tolerance of exact results at projected coordinates (global constraints). */
const EXACT_M = 1e-6;
/** Tolerance of a snapped point: the snap returns the survey vertex itself. */
const SNAP_EXACT_M = 1e-9;
/** The survey's north-east corner, in SVY21 metres: the end of two survey lines. */
const SURVEY_CORNER: Xy = [30040, 30030];
/** Where the first line starts, in pixels from the map's centre. */
const LINE_START_PX: Xy = [-150, 100];
/** Where the circle's centre is, in pixels from the map's centre. */
const CIRCLE_PX: Xy = [150, 100];

type Xy = [number, number];

/** The drawing entities the test reads back (a subset of the plugin's drawing model). */
type Entity =
  | { id: string; layer: string; type: "line"; a: Xy; b: Xy }
  | { id: string; layer: string; type: "circle"; c: Xy; r: number }
  | { id: string; layer: string; type: "dimension"; dim: { kind: string; p1: Xy; p2: Xy } }
  | { id: string; layer: string; type: "polyline" | "arc" | "text" };

/** The plugin's project state, as far as the test reads it. */
interface ProjectState {
  drawing: {
    crs: unknown;
    layers: { name: string; on: boolean }[];
    entities: Entity[];
    reference: { crs: unknown; approximate: boolean; entities: Entity[] } | null;
  };
}

/** What the inline ezdxf check reports about the exported DXF. */
interface DxfSummary {
  insunits: number;
  /** Audit errors and fixes. */
  audit: string[];
  /** `[x1, y1, x2, y2]` of every LINE. */
  lines: [number, number, number, number][];
  /** `[cx, cy, r]` of every CIRCLE. */
  circles: [number, number, number][];
  /** `get_measurement()` of every DIMENSION. */
  dimensions: number[];
}

/** Runs a Python snippet with JSON on stdin and parses its JSON output. */
function python(script: string, input: unknown, args: string[] = []): unknown {
  const run = spawnSync(PYTHON, ["-c", script, ...args], { input: JSON.stringify(input) });
  if (run.status !== 0) throw new Error(`python failed: ${run.stderr.toString()}`);
  return JSON.parse(run.stdout.toString()) as unknown;
}

/** Transforms points between EPSG codes with pyproj, independently of the plugin's proj4. */
function transform(from: number, to: number, points: readonly Xy[]): Xy[] {
  return python(
    [
      "import json, sys",
      "from pyproj import Transformer",
      `t = Transformer.from_crs(${String(from)}, ${String(to)}, always_xy=True)`,
      "print(json.dumps([list(t.transform(x, y)) for x, y in json.load(sys.stdin)]))",
    ].join("\n"),
    points,
  ) as Xy[];
}

/** Reads the exported DXF with ezdxf. */
function summarizeDxf(path: string): DxfSummary {
  return python(
    [
      "import json, sys",
      "import ezdxf",
      "doc = ezdxf.readfile(sys.argv[1])",
      "auditor = doc.audit()",
      "msp = doc.modelspace()",
      "print(json.dumps({",
      "    'insunits': doc.header.get('$INSUNITS'),",
      "    'audit': [e.message for e in auditor.errors] + [f.message for f in auditor.fixes],",
      "    'lines': [[e.dxf.start.x, e.dxf.start.y, e.dxf.end.x, e.dxf.end.y]",
      "              for e in msp.query('LINE')],",
      "    'circles': [[e.dxf.center.x, e.dxf.center.y, e.dxf.radius]",
      "                for e in msp.query('CIRCLE')],",
      "    'dimensions': [e.get_measurement() for e in msp.query('DIMENSION')],",
      "}))",
    ].join("\n"),
    null,
    [path],
  ) as DxfSummary;
}

/** Distance of a point from the infinite line through `a` and `b`. */
function lineDistance(p: Xy, a: Xy, b: Xy): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / Math.hypot(dx, dy);
}

/** Waits for the harness after a page load. */
async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => window.gceHarness?.ready === true, undefined, {
    timeout: 30_000,
  });
}

/** Moves the camera and waits until the map has rendered the new view. */
async function jumpTo(page: Page, camera: typeof DRAW_CAMERA): Promise<void> {
  await page.evaluate(
    (cam) =>
      new Promise<void>((done) => {
        const map = window.gceHarness?.map;
        if (!map) throw new Error("harness not ready");
        map.jumpTo(cam);
        map.once("idle", () => {
          done();
        });
        map.triggerRepaint();
      }),
    camera,
  );
}

/** Reads the plugin's project state. */
async function projectState(page: Page): Promise<ProjectState> {
  return page.evaluate(() => {
    if (!window.gceHarness) throw new Error("harness not ready");
    return window.gceHarness.projectState() as ProjectState;
  });
}

/** The page position of a map pixel given relative to the map's centre. */
async function pagePoint(page: Page, fromCentre: Xy): Promise<Xy> {
  const box = await page.locator("#map").boundingBox();
  if (!box) throw new Error("no map box");
  return [box.x + box.width / 2 + fromCentre[0], box.y + box.height / 2 + fromCentre[1]];
}

/** The page position of a lon/lat, offset by some pixels. */
async function pagePointOf(page: Page, lngLat: Xy, offset: Xy = [0, 0]): Promise<Xy> {
  const box = await page.locator("#map").boundingBox();
  if (!box) throw new Error("no map box");
  const p = await page.evaluate((ll) => {
    const map = window.gceHarness?.map;
    if (!map) throw new Error("harness not ready");
    const q = map.project(ll);
    return [q.x, q.y] as Xy;
  }, lngLat);
  return [box.x + p[0] + offset[0], box.y + p[1] + offset[1]];
}

/** Clicks the map at a page position. */
async function click(page: Page, at: Xy): Promise<void> {
  await page.mouse.click(at[0], at[1]);
}

/** Reads whether MapLibre's drag-pan and double-click zoom handlers are on. */
async function handlers(page: Page): Promise<{ dragPan: boolean; doubleClickZoom: boolean }> {
  return page.evaluate(() => {
    const map = window.gceHarness?.map;
    if (!map) throw new Error("harness not ready");
    return { dragPan: map.dragPan.isEnabled(), doubleClickZoom: map.doubleClickZoom.isEnabled() };
  });
}

/** `layout.visibility` of every CAD MapLibre layer of a slug, by layer id. */
async function cadLayerVisibility(page: Page, slug: string): Promise<Record<string, string>> {
  return page.evaluate((prefix) => {
    const map = window.gceHarness?.map;
    if (!map) throw new Error("harness not ready");
    const out: Record<string, string> = {};
    for (const layer of map.getStyle().layers) {
      if (!layer.id.startsWith(prefix)) continue;
      const value: unknown = map.getLayoutProperty(layer.id, "visibility");
      out[layer.id] = typeof value === "string" ? value : "visible";
    }
    return out;
  }, `gcad-${slug}-`);
}

/** Entities of one type. */
function ofType<K extends Entity["type"]>(
  entities: readonly Entity[],
  type: K,
): Extract<Entity, { type: K }>[] {
  return entities.filter((e): e is Extract<Entity, { type: K }> => e.type === type);
}

/** Opens the CAD panel; it opens on the Draw tab. */
async function openPanel(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Open CAD panel" }).click();
  const panel = page.locator(".gce-panel");
  await expect(panel).toBeVisible();
  return panel;
}

test("draws, reloads, exports and imports a survey", async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
  });
  await page.goto("/");
  await ready(page);
  await jumpTo(page, DRAW_CAMERA);

  let panel = await openPanel(page);
  await panel.locator('select[name="drawingCrs"]').selectOption(`epsg:${String(UTM_48N)}`);
  const command = panel.locator('input[name="command"]');
  const prompt = panel.locator(".gce-command-prompt");
  const tool = (name: string): Locator => panel.locator(`button[data-gce-tool="${name}"]`);

  // LINE: a clicked first point, then 12.5 m at 30° typed; the second Enter ends the command.
  await tool("LINE").click();
  await expect(prompt).toHaveText("First point");
  await click(page, await pagePoint(page, LINE_START_PX));
  await expect(prompt).toContainText("Next point");
  await command.fill("@12.5<30");
  await command.press("Enter");
  await command.press("Enter");
  await expect(prompt).toHaveText("");
  const [line] = ofType((await projectState(page)).drawing.entities, "line");
  if (!line) throw new Error("no line drawn");
  const theta = Math.PI / 6;
  expect(Math.abs(line.b[0] - (line.a[0] + 12.5 * Math.cos(theta)))).toBeLessThan(EXACT_M);
  expect(Math.abs(line.b[1] - (line.a[1] + 12.5 * Math.sin(theta)))).toBeLessThan(EXACT_M);

  // CIRCLE: a clicked centre and a typed radius.
  await tool("CIRCLE").click();
  await click(page, await pagePoint(page, CIRCLE_PX));
  await command.fill("7.5");
  await command.press("Enter");
  await expect(prompt).toHaveText("");

  // OFFSET 2 of the line, to the side of a point away from it.
  const [midLngLat, sideLngLat, dimLngLat] = transform(UTM_48N, 4326, [
    [(line.a[0] + line.b[0]) / 2, (line.a[1] + line.b[1]) / 2],
    [
      (line.a[0] + line.b[0]) / 2 - 3 * Math.sin(theta),
      (line.a[1] + line.b[1]) / 2 + 3 * Math.cos(theta),
    ],
    [
      (line.a[0] + line.b[0]) / 2 + 4 * Math.sin(theta),
      (line.a[1] + line.b[1]) / 2 - 4 * Math.cos(theta),
    ],
  ]);
  if (!midLngLat || !sideLngLat || !dimLngLat) throw new Error("pyproj gave too few points");
  await tool("OFFSET").click();
  await expect(prompt).toContainText("Offset distance");
  await command.fill("2");
  await command.press("Enter");
  await expect(prompt).toHaveText("Select object to offset");
  await click(page, await pagePointOf(page, midLngLat));
  await expect(prompt).toHaveText("Side to offset");
  await click(page, await pagePointOf(page, sideLngLat));
  await expect(prompt).toHaveText("Select object to offset");
  await command.press("Enter");
  await expect(prompt).toHaveText("");

  // DIMALIGNED on the line: Enter selects an object, then the dimension line's location.
  await tool("DIMALIGNED").click();
  await expect(prompt).toContainText("First extension line origin");
  await command.press("Enter");
  await expect(prompt).toHaveText("Select object");
  await click(page, await pagePointOf(page, midLngLat));
  await expect(prompt).toHaveText("Dimension line location");
  await click(page, await pagePointOf(page, dimLngLat));
  await expect(prompt).toHaveText("");

  const drawn = await projectState(page);
  const lines = ofType(drawn.drawing.entities, "line");
  const circles = ofType(drawn.drawing.entities, "circle");
  const dims = ofType(drawn.drawing.entities, "dimension");
  expect([lines.length, circles.length, dims.length]).toEqual([2, 1, 1]);
  const offsetLine = lines.find((e) => e.id !== line.id);
  if (!offsetLine) throw new Error("no offset line");
  expect(Math.abs(lineDistance(offsetLine.a, line.a, line.b) - 2)).toBeLessThan(EXACT_M);
  expect(Math.abs(lineDistance(offsetLine.b, line.a, line.b) - 2)).toBeLessThan(EXACT_M);
  expect(circles[0]?.r).toBe(7.5);
  const dim = dims[0]?.dim;
  expect(dim?.kind).toBe("aligned");
  expect(dim?.p1).toEqual(line.a);
  expect(dim?.p2).toEqual(line.b);

  // Save the project, reload the page and reopen it: the same drawing comes back.
  await page.evaluate(
    ([key, state]) => {
      sessionStorage.setItem(key, JSON.stringify(state));
    },
    [PROJECT_STATE_KEY, drawn] as const,
  );
  await page.reload();
  await ready(page);
  const reopened = await projectState(page);
  expect(reopened.drawing.entities).toEqual(drawn.drawing.entities);
  expect(reopened.drawing.crs).toEqual({ kind: "epsg", code: UTM_48N });

  // Export in the drawing CRS, metres, with a typed base point. Of the vector content only the
  // drawing is ticked; the visible Grid raster stays ticked (its default), so the image's area
  // comes from the drawing's extent.
  panel = await openPanel(page);
  await panel.getByRole("tab", { name: "Export" }).click();
  for (const name of ["Parcels", "Roads"]) {
    await panel
      .locator("[data-gce-layer]")
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator('input[name="include"]')
      .uncheck();
  }
  await expect(panel.locator('input[name="drawingInclude"]')).toBeChecked();
  await expect(
    panel
      .locator("[data-gce-image]")
      .filter({ has: page.getByText("Grid", { exact: true }) })
      .locator('input[name="include"]'),
  ).toBeChecked();
  await expect(panel.locator(".gce-crs-note")).toContainText(`EPSG:${String(UTM_48N)}`);
  const base: Xy = [Math.round(line.a[0]), Math.round(line.a[1])];
  await panel.locator('select[name="basePointMode"]').selectOption("typed");
  for (const [name, value] of [
    ["easting", base[0]],
    ["northing", base[1]],
  ] as const) {
    const input = panel.locator(`input[name="${name}"]`);
    await input.fill(String(value));
    await input.blur();
  }
  const downloading = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Export…" }).click();
  const download = await downloading;
  const entries = unzipSync(new Uint8Array(await readFile(await download.path())));
  expect(Object.keys(entries)).toContain("images/grid.png");
  const dxfBytes = entries["site.dxf"];
  if (!dxfBytes) throw new Error("no site.dxf in the export");
  const dxfPath = testInfo.outputPath("site.dxf");
  await writeFile(dxfPath, dxfBytes);
  const dxf = summarizeDxf(dxfPath);
  expect(dxf.audit).toEqual([]);
  // Units are metres (INSUNITS 6), so drawing lengths are exported unchanged.
  expect(dxf.insunits).toBe(6);
  const local = (p: Xy): Xy => [p[0] - base[0], p[1] - base[1]];
  const segment = (l: [number, number, number, number]): [Xy, Xy] => [
    [l[0], l[1]],
    [l[2], l[3]],
  ];
  const exported = dxf.lines.map(segment);
  const main = exported.find(
    ([a]) => Math.hypot(a[0] - local(line.a)[0], a[1] - local(line.a)[1]) < EXACT_M,
  );
  if (!main) throw new Error(`no exported line at the drawn start: ${JSON.stringify(dxf.lines)}`);
  expect(
    Math.abs(Math.hypot(main[1][0] - main[0][0], main[1][1] - main[0][1]) - 12.5),
  ).toBeLessThan(EXACT_M);
  const other = exported.find((l) => l !== main);
  if (!other) throw new Error("no exported offset line");
  for (const p of other) {
    expect(Math.abs(lineDistance(p, main[0], main[1]) - 2)).toBeLessThan(EXACT_M);
  }
  expect(dxf.circles).toHaveLength(1);
  expect(Math.abs((dxf.circles[0]?.[2] ?? NaN) - 7.5)).toBeLessThan(EXACT_M);
  expect(dxf.dimensions).toHaveLength(1);
  expect(Math.abs((dxf.dimensions[0] ?? NaN) - 12.5)).toBeLessThan(EXACT_M);

  // Import the SVY21 survey as drawn into the UTM drawing: it is reprojected and registered.
  await panel.getByRole("tab", { name: "Draw" }).click();
  const surveyText = await readFile(SURVEY_PATH, "utf8");
  await page.evaluate((text) => {
    window.gceHarness?.setImportText(text);
  }, surveyText);
  await panel.getByRole("button", { name: "Import DXF…" }).click();
  const dialog = panel.getByRole("dialog", { name: "Import survey" });
  await dialog.locator('select[name="importCrs"]').selectOption(`epsg:${String(SVY21)}`);
  await expect(dialog.locator('select[name="importPlacement"]')).toHaveValue("as-is");
  await dialog.getByRole("button", { name: "Import" }).click();
  await expect(panel.locator(".gce-survey-result")).toHaveText(/^Imported \d+ objects\./);
  await expect
    .poll(() => page.evaluate(() => window.gceHarness?.listLayers().map((l) => l.id)))
    .toContain("gcad-ref");
  const imported = await projectState(page);
  const reference = imported.drawing.reference;
  if (!reference) throw new Error("no survey reference");
  expect(reference.crs).toEqual({ kind: "epsg", code: UTM_48N });
  expect(reference.approximate).toBe(true);

  // The corner's reprojected coordinate as the plugin's projector computed it (the reference
  // line's endpoint), found next to pyproj's transform of the corner.
  const [cornerUtm] = transform(SVY21, UTM_48N, [SURVEY_CORNER]);
  if (!cornerUtm) throw new Error("pyproj gave no corner");
  const corner = ofType(reference.entities, "line")
    .flatMap((l) => [l.a, l.b])
    .find((p) => Math.hypot(p[0] - cornerUtm[0], p[1] - cornerUtm[1]) < 0.001);
  if (!corner) throw new Error("no survey line ends at the corner");
  const [cornerLngLat] = transform(UTM_48N, 4326, [corner]);
  if (!cornerLngLat) throw new Error("pyproj gave no corner lon/lat");
  await jumpTo(page, { ...DRAW_CAMERA, center: cornerLngLat });

  // LINE from a click 3 px from the corner: the first point is the corner itself.
  await tool("LINE").click();
  await click(page, await pagePointOf(page, cornerLngLat, [3, 0]));
  await expect(prompt).toContainText("Next point");
  await command.fill("@5,5");
  await command.press("Enter");
  await command.press("Enter");
  await expect(prompt).toHaveText("");
  const after = await projectState(page);
  const snapped = ofType(after.drawing.entities, "line").find(
    (l) => !lines.some((old) => old.id === l.id),
  );
  if (!snapped) throw new Error("no line drawn from the survey corner");
  expect(Math.abs(snapped.a[0] - corner[0])).toBeLessThanOrEqual(SNAP_EXACT_M);
  expect(Math.abs(snapped.a[1] - corner[1])).toBeLessThanOrEqual(SNAP_EXACT_M);

  // GeoLibre's own layers are snap targets too: a LINE clicked 3 px from a corner of the Parcels
  // fixture's Lot 1 starts on that vertex, projected with the plugin's projector (the drawing's).
  const lotCorner: Xy = [103.85, 1.29];
  const lotCornerUtm = await page.evaluate(([code, ll]) => window.gceHarness?.projectTo(code, ll), [
    UTM_48N,
    lotCorner,
  ] as const);
  if (!lotCornerUtm) throw new Error("harness not ready");
  // Cross-check the plugin's projection with pyproj, to 1 mm.
  const [lotCornerPyproj] = transform(4326, UTM_48N, [lotCorner]);
  if (!lotCornerPyproj) throw new Error("pyproj gave no lot corner");
  expect(
    Math.hypot(lotCornerUtm[0] - lotCornerPyproj[0], lotCornerUtm[1] - lotCornerPyproj[1]),
  ).toBeLessThan(0.001);
  await jumpTo(page, { ...DRAW_CAMERA, center: lotCorner });
  const known = new Set(after.drawing.entities.map((e) => e.id));
  await tool("LINE").click();
  await click(page, await pagePointOf(page, lotCorner, [3, 0]));
  // A fresh LINE: nothing of the previous LINE's points is left (only Undo is offered).
  await expect(prompt).toHaveText("Next point or [Undo]");
  await expect(prompt).toContainText("Next point");
  await command.fill("@5,5");
  await command.press("Enter");
  await command.press("Enter");
  await expect(prompt).toHaveText("");
  const fromLot = ofType((await projectState(page)).drawing.entities, "line").find(
    (l) => !known.has(l.id),
  );
  if (!fromLot) throw new Error("no line drawn from the parcel corner");
  expect(Math.abs(fromLot.a[0] - lotCornerUtm[0])).toBeLessThanOrEqual(SNAP_EXACT_M);
  expect(Math.abs(fromLot.a[1] - lotCornerUtm[1])).toBeLessThanOrEqual(SNAP_EXACT_M);

  // Hiding the CAD layer in the host hides its MapLibre layers, and turns the drawing layer off.
  expect(Object.values(await cadLayerVisibility(page, "layer-1"))).toEqual([
    "visible",
    "visible",
    "visible",
  ]);
  await page.evaluate(() => {
    window.gceHarness?.setLayerVisibility("gcad-layer-layer-1", false);
  });
  await expect
    .poll(async () => Object.values(await cadLayerVisibility(page, "layer-1")))
    .toEqual(["none", "none", "none"]);
  await expect
    .poll(
      async () => (await projectState(page)).drawing.layers.find((l) => l.name === "Layer 1")?.on,
    )
    .toBe(false);

  // A running command takes the map's drag-pan and double-click zoom; Esc gives them back.
  expect(await handlers(page)).toEqual({ dragPan: true, doubleClickZoom: true });
  await tool("LINE").click();
  expect(await handlers(page)).toEqual({ dragPan: false, doubleClickZoom: false });
  await command.press("Escape");
  await expect(prompt).toHaveText("");
  expect(await handlers(page)).toEqual({ dragPan: true, doubleClickZoom: true });

  expect(pageErrors).toEqual([]);
});

test("selects a drawn line by clicking it and erases it with Delete", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
  });
  await page.goto("/");
  await ready(page);
  await jumpTo(page, DRAW_CAMERA);
  const panel = await openPanel(page);
  await panel.locator('select[name="drawingCrs"]').selectOption(`epsg:${String(UTM_48N)}`);
  const command = panel.locator('input[name="command"]');
  const prompt = panel.locator(".gce-command-prompt");
  const summary = panel.locator(".gce-selection-summary");

  // A LINE of two clicked points, then Enter.
  await panel.locator('button[data-gce-tool="LINE"]').click();
  await click(page, await pagePoint(page, [-120, -60]));
  await click(page, await pagePoint(page, [120, -60]));
  await command.press("Enter");
  await expect(prompt).toHaveText("");
  const [line] = ofType((await projectState(page)).drawing.entities, "line");
  if (!line) throw new Error("no line drawn");
  const [midLngLat] = transform(UTM_48N, 4326, [
    [(line.a[0] + line.b[0]) / 2, (line.a[1] + line.b[1]) / 2],
  ]);
  if (!midLngLat) throw new Error("pyproj gave no midpoint");
  const nearLine = async (): Promise<Xy> => pagePointOf(page, midLngLat, [0, 3]);
  await expect(summary).toContainText("Nothing selected.");

  // A click 3 px from the line selects it; the map does not move.
  const camera = await page.evaluate(() => window.gceHarness?.snapshot().camera);
  await click(page, await nearLine());
  await expect(summary).toHaveText("1 object selected.");
  expect(await page.evaluate(() => window.gceHarness?.snapshot().camera)).toEqual(camera);

  // Shift+click on it removes it from the selection (MapLibre's box zoom takes Shift presses),
  // Shift+click again adds it back, without zooming.
  await page.keyboard.down("Shift");
  await click(page, await nearLine());
  await expect(summary).toContainText("Nothing selected.");
  await click(page, await nearLine());
  await expect(summary).toHaveText("1 object selected.");
  await page.keyboard.up("Shift");
  expect(await page.evaluate(() => window.gceHarness?.snapshot().camera)).toEqual(camera);

  // A click on empty map clears the selection.
  await click(page, await pagePoint(page, [0, 200]));
  await expect(summary).toContainText("Nothing selected.");

  // Pick it again, then Delete on the map erases it as one undo step.
  await click(page, await nearLine());
  await expect(summary).toHaveText("1 object selected.");
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await projectState(page)).drawing.entities.length).toBe(0);
  await expect(summary).toContainText("Nothing selected.");
  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => (await projectState(page)).drawing.entities.map((e) => e.id))
    .toEqual([line.id]);

  expect(pageErrors).toEqual([]);
});
