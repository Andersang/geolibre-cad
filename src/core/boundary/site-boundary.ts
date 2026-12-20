import type { MultiPolygon, Pair } from "polygon-clipping";
import { CHORD_TOL_M } from "../cad/constants";
import type { LocalFrame } from "../crs/local-frame";
import { bufferPolygon } from "../geom/buffer";
import { unionAll } from "../geom/union";
import type { BoundaryChoice, LocalMultiPolygon, SiteBoundary, Vec2 } from "../types";
import { toClippingMulti, type XyPosition } from "../geom/clipping-input";
import { paperFrameRing } from "./paper";

/** Inputs for {@link resolveSiteBoundary}. */
export interface SiteBoundaryInput {
  choice: BoundaryChoice;
  /** Outward offset in metres. */
  offsetM: number;
  /** Drawing scale used unless the boundary is a paper frame. */
  drawingScale: number;
  frame: LocalFrame;
  /** Map view bounds `[west, south, east, north]` in WGS84, or `null` when unavailable. */
  viewBounds: [number, number, number, number] | null;
  selected: readonly GeoJSON.Feature[];
  sketches: readonly GeoJSON.Feature[];
  /** WGS84 centre for a paper frame without its own centre. */
  fallbackCenter: Vec2;
}

function toLocalMulti(features: readonly GeoJSON.Feature[], frame: LocalFrame): MultiPolygon {
  const out: MultiPolygon = [];
  const convert = (rings: GeoJSON.Position[][]): void => {
    out.push(
      rings.map((ring) =>
        ring.map((p): Pair => {
          const [x, y] = frame.toLocal([p[0] ?? 0, p[1] ?? 0]);
          return [x, y];
        }),
      ),
    );
  };
  for (const f of features) {
    const g = f.geometry as GeoJSON.Geometry | null;
    if (g?.type === "Polygon") convert(g.coordinates);
    else if (g?.type === "MultiPolygon") g.coordinates.forEach(convert);
  }
  return out;
}

function unionPolygons(polys: readonly (readonly (readonly XyPosition[])[])[]): LocalMultiPolygon {
  return unionAll(toClippingMulti(polys));
}

/**
 * Resolves the export boundary choice into a local-coordinate clip area, buffered by the offset.
 *
 * @param input - Boundary choice, offset, frame and source geometries.
 * @returns The site boundary.
 * @throws Error when the offset is negative, the map view is unavailable, or no polygon exists.
 */
export function resolveSiteBoundary(input: SiteBoundaryInput): SiteBoundary {
  const { choice, offsetM, frame } = input;
  if (offsetM < 0) throw new Error("Offset must be zero or positive");
  const distance = offsetM * frame.unitsPerMeter;
  const chordTol = CHORD_TOL_M * frame.unitsPerMeter;

  switch (choice.kind) {
    case "extent":
      return { kind: "none", area: null, drawingScale: input.drawingScale, frameRotationDeg: null };
    case "paper": {
      const ring = paperFrameRing(choice, frame, input.fallbackCenter);
      return {
        kind: "paper",
        area: bufferPolygon([[ring]], distance, chordTol),
        drawingScale: choice.scale,
        frameRotationDeg: choice.rotationDeg,
      };
    }
    case "view": {
      if (!input.viewBounds) throw new Error("Map view is not available");
      const [w, s, e, n] = input.viewBounds;
      const corners = (
        [
          [w, s],
          [e, s],
          [e, n],
          [w, n],
        ] as const
      ).map((c) => frame.toLocal(c));
      const first = corners[0] ?? [0, 0];
      return shape(unionPolygons([[[...corners, first]]]), distance, chordTol, input.drawingScale);
    }
    case "selected":
    case "sketch": {
      const isSelected = choice.kind === "selected";
      const area = unionPolygons(toLocalMulti(isSelected ? input.selected : input.sketches, frame));
      if (area.length === 0) {
        throw new Error(isSelected ? "No polygon selected" : "No sketch polygon");
      }
      return shape(area, distance, chordTol, input.drawingScale);
    }
  }
}

function shape(
  area: LocalMultiPolygon,
  distance: number,
  chordTol: number,
  drawingScale: number,
): SiteBoundary {
  return {
    kind: "shape",
    area: bufferPolygon(area, distance, chordTol),
    drawingScale,
    frameRotationDeg: null,
  };
}
