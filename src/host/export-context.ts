/**
 * Resolves the geometry of an export from the settings and the host: the CRS (auto-UTM from the
 * site centre), the local frame, the site boundary and the extents. Shared by the export run and
 * the panel's live preview.
 * @packageDocumentation
 */

import { BoundaryTooComplexError } from "../core/geom/buffer";
import type { Feature, Geometry, Position } from "geojson";
import type { CrsDef } from "../core/crs/epsg-catalog";
import { createLocalFrame, type LocalFrame } from "../core/crs/local-frame";
import {
  createProjector,
  extentWarning,
  NonMetricCrsError,
  resolveCrs,
  webMercatorScaleWarning,
} from "../core/crs/projector";
import { resolveSiteBoundary } from "../core/boundary/site-boundary";
import { entityBounds } from "../core/draw/geom/measure";
import type { DrawEntity, Drawing, ResolvedCrs } from "../core/draw/types";
import type { ExportSettings, SiteBoundary, SourceLayer, Vec2 } from "../core/types";
import type { HostApp } from "./app-types";
import type { CollectedLayers } from "./collect-layers";

/** A box `[minX, minY, maxX, maxY]`, or `[west, south, east, north]` in degrees. */
export type Box = [number, number, number, number];

/** Everything about where and how an export is placed. */
export interface ExportContext {
  /** The resolved projected CRS. */
  crs: CrsDef;
  /** The local CAD frame. */
  frame: LocalFrame;
  /** The resolved site boundary. */
  boundary: SiteBoundary;
  /**
   * Extent of the ticked layers and drawing objects in local units, or `null` when none has
   * coordinates.
   */
  dataExtentLocal: Box | null;
  /** Warning about a huge or antimeridian-crossing export area, or `null`. */
  extentWarning: string | null;
  /** Warning about the scale error of the chosen CRS (EPSG:3857), or `null`. */
  crsWarning: string | null;
}

/** EPSG code of Web Mercator, whose scale error the panel warns about. */
const WEB_MERCATOR_CODE = 3857;

/** What to tell the user for the boundary errors of {@link resolveSiteBoundary}. */
const BOUNDARY_HINTS: Readonly<Record<string, string>> = {
  "No polygon selected":
    "No polygon is selected. Select one on the map or choose another boundary.",
  "No sketch polygon": "There is no sketch polygon. Draw one or choose another boundary.",
  "Map view is not available": "The map view is not available. Choose another boundary.",
};

/** Calls every coordinate pair of a GeoJSON geometry, skipping malformed positions. */
function eachPosition(geometry: unknown, visit: (p: Vec2) => void): void {
  if (typeof geometry !== "object" || geometry === null) return;
  const { coordinates, geometries } = geometry as { coordinates?: unknown; geometries?: unknown };
  if (Array.isArray(geometries)) {
    for (const child of geometries) eachPosition(child, visit);
    return;
  }
  const walk = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    const [x, y] = value as unknown[];
    if (typeof x === "number" && typeof y === "number") {
      if (Number.isFinite(x) && Number.isFinite(y)) visit([x, y]);
      return;
    }
    for (const child of value) walk(child);
  };
  walk(coordinates);
}

/** Grows a box to include a point. */
function grow(box: Box | null, [x, y]: Vec2): Box {
  return box
    ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
    : [x, y, x, y];
}

