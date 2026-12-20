import { describe, expect, it } from "vitest";
import { EPSG_CATALOG, type CrsDef } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import {
  assertProjectedMetres,
  createProjector,
  extentWarning,
  NON_METRIC_CRS_MESSAGE,
  NonMetricCrsError,
  resolveCrs,
  webMercatorScaleWarning,
} from "../../src/core/crs/projector";
import type { Vec2 } from "../../src/core/types";

function byCode(code: number): CrsDef {
  const def = EPSG_CATALOG.find((d) => d.code === code);
  if (!def) throw new Error(`missing ${String(code)}`);
  return def;
}

/** mulberry32 seeded generator for reproducible samples. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** CRSs whose proj4 string applies a non-trivial towgs84 datum shift. */
const DATUM_SHIFT_CODES: ReadonlySet<number> = new Set([27700, 2056, 28992]);

/**
 * Independent PROJ reference values from tests/fixtures/crs/reference_points.py
 * (pyproj 3.8.0, PROJ 9.8.1). For 27700 PROJ lacked the OSTN15 grid and fell back to the same
 * 7-parameter Helmert shift as our catalogue, so the tight tolerance is valid.
 */
const PROJ_REFERENCE: [number, Vec2, Vec2][] = [
  [3414, [103.85, 1.3], [29856.4925, 31372.9196]],
  [27700, [-0.1276, 51.5072], [530043.195, 180358.2086]],
  [2056, [7.438632, 46.951082], [2599999.9685, 1199999.9153]],
  [28992, [5.3872036, 52.1551723], [155000.0064, 463000.0003]],
  [25832, [11.5755, 48.1374], [691603.032, 5334780.0308]],
  [25833, [13.405, 52.52], [391779.2593, 5820072.1591]],
];

/** Validity boxes `[west, south, east, north]` for round-trip sampling (test-only). */
const BOXES: [string, CrsDef, [number, number, number, number]][] = [
  ["3414", byCode(3414), [103.6, 1.2, 104.1, 1.5]],
  ["27700", byCode(27700), [-6, 50, 1.7, 58]],
  ["2056", byCode(2056), [5.9, 45.8, 10.5, 47.8]],
  ["28992", byCode(28992), [3.3, 50.8, 7.2, 53.5]],
  ["25832", byCode(25832), [6, 40, 12, 80]],
  ["25833", byCode(25833), [12, 40, 18, 80]],
  ["3857", byCode(3857), [-180, -80, 180, 80]],
  ...[1, 31, 48, 60].flatMap((zone): [string, CrsDef, [number, number, number, number]][] => {
    const cm = zone * 6 - 183;
    return [
      [String(32600 + zone), byCode(32600 + zone), [cm - 2, 0, cm + 2, 60]],
      [String(32700 + zone), byCode(32700 + zone), [cm - 2, -60, cm + 2, 0]],
    ];
  }),
];

describe("catalogue", () => {
  it("contains the required codes and all 120 UTM zones", () => {
    for (const code of [3414, 27700, 2056, 28992, 25832, 25833, 3857]) {
      expect(byCode(code).proj4.length).toBeGreaterThan(0);
    }
    for (let zone = 1; zone <= 60; zone++) {
      expect(byCode(32600 + zone).wkt).toContain(`UTM zone ${String(zone)}N`);
      expect(byCode(32700 + zone).wkt).toContain(`UTM zone ${String(zone)}S`);
    }
    expect(byCode(32748).wkt).toContain('PARAMETER["false_northing",10000000]');
    expect(byCode(32748).wkt).toContain('PARAMETER["central_meridian",105]');
  });

  it("holds only projected CRSs in metres, so EPSG:4326 is not offered", () => {
    expect(EPSG_CATALOG.some((d) => d.code === 4326)).toBe(false);
    for (const def of EPSG_CATALOG) {
      expect(() => {
        assertProjectedMetres(def);
      }).not.toThrow();
    }
  });
});

describe("projector", () => {
  it("projects the SVY21 projection origin (103°50'E, 1°22'N) to its false easting/northing", () => {
    // Not 103°49'31.9752"E 1°22'02.9154"N: that is the datum origin, which is ~1.1 km away.
    const p = createProjector(byCode(3414)).forward([103 + 50 / 60, 1 + 22 / 60]);
    expect(p[0]).toBeCloseTo(28001.642, 3);
    expect(p[1]).toBeCloseTo(38744.572, 3);
  });

  it("projects lon 9 lat 0 to the UTM 32N false easting", () => {
    const p = createProjector(byCode(32632)).forward([9, 0]);
    expect(Math.abs(p[0] - 500000)).toBeLessThan(0.001);
    expect(Math.abs(p[1])).toBeLessThan(0.001);
  });

  it("uses the southern false northing for UTM S", () => {
    const p = createProjector(byCode(32748)).forward([105, 0]);
    expect(Math.abs(p[0] - 500000)).toBeLessThan(0.001);
    expect(Math.abs(p[1] - 10000000)).toBeLessThan(0.001);
  });

  it.each(PROJ_REFERENCE)("matches PROJ forward values for EPSG:%i", (code, lonLat, expected) => {
    const p = createProjector(byCode(code)).forward(lonLat);
    expect(Math.abs(p[0] - expected[0])).toBeLessThan(0.05);
    expect(Math.abs(p[1] - expected[1])).toBeLessThan(0.05);
  });

  it("projects the Amersfoort tower to RD 155000, 463000", () => {
    const p = createProjector(byCode(28992)).forward([5.3872036, 52.1551723]);
    expect(Math.abs(p[0] - 155000)).toBeLessThan(0.01);
    expect(Math.abs(p[1] - 463000)).toBeLessThan(0.01);
  });

  it.each(BOXES)("round-trips 20 random points for EPSG:%s", (_name, def, box) => {
    const random = rng(12345);
    const projector = createProjector(def);
    // proj4's inverse geocentric datum shift is iterative and converges to about 1e-8 degrees
    // (~1 mm); CRSs without a datum shift round-trip to 1e-9.
    const tolerance = def.code !== null && DATUM_SHIFT_CODES.has(def.code) ? 1e-7 : 1e-9;
    for (let i = 0; i < 20; i++) {
      const p: Vec2 = [
        box[0] + random() * (box[2] - box[0]),
        box[1] + random() * (box[3] - box[1]),
      ];
      const back = projector.inverse(projector.forward(p));
      expect(Math.abs(back[0] - p[0])).toBeLessThan(tolerance);
      expect(Math.abs(back[1] - p[1])).toBeLessThan(tolerance);
    }
  });

  it("does not register definitions on the shared proj4", async () => {
    createProjector(byCode(3414));
    const proj4 = (await import("proj4")).default;
    expect(proj4.defs("EPSG:3414")).toBeUndefined();
  });
});

