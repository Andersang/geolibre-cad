/**
 * CSS colour parsing and mapping to DXF true colour plus the nearest ACI index.
 * @packageDocumentation
 */

import type { CadColor } from "../types";
import { ACI_PALETTE } from "./aci-palette";

/** An RGB colour with 0 to 255 channels. */
interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Eight distinct, readable colours used when a layer colour cannot be parsed. */
export const FALLBACK_PALETTE: readonly (CadColor & { trueColor: number })[] = [
  { trueColor: 0xe6194b, aci: 240 },
  { trueColor: 0x3cb44b, aci: 93 },
  { trueColor: 0x4363d8, aci: 163 },
  { trueColor: 0xf58231, aci: 30 },
  { trueColor: 0x911eb4, aci: 212 },
  { trueColor: 0x46f0f0, aci: 131 },
  { trueColor: 0xf032e6, aci: 6 },
  { trueColor: 0x9a6324, aci: 35 },
];

/** The 17 CSS basic colour names (16 CSS1 colours plus orange). */
const NAMED_COLORS: Readonly<Record<string, number>> = {
  black: 0x000000,
  silver: 0xc0c0c0,
  gray: 0x808080,
  grey: 0x808080,
  white: 0xffffff,
  maroon: 0x800000,
  red: 0xff0000,
  purple: 0x800080,
  fuchsia: 0xff00ff,
  green: 0x008000,
  lime: 0x00ff00,
  olive: 0x808000,
  yellow: 0xffff00,
  navy: 0x000080,
  blue: 0x0000ff,
  teal: 0x008080,
  aqua: 0x00ffff,
  orange: 0xffa500,
};

const clamp255 = (n: number): number => Math.min(255, Math.max(0, Math.round(n)));

/**
 * Parses one `rgb()` / `hsl()` component.
 *
 * @param s - Component text, optionally ending in `%`.
 * @param scale - Value that 100% maps to.
 * @returns The numeric value, or `NaN` when invalid.
 */
function component(s: string, scale: number): number {
  const t = s.trim();
  if (t === "") return NaN;
  if (t.endsWith("%")) return (Number(t.slice(0, -1)) / 100) * scale;
  return Number(t);
}

/**
 * Converts HSL to RGB.
 *
 * @param h - Hue in degrees.
 * @param s - Saturation, 0 to 1.
 * @param l - Lightness, 0 to 1.
 * @returns The RGB colour.
 */
function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t0: number): number => {
    const t = (t0 + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return {
    r: clamp255(channel(hue + 1 / 3) * 255),
    g: clamp255(channel(hue) * 255),
    b: clamp255(channel(hue - 1 / 3) * 255),
  };
}

/**
 * Parses a CSS colour.
 *
 * @param css - Hex (3/4/6/8 digits), `rgb()`/`rgba()`, `hsl()`/`hsla()` or a basic colour name.
 * @returns The RGB channels (alpha ignored), or `null` when unsupported or invalid.
 */
export function parseCssColor(css: string): Rgb | null {
  const text = css.trim().toLowerCase();
  const named = NAMED_COLORS[text];
  if (named !== undefined) {
    return { r: (named >> 16) & 255, g: (named >> 8) & 255, b: named & 255 };
  }
  if (text.startsWith("#")) {
    let hex = text.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4) {
      hex = hex.replace(/./g, "$&$&");
    }
    if (hex.length !== 6 && hex.length !== 8) return null;
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(text);
  if (!fn) return null;
  const parts = (fn[2] ?? "").split(/[\s,/]+/).filter((p) => p !== "");
  if (parts.length < 3 || parts.length > 4) return null;
  const [a, b, c, d] = parts;
  if (a === undefined || b === undefined || c === undefined) return null;
  if (d !== undefined && Number.isNaN(component(d, 1))) return null;
  if (fn[1]?.startsWith("rgb")) {
    const r = component(a, 255);
    const g = component(b, 255);
    const bl = component(c, 255);
    if ([r, g, bl].some(Number.isNaN)) return null;
    return { r: clamp255(r), g: clamp255(g), b: clamp255(bl) };
  }
  const h = Number(a.replace(/deg$/, ""));
  const s = component(b, 1);
  const l = component(c, 1);
  if ([h, s, l].some(Number.isNaN)) return null;
  return hslToRgb(h, Math.min(1, Math.max(0, s)), Math.min(1, Math.max(0, l)));
}

/**
 * Finds the nearest ACI index (1 to 255) by Euclidean RGB distance.
 *
 * @param rgb - The colour to match.
 * @returns The ACI index; ties resolve to the lowest index.
 */
function nearestAci(rgb: Rgb): number {
  let best = 1;
  let bestDist = Infinity;
  for (let i = 1; i < ACI_PALETTE.length; i++) {
    const v = ACI_PALETTE[i] ?? 0;
    const dr = ((v >> 16) & 255) - rgb.r;
    const dg = ((v >> 8) & 255) - rgb.g;
    const db = (v & 255) - rgb.b;
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/** The colour of pure black and pure white: ACI 7 without a true colour, readable on any ground. */
const AUTO_COLOR: CadColor = { trueColor: null, aci: 7 };

function rgbToCadColor(rgb: Rgb, auto: boolean): CadColor {
  const packed = (rgb.r << 16) | (rgb.g << 8) | rgb.b;
  if (auto && (packed === 0x000000 || packed === 0xffffff)) return AUTO_COLOR;
  return { trueColor: packed, aci: nearestAci(rgb) };
}

/**
 * Maps a CSS colour to a DXF colour.
 *
 * @param css - CSS colour text, or `null` when the layer has none.
 * @param fallbackIndex - Layer index used to pick from {@link FALLBACK_PALETTE} when unparseable.
 * @param auto - When true (line and text colours), pure black and pure white become ACI 7 with
 *   no true colour, so they show black on white paper and white on dark model space. Fills keep
 *   their true colour (a white fill must not print black).
 * @returns True colour plus the nearest ACI index.
 */
export function cadColor(css: string | null, fallbackIndex: number, auto = true): CadColor {
  const rgb = css === null ? null : parseCssColor(css);
  if (!rgb) {
    const n = FALLBACK_PALETTE.length;
    const fallback = FALLBACK_PALETTE[((fallbackIndex % n) + n) % n];
    return fallback ?? AUTO_COLOR;
  }
  return rgbToCadColor(rgb, auto);
}

/** ACI 0: an entity inside a block takes the colour of the insert. */
export const BY_BLOCK: CadColor = { trueColor: null, aci: 0 };

/**
 * Maps a feature's own colour to the colour of its entities.
 *
 * @param css - The feature's colour as CSS text, or `null` when unknown.
 * @param layerColor - The colour of the entities' layer.
 * @param auto - As in {@link cadColor}: true for lines and points, false for fills.
 * @returns The colour, or `null` (ByLayer) when it is unknown, unparseable or the layer's colour.
 */
export function entityColor(
  css: string | null,
  layerColor: CadColor,
  auto: boolean,
): CadColor | null {
  const rgb = css === null ? null : parseCssColor(css);
  if (rgb === null) return null;
  const color = rgbToCadColor(rgb, auto);
  const same = color.trueColor === layerColor.trueColor && color.aci === layerColor.aci;
  return same ? null : color;
}
