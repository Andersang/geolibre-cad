import { describe, expect, it } from "vitest";
import { EPSG_CATALOG, type CrsDef } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import {
  originFileToSettings,
  parseOriginFile,
  toOriginFile,
} from "../../src/core/crs/origin-file";
import { createProjector } from "../../src/core/crs/projector";
import type { BasePoint, Units, Vec2 } from "../../src/core/types";

function svy21(): CrsDef {
  const def = EPSG_CATALOG.find((d) => d.code === 3414);
  if (!def) throw new Error("missing 3414");
  return def;
}

/** SVY21 projection origin, which maps to (28001.642, 38744.572). */
const ORIGIN_LNGLAT: Vec2 = [103.8333333333, 1.3666666667];

function point(rotationDeg: number): BasePoint {
  return {
    kind: "point",
    easting: 28001.642,
    northing: 38744.572,
    rotationDeg,
    crsKey: "EPSG:3414",
  };
}

function frame(units: Units, basePoint: BasePoint) {
  return createLocalFrame(svy21(), units, basePoint);
}

describe("createLocalFrame", () => {
  it("maps the base point to (0, 0) within 1 mm", () => {
    const [x, y] = frame("m", point(0)).toLocal(ORIGIN_LNGLAT);
    expect(Math.abs(x)).toBeLessThan(0.001);
    expect(Math.abs(y)).toBeLessThan(0.001);
  });

  it.each(["m", "mm", "ft"] as const)(
    "inverts projectedToLocal with localToProjected in %s",
    (units) => {
      const f = frame(units, point(37));
      const p: Vec2 = [28123.456, 38654.321];
      const back = f.localToProjected(f.projectedToLocal(p));
      expect(back[0]).toBeCloseTo(p[0], 9);
      expect(back[1]).toBeCloseTo(p[1], 9);
    },
  );

  it("rotates counter-clockwise: base + (10, 0) at 90 degrees is local (0, 10)", () => {
    const [x, y] = frame("m", point(90)).projectedToLocal([28011.642, 38744.572]);
    expect(x).toBeCloseTo(0, 9);
    expect(y).toBeCloseTo(10, 9);
  });

  it("scales units: 1 m is 1000 mm and 0.3048 m is 1 ft", () => {
    const base = point(0);
    const [mm] = frame("mm", base).projectedToLocal([28002.642, 38744.572]);
    const [ft] = frame("ft", base).projectedToLocal([28001.642 + 0.3048, 38744.572]);
    expect(mm).toBeCloseTo(1000, 9);
    expect(ft).toBeCloseTo(1, 9);
    expect(frame("ft", base).unitsPerMeter).toBeCloseTo(1 / 0.3048, 12);
  });

  it("with no base point is identity times unitsPerMeter", () => {
    const f = frame("mm", { kind: "none" });
    expect(f.projectedToLocal([12, 34])).toEqual([12000, 34000]);
    expect(f.localToProjected([12000, 34000])).toEqual([12, 34]);
  });

  it("round-trips lon/lat through local within 1e-9 degrees", () => {
    for (const units of ["m", "mm", "ft"] as const) {
      for (const rot of [0, 33.5, 90, -120]) {
        const f = frame(units, point(rot));
        const p: Vec2 = [103.8255, 1.3666];
        const [lon, lat] = f.toLngLat(f.toLocal(p));
        expect(Math.abs(lon - p[0])).toBeLessThan(1e-9);
        expect(Math.abs(lat - p[1])).toBeLessThan(1e-9);
      }
    }
  });
});

describe("origin file", () => {
  it("round-trips through JSON", () => {
    const o = toOriginFile(frame("ft", point(15)));
    expect(parseOriginFile(JSON.stringify(o))).toEqual(o);
    expect(o.epsg).toBe(3414);
    expect(o.northAngleDeg).toBe(15);
    expect(o.originProjected).toEqual([28001.642, 38744.572]);
    const wgs = o.originWgs84;
    expect(wgs).not.toBeNull();
    expect(wgs?.[0]).toBeCloseTo(103.8333333, 6);
  });

  it("has null origins and zero north angle without a base point", () => {
    const o = toOriginFile(frame("m", { kind: "none" }));
    expect(o.originProjected).toBeNull();
    expect(o.originWgs84).toBeNull();
    expect(o.northAngleDeg).toBe(0);
  });

  it("rejects invalid content", () => {
    expect(() => parseOriginFile("{}")).toThrow(/^Invalid origin file/);
    expect(() => parseOriginFile("not json")).toThrow(/^Invalid origin file/);
    expect(() => parseOriginFile("[]")).toThrow(/^Invalid origin file/);
  });

  it("converts back to settings", () => {
    const s = originFileToSettings(toOriginFile(frame("mm", point(15))));
    expect(s.crs).toEqual({ kind: "epsg", code: 3414 });
    expect(s.units).toBe("mm");
    expect(s.basePoint).toEqual(point(15));
    const custom = originFileToSettings({
      epsg: null,
      proj4Def: "+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs",
      units: "m",
      originProjected: null,
      originWgs84: null,
      northAngleDeg: 0,
    });
    expect(custom.crs).toEqual({
      kind: "custom",
      proj4: "+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs",
      wkt: null,
    });
    expect(custom.basePoint).toEqual({ kind: "none" });
  });

  it("uses the projector consistently", () => {
    const o = toOriginFile(frame("m", point(0)));
    const back = createProjector(svy21()).forward(o.originWgs84 ?? [0, 0]);
    expect(back[0]).toBeCloseTo(28001.642, 6);
  });
});
