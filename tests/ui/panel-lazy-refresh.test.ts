// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addEntities, emptyDrawing, upsertLayer } from "../../src/core/draw/model";
import { createDrawingStore } from "../../src/core/draw/store";
import type { Drawing, SurveyReference } from "../../src/core/draw/types";
import { createController } from "../../src/host/draw/controller";
import { createSelection } from "../../src/host/draw/selection";
import { mountPanel } from "../../src/ui/panel";
import { BY_LAYER } from "../helpers/draw-fixtures";
import { makeMockApp, makeMockMap } from "../helpers/mock-app";

const REFERENCE: SurveyReference = {
  fileName: "Survey",
  crs: { kind: "epsg", code: 3414 },
  units: "m",
  placement: { kind: "as-is" },
  layers: [{ name: "A", color: { aci: 1, trueColor: null }, on: true }],
  entities: [],
  approximate: false,
  skipped: {},
};

const cleanups: (() => void)[] = [];

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function change(control: HTMLInputElement | HTMLSelectElement, value: string | boolean): void {
  if (control instanceof HTMLInputElement && control.type === "checkbox") {
    control.checked = Boolean(value);
  } else {
    control.value = String(value);
  }
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

function mountWithTwoRasters(drawing: Drawing) {
  const map = makeMockMap([{ id: "osm", type: "raster", layout: { visibility: "visible" } }]);
  const app = makeMockApp({
    getMap: () => map,
    getViewBounds: () => [103.84, 1.28, 103.86, 1.3],
    listLayers: () => [
      { id: "r1", name: "World Imagery", type: "raster", visible: true, opacity: 1 },
    ],
  });
  const store = createDrawingStore(drawing);
  const selection = createSelection(() => store.get());
  const controller = createController(
    app,
    store,
    { forward: (p) => p, inverse: (p) => p },
    () => [],
  );
  const container = document.createElement("div");
  document.body.append(container);
  const cleanup = mountPanel(container, app, {
    formats: () => Promise.resolve({ png: true, jpeg: true, webp: true, webpLossless: true }),
    draw: { store, controller, selection },
  });
  cleanups.push(() => {
    cleanup();
    controller.dispose();
    container.remove();
  });
  return { root: container, store, selection };
}

describe("lazy Export tab refresh and combined image bar", () => {
  it("defers Export tab DOM refresh while Draw tab is active and flushes on tab switch", () => {
    const { root, store } = mountWithTwoRasters({
      ...emptyDrawing(),
      crs: { kind: "epsg", code: 3414 },
    });
    const reference = root.querySelector<HTMLInputElement>('input[name="drawingReference"]');
    expect(reference?.disabled).toBe(true);

    store.apply({ ...store.get(), reference: REFERENCE }, "Add ref");
    // Export tab is hidden, so its DOM stays stale until activated.
    expect(reference?.disabled).toBe(true);

    root.querySelector<HTMLButtonElement>('button[name="tabExport"]')?.click();
    expect(reference?.disabled).toBe(false);
  });

  it("shows Combined image bar and hides per-row controls when combineImages is checked", () => {
    const { root } = mountWithTwoRasters({ ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } });
    root.querySelector<HTMLButtonElement>('button[name="tabExport"]')?.click();
    const combinedBar = root.querySelector<HTMLElement>(".gce-combined-controls");
    const rowControls = root.querySelectorAll<HTMLElement>(
      '[data-gce-image="r1"] .gce-row-controls',
    );
    expect(combinedBar?.hidden).toBe(true);
    expect(rowControls[0]?.hidden).toBe(false);

    const combineTick = root.querySelector<HTMLInputElement>('input[name="combineImages"]');
    expect(combineTick).not.toBeNull();
    if (combineTick) change(combineTick, true);
    expect(combinedBar?.hidden).toBe(false);
    expect(rowControls[0]?.hidden).toBe(true);
  });
});

describe("Properties panel hatch controls", () => {
  it("shows and edits Pattern, Scale, Angle and (varies), and disables on locked layers", () => {
    let d: Drawing = { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
    d = upsertLayer(d, {
      name: "Locked",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: true,
    });
    const loop = [
      { p: [0, 0] as const, bulge: 0 },
      { p: [10, 0] as const, bulge: 0 },
      { p: [10, 10] as const, bulge: 0 },
      { p: [0, 10] as const, bulge: 0 },
    ];
    d = addEntities(d, [
      {
        layer: "0",
        style: BY_LAYER,
        type: "hatch",
        pattern: "ANSI31",
        scale: 1,
        angle: 0,
        loops: [loop],
      },
      {
        layer: "0",
        style: BY_LAYER,
        type: "hatch",
        pattern: "NET",
        scale: 2,
        angle: Math.PI / 2,
        loops: [loop],
      },
      {
        layer: "Locked",
        style: BY_LAYER,
        type: "hatch",
        pattern: "SOLID",
        scale: 1,
        angle: 0,
        loops: [loop],
      },
    ]).drawing;

    const { root, store, selection } = mountWithTwoRasters(d);
    const patternSel = root.querySelector<HTMLSelectElement>('select[name="propHatchPattern"]');
    const scaleInput = root.querySelector<HTMLInputElement>('input[name="propHatchScale"]');
    const angleInput = root.querySelector<HTMLInputElement>('input[name="propHatchAngle"]');
    expect(patternSel && scaleInput && angleInput).toBeTruthy();

    // Single selection shows values and area.
    selection.set(["e1"]);
    expect(patternSel?.value).toBe("ANSI31");
    expect(scaleInput?.value).toBe("1");
    expect(angleInput?.value).toBe("0");
    expect(root.querySelector(".gce-measure")?.textContent).toContain("Area 100.000");

    if (patternSel) change(patternSel, "DOTS");
    if (scaleInput) change(scaleInput, "3");
    if (angleInput) change(angleInput, "45");
    const h1 = store.get().entities[0];
    expect(h1?.type === "hatch" ? h1.pattern : null).toBe("DOTS");
    expect(h1?.type === "hatch" ? h1.scale : null).toBe(3);
    expect(h1?.type === "hatch" ? h1.angle : null).toBeCloseTo(Math.PI / 4, 6);

    // Multi-selection shows (varies).
    selection.set(["e1", "e2"]);
    expect(patternSel?.value).toBe("");
    expect(scaleInput?.placeholder).toBe("(varies)");
    expect(angleInput?.placeholder).toBe("(varies)");

    // Locked hatch disables controls.
    selection.set(["e3"]);
    expect(patternSel?.disabled).toBe(true);
    expect(scaleInput?.disabled).toBe(true);
    expect(angleInput?.disabled).toBe(true);
  });
});
