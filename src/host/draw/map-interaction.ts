/**
 * Map interaction helpers of the drawing controller and pick-first selection: reading the host's
 * map, measuring the pick aperture, taking over MapLibre's interaction handlers, panning with the
 * right or middle button, and telling whether a key event belongs to a page control.
 * @packageDocumentation
 */

import type { Map as MapLibreMap } from "maplibre-gl";
import type { Projector } from "../../core/crs/projector";
import type { Vec2 } from "../../core/types";
import type { HostApp } from "../app-types";

/** Snap and pick aperture in screen pixels. */
const APERTURE_PX = 10;

/** MapLibre interaction handlers turned off while a drawing command runs. */
const TAKEN_HANDLERS = ["dragPan", "dragRotate", "doubleClickZoom", "boxZoom"] as const;

/** Elements that Enter and Space operate, so those keys belong to them. */
const INTERACTIVE_SELECTOR =
  "button, a[href], [role=button], summary, select, input, textarea, " +
  "[contenteditable]:not([contenteditable='false'])";

/** The `MouseEvent.buttons` bit of each `MouseEvent.button` that pans. */
const BUTTON_BITS: Readonly<Record<number, number>> = { 1: 4, 2: 2 };

/** A minimal MapLibre interaction handler. */
interface Handler {
  isEnabled?: () => boolean;
  enable?: () => void;
  disable?: () => void;
}

/**
 * Reads the host's current map.
 * @param app - The host API.
 * @returns The map, or `null` when there is none or the host fails.
 * @throws Never throws.
 */
export function currentMap(app: HostApp): MapLibreMap | null {
  try {
    return app.getMap?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * Measures the snap and pick aperture (10 px) in drawing metres at a map position.
 * @param map - The map.
 * @param projector - Converts lon/lat to the drawing CRS.
 * @param lngLat - The position.
 * @param at - The position in drawing coordinates.
 * @returns The aperture in metres, or 0 when it cannot be measured.
 * @throws Never throws; a MapLibre failure is logged.
 */
export function apertureMetres(
  map: MapLibreMap,
  projector: Projector,
  lngLat: { lng: number; lat: number },
  at: Vec2,
): number {
  try {
    const pt = map.project(lngLat);
    const q = map.unproject([pt.x + APERTURE_PX, pt.y]);
    const edge = projector.forward([q.lng, q.lat]);
    const d = Math.hypot(edge[0] - at[0], edge[1] - at[1]);
    return Number.isFinite(d) ? d : 0;
  } catch (error) {
    console.warn("[GeoLibre CAD] Could not measure the snap aperture", error);
    return 0;
  }
}

/**
 * Tells whether a key event comes from a text field, where every key belongs to the field.
 * @param target - The event target.
 * @returns `true` for inputs, text areas, selects and editable content.
 * @throws Never throws.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (
    target.isContentEditable ||
    target.closest("[contenteditable]:not([contenteditable='false'])") !== null
  );
}

/**
 * Tells whether a key event goes to a control that Enter and Space operate.
 * @param target - The event target.
 * @returns `true` inside buttons, links, summaries, form fields and editable content.
 * @throws Never throws.
 */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    typeof HTMLElement !== "undefined" &&
    target instanceof HTMLElement &&
    target.closest(INTERACTIVE_SELECTOR) !== null
  );
}

/**
 * Turns off the enabled handlers of {@link TAKEN_HANDLERS}.
 * @param map - The map.
 * @returns `reassert` turns the taken handlers off again (after a style change re-enabled one);
 *   `restore` turns exactly the taken handlers back on.
 * @throws Error when MapLibre fails.
 */
export function takeHandlers(map: MapLibreMap): { reassert: () => void; restore: () => void } {
  const taken: Handler[] = [];
  for (const name of TAKEN_HANDLERS) {
    const handler = (map as unknown as Record<string, Handler | undefined>)[name];
    if (handler?.isEnabled?.() && handler.disable) {
      handler.disable();
      taken.push(handler);
    }
  }
  return {
    reassert: () => {
      for (const handler of taken) {
        if (handler.isEnabled?.()) handler.disable?.();
      }
    },
    restore: () => {
      for (const handler of taken) handler.enable?.();
    },
  };
}

/**
 * Pans the map by dragging with the right or middle button, and keeps the map's context menu
 * (the host's quick actions) from opening.
 *
 * The drag ends on the button's release, on a move that reports the button up (released outside
 * the window) and when the window loses focus.
 * @param map - The map.
 * @returns A function that removes every listener.
 * @throws Error when the map has no canvas container.
 */
export function buttonPan(map: MapLibreMap): () => void {
  const container = map.getCanvasContainer();
  let from: { x: number; y: number; bit: number; button: number } | null = null;
  const capture = { capture: true } as const;
  const stop = (): void => {
    from = null;
    window.removeEventListener("mousemove", onMove, capture);
    window.removeEventListener("mouseup", onUp, capture);
    window.removeEventListener("blur", stop);
  };
  const onMove = (ev: MouseEvent): void => {
    if (!from) return;
    if ((ev.buttons & from.bit) === 0) {
      stop();
      return;
    }
    const dx = ev.clientX - from.x;
    const dy = ev.clientY - from.y;
    from = { ...from, x: ev.clientX, y: ev.clientY };
    if (dx !== 0 || dy !== 0) map.panBy([0 - dx, 0 - dy], { animate: false });
  };
  const onUp = (ev: MouseEvent): void => {
    if (from?.button === ev.button) stop();
  };
  const onDown = (ev: MouseEvent): void => {
    const bit = BUTTON_BITS[ev.button];
    if (bit === undefined) return;
    ev.preventDefault();
    stop();
    from = { x: ev.clientX, y: ev.clientY, bit, button: ev.button };
    window.addEventListener("mousemove", onMove, capture);
    window.addEventListener("mouseup", onUp, capture);
    window.addEventListener("blur", stop);
  };
  const onMenu = (ev: Event): void => {
    ev.preventDefault();
    ev.stopPropagation();
  };
  container.addEventListener("mousedown", onDown);
  container.addEventListener("contextmenu", onMenu, capture);
  return () => {
    stop();
    container.removeEventListener("mousedown", onDown);
    container.removeEventListener("contextmenu", onMenu, capture);
  };
}
