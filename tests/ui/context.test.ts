// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { addEntities, emptyDrawing } from "../../src/core/draw/model";
import { defaultImageOptions, defaultSettings } from "../../src/core/settings";
import { collectLayers } from "../../src/host/collect-layers";
import { derive } from "../../src/ui/context";
import { BY_LAYER } from "../helpers/draw-fixtures";
import { makeMockApp } from "../helpers/mock-app";

describe("derive", () => {
  it("sizes a ticked image over the drawing when nothing else is ticked", () => {
    const app = makeMockApp({
      listLayers: () => [{ id: "ortho", name: "Aerial", type: "cog", visible: true, opacity: 1 }],
    });
    const { drawing } = addEntities({ ...emptyDrawing(), crs: { kind: "epsg", code: 32648 } }, [
      { layer: "0", style: BY_LAYER, type: "line", a: [372000, 142500], b: [372040, 142530] },
    ]);
    const settings = {
      ...defaultSettings(),
      crs: { kind: "epsg", code: 32648 } as const,
      images: { ortho: { ...defaultImageOptions(), include: true, metersPerPixel: 1 } },
    };
    const plan = derive(app, settings, collectLayers(app), drawing).plans.get("ortho");
    if (typeof plan !== "object") throw new Error(`no plan: ${String(plan)}`);
    // Units m, no base point: local coordinates are UTM metres. The plan covers the line, to
    // 1 µm (its extent goes through lon/lat and back).
    const [x, y] = plan.localOrigin;
    expect(x).toBeLessThanOrEqual(372000 + 1e-6);
    expect(y).toBeLessThanOrEqual(142500 + 1e-6);
    expect(x + plan.widthPx * plan.pixelSize).toBeGreaterThanOrEqual(372040 - 1e-6);
    expect(y + plan.heightPx * plan.pixelSize).toBeGreaterThanOrEqual(142530 - 1e-6);
  });
});
