import { describe, expect, it } from "vitest";
import { arcSeg, type Seg } from "../../../../src/core/draw/geom/segments";
import {
  constrain,
  DEFAULT_SNAP_SETTINGS,
  resolveSnap,
  type SnapKind,
  type SnapSettings,
  type SnapSource,
} from "../../../../src/core/draw/snap/snap";
import type { Vec2 } from "../../../../src/core/types";
import { near9 } from "../../../helpers/geom-assert";

const line = (a: Vec2, b: Vec2): Seg => ({ kind: "line", a, b });

const ALL_KINDS: readonly SnapKind[] = [
  "endpoint",
  "midpoint",
  "center",
  "quadrant",
  "intersection",
  "perpendicular",
  "tangent",
  "nearest",
];

/**
 * Builds settings with only the given snap kinds enabled.
 * @param kinds - The enabled kinds.
 * @returns The settings, ortho and polar off.
 */
function only(...kinds: SnapKind[]): SnapSettings {
  const enabled = Object.fromEntries(ALL_KINDS.map((k) => [k, kinds.includes(k)])) as Record<
    SnapKind,
    boolean
  >;
  return { enabled, ortho: false, polar: false, polarIncrement: Math.PI / 12 };
}

describe("DEFAULT_SNAP_SETTINGS", () => {
  it("enables every kind except nearest, polar on, ortho off, 15° increments", () => {
    const { enabled, ortho, polar, polarIncrement } = DEFAULT_SNAP_SETTINGS;
    for (const k of ALL_KINDS) expect(enabled[k]).toBe(k !== "nearest");
    expect(ortho).toBe(false);
    expect(polar).toBe(true);
    expect(polarIncrement).toBe(Math.PI / 12);
  });
});

