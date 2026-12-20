/**
 * Ids, slugs and MapLibre styling of the CAD drawing's map layers: pure helpers of the layer
 * sync, kept apart so that modules needing only the id prefix stay small.
 * @packageDocumentation
 */

import type { Feature, FeatureCollection } from "geojson";
import type { AddLayerObject, ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import type { Projector } from "../../core/crs/projector";
import { LINETYPE_DASH } from "../../core/draw/convert/to-geojson";
import type { DrawHatchPattern, DrawLayer } from "../../core/draw/types";

/**
 * Prefix of everything the CAD drawing adds to GeoLibre and MapLibre: GeoLibre layer ids
 * `gcad-layer-<slug>` and `gcad-ref`, MapLibre style layers `gcad-<slug>-{line,fill,text}` and
 * sources `gcad-<slug>`.
 */
export const CAD_LAYER_PREFIX = "gcad-";

/** Slug of the survey reference; reserved, so no drawing layer gets it. */
export const REF_SLUG = "ref";

/** Smallest chord tolerance and metres per pixel used, in metres. */
export const MIN_METRES_PER_PIXEL = 1e-4;

/** Cap height of a font as a fraction of its em size: CAD text height is the cap height. */
const CAP_HEIGHT_EM = 0.7;
/** Font used when the map style has no label font to borrow. */
const FALLBACK_FONT = ["Noto Sans Regular"];
/** Dash pattern of solid lines in the data-driven `line-dasharray`. */
const SOLID_DASH = [1, 0];

/** The ids of the MapLibre source and style layers of one CAD layer. */
export interface CadMapIds {
  source: string;
  hatch: string;
  hatchPat: string;
  line: string;
  fill: string;
  text: string;
}

/** Non-solid hatch patterns that have procedural MapLibre tile images. */
const PATTERN_TILES: readonly Exclude<DrawHatchPattern, "SOLID">[] = [
  "ANSI31",
  "ANSI37",
  "NET",
  "LINE",
  "DOTS",
];

/** Builds a crisp 16×16 RGBA neutral tile image for a CAD hatch pattern. */
export function createHatchPatternImage(pattern: Exclude<DrawHatchPattern, "SOLID">): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let ink = false;
      switch (pattern) {
        case "ANSI31":
          ink = (x + y) % 8 === 0;
          break;
        case "ANSI37":
          ink = (x + y) % 8 === 0 || (x - y + size) % 8 === 0;
          break;
        case "NET":
          ink = x % 8 === 0 || y % 8 === 0;
          break;
        case "LINE":
          ink = y % 8 === 0;
          break;
        case "DOTS":
          ink = (x % 8 < 2 && y % 8 < 2) || ((x + 4) % 8 < 2 && (y + 4) % 8 < 2);
          break;
      }
      if (!ink) continue;
      const i = (y * size + x) * 4;
      data[i] = 20;
      data[i + 1] = 20;
      data[i + 2] = 20;
      data[i + 3] = 145;
    }
  }
  return { width: size, height: size, data };
}

/**
 * Registers the procedural CAD hatch pattern sprite images on a MapLibre map if missing.
 * Silently skips maps that lack `addImage` (minimal test mocks).
 * @param map - The MapLibre map.
 */
export function ensureHatchPatternImages(map: MapLibreMap): void {
  const m = map as unknown as {
    hasImage?: (id: string) => boolean;
    addImage?: (
      id: string,
      image: { width: number; height: number; data: Uint8Array },
      opts?: { pixelRatio?: number },
    ) => void;
  };
  if (typeof m.addImage !== "function") return;
  for (const name of PATTERN_TILES) {
    const id = `gcad-pat-${name}`;
    if (typeof m.hasImage === "function" && m.hasImage(id)) continue;
    m.addImage(id, createHatchPatternImage(name), { pixelRatio: 2 });
  }
}

/** Builds the fill-opacity expression for CAD hatches scaled by layer opacity. */
export function hatchFillOpacity(opacity: number): ExpressionSpecification {
  return [
    "case",
    ["==", ["get", "pattern"], "SOLID"],
    0.35 * opacity,
    0.22 * opacity,
  ] as unknown as ExpressionSpecification;
}

