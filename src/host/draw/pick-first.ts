/**
 * Pick-first selection (ruling C-2): a click on the map selects the drawing object under it, so
 * the modify commands and the Delete key can act on it.
 * @packageDocumentation
 */

import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import type { Projector } from "../../core/crs/projector";
import type { DrawingStore } from "../../core/draw/store";
import type { HostApp } from "../app-types";
import { apertureMetres, currentMap } from "./map-interaction";
import { pickAt, type Selection } from "./selection";

/** What pick-first selection reads and changes. */
export interface PickFirstDeps {
  /** The drawing store. */
  store: DrawingStore;
  /** The selection the clicks change. */
  selection: Selection;
  /** Converts lon/lat to the drawing CRS. */
  projector: Projector;
  /**
   * Tells whether a drawing command runs; it owns the clicks then.
   * @returns `true` while a command runs.
   */
  isRunning(): boolean;
  /**
   * Tells whether a GeoLibre map tool (Identify, feature selection, Geo Editor) owns the map.
   * @returns `true` while one is active.
   */
  mapToolActive(): boolean;
}

/**
 * Selects drawing objects by clicking the map while no command runs and no GeoLibre map tool is
 * active.
 *
 * A click within the pick aperture (10 px) of an object on a layer that is on and unlocked
 * selects it alone; with Shift it is added to the selection, or removed when already selected.
 * A click that hits nothing clears the selection (with Shift it keeps it). The survey reference
 * is never picked. The click is never prevented or stopped, so GeoLibre's own click handling runs
 * as before. A click whose press began while a command ran belongs to that command, even when the
 * click ended it.
 *
 * Clicks come from MapLibre's `click` event, which leaves out drags. While MapLibre's box zoom is
 * on, a Shift press starts a box and the click is suppressed; a Shift+click then arrives as the
 * box zoom's `boxzoomcancel` (released where it was pressed), and is taken from that.
 *
 * The listener follows the host's map: it attaches to the current map now, and again on the
 * next press after GeoLibre replaced the map.
 * @param app - The host API; the map comes from `getMap()`.
 * @param deps - The store, the selection, the projector and the command and map tool states.
 * @returns The function that stops listening.
 */
export function bindPickFirst(app: HostApp, deps: PickFirstDeps): () => void {
  const { store, selection, projector } = deps;
  let attached: MapLibreMap | null = null;
  let pressInCommand = false;

  /** Picks at a map position, the click's Shift state deciding how the selection changes. */
  const pick = (map: MapLibreMap, lngLat: { lng: number; lat: number }, shift: boolean): void => {
    const p = projector.forward([lngLat.lng, lngLat.lat]);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
    const tolerance = apertureMetres(map, projector, lngLat, p);
    if (tolerance <= 0) return;
    const id = pickAt(store.get(), p, tolerance);
    const current = selection.ids();
    if (id === null) {
      if (!shift && current.length > 0) selection.clear();
    } else if (!shift) {
      selection.set([id]);
    } else if (current.includes(id)) {
      selection.set(current.filter((x) => x !== id));
    } else {
      selection.set([...current, id]);
    }
  };

  /** Tells whether a click is free for picking, and forgets its press. */
  const takeClick = (): boolean => {
    const busy = pressInCommand || deps.isRunning();
    pressInCommand = false;
    return !busy && !deps.mapToolActive();
  };

  const onClick = (event: MapMouseEvent): void => {
    const map = attached;
    if (!takeClick() || !map) return;
    const original = event.originalEvent as MouseEvent | undefined;
    pick(map, { lng: event.lngLat.lng, lat: event.lngLat.lat }, original?.shiftKey === true);
  };

  /** Takes a Shift+click that box zoom turned into a cancelled box (Esc cancels with a key). */
  const onBoxZoomCancel = (event: { originalEvent?: unknown }): void => {
    const map = attached;
    const up = event.originalEvent;
    if (!(up instanceof MouseEvent) || up.type !== "mouseup" || !takeClick() || !map) return;
    const box = map.getCanvasContainer().getBoundingClientRect();
    const at = map.unproject([up.clientX - box.left, up.clientY - box.top]);
    pick(map, { lng: at.lng, lat: at.lat }, true);
  };

  const detach = (): void => {
    if (!attached) return;
    attached.off("click", onClick);
    attached.off("boxzoomcancel", onBoxZoomCancel);
    attached.off("remove", detach);
    attached = null;
  };

  const attach = (): void => {
    const map = currentMap(app);
    if (map === attached) return;
    detach();
    if (!map) return;
    map.on("click", onClick);
    map.on("boxzoomcancel", onBoxZoomCancel);
    map.on("remove", detach);
    attached = map;
  };

  const onPress = (): void => {
    attach();
    pressInCommand = deps.isRunning();
  };

  attach();
  window.addEventListener("mousedown", onPress, true);
  return () => {
    window.removeEventListener("mousedown", onPress, true);
    detach();
  };
}
