/**
 * JSON serialization and strict validation of drawings.
 * @packageDocumentation
 */

import { HATCH_PATTERNS } from "../dxf/hatch-patterns";
import type { CadColor, Vec2 } from "../types";
import { normAngle } from "./geom/angle";
import { normaliseCurrentLayer } from "./model";
import type {
  DimStyle,
  DimensionDef,
  DrawEntity,
  DrawLayer,
  Drawing,
  EntityStyle,
  Linetype,
  PolyVertex,
  ResolvedCrs,
  SurveyReference,
} from "./types";

/** Raised when stored drawing data is malformed. */
export class DrawingFormatError extends Error {
  /**
   * Creates the error.
   * @param message - What is wrong with the data.
   */
  public constructor(message: string) {
    super(message);
    this.name = "DrawingFormatError";
  }
}

const LINETYPES: readonly Linetype[] = [
  "Continuous",
  "Dashed",
  "Hidden",
  "Center",
  "Phantom",
  "Dot",
];
const ENTITY_ID = /^e[1-9]\d*$/;
const REFERENCE_UNITS = ["mm", "cm", "m", "ft", "in"] as const;

type Obj = Record<string, unknown>;

function fail(path: string, what: string): never {
  throw new DrawingFormatError(`${path}: ${what}`);
}

function obj(v: unknown, path: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(path, "expected an object");
  return v as Obj;
}

function arr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) fail(path, "expected an array");
  return v as unknown[];
}

function num(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "expected a finite number");
  return v;
}

function positive(v: unknown, path: string): number {
  const n = num(v, path);
  if (n <= 0) fail(path, "expected a positive number");
  return n;
}

function int(v: unknown, path: string, min: number, max = Infinity): number {
  const n = num(v, path);
  if (!Number.isInteger(n) || n < min || n > max) {
    const bound = Number.isFinite(max)
      ? `between ${String(min)} and ${String(max)}`
      : `>= ${String(min)}`;
    fail(path, `expected an integer ${bound}`);
  }
  return n;
}

function str(v: unknown, path: string): string {
  if (typeof v !== "string") fail(path, "expected a string");
  return v;
}

function bool(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") fail(path, "expected a boolean");
  return v;
}

function nullable<T>(v: unknown, parse: (x: unknown) => T): T | null {
  return v === null ? null : parse(v);
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string): T {
  const found = allowed.find((a) => a === v);
  if (found === undefined) fail(path, `expected one of ${allowed.join(", ")}`);
  return found;
}

function vec2(v: unknown, path: string): Vec2 {
  const a = arr(v, path);
  if (a.length !== 2) fail(path, "expected [x, y]");
  return [num(a[0], `${path}[0]`), num(a[1], `${path}[1]`)];
}

function parseColor(v: unknown, path: string): CadColor {
  const o = obj(v, path);
  const trueColor = nullable(o.trueColor, (x) => int(x, `${path}.trueColor`, 0, 0xffffff));
  return { aci: int(o.aci, `${path}.aci`, 0, 256), trueColor };
}

function parseCrs(v: unknown, path: string): ResolvedCrs {
  const o = obj(v, path);
  if (o.kind === "epsg") return { kind: "epsg", code: int(o.code, `${path}.code`, 1) };
  if (o.kind === "custom") {
    return {
      kind: "custom",
      proj4: str(o.proj4, `${path}.proj4`),
      wkt: nullable(o.wkt, (x) => str(x, `${path}.wkt`)),
    };
  }
  return fail(path, "the CRS must be resolved (epsg or custom), not auto-utm");
}

function parseStyle(v: unknown, path: string): EntityStyle {
  const o = obj(v, path);
  return {
    color: nullable(o.color, (x) => parseColor(x, `${path}.color`)),
    linetype: nullable(o.linetype, (x) => oneOf(x, LINETYPES, `${path}.linetype`)),
    lineweight: nullable(o.lineweight, (x) => num(x, `${path}.lineweight`)),
  };
}

function parseDimension(v: unknown, path: string): DimensionDef {
  const o = obj(v, path);
  const text = nullable(o.text, (x) => str(x, `${path}.text`));
  const p = (key: string): Vec2 => vec2(o[key], `${path}.${key}`);
  switch (o.kind) {
    case "linear":
      return {
        kind: "linear",
        p1: p("p1"),
        p2: p("p2"),
        at: p("at"),
        rotation: normAngle(num(o.rotation, `${path}.rotation`)),
        text,
      };
    case "aligned":
      return { kind: "aligned", p1: p("p1"), p2: p("p2"), at: p("at"), text };
    case "angular":
      return {
        kind: "angular",
        vertex: p("vertex"),
        p1: p("p1"),
        p2: p("p2"),
        at: p("at"),
        text,
      };
    case "radius":
    case "diameter":
      return {
        kind: o.kind,
        c: p("c"),
        r: positive(o.r, `${path}.r`),
        angle: num(o.angle, `${path}.angle`),
        text,
      };
    default:
      return fail(`${path}.kind`, "unknown dimension kind");
  }
}

