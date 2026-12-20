/**
 * Image encoding and format probing through the browser's canvas encoders.
 * @packageDocumentation
 */

import type { RgbaImage } from "../core/raster/resample";
import type { ImageFormat } from "../core/types";

/** Which formats the browser can encode. */
export interface SupportedImageFormats {
  png: boolean;
  jpeg: boolean;
  webp: boolean;
  /** WebP at quality 1.0 round-trips pixel-identical. */
  webpLossless: boolean;
}

/** Encodes an image to the bytes of a MIME type at a quality in 0..1. */
export type ImageEncoder = (img: RgbaImage, mime: string, quality: number) => Promise<Uint8Array>;

const MIME: Readonly<Record<ImageFormat, string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

let cachedFormats: Promise<SupportedImageFormats> | null = null;

/** Draws an image on a fresh canvas and encodes it. */
const canvasEncoder: ImageEncoder = async (img, mime, quality) => {
  const bytes =
    img.data.buffer instanceof ArrayBuffer &&
    img.data.byteOffset === 0 &&
    img.data.byteLength === img.data.buffer.byteLength
      ? (img.data as Uint8ClampedArray<ArrayBuffer>)
      : new Uint8ClampedArray(img.data);
  const imageData = new ImageData(bytes, img.width, img.height);
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(img.width, img.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create a canvas to encode the image");
    context.putImageData(imageData, 0, 0);
    const blob = await canvas.convertToBlob({ type: mime, quality });
    return blobBytes(blob, mime);
  }
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create a canvas to encode the image");
  context.putImageData(imageData, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, mime, quality);
  });
  if (!blob) throw new Error("The browser could not encode the image");
  return blobBytes(blob, mime);
};

/** Reads a blob, rejecting when the browser silently fell back to another type. */
async function blobBytes(blob: Blob, mime: string): Promise<Uint8Array> {
  if (blob.type !== mime) throw new Error(`The browser cannot encode ${mime}`);
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Returns a copy of the image with transparency composited onto white.
 * @param img - The source image.
 * @returns An opaque image.
 */
export function flattenOnWhite(img: RgbaImage): RgbaImage {
  const data = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < img.data.length; i += 4) {
    const a = (img.data[i + 3] ?? 0) / 255;
    for (let c = 0; c < 3; c++) data[i + c] = (img.data[i + c] ?? 0) * a + 255 * (1 - a);
    data[i + 3] = 255;
  }
  return { width: img.width, height: img.height, data };
}

/**
 * Encodes an image. JPEG is flattened onto white first.
 * @param img - The RGBA image.
 * @param format - Target format.
 * @param quality - Quality 1..100 (ignored for PNG and lossless WebP).
 * @param lossless - Encode WebP at quality 1.0.
 * @param encode - The encoder; defaults to the canvas encoder (a test seam).
 * @returns The encoded bytes.
 * @throws Error when the browser cannot encode the format.
 */
export async function encodeImage(
  img: RgbaImage,
  format: ImageFormat,
  quality: number,
  lossless: boolean,
  encode: ImageEncoder = canvasEncoder,
): Promise<Uint8Array> {
  const source = format === "jpeg" ? flattenOnWhite(img) : img;
  const q = lossless && format === "webp" ? 1 : quality / 100;
  return encode(source, MIME[format], q);
}

/** Whether the encoder honours a MIME type for a 2x2 image. */
async function encodes(mime: string): Promise<boolean> {
  try {
    const img = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(128) };
    await canvasEncoder(img, mime, 0.9);
    return true;
  } catch {
    return false;
  }
}

/** A 2D context on an offscreen or DOM canvas, or `null` when none can be made. */
function scratchContext(
  width: number,
  height: number,
): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height).getContext("2d");
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d");
}

/** Whether a 16x16 noise image survives a WebP quality 1.0 round trip exactly. */
async function webpIsLossless(): Promise<boolean> {
  try {
    const size = 16;
    const data = new Uint8ClampedArray(size * size * 4);
    let seed = 12345;
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      data[i] = i % 4 === 3 ? 255 : seed >> 16;
    }
    const bytes = await canvasEncoder({ width: size, height: size, data }, MIME.webp, 1);
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: MIME.webp }));
    try {
      const context = scratchContext(size, size);
      if (!context) return false;
      context.drawImage(bitmap, 0, 0);
      const back = context.getImageData(0, 0, size, size).data;
      return back.every((value, i) => value === data[i]);
    } finally {
      bitmap.close();
    }
  } catch {
    return false;
  }
}

/**
 * Probes which image formats the browser can encode. The result is cached.
 * @returns The supported formats.
 * @throws Never throws; a failing probe reports the format unsupported.
 */
export function supportedImageFormats(): Promise<SupportedImageFormats> {
  cachedFormats ??= (async () => {
    const [png, jpeg, webp] = await Promise.all([
      encodes(MIME.png),
      encodes(MIME.jpeg),
      encodes(MIME.webp),
    ]);
    return { png, jpeg, webp, webpLossless: webp && (await webpIsLossless()) };
  })();
  return cachedFormats;
}
