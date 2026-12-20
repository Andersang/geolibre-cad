import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DxfWriter, Units, point3d } from "@tarikjabiri/dxf";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDxfCheck } from "./run-python";

let dir = "";
let dxfPath = "";

/**
 * Build an expected-content JSON file for a single LINE on layer `L`.
 *
 * @param end - Expected end point of the line.
 * @returns The path of the written JSON file.
 */
async function writeExpected(end: [number, number]): Promise<string> {
  const path = join(dir, `expected-${String(end[0])}-${String(end[1])}.json`);
  const expected = {
    insunits: 6,
    layers: { L: { true_color: null } },
    entities: [{ type: "LINE", layer: "L", points: [[0, 0], end] }],
    tolerance: 0.001,
  };
  await writeFile(path, JSON.stringify(expected));
  return path;
}

describe("runDxfCheck", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gce-harness-"));
    dxfPath = join(dir, "line.dxf");
    const writer = new DxfWriter();
    writer.setUnits(Units.Meters);
    writer.addLayer("L", 7, "CONTINUOUS");
    writer.setCurrentLayerName("L");
    writer.addLine(point3d(0, 0, 0), point3d(10, 5, 0));
    await writeFile(dxfPath, writer.stringify());
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("passes when the DXF contains the expected entity", async () => {
    const result = await runDxfCheck(dxfPath, await writeExpected([10, 5]));
    expect(result.report).toContain("OK");
    expect(result.ok).toBe(true);
  });

  it("fails when an expected coordinate is wrong", async () => {
    const result = await runDxfCheck(dxfPath, await writeExpected([10, 6]));
    expect(result.ok).toBe(false);
    expect(result.report).toContain("missing entity");
  });
});
