/**
 * Shared types for the CAD export pipeline: source data, export settings and the CadScene IR.
 * Pure type declarations, no runtime code.
 * @packageDocumentation
 */

import type { Feature } from "geojson";
import type { DimensionDef, Linetype } from "./draw/types";
import type { HatchSpec } from "./dxf/hatch-patterns";

/** A 2D coordinate pair. */
export type Vec2 = readonly [number, number];

/** A 3D coordinate triple. */
export type Vec3 = readonly [number, number, number];

/** Drawing units written to the DXF. */
export type Units = "m" | "mm" | "ft";

/** Raster export formats. */
export type ImageFormat = "png" | "jpeg" | "webp";

/** How point features are written: plain POINT entities or block inserts. */
export type PointMode = "point" | "block";

/** Whether boundary clipping keeps exact geometry or whole intersecting features. */
export type ClipMode = "exact" | "intersecting";

/** Paper sizes available to the paper boundary. */
export type PaperSize = "A4" | "A3" | "A2" | "A1" | "A0" | "ArchD" | "custom";

/** Visual style of a source layer, as read from the host. */
export interface LayerStyle {
  strokeColor: string;
  fillColor: string | null;
  /** Optional MapLibre `fill-pattern` sprite name mapped to a CAD hatch pattern on export. */
  fillPattern?: string | null;
  /**
   * Literal fill opacity strictly between 0 and 1, written as hatch transparency. Absent when
   * the fill is opaque or its opacity is an expression.
   */
  fillOpacity?: number;
  strokeWidthPx: number;
  markerShape: "circle" | "icon";
  iconName: string | null;
  markerSizePx: number;
}

/** Reads the colour one feature has on the map as CSS text, or `null` when it is unknown. */
export type FeatureColorReader = (feature: Feature) => string | null;

/**
 * The per-feature map colours of a layer whose colours are data-driven: `line` for lines and
 * outlines, `fill` for polygon fills, `point` for point markers, `extrusion` for 3D buildings. A
 * role is absent when its colour is the same for every feature.
 */
export interface MapColors {
  line?: FeatureColorReader;
  fill?: FeatureColorReader;
  point?: FeatureColorReader;
  extrusion?: FeatureColorReader;
}

/** Reads a number one feature has on the map, or `null` when it is unknown. */
export type FeatureNumberReader = (feature: Feature) => number | null;

/** How the map extrudes a layer's polygons into 3D buildings. */
export interface Extrusion {
  /** The roof's height above the ground in metres (`fill-extrusion-height`). */
  height: FeatureNumberReader;
  /** The floor's height above the ground in metres (`fill-extrusion-base`). */
  base: FeatureNumberReader;
  /** The literal `fill-extrusion-color`, or `""` when it is data-driven. */
  color: string;
}

/** Decoded terrain mesh heightfield embedded by `geolibre-opentopography` (`__got_*` properties). */
export interface TerrainMeshData {
  cols: number;
  rows: number;
  originX: number;
  originY: number;
  spacingM: number;
  crsProj4: string;
  crsCode: number | null;
  heights: Float32Array;
  mode: "surface" | "plinth";
  plinthBaseM: number | null;
  smoothed: boolean;
  gridSmoothM: number;
  meshSmoothPasses: number;
}

/** A vector layer read from the host, ready for export. */
export interface SourceLayer {
  id: string;
  name: string;
  features: readonly Feature[];
  style: LayerStyle;
  hostLabelField: string | null;
  fields: readonly string[];
  /** The per-feature map colours; absent when every colour of the layer is constant. */
  mapColors?: MapColors;
  /** The map's 3D extrusion of the layer's polygons; absent when the map shows none. */
  extrusion?: Extrusion;
  /** Embedded 3D terrain mesh heightfield carried by a GeoLibre OpenTopography mesh layer. */
  terrainMesh?: TerrainMeshData;
}

/** A raster layer that can be exported as an image. */
export interface RasterSource {
  id: string;
  name: string;
  isBasemap: boolean;
  /** Underlying MapLibre style layer ids owned by this basemap group, when applicable. */
  styleLayerIds?: readonly string[];
}

/** A layer that cannot be exported, with the reason shown to the user. */
export interface UnexportableLayer {
  id: string;
  name: string;
  reason: string;
}