describe("resolveSnap", () => {
  const a: SnapSource = { id: "A", segs: [line([0, 0], [10, 0])] };
  const b: SnapSource = { id: "B", segs: [line([10.15, -5], [10.15, 5])] };

  it("prefers an endpoint over a nearer midpoint of another segment", () => {
    const hit = resolveSnap([10.1, 0], 0.2, [a, b], DEFAULT_SNAP_SETTINGS, null);
    expect(hit).toEqual({ kind: "endpoint", p: [10, 0], sourceId: "A" });
  });

  it("never returns a disabled kind", () => {
    const noEnd = { ...DEFAULT_SNAP_SETTINGS.enabled, endpoint: false };
    const hit = resolveSnap(
      [10.1, 0],
      0.2,
      [a, b],
      { ...DEFAULT_SNAP_SETTINGS, enabled: noEnd },
      null,
    );
    expect(hit).toEqual({ kind: "midpoint", p: [10.15, 0], sourceId: "B" });
    expect(resolveSnap([10.1, 0], 0.2, [a, b], only(), null)).toBeNull();
    expect(resolveSnap([10.1, 0], 0.2, [a, b], only("nearest"), null)?.kind).toBe("nearest");
  });

  it("returns null when nothing lies within the tolerance", () => {
    expect(resolveSnap([5, 3], 0.2, [a, b], DEFAULT_SNAP_SETTINGS, null)).toBeNull();
  });

  it("prefers an intersection over a midpoint", () => {
    const x: SnapSource = { id: "X", segs: [line([4, -1], [6, 1])] };
    const y: SnapSource = { id: "Y", segs: [line([4, 1], [6, -1])] };
    const hit = resolveSnap([5.05, 0], 0.2, [x, y], DEFAULT_SNAP_SETTINGS, null);
    expect(hit?.kind).toBe("intersection");
    expect(near9(hit?.p ?? [NaN, NaN], [5, 0])).toBe(true);
  });

  it("snaps to an arc's centre and quadrants", () => {
    const c: SnapSource = { id: "C", segs: [arcSeg([0, 0], 1, 0, 2 * Math.PI, true)] };
    expect(resolveSnap([0.05, 0.05], 0.2, [c], DEFAULT_SNAP_SETTINGS, null)).toEqual({
      kind: "center",
      p: [0, 0],
      sourceId: "C",
    });
    const q = resolveSnap([0.05, 1.05], 0.2, [c], DEFAULT_SNAP_SETTINGS, null);
    expect(q?.kind).toBe("quadrant");
    expect(near9(q?.p ?? [NaN, NaN], [0, 1])).toBe(true);
  });

  it("snaps to the centre when the cursor is on the curve, far from the centre", () => {
    const c: SnapSource = { id: "C", segs: [arcSeg([0, 0], 5, 0, 2 * Math.PI, true)] };
    const onRim: Vec2 = [5 * Math.cos(0.7) + 0.05, 5 * Math.sin(0.7)];
    expect(resolveSnap(onRim, 0.2, [c], DEFAULT_SNAP_SETTINGS, null)).toEqual({
      kind: "center",
      p: [0, 0],
      sourceId: "C",
    });
    expect(resolveSnap([0, 2.5], 0.2, [c], DEFAULT_SNAP_SETTINGS, null)).toBeNull();
  });

  it("ranks a centre found from the curve below a quadrant on that curve", () => {
    const c: SnapSource = { id: "C", segs: [arcSeg([0, 0], 1, 0, 2 * Math.PI, true)] };
    const rim: Vec2 = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)];
    expect(resolveSnap(rim, 0.2, [c], DEFAULT_SNAP_SETTINGS, null)).toEqual({
      kind: "center",
      p: [0, 0],
      sourceId: "C",
    });
    const q = resolveSnap([0.05, 0.99], 0.2, [c], DEFAULT_SNAP_SETTINGS, null);
    expect(q?.kind).toBe("quadrant");
    expect(near9(q?.p ?? [NaN, NaN], [0, 1])).toBe(true);
  });

  it("still ranks a centre near the cursor above a midpoint", () => {
    const c: SnapSource = { id: "C", segs: [arcSeg([0, 0], 1, 0, 2 * Math.PI, true)] };
    const l: SnapSource = { id: "L", segs: [line([-1, 0.1], [1, 0.1])] };
    expect(resolveSnap([0, 0.05], 0.2, [c, l], DEFAULT_SNAP_SETTINGS, null)?.kind).toBe("center");
  });

  it("lets a nearby endpoint beat the centre of the arc under the cursor", () => {
    const arc: SnapSource = { id: "A", segs: [arcSeg([0, 0], 5, 0, 1, true)] };
    const hit = resolveSnap([5.05, 0.05], 0.2, [arc], DEFAULT_SNAP_SETTINGS, null);
    expect(hit?.kind).toBe("endpoint");
    expect(near9(hit?.p ?? [NaN, NaN], [5, 0])).toBe(true);
  });

  it("gives a circle no endpoint or midpoint", () => {
    const c: SnapSource = { id: "C", segs: [arcSeg([0, 0], 1, 0.3, 0.3, true)] };
    const p: Vec2 = [Math.cos(0.3), Math.sin(0.3)];
    expect(resolveSnap(p, 0.05, [c], only("endpoint", "midpoint"), null)).toBeNull();
  });

  it("snaps perpendicular and tangent only with a from point", () => {
    const l: SnapSource = { id: "L", segs: [line([0, 0], [10, 0])] };
    expect(resolveSnap([3.05, 0.05], 0.2, [l], DEFAULT_SNAP_SETTINGS, null)).toBeNull();
    expect(resolveSnap([3.05, 0.05], 0.2, [l], DEFAULT_SNAP_SETTINGS, [3, 5])).toEqual({
      kind: "perpendicular",
      p: [3, 0],
      sourceId: "L",
    });
    const c: SnapSource = { id: "C", segs: [arcSeg([0, 0], 1, 0, 2 * Math.PI, true)] };
    const t = resolveSnap([0.52, 0.85], 0.1, [c], DEFAULT_SNAP_SETTINGS, [2, 0]);
    expect(t?.kind).toBe("tangent");
    expect(near9(t?.p ?? [NaN, NaN], [0.5, Math.sqrt(0.75)])).toBe(true);
  });

  it("picks the nearest candidate within the winning kind", () => {
    const l: SnapSource = { id: "L", segs: [line([0, 0], [1, 0]), line([1, 0], [2, 0])] };
    expect(resolveSnap([1.9, 0], 0.5, [l], only("endpoint"), null)?.p).toEqual([2, 0]);
  });
});

describe("constrain", () => {
  const ortho: SnapSettings = { ...DEFAULT_SNAP_SETTINGS, ortho: true, polar: false };
  const polar: SnapSettings = { ...DEFAULT_SNAP_SETTINGS, ortho: false, polar: true };

  it("locks ortho to the dominant axis", () => {
    expect(constrain([0, 0], [10, 1], ortho)).toEqual([10, 0]);
    expect(constrain([1, 1], [2, -9], ortho)).toEqual([1, -9]);
  });

  it("snaps a polar angle near an increment to it, keeping the distance", () => {
    const d = 10;
    const p = constrain([0, 0], [d * Math.cos(0.27), d * Math.sin(0.27)], polar);
    expect(near9(p, [d * Math.cos(Math.PI / 12), d * Math.sin(Math.PI / 12)])).toBe(true);
  });

  it("leaves angles well between increments alone", () => {
    const cursor: Vec2 = [10 * Math.cos(0.13), 10 * Math.sin(0.13)];
    expect(constrain([0, 0], cursor, polar)).toEqual(cursor);
  });

  it("returns the cursor when ortho and polar are off or the cursor is on from", () => {
    const off: SnapSettings = { ...DEFAULT_SNAP_SETTINGS, ortho: false, polar: false };
    expect(constrain([0, 0], [10, 1], off)).toEqual([10, 1]);
    expect(constrain([3, 3], [3, 3], ortho)).toEqual([3, 3]);
  });
});