function parseVertex(v: unknown, path: string): PolyVertex {
  const o = obj(v, path);
  return { p: vec2(o.p, `${path}.p`), bulge: num(o.bulge, `${path}.bulge`) };
}

function parseEntity(v: unknown, path: string, layers: ReadonlySet<string>): DrawEntity {
  const o = obj(v, path);
  const layer = str(o.layer, `${path}.layer`);
  if (!layers.has(layer)) fail(`${path}.layer`, `undefined layer "${layer}"`);
  const id = str(o.id, `${path}.id`);
  if (!ENTITY_ID.test(id)) fail(`${path}.id`, `invalid entity id "${id}"`);
  const base = {
    id,
    layer,
    style: parseStyle(o.style, `${path}.style`),
  };
  switch (o.type) {
    case "line":
      return { ...base, type: "line", a: vec2(o.a, `${path}.a`), b: vec2(o.b, `${path}.b`) };
    case "arc":
      return {
        ...base,
        type: "arc",
        c: vec2(o.c, `${path}.c`),
        r: positive(o.r, `${path}.r`),
        start: normAngle(num(o.start, `${path}.start`)),
        end: normAngle(num(o.end, `${path}.end`)),
      };
    case "circle":
      return { ...base, type: "circle", c: vec2(o.c, `${path}.c`), r: positive(o.r, `${path}.r`) };
    case "polyline": {
      const vertices = arr(o.vertices, `${path}.vertices`).map((x, i) =>
        parseVertex(x, `${path}.vertices[${String(i)}]`),
      );
      if (vertices.length < 2) fail(`${path}.vertices`, "a polyline needs at least 2 vertices");
      return { ...base, type: "polyline", vertices, closed: bool(o.closed, `${path}.closed`) };
    }
    case "text":
      return {
        ...base,
        type: "text",
        at: vec2(o.at, `${path}.at`),
        height: positive(o.height, `${path}.height`),
        rotation: num(o.rotation, `${path}.rotation`),
        text: str(o.text, `${path}.text`),
      };
    case "dimension":
      return { ...base, type: "dimension", dim: parseDimension(o.dim, `${path}.dim`) };
    case "hatch": {
      const loops = arr(o.loops, `${path}.loops`).map((rawLoop, i) => {
        const verts = arr(rawLoop, `${path}.loops[${String(i)}]`).map((x, j) =>
          parseVertex(x, `${path}.loops[${String(i)}][${String(j)}]`),
        );
        if (verts.length < 2) {
          fail(`${path}.loops[${String(i)}]`, "a hatch loop needs at least 2 vertices");
        }
        return verts;
      });
      if (loops.length === 0) fail(`${path}.loops`, "a hatch needs at least 1 loop");
      return {
        ...base,
        type: "hatch",
        loops,
        pattern: oneOf(o.pattern, HATCH_PATTERNS, `${path}.pattern`),
        scale: positive(o.scale, `${path}.scale`),
        angle: normAngle(num(o.angle, `${path}.angle`)),
      };
    }
    default:
      return fail(`${path}.type`, "unknown entity type");
  }
}

/**
 * Counts the entities a lenient parse left out; `null` for a strict parse, where a bad entity
 * fails the whole drawing.
 */
type Dropped = { count: number } | null;

function parseEntities(
  v: unknown,
  path: string,
  layers: ReadonlySet<string>,
  dropped: Dropped,
): DrawEntity[] {
  const seen = new Set<string>();
  const out: DrawEntity[] = [];
  for (const [i, x] of arr(v, path).entries()) {
    try {
      const entity = parseEntity(x, `${path}[${String(i)}]`, layers);
      if (seen.has(entity.id)) fail(`${path}[${String(i)}].id`, `duplicate id "${entity.id}"`);
      seen.add(entity.id);
      out.push(entity);
    } catch (error) {
      if (!dropped || !(error instanceof DrawingFormatError)) throw error;
      dropped.count += 1;
    }
  }
  return out;
}

function parseLayer(v: unknown, path: string): DrawLayer {
  const o = obj(v, path);
  return {
    name: str(o.name, `${path}.name`),
    color: parseColor(o.color, `${path}.color`),
    linetype: oneOf(o.linetype, LINETYPES, `${path}.linetype`),
    lineweight: num(o.lineweight, `${path}.lineweight`),
    on: bool(o.on, `${path}.on`),
    locked: bool(o.locked, `${path}.locked`),
  };
}

function parseDimStyle(v: unknown, path: string): DimStyle {
  const o = obj(v, path);
  return {
    textHeight: positive(o.textHeight, `${path}.textHeight`),
    arrowSize: positive(o.arrowSize, `${path}.arrowSize`),
    extOffset: num(o.extOffset, `${path}.extOffset`),
    extBeyond: num(o.extBeyond, `${path}.extBeyond`),
    decimals: int(o.decimals, `${path}.decimals`, 0, 100),
  };
}

