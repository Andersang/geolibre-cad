import { describe, expect, it } from "vitest";
import { addEntities, upsertLayer } from "../../../../src/core/draw/model";
import type { NewEntity } from "../../../../src/core/draw/types";
import { pickEntity } from "../../../../src/host/draw/commands/pick";
import { BY_LAYER } from "../../../helpers/draw-fixtures";
import { commandDrawing } from "../../../helpers/fake-command-io";

describe("pickEntity", () => {
  const near: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 0], b: [10, 0] };
  const nearer: NewEntity = { type: "line", layer: "0", style: BY_LAYER, a: [0, 1], b: [10, 1] };
  const hidden: NewEntity = {
    type: "line",
    layer: "Off",
    style: BY_LAYER,
    a: [0, 0.6],
    b: [10, 0.6],
  };

  it("finds the nearest entity and segment within the tolerance, skipping layers that are off", () => {
    let d = upsertLayer(commandDrawing(), {
      name: "Off",
      color: { aci: 1, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: false,
      locked: false,
    });
    d = addEntities(d, [near, nearer, hidden]).drawing;
    const hit = pickEntity(d, [5, 0.7], 0.5);
    expect(hit?.entity.id).toBe("e2");
    expect(hit?.seg).toEqual({ kind: "line", a: [0, 1], b: [10, 1] });
    expect(pickEntity(d, [5, 3], 0.5)).toBeNull();
  });
});