/** Per-layer export options. */
export interface LayerExportOptions {
  include: boolean;
  labelField: string | null;
  /** Numeric attribute lifting 2D geometry to Z (metres); geometry that already has Z keeps it. */
  heightField: string | null;
  metadata: boolean;
  metadataFields: readonly string[] | "all";
  pointMode: PointMode;
  /** Whether each feature keeps its own (data-driven) map colour as an entity colour. */
  keepMapColours: boolean;
  /** Whether an extruded layer's polygons are also written as closed 3D meshes. */
  export3d: boolean;
}

/** Per-raster export options. */
export interface ImageExportOptions {
  include: boolean;
  format: ImageFormat;
  quality: number;
  lossless: boolean;
  metersPerPixel: number;
}

/** Target coordinate reference system choice. */
export type CrsChoice =
  | { kind: "auto-utm" }
  | { kind: "epsg"; code: number }
  | { kind: "custom"; proj4: string; wkt: string | null };

/**
 * Optional base point that becomes the drawing origin. `crsKey` identifies the CRS its easting
 * and northing are in (`EPSG:<code>` or the custom PROJ string, see `crsKeyOf`), or is `null`
 * when not yet known; a point whose key differs from the resolved CRS is stale.
 */
export type BasePoint =
  | { kind: "none" }
  | {
      kind: "point";
      easting: number;
      northing: number;
      rotationDeg: number;
      crsKey: string | null;
    };

/** Export boundary choice. */
export type BoundaryChoice =
  | { kind: "extent" }
  | { kind: "view" }
  | { kind: "selected" }
  | { kind: "sketch" }
  | {
      kind: "paper";
      paper: PaperSize;
      customMm: Vec2 | null;
      orientation: "landscape" | "portrait";
      scale: number;
      rotationDeg: number;
      centerLngLat: Vec2 | null;
    };

/** Complete, persisted export settings. */
export interface ExportSettings {
  version: 1;
  exportName: string;
  crs: CrsChoice;
  units: Units;
  basePoint: BasePoint;
  boundary: BoundaryChoice;
  offsetM: number;
  clipMode: ClipMode;
  drawingScale: number;
  layers: Readonly<Record<string, LayerExportOptions>>;
  images: Readonly<Record<string, ImageExportOptions>>;
  /** When true, capture all ticked images together as one composite preserving opacity and order. */
  combineImages?: boolean;
  /** Format, quality and resolution used when `combineImages` is true. */
  combinedImage?: ImageExportOptions;
  files: { dxf: boolean; origin: boolean; prj: boolean };
  /** Whether the CAD drawing, and its survey reference, are exported with the map layers. */
  drawing: { include: boolean; reference: boolean };
}

/**
 * A DXF colour: the nearest AutoCAD colour index plus an optional 24-bit true colour. Without a
 * true colour (`null`) only the index applies, and ACI 7 shows black on white paper and white on
 * a dark background; ACI 0 is ByBlock (the colour of the insert).
 */
export interface CadColor {
  trueColor: number | null;
  aci: number;
}

/** A DXF layer definition. */
export interface CadLayer {
  name: string;
  color: CadColor;
  lineweight: number;
  /** The layer's linetype; absent means Continuous. */
  linetype?: Linetype;
}

/**
 * Per-entity style written on a drawing entity: ACI 256 is ByLayer colour, `"ByLayer"` the
 * ByLayer linetype and lineweight -1 (1/100 mm otherwise) the ByLayer lineweight.
 */
export interface CadEntityStyle {
  color: CadColor;
  linetype: Linetype | "ByLayer";
  lineweight: number;
}

/** A polyline vertex with the bulge of the segment that starts at it. */
export interface CadBulgeVertex {
  p: Vec2;
  bulge: number;
}

/** The picture of a dimension in drawing units: lines, filled arrow triangles and its text. */
export interface CadDimGraphics {
  lines: readonly (readonly Vec2[])[];
  arrows: readonly (readonly Vec2[])[];
  /** Text centred on `at`. */
  text: { at: Vec2; height: number; rotationDeg: number; value: string };
}

/**
 * A face of a mesh: 3 or 4 indices into the mesh's vertices (0-based), and for each index
 * whether the edge from it to the next index is hidden.
 */
export interface CadMeshFace {
  indices: readonly number[];
  hiddenEdges: readonly boolean[];
}

/** A block attribute value. */
export interface CadAttribute {
  tag: string;
  value: string;
  visible: boolean;
}

/**
 * A drawing entity in the CadScene IR. The `color` of a map entity (point, polyline, hatch,
 * mesh, insert) is its own colour, a feature's map colour; absent means ByLayer.
 */
