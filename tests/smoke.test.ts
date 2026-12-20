import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { plugin } from "../src/geolibre";

/** Fields shared by `plugin.json` and `package.json` that the tests compare. */
interface Manifest {
  id?: string;
  name: string;
  version: string;
  license?: string;
  minGeoLibreVersion?: string;
}

const manifest = JSON.parse(readFileSync("geolibre-plugin/plugin.json", "utf8")) as Manifest;
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as Manifest;

describe("plugin entry", () => {
  it("has the expected id, name and version", () => {
    expect(plugin.id).toBe("geolibre-cad");
    expect(plugin.name).toBe("GeoLibre CAD");
    expect(plugin.version).toBe("0.1.0");
  });

  it("matches plugin.json id, name, version and licence", () => {
    expect(manifest.id).toBe(plugin.id);
    expect(manifest.name).toBe(plugin.name);
    expect(manifest.version).toBe(plugin.version);
    expect(manifest.license).toBe("AGPL-3.0-or-later");
    expect(manifest.minGeoLibreVersion).toBe("3.14.0");
  });

  it("matches package.json name, version and licence", () => {
    expect(pkg.name).toBe(plugin.id);
    expect(pkg.version).toBe(plugin.version);
    expect(pkg.license).toBe("AGPL-3.0-or-later");
  });
});
