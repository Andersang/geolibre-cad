import { describe, expect, it } from "vitest";
import { ACI_PALETTE } from "../../src/core/cad/aci-palette";
import { FALLBACK_PALETTE, cadColor, parseCssColor } from "../../src/core/cad/color";
import { lineweightFor } from "../../src/core/cad/lineweight";
import {
  attributeTagsFor,
  attributeValue,
  layerNameFor,
  sanitizeDxfName,
} from "../../src/core/cad/names";

describe("layerNameFor", () => {
  it("suffixes collisions case-insensitively", () => {
    const used = new Set<string>();
    expect(layerNameFor("Roads", used)).toBe("Roads");
    expect(layerNameFor("Roads", used)).toBe("Roads-2");
    expect(layerNameFor("roads", used)).toBe("roads-3");
  });

  it("replaces illegal characters and control characters", () => {
    expect(layerNameFor("a/b:c", new Set())).toBe("a_b_c");
    expect(layerNameFor('x\ty<>\\"?*|=;`', new Set())).toBe("x_y__________");
  });

  it("never hands out DXF layer 0 or Defpoints", () => {
    const used = new Set<string>();
    expect(layerNameFor("0", used)).toBe("0-2");
    expect(layerNameFor("defpoints", used)).toBe("defpoints-2");
  });

  it("keeps non-ASCII letters and inner spaces", () => {
    const used = new Set<string>();
    expect(layerNameFor("道路", used)).toBe("道路");
    expect(layerNameFor("Jalan Besar", used)).toBe("Jalan Besar");
  });

  it("caps at 255 characters, also with a collision suffix", () => {
    const used = new Set<string>();
    const long = "x".repeat(300);
    expect(layerNameFor(long, used)).toHaveLength(255);
    const second = layerNameFor(long, used);
    expect(second).toHaveLength(255);
    expect(second.endsWith("-2")).toBe(true);
  });

  it("falls back to Layer for empty names", () => {
    const used = new Set<string>();
    expect(layerNameFor("  ", used)).toBe("Layer");
    expect(layerNameFor("", used)).toBe("Layer-2");
  });

  it("never produces a reserved layer name", () => {
    const used = new Set<string>();
    expect(layerNameFor("Boundary", used)).toBe("Boundary-2");
    expect(layerNameFor("images", used)).toBe("images-2");
    expect(layerNameFor("00_REFERENCE", used)).toBe("00_REFERENCE-2");
    expect(layerNameFor("Sheet", used)).toBe("Sheet-2");
  });

  it("keeps companion names unique against a user layer of the same name", () => {
    const used = new Set<string>();
    expect(layerNameFor("Roads-TEXT", used)).toBe("Roads-TEXT");
    expect(layerNameFor("Roads", used)).toBe("Roads");
    expect(layerNameFor("Roads-TEXT", used)).toBe("Roads-TEXT-2");
  });
});

describe("sanitizeDxfName", () => {
  it("replaces DXF-illegal characters and trims, keeping UTF-8", () => {
    expect(sanitizeDxfName(" a/b:c*道路 ")).toBe("a_b_c_道路");
  });
});

describe("attributeTagsFor", () => {
  it("sanitises, de-duplicates and reserves GL_ID", () => {
    const tags = attributeTagsFor(["height", "Height", "1st floor", "GL_ID"]);
    expect(tags.get("height")).toBe("HEIGHT");
    expect(tags.get("Height")).toBe("HEIGHT_2");
    expect(tags.get("1st floor")).toBe("F_1ST_FLOOR");
    expect(tags.get("GL_ID")).toBe("GL_ID_2");
  });

  it("caps tags at 255 characters", () => {
    const tags = attributeTagsFor(["a".repeat(300), "A".repeat(300)]);
    const values = [...tags.values()];
    expect(values.every((t) => t.length <= 255)).toBe(true);
    expect(new Set(values).size).toBe(2);
  });
});

describe("attributeValue", () => {
  it("converts values to text", () => {
    expect(attributeValue("abc")).toBe("abc");
    expect(attributeValue(12.5)).toBe("12.5");
    expect(attributeValue(true)).toBe("true");
    expect(attributeValue(null)).toBe("");
    expect(attributeValue(undefined)).toBe("");
    expect(attributeValue({ a: 1 })).toBe('{"a":1}');
    expect(attributeValue([1, "x"])).toBe('[1,"x"]');
  });

  it("never throws for values JSON cannot encode", () => {
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(attributeValue(circular)).toBe("[object Object]");
    expect(attributeValue(10n)).toBe("10");
    expect(attributeValue({ big: 10n })).toBe("[object Object]");
    expect(attributeValue(Symbol("s"))).toBe("Symbol(s)");
    expect(attributeValue(() => 1)).toBe("() => 1");
    expect(attributeValue(Object.create(null))).toBe("{}");
    const noString = Object.create(null) as Record<string, unknown>;
    noString.self = noString;
    expect(attributeValue(noString)).toBe("");
  });

  it("truncates to 255 characters ending in an ellipsis", () => {
    const out = attributeValue("y".repeat(300));
    expect(out).toHaveLength(255);
    expect(out.endsWith("…")).toBe(true);
    expect(attributeValue("z".repeat(255))).toHaveLength(255);
  });
});

