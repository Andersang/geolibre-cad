import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { EPSG_CATALOG, type CrsDef } from "../../src/core/crs/epsg-catalog";
import { createLocalFrame } from "../../src/core/crs/local-frame";
import {
  buildPackage,
  imageZipPaths,
  slugify,
  type PackageImage,
} from "../../src/core/package/build-package";
import { readmeText } from "../../src/core/package/readme";
import type { ImagePlan } from "../../src/core/raster/capture-plan";
import { defaultSettings } from "../../src/core/settings";
import type { BasePoint, ExportSettings } from "../../src/core/types";

function crs(code: number): CrsDef {
  const def = EPSG_CATALOG.find((d) => d.code === code);
  if (!def) throw new Error(`missing ${String(code)}`);
  return def;
}

const PLAN: ImagePlan = {
  localOrigin: [0, 0],
  widthPx: 10,
  heightPx: 10,
  pixelSize: 2,
  estimatedBytes: 100,
  oversize: false,
  mercatorBounds: [0, 0, 1, 1],
};

const DATE = new Date(2026, 11, 19, 10, 30);

type ImageSpec = readonly [string, PackageImage["format"]];

function images(...specs: ImageSpec[]): PackageImage[] {
  const named = specs.map(([layerName, format]) => ({ layerName, format }));
  const paths = imageZipPaths(named);
  return named.map((n, i) => ({
    ...n,
    path: paths[i] ?? "",
    bytes: new Uint8Array([1, 2, 3]),
    plan: PLAN,
  }));
}

function settings(files: ExportSettings["files"]): ExportSettings {
  return { ...defaultSettings(), exportName: "Site", files };
}

function names(zip: Uint8Array): string[] {
  return Object.keys(unzipSync(zip)).sort();
}

function frame(code = 3414, basePoint: BasePoint = { kind: "none" }) {
  return createLocalFrame(crs(code), "m", basePoint);
}

describe("slugify", () => {
  it("lower-cases, collapses and trims", () => {
    expect(slugify("  Aerial 2024!! ", new Set())).toBe("aerial-2024");
  });

  it("dedupes with -2, -3", () => {
    const used = new Set<string>();
    expect([slugify("Aerial", used), slugify("Aerial", used), slugify("aerial", used)]).toEqual([
      "aerial",
      "aerial-2",
      "aerial-3",
    ]);
  });

  it("falls back to image-<n> for non-Latin names", () => {
    const used = new Set<string>();
    expect(slugify("航空写真", used)).toBe("image-1");
    expect(slugify("衛星", used)).toBe("image-2");
  });

  it("caps at 60 characters", () => {
    expect(slugify("a".repeat(100), new Set())).toHaveLength(60);
  });
});

describe("imageZipPaths", () => {
  it("slugifies in order with the format's extension", () => {
    expect(
      imageZipPaths([
        { layerName: "Aerial", format: "jpeg" },
        { layerName: "Aerial", format: "png" },
        { layerName: "Sat", format: "webp" },
      ]),
    ).toEqual(["images/aerial.jpg", "images/aerial-2.png", "images/sat.webp"]);
  });
});

