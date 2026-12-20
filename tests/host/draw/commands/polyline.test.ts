import { describe, expect, it } from "vitest";
import { bulgeToArc } from "../../../../src/core/draw/geom/arc";
import { entitySegments, segTangent } from "../../../../src/core/draw/geom/segments";
import type { DrawEntity, PolyVertex } from "../../../../src/core/draw/types";
import { createPolylineCommand } from "../../../../src/host/draw/commands/polyline";
import { runCommand } from "../../../helpers/fake-command-io";

/** The one polyline a run committed. */
function polyline(entities: readonly DrawEntity[]): { vertices: PolyVertex[]; closed: boolean } {
  const [e] = entities;
  if (e?.type !== "polyline" || entities.length !== 1) throw new Error("no single polyline");
  return { vertices: [...e.vertices], closed: e.closed };
}

/** For each joint between segments, how far the tangents are from continuing (0 = smooth). */
function kinks(entities: readonly DrawEntity[]): number[] {
  const [e] = entities;
  if (!e) throw new Error("no entity");
  const segs = entitySegments(e);
  const out: number[] = [];
  for (let i = 1; i < segs.length; i++) {
    const a = segs[i - 1];
    const b = segs[i];
    if (!a || !b) continue;
    const t0 = segTangent(a, a.b);
    const t1 = segTangent(b, b.a);
    const cross = Math.abs(t0[0] * t1[1] - t0[1] * t1[0]);
    out.push(t0[0] * t1[0] + t0[1] * t1[1] > 0 ? cross : Number.POSITIVE_INFINITY);
  }
  return out;
}

