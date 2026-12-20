// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import { glPixelsToImage, readViewPixels } from "../../src/host/read-view-pixels";

const W = 2;
const H = 2;
/** Rows as WebGL returns them: bottom row first. Pixel values name their position. */
const GL_ROWS = [
  [1, 1, 1, 255, 2, 2, 2, 255], // bottom row
  [3, 3, 3, 255, 4, 4, 4, 255], // top row
].flat();
const TOP_DOWN = [3, 3, 3, 255, 4, 4, 4, 255, 1, 1, 1, 255, 2, 2, 2, 255];

/** A WebGL context stub that records what the reader does to it. */
function fakeGl(options: { lost?: boolean; errorAfterRead?: boolean; packBuffer?: string } = {}) {
  const log: string[] = [];
  let bound: unknown = "maplibre-fbo";
  let pack: unknown = options.packBuffer ?? null;
  let error = 0;
  const gl = {
    FRAMEBUFFER: 0x8d40,
    FRAMEBUFFER_BINDING: 0x8ca6,
    PIXEL_PACK_BUFFER: 0x88eb,
    PIXEL_PACK_BUFFER_BINDING: 0x88ed,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    NO_ERROR: 0,
    isContextLost: () => options.lost === true,
    getContextAttributes: () => ({ premultipliedAlpha: true }),
    getParameter: (name: number) => (name === 0x8ca6 ? bound : name === 0x88ed ? pack : null),
    getError: () => {
      const value = error;
      error = 0;
      return value;
    },
    bindFramebuffer: (_target: number, framebuffer: unknown) => {
      bound = framebuffer;
      log.push(`bind ${String(framebuffer)}`);
    },
    bindBuffer: (_target: number, buffer: unknown) => {
      pack = buffer;
      log.push(`bind pack ${String(buffer)}`);
    },
    readPixels: (
      _x: number,
      _y: number,
      _w: number,
      _h: number,
      _f: number,
      _t: number,
      out: Uint8Array,
    ) => {
      log.push(`read from ${String(bound)} with pack ${String(pack)}`);
      out.set(GL_ROWS);
      if (options.errorAfterRead) error = 0x0502;
    },
  };
  return { gl, log, bound: () => bound, pack: () => pack };
}

/** A map whose canvas sits in a container with the given sibling canvases. */
function fakeMap(gl: unknown, siblings: HTMLCanvasElement[] = []) {
  const log: string[] = [];
  const container = document.createElement("div");
  const base = document.createElement("canvas");
  base.width = W;
  base.height = H;
  Object.defineProperty(base, "getContext", {
    value: (kind: string) => (kind === "webgl2" ? gl : null),
  });
  container.append(base, ...siblings);
  const map = {
    getCanvas: () => base,
    redraw: () => {
      log.push("redraw");
    },
  } as unknown as MapLibreMap;
  return { map, base, log };
}

/** Stubs 2D contexts: each records the canvases drawn into it, in order. */
function stub2d() {
  const drawn: unknown[] = [];
  const result = new Uint8ClampedArray(W * H * 4).fill(7);
  const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return {
      canvas: this,
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (image: { data: Uint8ClampedArray }) => {
        (this as unknown as { pixels: number[] }).pixels = [...image.data];
      },
      drawImage: (source: unknown) => drawn.push(source),
      getImageData: () => ({ width: W, height: H, data: result }),
    } as unknown as CanvasRenderingContext2D;
  } as never);
  return { drawn, result, spy };
}

/** A canvas of the given size. */
function canvasOf(width: number, height: number, className = ""): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  if (className) canvas.className = className;
  return canvas;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("glPixelsToImage", () => {
  it("turns bottom-up rows top-down", () => {
    const image = glPixelsToImage(new Uint8Array(GL_ROWS), W, H, true);
    expect([...image.data]).toEqual(TOP_DOWN);
  });

  it("undoes premultiplied alpha, leaving transparent pixels transparent", () => {
    const image = glPixelsToImage(new Uint8Array([64, 32, 0, 128, 0, 0, 0, 0]), 2, 1, true);
    expect([...image.data]).toEqual([128, 64, 0, 128, 0, 0, 0, 0]);
  });

  it("keeps colours as they are when the context is not premultiplied", () => {
    const image = glPixelsToImage(new Uint8Array([64, 32, 0, 128]), 1, 1, false);
    expect([...image.data]).toEqual([64, 32, 0, 128]);
  });
});

describe("readViewPixels", () => {
  it("renders the map and reads its own WebGL buffer in the same task", () => {
    const { gl, log: glLog, bound } = fakeGl();
    const { map } = fakeMap(gl);
    const { spy } = stub2d();
    const order: string[] = [];
    map.redraw = () => {
      order.push("redraw");
      return map;
    };
    const read = gl.readPixels;
    gl.readPixels = (...args) => {
      order.push("readPixels");
      read(...args);
    };
    const image = readViewPixels(map);
    expect(order).toEqual(["redraw", "readPixels"]);
    expect([...image.data]).toEqual(TOP_DOWN);
    expect(glLog).toContain("read from null with pack null");
    // MapLibre's framebuffer binding is put back, so its state cache stays true.
    expect(bound()).toBe("maplibre-fbo");
    // No 2D canvas is needed when the map has no overlay canvas.
    expect(spy).not.toHaveBeenCalled();
  });

  it("reads with no pixel pack buffer bound and binds MapLibre's back afterwards", () => {
    const { gl, log, pack } = fakeGl({ packBuffer: "maplibre-pbo" });
    const { map } = fakeMap(gl);
    stub2d();
    const image = readViewPixels(map);
    expect([...image.data]).toEqual(TOP_DOWN);
    expect(log).toContain("read from null with pack null");
    expect(pack()).toBe("maplibre-pbo");
  });

  it("composites full-viewport overlay canvases over the map pixels in DOM order", () => {
    const { gl } = fakeGl();
    const overlay = canvasOf(W, H);
    const small = canvasOf(1, 1);
    const effects = canvasOf(W, H, "geolibre-effects-canvas");
    const { map, base } = fakeMap(gl, [overlay, small, effects]);
    const { drawn, result } = stub2d();
    const image = readViewPixels(map);
    expect(drawn).toHaveLength(2);
    expect(drawn[0]).not.toBe(base);
    expect((drawn[0] as { pixels: number[] }).pixels).toEqual(TOP_DOWN);
    expect(drawn[1]).toBe(overlay);
    expect(image.data).toBe(result);
  });

  it.each([
    ["the WebGL context is lost", fakeGl({ lost: true }).gl],
    ["WebGL reports an error", fakeGl({ errorAfterRead: true }).gl],
    ["the canvas has no WebGL context", null],
  ])("falls back to drawing the canvas when %s", (_name, gl) => {
    const { map, base } = fakeMap(gl);
    const { drawn, result } = stub2d();
    const image = readViewPixels(map);
    expect(drawn).toEqual([base]);
    expect(image.data).toBe(result);
  });
});