export type CadEntity =
  | { kind: "point"; layer: string; at: Vec3; color?: CadColor }
  | {
      kind: "polyline";
      layer: string;
      points: readonly Vec3[];
      closed: boolean;
      is3d: boolean;
      color?: CadColor;
    }
  | {
      kind: "hatch";
      layer: string;
      /** Straight-edge closed rings (outer first, then holes) — used for map layers & clipped hatches. */
      rings: readonly (readonly Vec2[])[];
      /** Exact bulged closed loops (outer first, then holes) — used for unclipped CAD hatches. */
      loops?: readonly (readonly CadBulgeVertex[])[];
      /** Pattern specification; omitted or `SOLID` writes a solid fill. */
      pattern?: HatchSpec;
      /** Opacity strictly between 0 and 1; absent means opaque. */
      opacity?: number;
      color?: CadColor;
      style?: CadEntityStyle;
    }
  | {
      kind: "text";
      layer: string;
      at: Vec2;
      /** Optional elevation in drawing units (for 3D contour labels). */
      z?: number;
      text: string;
      height: number;
      rotationDeg: number;
      style?: CadEntityStyle;
    }
  | { kind: "line"; layer: string; a: Vec2; b: Vec2; style?: CadEntityStyle }
  | {
      kind: "arc";
      layer: string;
      c: Vec2;
      r: number;
      /** Counter-clockwise from `startDeg` to `endDeg`, in degrees. */
      startDeg: number;
      endDeg: number;
      style?: CadEntityStyle;
    }
  | { kind: "circle"; layer: string; c: Vec2; r: number; style?: CadEntityStyle }
  | {
      kind: "mesh";
      layer: string;
      vertices: readonly Vec3[];
      faces: readonly CadMeshFace[];
      color?: CadColor;
    }
  | {
      kind: "lwpolyline";
      layer: string;
      vertices: readonly CadBulgeVertex[];
      closed: boolean;
      style?: CadEntityStyle;
    }
  | {
      kind: "dimension";
      layer: string;
      /** The definition in local coordinates (drawing units). */
      dim: DimensionDef;
      /** The measured value in drawing units, or radians for an angular dimension. */
      measurement: number;
      /** A text override, or `null` to show the measurement. */
      text: string | null;
      /** The dimension's picture, written as its geometry block. */
      graphics: CadDimGraphics;
      style?: CadEntityStyle;
    }
  | {
      kind: "insert";
      layer: string;
      block: string;
      at: Vec3;
      scale: number;
      attributes: readonly CadAttribute[];
      color?: CadColor;
    }
  | {
      kind: "image";
      layer: string;
      path: string;
      origin: Vec2;
      widthPx: number;
      heightPx: number;
      pixelSize: number;
      /** True when the picture has an alpha channel that should show (PNG). */
      transparent?: boolean;
    };

/** A block definition in the CadScene IR. */
export interface CadBlock {
  name: string;
  entities: readonly CadEntity[];
  attributeTags: readonly string[];
}

/** The dimension style written as DIMSTYLE `GCAD`, with sizes in drawing units. */
export interface CadDimStyle {
  textHeight: number;
  arrowSize: number;
  extOffset: number;
  extBeyond: number;
  decimals: number;
  /** DIMLFAC: metres per drawing unit, so recomputed values read in metres as in the app. */
  linearFactor: number;
}

/** The intermediate representation handed from the builders to the DXF writer. */
export interface CadScene {
  units: Units;
  layers: readonly CadLayer[];
  blocks: readonly CadBlock[];
  entities: readonly CadEntity[];
  skipped: readonly string[];
  /** The dimension style of the scene's dimensions; absent when it has none. */
  dimStyle?: CadDimStyle;
  /** Drawing units per paper millimetre, which scales linetype patterns; absent means 1. */
  paperUnit?: number;
}

/** A polygon in local coordinates: the outer ring followed by holes, each ring closed. */
export type LocalPolygon = Vec2[][];

/** Several polygons in local coordinates. */
export type LocalMultiPolygon = LocalPolygon[];

/** The resolved export site: where to clip, and the drawing scale and frame rotation to use. */
export interface SiteBoundary {
  /** `none` clips nothing, `paper` is a sheet frame, `shape` is any other polygon. */
  kind: "none" | "paper" | "shape";
  /** The clip area in local coordinates, or `null` for no clipping. */
  area: LocalMultiPolygon | null;
  /** Drawing scale denominator. */
  drawingScale: number;
  /** Rotation of the paper frame in degrees, or `null` when not a paper boundary. */
  frameRotationDeg: number | null;
}
