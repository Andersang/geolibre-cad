/**
 * Reading an ASCII DXF survey plan into drawing entities in file units: block references are
 * exploded, curves the drawing model cannot hold are tessellated, and everything else is counted.
 * @packageDocumentation
 */

import DxfParser from "dxf-parser";
import type { DrawEntity } from "../draw/types";
import type { CadColor } from "../types";
import { IDENTITY } from "./affine";
import type { WalkState } from "./emit";
import { addLayer, walk } from "./explode";
import { ImportError } from "./import-error";
import { rawHandler, type RawBlock, type RawEntity } from "./raw-entity";

export { ImportError } from "./import-error";

/** Units a survey file can be drawn in. */
export type ImportUnits = "mm" | "cm" | "m" | "ft" | "in";

/** What {@link readDxf} found in a file. */
export interface ReadDxfResult {
  /** Units from `$INSUNITS`, or `null` when the file does not say (the user must choose). */
  units: ImportUnits | null;
  /** Layers from the LAYER table, then layers used by entities but missing from the table. */
  layers: { name: string; color: CadColor }[];
  /** Entities in file units, with ids `"r1"`, `"r2"`, … in file order after exploding blocks. */
  entities: DrawEntity[];
  /** Whether any curve was replaced by a polyline approximation. */
  approximate: boolean;
  /** How many entities were left out, by DXF type name (or a reason in brackets). */
  skipped: Record<string, number>;
}

/** Metres per file unit. */
export const METRES_PER_UNIT: Readonly<Record<ImportUnits, number>> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  ft: 0.3048,
  in: 0.0254,
};

const BINARY_MESSAGE = "This is a binary DXF. Save it as ASCII DXF and try again.";
const DWG_MESSAGE = "This is a DWG file, not a DXF. Save it as DXF from your CAD program.";
const NOT_DXF_MESSAGE = "This file is not a DXF.";

/** `$INSUNITS` codes the import understands. US survey feet (21) and the rest are not. */
const INSUNITS: ReadonlyMap<number, ImportUnits> = new Map([
  [1, "in"],
  [2, "ft"],
  [4, "mm"],
  [5, "cm"],
  [6, "m"],
]);

/** Most objects (entities, and INSERT cells) after exploding blocks. */
const MAX_OBJECTS = 2_000_000;

import { CHORD_TOL_M } from "../cad/constants";

/** Group pairs searched for the first `0 SECTION` before a file is called not a DXF. */
const SECTION_SEARCH_PAIRS = 64;

/** The parts of dxf-parser's result the import reads. */
interface ParsedDxf {
  header?: Record<string, unknown>;
  entities?: RawEntity[];
  blocks?: Record<string, RawBlock | undefined>;
  tables?: { layer?: { layers?: Record<string, { name?: unknown; colorIndex?: unknown }> } };
}

/**
 * Lists every value that follows a `0` code line, a superset of the entity type names.
 * @param text - The DXF text.
 * @returns The names.
 */
function zeroGroupNames(text: string): Set<string> {
  const names = new Set<string>();
  // The name is captured in a lookahead so a `0` value line cannot swallow the next pair.
  for (const m of text.matchAll(/^[ \t]*0[ \t]*(?:\r\n|\r|\n)(?=[ \t]*([^\r\n]*?)[ \t]*$)/gm)) {
    const name = m[1];
    if (name) names.add(name);
  }
  return names;
}

/**
 * Tells whether one of the first group pairs is `0 SECTION`.
 * @param text - The DXF text.
 * @returns `true` when the file opens like a DXF.
 */
function opensWithSection(text: string): boolean {
  const lines = text.slice(0, 16384).split(/\r\n|\r|\n/);
  const end = Math.min(lines.length - 1, SECTION_SEARCH_PAIRS * 2);
  for (let i = 0; i < end; i += 2) {
    if (lines[i]?.trim() === "0" && lines[i + 1]?.trim() === "SECTION") return true;
  }
  return false;
}

/**
 * Parses DXF text with dxf-parser, keeping every entity's groups.
 * @param text - The DXF text.
 * @returns The parse result.
 * @throws {@link ImportError} When the text does not parse.
 */