describe("PLINE", () => {
  it("adds an arc in arc mode whose start tangent continues the previous segment", () => {
    const run = runCommand(createPolylineCommand());
    expect(run.prompt()).toBe("Start point");
    run.click([0, 0]);
    run.click([10, 0]);
    expect(run.prompt()).toBe("Next point or [Arc/Undo]");
    run.type("A");
    expect(run.prompt()).toBe("Arc end point or [Line/Close/Undo]");
    run.click([20, 10]);
    run.type("");
    expect(run.commits).toHaveLength(1);
    expect(run.commits[0]?.label).toBe("PLINE");
    const { vertices, closed } = polyline(run.drawing().entities);
    expect(closed).toBe(false);
    expect(vertices.map((v) => v.p)).toEqual([
      [0, 0],
      [10, 0],
      [20, 10],
    ]);
    const bulge = vertices[1]?.bulge ?? 0;
    expect(Math.abs(bulge - Math.tan(Math.PI / 8))).toBeLessThan(1e-12);
    const arc = bulgeToArc([10, 0], [20, 10], bulge);
    if (arc.kind !== "arc") throw new Error("no arc");
    // Start tangent of a CCW arc: the radius at the start turned a quarter left.
    const rx = 10 - arc.c[0];
    const ry = 0 - arc.c[1];
    const tangent = [-ry / arc.r, rx / arc.r];
    expect(Math.abs((tangent[0] ?? 0) - 1)).toBeLessThan(1e-12);
    expect(Math.abs(tangent[1] ?? 0)).toBeLessThan(1e-12);
  });

  it("switches back to lines with L and keeps the arc's end direction for the next arc", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.type("A");
    run.click([20, 10]);
    run.type("L");
    expect(run.prompt()).toBe("Next point or [Arc/Close/Undo]");
    run.click([20, 20]);
    run.type("");
    const { vertices } = polyline(run.drawing().entities);
    expect(vertices.map((v) => v.bulge)).toEqual([0, Math.tan(Math.PI / 8), 0, 0]);
  });

  it("asks for a second point when the first segment is an arc", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.type("A");
    expect(run.prompt()).toBe("Second point of arc or [Line/Undo]");
    run.click([1, 1]);
    expect(run.prompt()).toBe("Arc end point or [Undo]");
    run.click([2, 0]);
    run.type("");
    const { vertices } = polyline(run.drawing().entities);
    expect(vertices).toHaveLength(2);
    expect(Math.abs((vertices[0]?.bulge ?? 0) + 1)).toBeLessThan(1e-12);
  });

  it("closes with a line in line mode", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([10, 10]);
    run.type("C");
    expect(run.done()).toBe(true);
    const { vertices, closed } = polyline(run.drawing().entities);
    expect(closed).toBe(true);
    expect(vertices.map((v) => v.bulge)).toEqual([0, 0, 0]);
  });

  it("closes with a tangent arc in arc mode", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([10, 10]);
    run.type("A");
    run.type("C");
    const { vertices, closed } = polyline(run.drawing().entities);
    expect(closed).toBe(true);
    expect(Math.abs((vertices[2]?.bulge ?? 0) - Math.tan((3 * Math.PI) / 8))).toBeLessThan(1e-12);
  });

  it("undoes the last segment with U and moves the base point back", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([20, 0]);
    run.type("U");
    expect(run.io.lastPoint).toEqual([10, 0]);
    run.type("");
    expect(polyline(run.drawing().entities).vertices.map((v) => v.p)).toEqual([
      [0, 0],
      [10, 0],
    ]);
  });

  it("previews the rubber-band arc in arc mode", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.type("A");
    run.move([20, 10]);
    const [preview] = run.preview();
    if (preview?.type !== "polyline") throw new Error("no preview");
    expect(preview.vertices).toHaveLength(3);
    expect(Math.abs((preview.vertices[1]?.bulge ?? 0) - Math.tan(Math.PI / 8))).toBeLessThan(1e-12);
  });

  it("commits nothing for a single vertex, on Enter or on Esc", () => {
    const single = runCommand(createPolylineCommand());
    single.click([0, 0]);
    single.type("");
    expect(single.done()).toBe(true);
    expect(single.commits).toHaveLength(0);
    const cancelled = runCommand(createPolylineCommand());
    cancelled.click([0, 0]);
    cancelled.escape();
    expect(cancelled.commits).toHaveLength(0);
  });

  it("keeps the polyline drawn so far, open, on Esc (ruling R-F2)", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([5, 0]);
    run.click([5, 5]);
    run.escape();
    expect(run.commits.map((c) => c.label)).toEqual(["PLINE"]);
    const [pl] = run.drawing().entities;
    if (pl?.type !== "polyline") throw new Error("no polyline");
    expect(pl.closed).toBe(false);
    expect(pl.vertices.map((v) => v.p)).toEqual([
      [0, 0],
      [5, 0],
      [5, 5],
    ]);
  });

  it("gives a right turn a negative bulge", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.type("A");
    run.click([20, -10]);
    run.type("");
    const bulge = polyline(run.drawing().entities).vertices[1]?.bulge ?? 0;
    expect(Math.abs(bulge + Math.tan(Math.PI / 8))).toBeLessThan(1e-12);
  });

  it("continues an arc tangent to the arc before it", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.type("A");
    run.click([20, 10]);
    run.click([10, 20]);
    run.click([3, -4]);
    run.type("");
    const { vertices } = polyline(run.drawing().entities);
    expect(Math.abs((vertices[2]?.bulge ?? 0) - Math.tan(Math.PI / 8))).toBeLessThan(1e-12);
    for (const k of kinks(run.drawing().entities)) expect(k).toBeLessThan(1e-12);
  });

  it("closes with a tangent arc after an arc segment", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.type("A");
    run.click([20, 10]);
    run.type("C");
    const { closed, vertices } = polyline(run.drawing().entities);
    expect(closed).toBe(true);
    expect(vertices).toHaveLength(3);
    const k = kinks(run.drawing().entities);
    expect(k[0]).toBeLessThan(1e-12);
    expect(k[1]).toBeLessThan(1e-12);
  });

  it("undoes an arc and takes the previous direction again", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.type("A");
    run.click([20, 10]);
    run.type("U");
    expect(run.io.lastPoint).toEqual([10, 0]);
    run.click([20, -10]);
    run.type("");
    const { vertices } = polyline(run.drawing().entities);
    expect(vertices).toHaveLength(3);
    expect(Math.abs((vertices[1]?.bulge ?? 0) + Math.tan(Math.PI / 8))).toBeLessThan(1e-12);
  });

  it("closes onto a last point equal to the first without a duplicate vertex", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([10, 0]);
    run.click([10, 10]);
    run.click([0, 0]);
    run.type("C");
    const { vertices, closed } = polyline(run.drawing().entities);
    expect(closed).toBe(true);
    expect(vertices.map((v) => v.p)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
  });

  it("closes an arc and a line back to the start as two vertices", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.type("A");
    run.click([5, 5]);
    run.click([10, 0]);
    run.type("L");
    run.click([0, 0]);
    run.type("C");
    const { vertices, closed } = polyline(run.drawing().entities);
    expect(closed).toBe(true);
    expect(vertices.map((v) => v.p)).toEqual([
      [0, 0],
      [10, 0],
    ]);
  });

  it("ignores a point equal to the previous one and snaps a tiny bulge to zero", () => {
    const run = runCommand(createPolylineCommand());
    run.click([0, 0]);
    run.click([0, 0]);
    expect(run.prompt()).toBe("Pick a different point. Next point or [Arc/Undo]");
    run.click([10, 0]);
    run.type("A");
    run.click([20, 1e-14]);
    run.type("");
    expect(polyline(run.drawing().entities).vertices[1]?.bulge).toBe(0);
  });
});
