import type { LocalFrame } from "../crs/local-frame";
import { ARC_APPROXIMATION_SUFFIX } from "../scene/cad-entities";
import type { ExportSettings } from "../types";

/** Line ending used in README.txt so Windows Notepad displays it properly. */
const EOL = "\r\n";

/** Note for British National Grid, ruling R8. */
const BNG_NOTE =
  "British National Grid uses a 7-parameter Helmert transformation; " +
  "absolute accuracy about 5 m versus OSTN15.";

/** Describes the CRS as `<name> (EPSG:<code>)` or `<name> (custom PROJ definition)`. */
function crsLine(frame: LocalFrame): string {
  const { code, name } = frame.crs;
  return code === null ? `${name} (custom PROJ definition)` : `${name} (EPSG:${String(code)})`;
}

/** Describes the base point and rotation, or "true coordinates" when there is none. */
function originLines(frame: LocalFrame): string[] {
  const base = frame.basePoint;
  if (base.kind === "none") return ["Origin: none (true coordinates in the projected CRS)"];
  return [
    `Base point (projected): E ${String(base.easting)}, N ${String(base.northing)}`,
    `Rotation: ${String(base.rotationDeg)} degrees counter-clockwise`,
  ];
}

/** True when a zip entry is an image of one of the given extensions. */
function isImage(file: string, extensions: readonly string[]): boolean {
  return file.startsWith("images/") && extensions.some((ext) => file.endsWith(ext));
}

/** Describes the drawing units; `ft` is the international foot. */
function unitsLine(frame: LocalFrame): string {
  return frame.units === "ft"
    ? "Units: ft (international foot, 0.3048 m)"
    : `Units: ${frame.units}`;
}

/** The "Attaching images" section, or nothing when the zip has no images. */
function imageLines(files: readonly string[]): string[] {
  if (!files.some((f) => isImage(f, [".png", ".jpg", ".webp"]))) return [];
  const hasDxf = files.some((f) => f.endsWith(".dxf"));
  const referenced = hasDxf && files.some((f) => isImage(f, [".png", ".jpg"]));
  return [
    "",
    "Attaching images",
    ...(referenced
      ? ["AutoCAD: PNG and JPEG images are already referenced as IMAGE entities in the DXF."]
      : []),
    "AutoCAD: to attach an image yourself, run IMAGEATTACH and use the values in the matching",
    "world file (insertion point and pixel size, in drawing units).",
    "AutoCAD cannot attach WebP images; use PNG or JPEG if you need them in AutoCAD.",
    "Rhino: run the Picture command and place the image using the values in the world file.",
  ];
}

/** The "Editing features" section, or nothing when no exported layer carries metadata. */
function editingLines(settings: ExportSettings, files: readonly string[]): string[] {
  const hasDxf = files.some((f) => f.endsWith(".dxf"));
  const metadata = Object.values(settings.layers).some((l) => l.include && l.metadata);
  if (!hasDxf || !metadata) return [];
  return [
    "",
    "Editing features",
    "Layers exported with metadata write lines and polygons as one block per feature so that",
    "attributes stay attached. To edit the geometry, open the block with BEDIT or REFEDIT.",
    "EXPLODE drops the attributes.",
  ];
}

/** The "Labels" section, or nothing when no DXF is written or no exported layer has labels. */
function labelLines(settings: ExportSettings, files: readonly string[]): string[] {
  const hasDxf = files.some((f) => f.endsWith(".dxf"));
  const labelled = Object.values(settings.layers).some((l) => l.include && l.labelField !== null);
  if (!hasDxf || !labelled) return [];
  return [
    "",
    "Labels",
    "Labels use the Arial font; labels in Chinese, Tamil, Thai and similar scripts need the text",
    "style's font changed to one with those glyphs (for example SimSun) in CAD.",
  ];
}

/**
 * Builds the README.txt text for an export package.
 *
 * The image section appears only when the zip holds images, and its IMAGE-entity sentence only
 * when a DXF references PNG or JPEG images; the block-editing section only when a ticked layer
 * has metadata on; the label-font section only when a DXF is written and a ticked layer has a
 * label field. Warnings that arcs were converted to short segments (a drawing in another CRS)
 * are taken out of the skipped lines and listed once each under "Accuracy".
 *
 * @param input - The export settings, the local frame, the zip entries other than the README
 *   and the report lines for features that were skipped.
 * @returns Plain text with CRLF line endings, to be encoded as UTF-8.
 */
export function readmeText(input: {
  settings: ExportSettings;
  frame: LocalFrame;
  files: readonly string[];
  skipped: readonly string[];
}): string {
  const { settings, frame, files, skipped } = input;
  const lines: string[] = [
    `CAD export: ${settings.exportName}`,
    "",
    "Coordinate system",
    `CRS: ${crsLine(frame)}`,
    unitsLine(frame),
    ...originLines(frame),
    "",
    "To get back to world coordinates, reverse this formula:",
    "  CAD = rotate(projected − base point) × units",
    "where projected and the base point are projected metres in the CRS above, and units is the",
    ...(settings.files.origin
      ? [
          "number of drawing units per metre. The .cad-origin.json file holds the same values and can",
          "be loaded back into the plugin to place the drawing on the map.",
        ]
      : ["number of drawing units per metre."]),
    "",
    "Files",
    ...files.map((f) => `  ${f}`),
    ...imageLines(files),
    ...editingLines(settings, files),
    ...labelLines(settings, files),
  ];
  const approximations: string[] = [];
  const others: string[] = [];
  for (const line of skipped) {
    if (!line.endsWith(ARC_APPROXIMATION_SUFFIX)) others.push(line);
    else if (!approximations.includes(line)) approximations.push(line);
  }
  const accuracy = frame.crs.code === 27700 ? [BNG_NOTE, ...approximations] : approximations;
  if (accuracy.length > 0) lines.push("", "Accuracy", ...accuracy);
  if (others.length > 0) lines.push("", "Skipped", ...others);
  return lines.join(EOL) + EOL;
}
