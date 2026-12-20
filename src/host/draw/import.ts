/**
 * Importing a survey DXF as the drawing's reference, and reloading it from a newer copy of the
 * file. Both replace the reference in one undoable step.
 *
 * The host's `importTextFile` returns the file's text without its name, and has no dialog title:
 * the reference takes the name the user gives in the import dialog, else {@link UNNAMED_SURVEY}.
 * The host decodes the text as UTF-8, so a DXF before R2007 with
 * non-ASCII characters outside `\U+XXXX` escapes (cp1252 / ANSI) is refused by the desktop host
 * or shows U+FFFD on the web.
 * @packageDocumentation
 */

import { resolveCrs } from "../../core/crs/projector";
import type { DrawingStore } from "../../core/draw/store";
import type { ResolvedCrs, SurveyReference } from "../../core/draw/types";
import { placeReference, type PlaceOptions } from "../../core/import/place";
import { ImportError, readDxf, type ReadDxfResult } from "../../core/import/read-dxf";
import type { CrsChoice, Vec2 } from "../../core/types";
import type { HostApp, HostFileDialogOptions } from "../app-types";

/** Name of an imported survey the user did not name: the host does not report the file name. */
const UNNAMED_SURVEY = "survey.dxf";

/** How to place a survey, and the name to give it (blank or absent: {@link UNNAMED_SURVEY}). */
export type SurveyPlacement = PlaceOptions & { name?: string };

/** The open dialog's file-type filter. */
const DXF_FILES: HostFileDialogOptions = { description: "DXF", extensions: ["dxf"] };
/** Undo label of an import. */
const IMPORT_LABEL = "Import survey";
/** Undo label of a reload. */
const RELOAD_LABEL = "Reload survey";
/**
 * Matches the host's error for a file that is not valid UTF-8 (Rust's "stream did not contain
 * valid UTF-8", or a fatal `TextDecoder`'s "The encoded data was not valid for encoding utf-8").
 */
const DECODE_FAILURE = /utf-?8|decode|invalid/i;
/** Site point for resolving stored CRSs, which are never `auto-utm`. */
const ANYWHERE: Vec2 = [0, 0];

/**
 * Lets the user pick a DXF file and reads its text.
 * @param app - The host API.
 * @returns The text, or `null` when the host cannot open files or the user cancels.
 * @throws {@link ImportError} When the host cannot read the file, with the host's error as
 *   `cause`.
 */
async function pickText(app: HostApp): Promise<string | null> {
  try {
    return (await app.importTextFile?.(DXF_FILES)) ?? null;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const error = new ImportError(
      DECODE_FAILURE.test(message)
        ? "The file could not be read as UTF-8 text. Save it as DXF R2007 or later and try again."
        : "The file could not be read.",
    );
    error.cause = cause;
    throw error;
  }
}

/**
 * Turns a CRS choice into its stored form.
 * @param choice - The choice.
 * @param siteLngLat - Site centre `[lon, lat]`, for an automatic UTM choice.
 * @returns The choice, or the EPSG code an automatic UTM choice resolves to.
 * @throws Error When the automatic UTM zone is not in the catalogue.
 */
function resolvedChoice(choice: CrsChoice, siteLngLat: Vec2): ResolvedCrs {
  if (choice.kind !== "auto-utm") return choice;
  const def = resolveCrs(choice, siteLngLat);
  return def.code === null
    ? { kind: "custom", proj4: def.proj4, wkt: def.wkt }
    : { kind: "epsg", code: def.code };
}

/**
 * Places a read survey with the drawing's CRS and records the file's CRS on it.
 * @param read - The read survey.
 * @param fileName - The name to keep.
 * @param opts - The placement; its `drawingCrs` is replaced by `drawingCrs`.
 * @param drawingCrs - The drawing's CRS, or `null`.
 * @returns The reference.
 * @throws NonMetricCrsError or Error from `placeReference`.
 */
function place(
  read: ReadDxfResult,
  fileName: string,
  opts: PlaceOptions,
  drawingCrs: ResolvedCrs | null,
): SurveyReference {
  const fileCrs = resolvedChoice(opts.fileCrs, opts.siteLngLat);
  const ref = placeReference(read, fileName, { ...opts, fileCrs, drawingCrs });
  return { ...ref, fileCrs };
}

/**
 * Imports a survey DXF as the drawing's reference, replacing any previous one (undoable as
 * "Import survey"). The user picks the file, then `ask` chooses its units, placement and CRS.
 * When the drawing has no entities, the drawing takes the file's CRS in the same step, also when
 * it had a CRS (spec section 6.8.2); otherwise the survey is reprojected into the drawing's CRS.
 * @param app - The host API; uses `importTextFile`.
 * @param store - The drawing store.
 * @param ask - Asks how to place the read file and what to call it; resolves to `null` when the
 *   user cancels.
 * @returns How many reference entities were imported and what was skipped, or `null` when the
 *   host cannot open files or the user cancels (the store is then unchanged).
 * @throws {@link ImportError} When the file cannot be read or is not an ASCII DXF;
 *   NonMetricCrsError or Error when a CRS cannot be used.
 */
export async function importSurvey(
  app: HostApp,
  store: DrawingStore,
  ask: (read: ReadDxfResult, fileName: string) => Promise<SurveyPlacement | null>,
): Promise<{ imported: number; skipped: Record<string, number> } | null> {
  const text = await pickText(app);
  if (text === null) return null;
  const read = readDxf(text);
  const opts = await ask(read, UNNAMED_SURVEY);
  if (!opts) return null;
  const d = store.get();
  const adoptCrs = d.entities.length === 0;
  const drawingCrs = adoptCrs ? resolvedChoice(opts.fileCrs, opts.siteLngLat) : d.crs;
  const name = opts.name?.trim() ?? "";
  const reference = place(read, name === "" ? UNNAMED_SURVEY : name, opts, drawingCrs);
  store.apply({ ...d, crs: drawingCrs, reference }, IMPORT_LABEL);
  return { imported: reference.entities.length, skipped: { ...read.skipped } };
}

/**
 * Reloads the survey reference from a file the user picks again, with the stored units,
 * placement and file CRS, into the drawing's current CRS (undoable as "Reload survey"). The
 * stored file name is kept, and so is the on / off state of layers that keep their names.
 * @param app - The host API; uses `importTextFile`.
 * @param store - The drawing store.
 * @returns `true` when the reference was reloaded; `false` without a reference, when the host
 *   cannot open files or the user cancels.
 * @throws {@link ImportError} When the file cannot be read or is not an ASCII DXF;
 *   NonMetricCrsError or Error when a CRS cannot be used.
 */
export async function reloadSurvey(app: HostApp, store: DrawingStore): Promise<boolean> {
  const old = store.get().reference;
  if (!old) return false;
  const text = await pickText(app);
  if (text === null) return false;
  const read = readDxf(text);
  const d = store.get();
  if (d.reference !== old) return false;
  const placed = place(
    read,
    old.fileName,
    {
      units: old.units,
      placement: old.placement,
      fileCrs: old.fileCrs ?? old.crs,
      drawingCrs: null,
      siteLngLat: ANYWHERE,
    },
    d.crs,
  );
  const wasOn = new Map(old.layers.map((l) => [l.name, l.on]));
  const layers = placed.layers.map((l) => ({ ...l, on: wasOn.get(l.name) ?? l.on }));
  store.apply({ ...d, reference: { ...placed, layers } }, RELOAD_LABEL);
  return true;
}