describe("resolveCrs", () => {
  it("selects the UTM zone and hemisphere from the site", () => {
    expect(resolveCrs({ kind: "auto-utm" }, [103.8, 1.35]).code).toBe(32648);
    expect(resolveCrs({ kind: "auto-utm" }, [-0.1, 51.5]).code).toBe(32630);
    expect(resolveCrs({ kind: "auto-utm" }, [151.2, -33.9]).code).toBe(32756);
  });

  it("returns catalogue entries for epsg choices and null code for custom", () => {
    expect(resolveCrs({ kind: "epsg", code: 3414 }, [0, 0]).name).toBe("SVY21 / Singapore TM");
    const custom = resolveCrs({ kind: "custom", proj4: "+proj=utm +zone=1", wkt: null }, [0, 0]);
    expect(custom.code).toBeNull();
    expect(custom.proj4).toBe("+proj=utm +zone=1");
  });

  it("throws for an unknown EPSG code", () => {
    expect(() => resolveCrs({ kind: "epsg", code: 1 }, [0, 0])).toThrow(/EPSG:1/);
  });

  it("rejects EPSG:4326 because its units are degrees", () => {
    const resolve = (): unknown => resolveCrs({ kind: "epsg", code: 4326 }, [0, 0]);
    expect(resolve).toThrow(NonMetricCrsError);
    expect(resolve).toThrow(NON_METRIC_CRS_MESSAGE);
  });

  const GEOGCS =
    'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],' +
    'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';

  it.each([
    ["longlat", "+proj=longlat +datum=WGS84 +no_defs"],
    ["latlong", "+proj=latlong +datum=WGS84"],
    ["a WKT GEOGCS", GEOGCS],
    ["US survey feet", "+proj=utm +zone=48 +units=us-ft"],
    ["kilometres", "+proj=utm +zone=48 +units=km"],
    ["a to_meter scale", "+proj=tmerc +lat_0=0 +lon_0=0 +to_meter=0.3048"],
  ])("rejects a custom CRS in %s", (_name, proj4) => {
    const resolve = (): unknown => resolveCrs({ kind: "custom", proj4, wkt: null }, [0, 0]);
    expect(resolve).toThrow(NonMetricCrsError);
    expect(resolve).toThrow(NON_METRIC_CRS_MESSAGE);
  });

  it("rejects a custom CRS whose WKT has a GEOGCS root", () => {
    const choice = { kind: "custom", proj4: "+proj=utm +zone=48", wkt: ` ${GEOGCS}` } as const;
    expect(() => resolveCrs(choice, [0, 0])).toThrow(NON_METRIC_CRS_MESSAGE);
  });

  it.each(["+proj=utm +zone=48 +units=m", "+proj=tmerc +lat_0=0 +lon_0=0 +to_meter=1"])(
    "accepts the metric custom CRS %s",
    (proj4) => {
      expect(resolveCrs({ kind: "custom", proj4, wkt: null }, [0, 0]).code).toBeNull();
    },
  );
});

describe("createLocalFrame CRS check", () => {
  it("refuses a geographic definition", () => {
    const def: CrsDef = { code: null, name: "x", proj4: "+proj=longlat +datum=WGS84", wkt: null };
    expect(() => createLocalFrame(def, "m", { kind: "none" })).toThrow(NON_METRIC_CRS_MESSAGE);
  });
});

describe("webMercatorScaleWarning", () => {
  it("states the scale factor 1/cos(latitude) to two decimals", () => {
    expect(webMercatorScaleWarning(52)).toBe(
      "Web Mercator distorts scale: about 1.62× at this latitude. " +
        "Choose a local projected CRS for CAD.",
    );
    expect(webMercatorScaleWarning(-60)).toContain("about 2.00×");
    expect(webMercatorScaleWarning(0)).toContain("about 1.00×");
  });
});

describe("extentWarning", () => {
  it("accepts a small extent", () => {
    expect(extentWarning([0, 0, 1, 1])).toBeNull();
  });
  it("warns above 500 km", () => {
    expect(extentWarning([0, 0, 6, 1])).toEqual(expect.any(String));
    expect(extentWarning([0, 0, 1, 6])).toEqual(expect.any(String));
  });
  it("warns when crossing the antimeridian", () => {
    expect(extentWarning([179, 0, -179, 1])).toEqual(expect.any(String));
  });
});