describe("buildPackage", () => {
  it("contains every ticked file", () => {
    const out = buildPackage({
      settings: settings({ dxf: true, origin: true, prj: true }),
      frame: frame(),
      dxf: "0\nEOF\n",
      images: images(["Aerial", "jpeg"], ["Flood zones", "png"], ["Sat", "webp"]),
      skipped: [],
      date: DATE,
    });
    expect(out.fileName).toBe("site_2026-12-19.zip");
    expect(names(out.bytes)).toEqual([
      "README.txt",
      "images/aerial.jgw",
      "images/aerial.jpg",
      "images/flood-zones.pgw",
      "images/flood-zones.png",
      "images/sat.webp",
      "images/sat.wpw",
      "site.cad-origin.json",
      "site.dxf",
      "site.prj",
    ]);
  });

  it("contains only images when nothing else is ticked", () => {
    const out = buildPackage({
      settings: settings({ dxf: false, origin: false, prj: false }),
      frame: frame(),
      dxf: null,
      images: images(["Aerial", "png"]),
      skipped: [],
      date: DATE,
    });
    expect(names(out.bytes)).toEqual(["README.txt", "images/aerial.pgw", "images/aerial.png"]);
  });

  it("omits .prj for a custom CRS without WKT", () => {
    const custom: CrsDef = { code: null, name: "My CRS", proj4: "+proj=utm +zone=1", wkt: null };
    const out = buildPackage({
      settings: settings({ dxf: true, origin: true, prj: true }),
      frame: createLocalFrame(custom, "m", { kind: "none" }),
      dxf: "x",
      images: [],
      skipped: [],
      date: DATE,
    });
    expect(names(out.bytes)).toEqual(["README.txt", "site.cad-origin.json", "site.dxf"]);
    expect(strFromU8(unzipSync(out.bytes)["README.txt"] ?? new Uint8Array())).toContain(
      "custom PROJ definition",
    );
  });

  it("names two images called Aerial aerial.png and aerial-2.png", () => {
    const out = buildPackage({
      settings: settings({ dxf: false, origin: false, prj: false }),
      frame: frame(),
      dxf: null,
      images: images(["Aerial", "png"], ["Aerial", "png"]),
      skipped: [],
      date: DATE,
    });
    const list = names(out.bytes);
    expect(list).toContain("images/aerial.png");
    expect(list).toContain("images/aerial-2.png");
  });

  it("returns only README.txt for an empty export", () => {
    const out = buildPackage({
      settings: settings({ dxf: false, origin: false, prj: false }),
      frame: frame(),
      dxf: null,
      images: [],
      skipped: [],
      date: DATE,
    });
    expect(names(out.bytes)).toEqual(["README.txt"]);
  });

  it("writes the world file next to the image and the WKT as the prj", () => {
    const out = buildPackage({
      settings: settings({ dxf: false, origin: false, prj: true }),
      frame: frame(),
      dxf: null,
      images: images(["Aerial", "jpeg"]),
      skipped: [],
      date: DATE,
    });
    const files = unzipSync(out.bytes);
    expect(strFromU8(files["images/aerial.jgw"] ?? new Uint8Array())).toMatch(/^2\.0000000000\n/);
    expect(strFromU8(files["site.prj"] ?? new Uint8Array())).toBe(crs(3414).wkt);
  });

  it("falls back to site when the export name has no Latin characters", () => {
    const out = buildPackage({
      settings: { ...settings({ dxf: true, origin: false, prj: false }), exportName: "現場" },
      frame: frame(),
      dxf: "x",
      images: [],
      skipped: [],
      date: DATE,
    });
    expect(out.fileName).toBe("site_2026-12-19.zip");
    expect(names(out.bytes)).toContain("site.dxf");
  });

  it("is deterministic", () => {
    const make = () =>
      buildPackage({
        settings: settings({ dxf: true, origin: true, prj: true }),
        frame: frame(),
        dxf: "dxf",
        images: images(["Aerial", "png"]),
        skipped: ["Skipped 1 features in A: bad"],
        date: DATE,
      }).bytes;
    expect(make()).toEqual(make());
  });
});