function parse(text: string): ParsedDxf {
  const parser = new DxfParser();
  for (const name of zeroGroupNames(text)) parser.registerEntityHandler(rawHandler(name));
  let dxf: unknown;
  try {
    dxf = parser.parse(text);
  } catch {
    throw new ImportError(NOT_DXF_MESSAGE);
  }
  if (typeof dxf !== "object" || dxf === null) throw new ImportError(NOT_DXF_MESSAGE);
  return dxf;
}

/**
 * Lists the LAYER table into the walk state. Layer true colours and on/off are not read
 * (dxf-parser keeps only the ACI).
 * @param state - The walk state.
 * @param dxf - The parse result.
 */
function addTableLayers(state: WalkState, dxf: ParsedDxf): void {
  for (const record of Object.values(dxf.tables?.layer?.layers ?? {})) {
    if (typeof record.name !== "string") continue;
    const index = typeof record.colorIndex === "number" ? Math.abs(record.colorIndex) : 7;
    addLayer(state, record.name, { trueColor: null, aci: index >= 1 && index <= 255 ? index : 7 });
  }
}

/**
 * Reads a DXF with a given object limit; {@link readDxf} uses 2 000 000.
 * @internal
 * @param text - The file's text.
 * @param limit - Most entities, and most INSERT cells, after exploding blocks.
 * @returns As {@link readDxf}.
 * @throws {@link ImportError} As {@link readDxf}.
 */
export function readDxfWithLimit(text: string, limit: number): ReadDxfResult {
  // A byte order mark (U+FEFF) is not part of the DXF.
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (body.startsWith("AutoCAD Binary DXF")) throw new ImportError(BINARY_MESSAGE);
  if (/^AC10\d\d/.test(body)) throw new ImportError(DWG_MESSAGE);
  if (!opensWithSection(body)) throw new ImportError(NOT_DXF_MESSAGE);
  const dxf = parse(body);
  const code = dxf.header?.$INSUNITS;
  const units = typeof code === "number" ? (INSUNITS.get(code) ?? null) : null;
  const state: WalkState = {
    blocks: dxf.blocks ?? {},
    layers: [],
    layerIndex: new Map(),
    stack: new Set(),
    tol: CHORD_TOL_M / METRES_PER_UNIT[units ?? "m"],
    limit,
    cells: 0,
    entities: [],
    skipped: {},
    approximate: false,
    nextId: 1,
  };
  addTableLayers(state, dxf);
  walk(state, dxf.entities ?? [], IDENTITY, null, 0);
  return {
    units,
    layers: state.layers,
    entities: state.entities,
    approximate: state.approximate,
    skipped: state.skipped,
  };
}

/**
 * Reads an ASCII DXF survey plan.
 *
 * LINE, ARC, CIRCLE, LWPOLYLINE, 2D and 3D POLYLINE (bulges kept), TEXT, ATTRIB, MTEXT
 * (formatting stripped) and POINT (a zero-length line) are converted; INSERTs (and MINSERT
 * arrays) and DIMENSIONs (through their rendered block) are exploded up to 16 levels deep, and a
 * block that inserts itself is skipped; SPLINE and ELLIPSE, and arcs under a non-uniform block
 * scale, are tessellated to 1 mm. Every other entity type is counted in `skipped`. Paper-space
 * and invisible entities are left out. Tilted extrusions are treated as ±Z. MTEXT keeps its
 * insertion point whatever its attachment point (it is anchored as if top-left). Layer names
 * are matched ignoring case, keeping the LAYER table's spelling. Text `\U+XXXX` escapes and
 * `%%` codes are decoded.
 *
 * `$INSUNITS` 1, 2, 4, 5 and 6 give inches, international feet, millimetres, centimetres and
 * metres; 0, a missing value and every other code (including 21, US survey feet) give `null` so
 * the user is asked; tessellation then assumes metres for its 1 mm tolerance.
 *
 * @param text - The file's text: UTF-8 for R2007 and later, otherwise as decoded by the caller
 *   (latin1 or cp1252 are fine; non-ASCII is usually written as `\U+XXXX`).
 * @returns The units, layers, entities in file units and what was approximated or skipped.
 * @throws {@link ImportError} When the text is a binary DXF, a DWG, or not a DXF, or has more
 *   than 2 000 000 objects after exploding blocks.
 */
export function readDxf(text: string): ReadDxfResult {
  return readDxfWithLimit(text, MAX_OBJECTS);
}
