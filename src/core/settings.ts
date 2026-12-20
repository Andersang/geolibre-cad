/**
 * Export settings: defaults, tolerant reconciliation of saved values and serialization.
 * @packageDocumentation
 */

import { UNITS } from "./cad/constants";
import type {
  BasePoint,
  BoundaryChoice,
  ClipMode,
  CrsChoice,
  ExportSettings,
  ImageExportOptions,
  ImageFormat,
  LayerExportOptions,
  PaperSize,
  PointMode,
  RasterSource,
  SourceLayer,
  Vec2,
} from "./types";

/** localStorage key under which settings are persisted. */
export const SETTINGS_STORAGE_KEY = "geolibre-cad:settings:v1";

const IMAGE_FORMATS: readonly ImageFormat[] = ["png", "jpeg", "webp"];
const POINT_MODES: readonly PointMode[] = ["point", "block"];
const CLIP_MODES: readonly ClipMode[] = ["exact", "intersecting"];
const PAPER_SIZES: readonly PaperSize[] = ["A4", "A3", "A2", "A1", "A0", "ArchD", "custom"];
const ORIENTATIONS: readonly ("landscape" | "portrait")[] = ["landscape", "portrait"];

type Dict = Readonly<Record<string, unknown>>;

function isDict(v: unknown): v is Dict {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function get(d: Dict, key: string): unknown {
  return Object.hasOwn(d, key) ? d[key] : undefined;
}

function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.find((a) => a === v) ?? fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function finite(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function positive(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;
}

function nonNegative(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
}

function stringOrNull(v: unknown, fallback: string | null): string | null {
  return typeof v === "string" || v === null ? v : fallback;
}

function nonEmptyStringOrNull(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function vec2(v: unknown, positiveOnly: boolean): Vec2 | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [x, y] = v as unknown[];
  const ok = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && (!positiveOnly || n > 0);
  return ok(x) && ok(y) ? [x, y] : null;
}

/**
 * Builds the default settings.
 *
 * @returns Fresh default settings with no layer or image entries.
 */
export function defaultSettings(): ExportSettings {
  return {
    version: 1,
    exportName: "site",
    crs: { kind: "auto-utm" },
    units: "m",
    basePoint: { kind: "none" },
    boundary: { kind: "extent" },
    offsetM: 0,
    clipMode: "exact",
    drawingScale: 500,
    layers: {},
    images: {},
    combineImages: false,
    combinedImage: defaultCombinedImageOptions(),
    files: { dxf: true, origin: true, prj: true },
    drawing: { include: true, reference: false },
  };
}

/**
 * True when a layer contains at least one point coordinate and every point coordinate carries a
 * finite Z value (for example OpenTopography Spot heights).
 */
function allPointsCarryZ(layer: SourceLayer): boolean {
  let seen = 0;
  const checkPos = (pos: unknown): boolean => {
    if (!Array.isArray(pos) || pos.length < 3) return false;
    const z: unknown = pos[2];
    if (typeof z !== "number" || !Number.isFinite(z)) return false;
    seen += 1;
    return true;
  };
  const visit = (g: unknown): boolean => {
    if (typeof g !== "object" || g === null) return true;
    const { type, coordinates, geometries } = g as {
      type?: unknown;
      coordinates?: unknown;
      geometries?: unknown;
    };
    if (type === "Point") return checkPos(coordinates);
    if (type === "MultiPoint") return Array.isArray(coordinates) && coordinates.every(checkPos);
    if (type === "GeometryCollection") return Array.isArray(geometries) && geometries.every(visit);
    return true;
  };
  return layer.features.every((f) => visit(f.geometry)) && seen > 0;
}

/**
 * Builds default export options for a vector layer.
 *
 * @param layer - The source layer.
 * @param visible - Whether the layer is currently visible in the host.
 * @returns Default options: included when visible, labelled by the host label field, keeping
 *   the map colours and exporting 3D buildings. All-3D point layers default to `"point"` so
 *   spot heights export directly as DXF `POINT` entities; other point layers default to `"block"`.
 */
/** True when every feature is an OpenTopography index contour carrying a non-empty `label`. */
function isIndexContourLayer(layer: SourceLayer): boolean {
  return (
    layer.features.length > 0 &&
    layer.fields.includes("label") &&
    layer.features.every((f) => {
      const props = f.properties;
      return props?.index === true && typeof props.label === "string" && props.label.trim() !== "";
    })
  );
}

export function defaultLayerOptions(layer: SourceLayer, visible: boolean): LayerExportOptions {
  if (layer.terrainMesh) {
    return {
      include: visible,
      labelField: null,
      heightField: null,
      metadata: false,
      metadataFields: "all",
      pointMode: "block",
      keepMapColours: true,
      export3d: true,
    };
  }
  return {
    include: visible,
    labelField: layer.hostLabelField ?? (isIndexContourLayer(layer) ? "label" : null),
    heightField: null,
    metadata: false,
    metadataFields: "all",
    pointMode: allPointsCarryZ(layer) ? "point" : "block",
    keepMapColours: true,
    export3d: true,
  };
}

/**
 * Builds default export options for a raster layer.
 *
 * @returns Default image options (excluded, PNG, quality 85, 0.25 m per pixel).
 */
export function defaultImageOptions(): ImageExportOptions {
  return { include: false, format: "png", quality: 85, lossless: false, metersPerPixel: 0.25 };
}

/**
 * Builds default export options for the combined composite image.
 *
 * @returns Default combined image options (included, PNG, quality 85, 0.25 m per pixel).
 */
export function defaultCombinedImageOptions(): ImageExportOptions {
  return { ...defaultImageOptions(), include: true };
}

function reconcileLayer(raw: unknown, layer: SourceLayer, visible: boolean): LayerExportOptions {
  const d = defaultLayerOptions(layer, visible);
  if (!isDict(raw)) return d;
  const fields = get(raw, "metadataFields");
  const metadataFields =
    fields === "all"
      ? "all"
      : Array.isArray(fields) && fields.every((f) => typeof f === "string")
        ? fields
        : d.metadataFields;
  return {
    include: bool(get(raw, "include"), d.include),
    labelField: stringOrNull(get(raw, "labelField"), d.labelField),
    heightField: stringOrNull(get(raw, "heightField"), d.heightField),
    metadata: bool(get(raw, "metadata"), d.metadata),
    metadataFields,
    pointMode: pick(get(raw, "pointMode"), POINT_MODES, d.pointMode),
    keepMapColours: bool(get(raw, "keepMapColours"), d.keepMapColours),
    export3d: bool(get(raw, "export3d"), d.export3d),
  };
}

function reconcileImage(
  raw: unknown,
  fallback: ImageExportOptions = defaultImageOptions(),
): ImageExportOptions {
  if (!isDict(raw)) return fallback;
  const q = get(raw, "quality");
  return {
    include: bool(get(raw, "include"), fallback.include),
    format: pick(get(raw, "format"), IMAGE_FORMATS, fallback.format),
    quality:
      typeof q === "number" && Number.isInteger(q) && q >= 1 && q <= 100 ? q : fallback.quality,
    lossless: bool(get(raw, "lossless"), fallback.lossless),
    metersPerPixel: positive(get(raw, "metersPerPixel"), fallback.metersPerPixel),
  };
}

function reconcileCrs(raw: unknown): CrsChoice {
  if (isDict(raw)) {
    const kind = get(raw, "kind");
    const code = get(raw, "code");
    const proj4 = get(raw, "proj4");
    if (kind === "auto-utm") return { kind };
    // EPSG:4326 is no longer offered (ruling R24); a stored choice falls back to Auto-UTM.
    if (
      kind === "epsg" &&
      typeof code === "number" &&
      Number.isInteger(code) &&
      code > 0 &&
      code !== 4326
    ) {
      return { kind, code };
    }
    if (kind === "custom" && typeof proj4 === "string" && proj4 !== "") {
      return { kind, proj4, wkt: stringOrNull(get(raw, "wkt"), null) };
    }
  }
  return { kind: "auto-utm" };
}

function reconcileBasePoint(raw: unknown): BasePoint {
  if (isDict(raw) && get(raw, "kind") === "point") {
    const easting = get(raw, "easting");
    const northing = get(raw, "northing");
    if (
      typeof easting === "number" &&
      Number.isFinite(easting) &&
      typeof northing === "number" &&
      Number.isFinite(northing)
    ) {
      return {
        kind: "point",
        easting,
        northing,
        rotationDeg: finite(get(raw, "rotationDeg"), 0),
        crsKey: nonEmptyStringOrNull(get(raw, "crsKey")),
      };
    }
  }
  return { kind: "none" };
}

function reconcileBoundary(raw: unknown): BoundaryChoice {
  if (isDict(raw)) {
    const kind = get(raw, "kind");
    if (kind === "extent" || kind === "view" || kind === "selected" || kind === "sketch") {
      return { kind };
    }
    if (kind === "paper") {
      return {
        kind,
        paper: pick(get(raw, "paper"), PAPER_SIZES, "A3"),
        customMm: vec2(get(raw, "customMm"), true),
        orientation: pick(get(raw, "orientation"), ORIENTATIONS, "landscape"),
        scale: positive(get(raw, "scale"), 500),
        rotationDeg: finite(get(raw, "rotationDeg"), 0),
        centerLngLat: vec2(get(raw, "centerLngLat"), false),
      };
    }
  }
  return { kind: "extent" };
}

/**
 * Validates saved settings against the current project, never throwing.
 *
 * Invalid individual values reset to their defaults, entries for unknown layers or rasters are
 * dropped and new layers or rasters receive defaults. A missing or mismatched version yields
 * defaults.
 *
 * @param raw - Parsed saved settings of unknown shape.
 * @param layers - Vector layers currently in the project.
 * @param visibleIds - Ids of layers currently visible in the host.
 * @param rasters - Raster layers currently in the project.
 * @returns Valid settings with one entry per current layer and raster.
 */
export function reconcileSettings(
  raw: unknown,
  layers: readonly SourceLayer[],
  visibleIds: ReadonlySet<string>,
  rasters: readonly RasterSource[],
): ExportSettings {
  const base = defaultSettings();
  const src: Dict = isDict(raw) && get(raw, "version") === 1 ? raw : {};
  const rawLayers = get(src, "layers");
  const rawImages = get(src, "images");
  const layerDict = isDict(rawLayers) ? rawLayers : {};
  const imageDict = isDict(rawImages) ? rawImages : {};
  const rawFiles = get(src, "files");
  const files = isDict(rawFiles) ? rawFiles : {};
  const rawDrawing = get(src, "drawing");
  const drawing = isDict(rawDrawing) ? rawDrawing : {};
  const name = get(src, "exportName");

  return {
    version: 1,
    exportName: typeof name === "string" && name.trim() !== "" ? name : base.exportName,
    crs: reconcileCrs(get(src, "crs")),
    units: pick(get(src, "units"), UNITS, base.units),
    basePoint: reconcileBasePoint(get(src, "basePoint")),
    boundary: reconcileBoundary(get(src, "boundary")),
    offsetM: nonNegative(get(src, "offsetM"), base.offsetM),
    clipMode: pick(get(src, "clipMode"), CLIP_MODES, base.clipMode),
    drawingScale: positive(get(src, "drawingScale"), base.drawingScale),
    layers: Object.fromEntries(
      layers.map((l) => [l.id, reconcileLayer(get(layerDict, l.id), l, visibleIds.has(l.id))]),
    ),
    images: Object.fromEntries(rasters.map((r) => [r.id, reconcileImage(get(imageDict, r.id))])),
    combineImages: bool(get(src, "combineImages"), base.combineImages ?? false),
    combinedImage: reconcileImage(get(src, "combinedImage"), defaultCombinedImageOptions()),
    files: {
      dxf: bool(get(files, "dxf"), base.files.dxf),
      origin: bool(get(files, "origin"), base.files.origin),
      prj: bool(get(files, "prj"), base.files.prj),
    },
    drawing: {
      include: bool(get(drawing, "include"), base.drawing.include),
      reference: bool(get(drawing, "reference"), base.drawing.reference),
    },
  };
}

/**
 * Serializes settings for persistence.
 *
 * @param s - The settings to serialize.
 * @returns A JSON string that `reconcileSettings` restores to an equal value.
 */
export function serializeSettings(s: ExportSettings): string {
  return JSON.stringify(s);
}
