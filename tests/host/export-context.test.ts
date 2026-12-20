// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { addEntities, emptyDrawing, upsertLayer } from "../../src/core/draw/model";
import type { Drawing, NewEntity, SurveyReference } from "../../src/core/draw/types";
import { defaultSettings } from "../../src/core/settings";
import type { ExportSettings } from "../../src/core/types";
import { collectLayers } from "../../src/host/collect-layers";
import { resolveExportContext } from "../../src/host/export-context";
import { BY_LAYER } from "../helpers/draw-fixtures";
import { makeMockApp } from "../helpers/mock-app";

const UTM: Drawing["crs"] = { kind: "epsg", code: 32648 };
const NEAR: NewEntity = {
  layer: "0",
  style: BY_LAYER,
  type: "line",
  a: [372000, 142500],
  b: [372040, 142530],
};
/** A line 5 km away from {@link NEAR}. */
const FAR = { a: [377000, 147500] as [number, number], b: [377010, 147510] as [number, number] };

const settings: ExportSettings = {
  ...defaultSettings(),
  crs: { kind: "epsg", code: 32648 },
  drawing: { include: true, reference: true },
};

/** Expects the extent to be the near line's box, to 1 µm (it goes through lon/lat). */
function expectNearOnly(drawing: Drawing): void {
  const app = makeMockApp();
  const extent = resolveExportContext(app, settings, collectLayers(app), drawing).dataExtentLocal;
  if (!extent) throw new Error("no extent");
  const want = [372000, 142500, 372040, 142530];
  extent.forEach((v, i) => {
    expect(Math.abs(v - (want[i] ?? NaN))).toBeLessThan(1e-6);
  });
}

describe("resolveExportContext: the drawing's extent", () => {
  it("leaves out drawing objects on layers that are off", () => {
    let d = upsertLayer(
      { ...emptyDrawing(), crs: UTM },
      {
        name: "Off",
        color: { aci: 7, trueColor: null },
        linetype: "Continuous",
        lineweight: -3,
        on: false,
        locked: false,
      },
    );
    d = addEntities(d, [NEAR, { ...NEAR, layer: "Off", ...FAR }]).drawing;
    expectNearOnly(d);
  });

  it("leaves out survey objects on survey layers that are off", () => {
    const base = addEntities({ ...emptyDrawing(), crs: UTM }, [NEAR]).drawing;
    const reference: SurveyReference = {
      fileName: "survey.dxf",
      crs: { kind: "epsg", code: 32648 },
      units: "m",
      placement: { kind: "as-is" },
      layers: [
        { name: "S", color: { aci: 1, trueColor: null }, on: true },
        { name: "T", color: { aci: 2, trueColor: null }, on: false },
      ],
      entities: [
        {
          id: "r0",
          layer: "S",
          style: BY_LAYER,
          type: "line",
          a: [372010, 142510],
          b: [372020, 142520],
        },
        { id: "r1", layer: "T", style: BY_LAYER, type: "line", ...FAR },
      ],
      approximate: false,
      skipped: {},
    };
    expectNearOnly({ ...base, reference });
  });
});