/** The centre of a box. */
function centreOf(box: Box): Vec2 {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

/** The lon/lat box of some features, or `null` when they have no coordinates. */
function featuresBox(features: readonly Feature[], polygonsOnly = false): Box | null {
  let box: Box | null = null;
  for (const feature of features) {
    const type = (feature.geometry as { type?: unknown } | null)?.type;
    if (polygonsOnly && type !== "Polygon" && type !== "MultiPolygon") continue;
    eachPosition(feature.geometry, (p) => (box = grow(box, p)));
  }
  return box;
}

/**
 * The `[lon, lat]` corners of the bounding boxes of the drawing objects ticked for export: the
 * drawing's entities and, when ticked, its survey reference's, on layers that are on (the same
 * objects the DXF gets).
 * @param settings - The export settings.
 * @param drawing - The drawing, or `null`.
 * @returns Four corners per object; empty when nothing is ticked or a CRS cannot be used.
 */
function drawingCorners(settings: ExportSettings, drawing: Drawing | null): Vec2[] {
  const corners: Vec2[] = [];
  const add = (
    crs: ResolvedCrs | null,
    layers: readonly { name: string; on: boolean }[],
    entities: readonly DrawEntity[],
  ): void => {
    if (!crs || entities.length === 0) return;
    const on = new Set(layers.filter((l) => l.on).map((l) => l.name));
    const projector = attempt(() => createProjector(resolveCrs(crs, [0, 0])), null);
    if (!projector) return;
    for (const e of entities) {
      if (!on.has(e.layer)) continue;
      const box = attempt(() => entityBounds(e), null);
      if (!box) continue;
      const { min, max } = box;
      for (const p of [min, [max[0], min[1]], max, [min[0], max[1]]] as const) {
        const q = projector.inverse(p);
        if (Number.isFinite(q[0]) && Number.isFinite(q[1])) corners.push(q);
      }
    }
  };
  if (drawing && settings.drawing.include) add(drawing.crs, drawing.layers, drawing.entities);
  const ref = drawing?.reference;
  if (ref && settings.drawing.reference) add(ref.crs, ref.layers, ref.entities);
  return corners;
}

/**
 * The vector layers ticked for export.
 * @param collected - The collected layers.
 * @param settings - The export settings.
 * @returns The included layers, in collection order.
 */
function tickedLayers(collected: CollectedLayers, settings: ExportSettings): SourceLayer[] {
  return collected.vectors.filter((layer) => settings.layers[layer.id]?.include === true);
}

/** Runs a host call, returning `fallback` when it throws. */
function attempt<T>(call: () => T, fallback: T): T {
  try {
    return call();
  } catch {
    return fallback;
  }
}

/**
 * The centre of the map view as `[lon, lat]`.
 * @param app - The host API.
 * @returns The centre, or `null` when the host reports no view.
 */
export function viewCentre(app: HostApp): Vec2 | null {
  const bounds = attempt(() => app.getViewBounds?.() ?? null, null);
  if (bounds) return centreOf(bounds);
  const centre = attempt(() => app.getMap?.()?.getCenter() ?? null, null);
  return centre ? [centre.lng, centre.lat] : null;
}

/** Features as plain GeoJSON features, or an empty list when the host has none. */
function hostFeatures(call: (() => Feature<Geometry | null>[]) | undefined): Feature[] {
  return attempt(() => (call?.() ?? []) as Feature[], []);
}

/** The `[lon, lat]` the site is centred on, used to pick the UTM zone. */
function siteCentre(
  app: HostApp,
  settings: ExportSettings,
  dataBox: Box | null,
  selected: readonly Feature[],
  sketches: readonly Feature[],
): Vec2 {
  const view = viewCentre(app);
  const data = dataBox ? centreOf(dataBox) : null;
  const boundary = settings.boundary;
  let centre: Vec2 | null = null;
  if (boundary.kind === "paper") centre = boundary.centerLngLat ?? view;
  else if (boundary.kind === "view") centre = view;
  else if (boundary.kind === "selected") {
    const box = featuresBox(selected, true);
    centre = box ? centreOf(box) : null;
  } else if (boundary.kind === "sketch") {
    const box = featuresBox(sketches, true);
    centre = box ? centreOf(box) : null;
  }
  centre ??= data ?? view;
  if (!centre) {
    throw new Error("There is nothing to export here. Tick a layer or choose a boundary.");
  }
  return centre;
}

/** The lon/lat box of the boundary area, or `null` when it has none. */
function boundaryBox(boundary: SiteBoundary, frame: LocalFrame): Box | null {
  let box: Box | null = null;
  for (const polygon of boundary.area ?? []) {
    for (const ring of polygon) for (const p of ring) box = grow(box, frame.toLngLat(p));
  }
  return box;
}

/**
 * Resolves the CRS, frame, boundary and extents of an export.
 *
 * Auto-UTM takes its zone from the centre of the boundary, or from the extent of the ticked layers
 * and drawing objects when the boundary is that extent. The drawing objects count by the corners
 * of their bounding boxes, so a drawing alone gives images an area.
 *
 * @param app - The host API.
 * @param settings - The export settings.
 * @param collected - The collected layers.
 * @param drawing - The CAD drawing, or `null` (the default) for none.
 * @returns The export context.
 * @throws NonMetricCrsError when the CRS is geographic or not in metres; Error with a message for
 *   the user when the CRS, the boundary or the site centre cannot be resolved otherwise.
 */
export function resolveExportContext(
  app: HostApp,
  settings: ExportSettings,
  collected: CollectedLayers,
  drawing: Drawing | null = null,
): ExportContext {
  const ticked = tickedLayers(collected, settings);
  const corners = drawingCorners(settings, drawing);
  let dataBox = featuresBox(ticked.flatMap((layer) => layer.features));
  for (const p of corners) dataBox = grow(dataBox, p);
  const selected =
    settings.boundary.kind === "selected" ? hostFeatures(app.getSelectedFeatures) : [];
  const sketches = settings.boundary.kind === "sketch" ? hostFeatures(app.getDrawnFeatures) : [];
  const centre = siteCentre(app, settings, dataBox, selected, sketches);

  let crs: CrsDef;
  let frame: LocalFrame;
  try {
    crs = resolveCrs(settings.crs, centre);
    frame = createLocalFrame(crs, settings.units, settings.basePoint);
  } catch (error) {
    if (error instanceof NonMetricCrsError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The coordinate system can't be used (${reason}). Choose another one.`, {
      cause: error,
    });
  }

  let boundary: SiteBoundary;
  try {
    boundary = resolveSiteBoundary({
      choice: settings.boundary,
      offsetM: settings.offsetM,
      drawingScale: settings.drawingScale,
      frame,
      viewBounds: attempt(() => app.getViewBounds?.() ?? null, null),
      selected,
      sketches,
      fallbackCenter: viewCentre(app) ?? centre,
    });
  } catch (error) {
    if (error instanceof BoundaryTooComplexError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(BOUNDARY_HINTS[reason] ?? `The boundary can't be used: ${reason}.`, {
      cause: error,
    });
  }

  let dataExtentLocal: Box | null = null;
  for (const layer of ticked) {
    for (const feature of layer.features) {
      eachPosition(
        feature.geometry,
        (p) => (dataExtentLocal = grow(dataExtentLocal, frame.toLocal(p))),
      );
    }
  }
  for (const p of corners) dataExtentLocal = grow(dataExtentLocal, frame.toLocal(p));
  const warnBox = boundaryBox(boundary, frame) ?? dataBox;
  return {
    crs,
    frame,
    boundary,
    dataExtentLocal,
    extentWarning: warnBox ? extentWarning(warnBox) : null,
    crsWarning: crs.code === WEB_MERCATOR_CODE ? webMercatorScaleWarning(centre[1]) : null,
  };
}

/**
 * The boundary area as GeoJSON polygon rings in `[lon, lat]`, for the map preview.
 * @param context - The export context.
 * @returns One entry per polygon, each a list of closed rings; empty when there is no area.
 */
export function boundaryLngLatPolygons(context: ExportContext): Position[][][] {
  const { boundary, frame } = context;
  return (boundary.area ?? []).map((polygon) =>
    polygon.map((ring) => ring.map((p): Position => [...frame.toLngLat(p)])),
  );
}