function parseReference(v: unknown, path: string, dropped: Dropped): SurveyReference {
  const o = obj(v, path);
  const layers = arr(o.layers, `${path}.layers`).map((x, i) => {
    const l = obj(x, `${path}.layers[${String(i)}]`);
    return {
      name: str(l.name, `${path}.layers[${String(i)}].name`),
      color: parseColor(l.color, `${path}.layers[${String(i)}].color`),
      on: bool(l.on, `${path}.layers[${String(i)}].on`),
    };
  });
  const layerNames = new Set<string>();
  for (const [i, layer] of layers.entries()) {
    if (layerNames.has(layer.name)) {
      fail(`${path}.layers[${String(i)}].name`, `duplicate layer "${layer.name}"`);
    }
    layerNames.add(layer.name);
  }
  const placementRaw = obj(o.placement, `${path}.placement`);
  const placement: SurveyReference["placement"] =
    placementRaw.kind === "as-is"
      ? { kind: "as-is" }
      : placementRaw.kind === "local"
        ? {
            kind: "local",
            easting: num(placementRaw.easting, `${path}.placement.easting`),
            northing: num(placementRaw.northing, `${path}.placement.northing`),
            rotationDeg: num(placementRaw.rotationDeg, `${path}.placement.rotationDeg`),
          }
        : fail(`${path}.placement.kind`, "unknown placement kind");
  const skippedRaw = obj(o.skipped, `${path}.skipped`);
  const skipped: Record<string, number> = {};
  for (const [key, count] of Object.entries(skippedRaw)) {
    skipped[key] = int(count, `${path}.skipped.${key}`, 0);
  }
  return {
    fileName: str(o.fileName, `${path}.fileName`),
    crs: parseCrs(o.crs, `${path}.crs`),
    ...(o.fileCrs === undefined || o.fileCrs === null
      ? {}
      : { fileCrs: parseCrs(o.fileCrs, `${path}.fileCrs`) }),
    units: oneOf(o.units, REFERENCE_UNITS, `${path}.units`),
    placement,
    layers,
    entities: parseEntities(
      o.entities,
      `${path}.entities`,
      new Set(layers.map((l) => l.name)),
      dropped,
    ),
    approximate: bool(o.approximate, `${path}.approximate`),
    skipped,
  };
}

/**
 * Converts a drawing to a JSON-safe value.
 * @param d - The drawing.
 * @returns A plain, JSON-safe copy of the drawing.
 */
export function serializeDrawing(d: Drawing): unknown {
  return JSON.parse(JSON.stringify(d)) as unknown;
}

/**
 * Validates stored drawing data and rebuilds the drawing, normalising arc angles into
 * `[0, 2π)`. A drawing whose current layer is "0" (saved before layer "0" was hidden) gets
 * "Layer 1" as its current layer ({@link normaliseCurrentLayer}).
 * @param raw - Parsed JSON.
 * @returns The validated drawing.
 * @throws DrawingFormatError When the data is malformed, has an unsupported version, uses an
 * unresolved CRS, or references an undefined layer.
 */
export function parseDrawing(raw: unknown): Drawing {
  return parseWith(raw, null);
}

/**
 * Reads stored drawing data like {@link parseDrawing}, but leaves out each entity (of the drawing
 * or of its survey reference) that cannot be read, such as one with a coordinate saved as `null`,
 * instead of failing the whole drawing. A `nextId` that does not exceed every entity id is
 * raised.
 * @param raw - Parsed JSON.
 * @returns The drawing and how many entities were left out.
 * @throws DrawingFormatError When anything but an entity is malformed: the version, the layers,
 * the current layer, the dimension style, the CRS or the reference's own fields.
 */
export function parseDrawingLenient(raw: unknown): { drawing: Drawing; dropped: number } {
  const dropped = { count: 0 };
  const drawing = parseWith(raw, dropped);
  return { drawing, dropped: dropped.count };
}

function parseWith(raw: unknown, dropped: Dropped): Drawing {
  const o = obj(raw, "drawing");
  if (o.version !== 1) fail("drawing.version", "unsupported version");
  const layers = arr(o.layers, "drawing.layers").map((x, i) =>
    parseLayer(x, `drawing.layers[${String(i)}]`),
  );
  const names = new Set<string>();
  for (const layer of layers) {
    if (names.has(layer.name)) fail("drawing.layers", `duplicate layer "${layer.name}"`);
    names.add(layer.name);
  }
  const currentLayer = str(o.currentLayer, "drawing.currentLayer");
  if (!names.has(currentLayer)) fail("drawing.currentLayer", `undefined layer "${currentLayer}"`);
  const entities = parseEntities(o.entities, "drawing.entities", names, dropped);
  let nextId = int(o.nextId, "drawing.nextId", 1);
  for (const e of entities) {
    const n = Number(e.id.slice(1));
    if (n < nextId) continue;
    if (!dropped) {
      fail("drawing.nextId", `nextId ${String(nextId)} does not exceed entity id "${e.id}"`);
    }
    nextId = n + 1;
  }
  return normaliseCurrentLayer({
    version: 1,
    crs: nullable(o.crs, (x) => parseCrs(x, "drawing.crs")),
    layers,
    currentLayer,
    entities,
    dimStyle: parseDimStyle(o.dimStyle, "drawing.dimStyle"),
    nextId,
    reference: nullable(o.reference, (x) => parseReference(x, "drawing.reference", dropped)),
  });
}