/** True when the text has an unpaired surrogate. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe("truncation on code-point boundaries (M2)", () => {
  it("never splits a surrogate pair in a value", () => {
    for (const prefix of ["a", "ab"]) {
      const out = attributeValue(prefix + "😀".repeat(200));
      expect(out.length).toBeLessThanOrEqual(255);
      expect(out.endsWith("…")).toBe(true);
      expect(LONE_SURROGATE.test(out)).toBe(false);
    }
  });

  it("never splits a surrogate pair in layer names, with or without a suffix", () => {
    const used = new Set<string>();
    for (const prefix of ["a", "ab"]) {
      const first = layerNameFor(prefix + "😀".repeat(200), used);
      const second = layerNameFor(prefix + "😀".repeat(200), used);
      for (const name of [first, second]) {
        expect(name.length).toBeLessThanOrEqual(255);
        expect(LONE_SURROGATE.test(name)).toBe(false);
      }
    }
  });
});

describe("colours", () => {
  it("parses the supported CSS forms", () => {
    expect(parseCssColor("#f00")).toEqual({ r: 255, g: 0, b: 0 });
    expect(parseCssColor("#f008")).toEqual({ r: 255, g: 0, b: 0 });
    expect(parseCssColor("#336699")).toEqual({ r: 0x33, g: 0x66, b: 0x99 });
    expect(parseCssColor("#33669980")).toEqual({ r: 0x33, g: 0x66, b: 0x99 });
    expect(parseCssColor("rgb(1, 2, 3)")).toEqual({ r: 1, g: 2, b: 3 });
    expect(parseCssColor("rgba(10,20,30,0.5)")).toEqual({ r: 10, g: 20, b: 30 });
    expect(parseCssColor("hsl(240, 100%, 50%)")).toEqual({ r: 0, g: 0, b: 255 });
    expect(parseCssColor("Orange")).toEqual({ r: 255, g: 165, b: 0 });
    expect(parseCssColor("var(--x)")).toBeNull();
    expect(parseCssColor("#12")).toBeNull();
    expect(parseCssColor("rgb(a,b,c)")).toBeNull();
  });

  it("maps to true colour and nearest ACI", () => {
    expect(cadColor("#ff0000", 0)).toEqual({ trueColor: 0xff0000, aci: 1 });
    expect(cadColor("hsl(120,100%,50%)", 0).aci).toBe(3);
    expect(cadColor("#ffffff", 0).aci).toBe(7);
  });

  it("maps pure black and pure white to ACI 7 without a true colour (M4)", () => {
    for (const css of ["#000000", "#000", "black", "#ffffff", "white", "rgb(255,255,255)"]) {
      expect(cadColor(css, 0)).toEqual({ trueColor: null, aci: 7 });
    }
    expect(cadColor("#010101", 0).trueColor).toBe(0x010101);
    expect(cadColor("#fefefe", 0).trueColor).toBe(0xfefefe);
  });

  it("uses the fallback palette for unparseable or missing colours", () => {
    expect(cadColor("var(--x)", 2)).toEqual(FALLBACK_PALETTE[2]);
    expect(cadColor(null, 9)).toEqual(FALLBACK_PALETTE[1]);
    expect(FALLBACK_PALETTE).toHaveLength(8);
    expect(new Set(FALLBACK_PALETTE.map((c) => c.trueColor)).size).toBe(8);
  });

  it("keeps fallback ACI indices consistent with their true colours", () => {
    for (const c of FALLBACK_PALETTE) {
      const hex = `#${c.trueColor.toString(16).padStart(6, "0")}`;
      expect(cadColor(hex, 0).aci).toBe(c.aci);
    }
  });

  it("matches the AutoCAD table (values from ezdxf aci2rgb)", () => {
    expect(ACI_PALETTE).toHaveLength(256);
    expect(ACI_PALETTE[30]).toBe(0xff7f00);
    expect(ACI_PALETTE[100]).toBe(0x00ff3f);
    expect(ACI_PALETTE[200]).toBe(0xbf00ff);
    expect(ACI_PALETTE[17]).toBe(0x4c2626);
    expect(ACI_PALETTE[255]).toBe(0xffffff);
    expect(cadColor("#ff7f00", 0).aci).toBe(30);
  });
});

describe("lineweightFor", () => {
  it("snaps pixels x 0.25 mm to the nearest standard lineweight", () => {
    expect(lineweightFor(1)).toBe(25);
    expect(lineweightFor(0)).toBe(0);
    expect(lineweightFor(2)).toBe(50);
    expect(lineweightFor(0.5)).toBe(13);
    expect(lineweightFor(100)).toBe(211);
  });
});