describe("readmeText", () => {
  const base = {
    settings: settings({ dxf: true, origin: true, prj: true }),
    files: ["site.dxf"] as readonly string[],
    skipped: [] as readonly string[],
  };

  it("states CRS, units, true coordinates and the formula", () => {
    const text = readmeText({ ...base, frame: frame() });
    expect(text).toContain("EPSG:3414");
    expect(text).toContain("true coordinates");
    expect(text).toContain("CAD = rotate(projected − base point) × units");
    expect(text).toContain("projected metres in the CRS above");
    expect(text).toContain("Units: m\r\n");
    expect(text).not.toContain("Skipped");
    expect(text).toContain("\r\n");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("states the base point and rotation and lists skipped lines", () => {
    const bp: BasePoint = {
      kind: "point",
      easting: 28001.5,
      northing: 38744.5,
      rotationDeg: 12,
      crsKey: null,
    };
    const line = "Skipped 2 features in Roads: empty geometry";
    const text = readmeText({ ...base, frame: frame(3414, bp), skipped: [line] });
    expect(text).toContain("28001.5");
    expect(text).toContain("38744.5");
    expect(text).toContain("12");
    expect(text).toContain(line);
  });

  it("moves the arc approximation warning to an Accuracy section, once", () => {
    const warning =
      "Drawing CRS EPSG:32648 differs from export CRS EPSG:3414: " +
      "arcs were converted to short segments.";
    const other = "Skipped 2 features in Roads: empty geometry";
    const text = readmeText({ ...base, frame: frame(), skipped: [warning, other, warning] });
    expect(text).toContain(`\r\nAccuracy\r\n${warning}\r\n`);
    expect(text.split(warning)).toHaveLength(2);
    expect(text).toContain(`\r\nSkipped\r\n${other}\r\n`);
  });

  it("states that ft is the international foot", () => {
    const ft = createLocalFrame(crs(3414), "ft", { kind: "none" });
    expect(readmeText({ ...base, frame: ft })).toContain(
      "Units: ft (international foot, 0.3048 m)",
    );
  });

  it("mentions images and IMAGE entities only when they are in the zip", () => {
    const plain = readmeText({ ...base, frame: frame() });
    expect(plain).not.toContain("Attaching images");
    expect(plain).not.toContain("IMAGE entities");

    const withDxf = readmeText({
      ...base,
      frame: frame(),
      files: ["images/aerial.pgw", "images/aerial.png", "site.dxf"],
    });
    expect(withDxf).toContain("already referenced as IMAGE entities");
    expect(withDxf).toContain("IMAGEATTACH");

    const noDxf = readmeText({
      ...base,
      frame: frame(),
      files: ["images/aerial.jgw", "images/aerial.jpg"],
    });
    expect(noDxf).toContain("Attaching images");
    expect(noDxf).not.toContain("IMAGE entities");

    const webpOnly = readmeText({
      ...base,
      frame: frame(),
      files: ["images/aerial.webp", "images/aerial.wbw", "site.dxf"],
    });
    expect(webpOnly).toContain("AutoCAD cannot attach WebP");
    expect(webpOnly).not.toContain("IMAGE entities");
  });

  it("explains block editing only when a ticked layer has metadata on", () => {
    const layer = {
      include: true,
      labelField: null,
      heightField: null,
      metadata: false,
      metadataFields: "all" as const,
      pointMode: "block" as const,
      keepMapColours: true,
      export3d: true,
    };
    const withLayer = (metadata: boolean, include = true): string =>
      readmeText({
        ...base,
        settings: { ...base.settings, layers: { a: { ...layer, metadata, include } } },
        frame: frame(),
      });
    expect(withLayer(false)).not.toContain("BEDIT");
    expect(withLayer(true, false)).not.toContain("BEDIT");
    expect(withLayer(true)).toContain("BEDIT");
  });

  it("explains the label font only when a ticked layer has labels and a DXF is written", () => {
    const layer = {
      include: true,
      labelField: "name" as string | null,
      heightField: null,
      metadata: false,
      metadataFields: "all" as const,
      pointMode: "block" as const,
      keepMapColours: true,
      export3d: true,
    };
    const text = (labelField: string | null, files = base.files): string =>
      readmeText({
        ...base,
        files,
        settings: { ...base.settings, layers: { a: { ...layer, labelField } } },
        frame: frame(),
      });
    expect(text("name")).toContain("labels in Chinese, Tamil, Thai");
    expect(text("name")).toContain("SimSun");
    expect(text(null)).not.toContain("SimSun");
    expect(text("name", ["images/a.png"])).not.toContain("SimSun");
  });

  it("adds the British National Grid accuracy note for 27700", () => {
    const text = readmeText({ ...base, frame: frame(27700) });
    expect(text).toContain("7-parameter Helmert");
    expect(text).toContain("about 5 m versus OSTN15");
  });
});
