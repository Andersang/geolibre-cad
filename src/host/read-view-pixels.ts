/**
 * Reads the pixels the map shows: MapLibre's frame from its own WebGL context, with any other
 * full-viewport canvas of the map container (a deck.gl overlay) composited on top.
 * @packageDocumentation
 */

import type { Map as MapLibreMap } from "maplibre-gl";
import type { RgbaImage } from "../core/raster/resample";

/** Class of GeoLibre's visual-effects canvas, which never belongs in an image. */
const EFFECTS_CANVAS_CLASS = "geolibre-effects-canvas";
/** Share of the map canvas size a canvas must reach to count as a map surface. */
const FULL_VIEWPORT_SHARE = 0.9;
/** Most queued WebGL errors drained before reading. */
const MAX_DRAINED_ERRORS = 16;

/** A WebGL 1 or 2 context. */
type GlContext = WebGLRenderingContext | WebGL2RenderingContext;

/**
 * Converts the result of `gl.readPixels` into a top-down RGBA image.
 *
 * @param pixels - Rows bottom-up, as WebGL returns them.
 * @param width - Width in pixels.
 * @param height - Height in pixels.
 * @param premultiplied - Whether the colours are premultiplied by alpha (the WebGL default).
 * @returns The image with rows top-down and straight (not premultiplied) alpha.
 */
export function glPixelsToImage(
  pixels: Uint8Array,
  width: number,
  height: number,
  premultiplied: boolean,
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row++) {
    const from = (height - 1 - row) * rowBytes;
    data.set(pixels.subarray(from, from + rowBytes), row * rowBytes);
  }
  if (premultiplied) {
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] ?? 0;
      if (alpha === 0 || alpha === 255) continue;
      for (let c = 0; c < 3; c++) data[i + c] = ((data[i + c] ?? 0) * 255) / alpha;
    }
  }
  return { width, height, data };
}

/** The WebGL context MapLibre already holds on its canvas, or `null` when there is none. */
function glContextOf(canvas: HTMLCanvasElement): GlContext | null {
  // A canvas keeps the context it was first given; asking for another kind returns null.
  return canvas.getContext("webgl2") ?? canvas.getContext("webgl");
}

/**
 * Reads the default framebuffer of a WebGL context, leaving MapLibre's bindings as they were.
 *
 * @returns The image, or `null` when the context is lost or reports an error.
 */
function readGlPixels(gl: GlContext, width: number, height: number): RgbaImage | null {
  if (gl.isContextLost()) return null;
  // Clear errors queued by earlier calls, so a later error belongs to this read.
  let drained = 0;
  while (drained < MAX_DRAINED_ERRORS && gl.getError() !== gl.NO_ERROR) drained += 1;
  const gl2 = gl as Partial<WebGL2RenderingContext>;
  const packBinding = gl2.PIXEL_PACK_BUFFER_BINDING;
  const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const previousPack =
    packBinding === undefined ? null : (gl.getParameter(packBinding) as WebGLBuffer | null);
  const pixels = new Uint8Array(width * height * 4);
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (previousPack && gl2.PIXEL_PACK_BUFFER !== undefined) {
      gl.bindBuffer(gl2.PIXEL_PACK_BUFFER, null);
    }
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.getError() !== gl.NO_ERROR) return null;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    if (previousPack && gl2.PIXEL_PACK_BUFFER !== undefined) {
      gl.bindBuffer(gl2.PIXEL_PACK_BUFFER, previousPack);
    }
  }
  const premultiplied = gl.getContextAttributes()?.premultipliedAlpha ?? true;
  return glPixelsToImage(pixels, width, height, premultiplied);
}

/** A 2D context on a fresh canvas of the given size. */
function context2d(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not create a canvas to read the map");
  return context;
}

/** A canvas holding an image, for drawing it with `drawImage`. */
function canvasOfImage(image: RgbaImage): HTMLCanvasElement {
  const context = context2d(image.width, image.height);
  const data = context.createImageData(image.width, image.height);
  data.data.set(image.data);
  context.putImageData(data, 0, 0);
  return context.canvas;
}

/**
 * Renders the map once and reads what it shows.
 *
 * The map is drawn synchronously and read in the same task, so the frame is there even where
 * the browser discards the drawing buffer once it is shown (WebKitGTK does, despite
 * `preserveDrawingBuffer`). MapLibre's pixels are read from its own WebGL context rather than by
 * drawing its canvas, which WebKit can return blank; drawing the canvas remains the fallback when
 * WebGL cannot be read. Other full-viewport canvases of the map container (a deck.gl overlay)
 * are composited in DOM order; GeoLibre's effects canvas and small control canvases are skipped.
 * Those overlays are still drawn with `drawImage`, so where the browser returns them blank they
 * drop out of the image while the map itself is kept.
 *
 * @param map - The map.
 * @returns The frame in canvas pixels.
 * @throws Error when a 2D canvas is needed and cannot be created.
 */
export function readViewPixels(map: MapLibreMap): RgbaImage {
  map.redraw();
  const base = map.getCanvas();
  const { width, height } = base;
  const gl = glContextOf(base);
  const glImage = gl ? readGlPixels(gl, width, height) : null;
  const surfaces = [...(base.parentElement?.querySelectorAll("canvas") ?? [base])].filter(
    (canvas) =>
      canvas === base ||
      (!canvas.classList.contains(EFFECTS_CANVAS_CLASS) &&
        canvas.width >= width * FULL_VIEWPORT_SHARE &&
        canvas.height >= height * FULL_VIEWPORT_SHARE),
  );
  if (glImage && surfaces.length === 1) return glImage;
  const context = context2d(width, height);
  for (const canvas of surfaces) {
    const source = canvas === base && glImage ? canvasOfImage(glImage) : canvas;
    context.drawImage(source, 0, 0, width, height);
  }
  const { data } = context.getImageData(0, 0, width, height);
  return { width, height, data };
}
