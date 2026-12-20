import { strToU8, zipSync, type Zippable } from "fflate";
import type { LocalFrame } from "../crs/local-frame";
import { toOriginFile } from "../crs/origin-file";
import type { ImagePlan } from "../raster/capture-plan";
import { worldFileExtension, worldFileText } from "../raster/world-file";
import type { ExportSettings, ImageFormat } from "../types";
import { readmeText } from "./readme";

/** Longest slug produced. */
const MAX_SLUG = 60;

/** Name used inside the zip when the export name has no usable characters. */
const FALLBACK_NAME = "site";

/** File extension for each image format. */
const IMAGE_EXTENSION: Readonly<Record<ImageFormat, string>> = {
  png: ".png",
  jpeg: ".jpg",
  webp: ".webp",
};

/** An encoded raster ready to be packaged. */
export interface PackageImage {
  /** Name of the source layer. */
  layerName: string;
  /** Path of the image inside the zip, from {@link imageZipPaths}. */
  path: string;
  /** Encoding of `bytes`. */
  format: ImageFormat;
  /** Encoded image bytes. */
  bytes: Uint8Array;
  /** Placement of the image, written to its world file. */
  plan: ImagePlan;
}

/** Lower-case slug of `name`, or an empty string when nothing usable remains. */
function baseSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, "");
}

/**
 * Turns a name into a unique file-name slug: lower case, runs of characters outside `a-z0-9`
 * become one `-`, trimmed, at most 60 characters. Duplicates get `-2`, `-3`, and so on; names with
 * no Latin characters become `image-<n>`. The result is added to `used`.
 *
 * @param name - The name to slugify.
 * @param used - Slugs already taken; updated with the returned slug.
 * @returns The unique slug.
 */
export function slugify(name: string, used: Set<string>): string {
  const base = baseSlug(name) || `image-${String(used.size + 1)}`;
  let slug = base;
  for (let n = 2; used.has(slug); n += 1) {
    slug = `${base.slice(0, MAX_SLUG - String(n).length - 1)}-${String(n)}`;
  }
  used.add(slug);
  return slug;
}

/**
 * Gives each image its path inside the zip, `images/<slug><extension>`, slugifying the layer names
 * in order. The DXF sits at the zip root, so the same path is the DXF's relative image reference.
 *
 * @param images - Layer name and format of each image, in export order.
 * @returns One path per image, in the same order.
 */
export function imageZipPaths(
  images: readonly { layerName: string; format: ImageFormat }[],
): string[] {
  const used = new Set<string>();
  return images.map(
    (image) => `images/${slugify(image.layerName, used)}${IMAGE_EXTENSION[image.format]}`,
  );
}

/** Local date as `yyyy-mm-dd`. */
function localDate(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Builds the export zip: the DXF, images with world files, origin file, `.prj` and a README,
 * each only when ticked and available. The output is deterministic: every entry carries the
 * mtime `date`, so the same input gives identical bytes.
 *
 * @param input - Settings, local frame, DXF text (or `null`), encoded images with their zip paths,
 *   report lines for skipped features and the export date.
 * @returns The zip file name `<name>_<yyyy-mm-dd>.zip` (local date) and its bytes.
 */
export function buildPackage(input: {
  settings: ExportSettings;
  frame: LocalFrame;
  dxf: string | null;
  images: readonly PackageImage[];
  skipped: readonly string[];
  date: Date;
}): { fileName: string; bytes: Uint8Array } {
  const { settings, frame, dxf, images, skipped, date } = input;
  const name = baseSlug(settings.exportName) || FALLBACK_NAME;
  const mtime = date;
  const entries: Zippable = {};
  const add = (path: string, data: Uint8Array, level: 0 | 6 = 6): void => {
    entries[path] = [data, { level, mtime }];
  };

  if (settings.files.dxf && dxf !== null) add(`${name}.dxf`, strToU8(dxf));
  for (const image of images) {
    const base = image.path.slice(0, image.path.length - IMAGE_EXTENSION[image.format].length);
    add(image.path, image.bytes, 0);
    add(`${base}${worldFileExtension(image.format)}`, strToU8(worldFileText(image.plan)));
  }
  if (settings.files.origin) {
    add(`${name}.cad-origin.json`, strToU8(`${JSON.stringify(toOriginFile(frame), null, 2)}\n`));
  }
  if (settings.files.prj && frame.crs.wkt !== null) add(`${name}.prj`, strToU8(frame.crs.wkt));

  const readme = readmeText({ settings, frame, files: Object.keys(entries).sort(), skipped });
  add("README.txt", strToU8(readme));
  return { fileName: `${name}_${localDate(date)}.zip`, bytes: zipSync(entries) };
}