/**
 * Converts a layer name to the slug used in ids.
 * @param name - The layer name.
 * @returns The name lower-cased, with runs of characters other than `a-z0-9` turned into `-` and
 *   trimmed; `"layer"` when nothing is left.
 * @throws Never throws.
 */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "layer" : slug;
}

/**
 * Gives every drawing layer a unique slug. A layer keeps its previous slug while it is unique;
 * a layer renamed in place (same position, old name gone) keeps the old name's slug. Collisions
 * get `-2`, `-3`… in drawing layer order; {@link REF_SLUG} is reserved for the survey reference.
 * @param layers - The drawing layers, in order.
 * @param prevNames - The layer names of the previous call, in order.
 * @param prevSlugs - The slugs of the previous call, by layer name.
 * @returns The slugs, by layer name.
 * @throws Never throws.
 */
export function assignSlugs(
  layers: readonly DrawLayer[],
  prevNames: readonly string[],
  prevSlugs: ReadonlyMap<string, string>,
): Map<string, string> {
  const names = new Set(layers.map((l) => l.name));
  const sameCount = prevNames.length === layers.length;
  const taken = new Set([REF_SLUG]);
  const result = new Map<string, string>();
  layers.forEach((l, i) => {
    const old = prevNames[i];
    const renamedFrom =
      sameCount && old !== undefined && !names.has(old) && !prevNames.includes(l.name)
        ? old
        : undefined;
    const kept = prevSlugs.get(l.name) ?? (renamedFrom && prevSlugs.get(renamedFrom));
    if (kept && !taken.has(kept)) {
      taken.add(kept);
      result.set(l.name, kept);
    }
  });
  for (const l of layers) {
    if (result.has(l.name)) continue;
    const base = slugify(l.name);
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${String(n)}`;
    taken.add(slug);
    result.set(l.name, slug);
  }
  return result;
}

/**
 * Names the MapLibre source and style layers of a CAD layer.
 * @param slug - The layer's slug.
 * @returns Source `gcad-<slug>` and style layers `gcad-<slug>-{line,fill,text}`.
 * @throws Never throws.
 */
export function mapIds(slug: string): CadMapIds {
  const source = `${CAD_LAYER_PREFIX}${slug}`;
  return {
    source,
    hatch: `${source}-hatch`,
    hatchPat: `${source}-hatch-pat`,
    line: `${source}-line`,
    fill: `${source}-fill`,
    text: `${source}-text`,
  };
}

/**
 * Builds the data-driven `line-dasharray`. MapLibre cannot read arrays from feature properties,
 * so the patterns of `LINETYPE_DASH` are looked up by the `dashKey` property.
 * @returns A `match` expression, solid (`[1, 0]`) for unknown keys.
 * @throws Never throws.
 */
function dashExpression(): ExpressionSpecification {
  const cases: unknown[] = [];
  const seen = new Set<string>();
  for (const dash of Object.values(LINETYPE_DASH)) {
    if (!dash) continue;
    const key = dash.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    cases.push(key, ["literal", [...dash]]);
  }
  const expression: unknown[] = ["match", ["get", "dashKey"], ...cases, ["literal", SOLID_DASH]];
  return expression as unknown as ExpressionSpecification;
}

/**
 * Builds the `text-size` expression.
 * @param pxPerM - Screen pixels per metre at the current view.
 * @returns The text height (`sizeM`, a cap height) in pixels, as an em size.
 * @throws Never throws.
 */
export function textSize(pxPerM: number): ExpressionSpecification {
  return ["*", ["get", "sizeM"], pxPerM / CAP_HEIGHT_EM];
}

/**
 * Picks a label font the map style serves glyphs for.
 * @param map - The map.
 * @returns The literal `text-font` of the style's first symbol layer that has one (CAD layers
 *   excluded), or `["Noto Sans Regular"]`.
 * @throws Error when the map's style cannot be read.
 */
export function styleFont(map: MapLibreMap): string[] {
  const layers = map.getStyle().layers;
  for (const layer of layers) {
    if (layer.type !== "symbol" || layer.id.startsWith(CAD_LAYER_PREFIX)) continue;
    const font: unknown = layer.layout?.["text-font"];
    const list: unknown = Array.isArray(font) && font[0] === "literal" ? font[1] : font;
    if (Array.isArray(list) && list.length > 0 && list.every((f) => typeof f === "string")) {
      return list;
    }
  }
  return FALLBACK_FONT;
}

/**
 * Estimates the ground size of one screen pixel at the view centre, in metres of a CRS.
 * @param map - The map.
 * @param projector - Converts lon/lat to the CRS.
 * @returns The distance between the centre and the point 1 px east of it, at least
 *   {@link MIN_METRES_PER_PIXEL}.
 * @throws Error when the map or the projector fails.
 */
export function metresPerPixel(map: MapLibreMap, projector: Projector): number {
  const c = map.getCenter();
  const p = map.project(c);
  const q = map.unproject([p.x + 1, p.y]);
  const a = projector.forward([c.lng, c.lat]);
  const b = projector.forward([q.lng, q.lat]);
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return Number.isFinite(d) ? Math.max(d, MIN_METRES_PER_PIXEL) : MIN_METRES_PER_PIXEL;
}

/**
 * Adds the properties the style layers read: `dashKey` on line features and `anchor` on text.
 * @param fc - Display GeoJSON of a CAD layer.
 * @param textIds - Ids of the text entities (anchored bottom-left; dimension text is centred).
 * @returns A new collection; the input is not changed.
 * @throws Never throws.
 */
export function decorate(fc: FeatureCollection, textIds: ReadonlySet<string>): FeatureCollection {
  const features: Feature[] = [];
  for (const f of fc.features) {
    const props = f.properties ?? {};
    const extra: Record<string, unknown> = {};
    if (props.kind === "geom") {
      const dash: unknown = props.dash;
      extra.dashKey = Array.isArray(dash) ? dash.join(" ") : "";
    } else if (props.kind === "text") {
      extra.anchor = textIds.has(String(props.entity)) ? "bottom-left" : "center";
    }
    features.push({ ...f, properties: { ...props, ...extra } });
  }
  return { type: "FeatureCollection", features };
}

/**
 * Builds the line, fill and text style layers of a CAD layer.
 * @param ids - The layer's MapLibre ids.
 * @param opacity - The layer opacity.
 * @param font - The text font stack.
 * @param pxPerM - Screen pixels per metre, for the text size.
 * @param visible - The initial visibility.
 * @returns The three style layers, bottom first.
 * @throws Never throws.
 */
export function cadStyleLayers(
  ids: CadMapIds,
  opacity: number,
  font: string[],
  pxPerM: number,
  visible: boolean,
): AddLayerObject[] {
  const visibility = visible ? "visible" : "none";
  return [
    {
      id: ids.hatch,
      type: "fill",
      source: ids.source,
      filter: ["==", ["get", "kind"], "hatch"],
      layout: { visibility },
      paint: { "fill-color": ["get", "color"], "fill-opacity": hatchFillOpacity(opacity) },
    },
    {
      id: ids.hatchPat,
      type: "fill",
      source: ids.source,
      filter: ["all", ["==", ["get", "kind"], "hatch"], ["!=", ["get", "pattern"], "SOLID"]],
      layout: { visibility },
      paint: {
        "fill-pattern": ["concat", "gcad-pat-", ["get", "pattern"]],
        "fill-opacity": 0.75 * opacity,
      } as unknown as Record<string, unknown>,
    },
    {
      id: ids.line,
      type: "line",
      source: ids.source,
      filter: ["==", ["get", "kind"], "geom"],
      layout: { "line-join": "round", visibility },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["get", "width"],
        "line-dasharray": dashExpression(),
        "line-opacity": opacity,
      },
    },
    {
      id: ids.fill,
      type: "fill",
      source: ids.source,
      filter: ["==", ["get", "kind"], "arrow"],
      layout: { visibility },
      paint: { "fill-color": ["get", "color"], "fill-opacity": opacity },
    },
    {
      id: ids.text,
      type: "symbol",
      source: ids.source,
      filter: ["==", ["get", "kind"], "text"],
      layout: {
        "text-field": ["get", "label"],
        "text-font": font,
        "text-size": textSize(pxPerM),
        "text-rotate": ["get", "rotation"],
        "text-anchor": ["get", "anchor"],
        "text-rotation-alignment": "map",
        "text-pitch-alignment": "map",
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        visibility,
      },
      paint: { "text-color": ["get", "color"], "text-opacity": opacity },
    },
  ];
}
