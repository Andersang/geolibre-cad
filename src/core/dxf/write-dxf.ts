/**
 * Serialises a CadScene into DXF text with `@tarikjabiri/dxf`.
 * @packageDocumentation
 */

import {
  Attdef,
  Attrib,
  BlockFlags,
  DxfLayer,
  Hatch,
  DxfWriter,
  HatchBoundaryPaths,
  HatchPolylineBoundary,
  HatchPredefinedPatterns,
  ImageDisplayFlags,
  LWPolylineFlags,
  MTextAttachmentPoint,
  PolylineFlags,
  SeqEnd,
  Units,
  pattern,
  point2d,
  point3d,
  vertex,
  type CommonEntityOptions,
  type Dimension,
  type DxfBlock,
  type Dxfier,
  type EntitiesManager,
  type Insert,
} from "@tarikjabiri/dxf";
import { ZERO_LAYER } from "../cad/constants";
import type { DimensionDef, Linetype } from "../draw/types";
import type {
  CadAttribute,
  CadColor,
  CadDimGraphics,
  CadDimStyle,
  CadEntity,
  CadEntityStyle,
  CadLayer,
  CadScene,
  Vec2,
} from "../types";
import { sceneExtents, type Extents } from "./extents";
import { writeHatchPattern, type HatchSpec } from "./hatch-patterns";
import { PolyfaceMesh } from "./polyface";

/** Drawing units to `$INSUNITS` values. */
const INSUNITS = { m: Units.Meters, mm: Units.Millimeters, ft: Units.Feet } as const;

/** Text height of ATTDEF and ATTRIB entities, in drawing units. */
const ATTRIBUTE_HEIGHT = 1;

/** Bit of the ATTDEF / ATTRIB flags group (70) that hides the attribute. */
const ATTRIBUTE_INVISIBLE = 1;

/** Flags of a closed 3D polyline (the library has no enum member for the combination). */
const POLYLINE_3D_CLOSED: PolylineFlags = PolylineFlags.Polyline3D | PolylineFlags.Closed;

/** The library's default IMAGE display flags: show the image, also when not screen-aligned. */
const IMAGE_DISPLAY_FLAGS: ImageDisplayFlags =
  ImageDisplayFlags.ShowImage | ImageDisplayFlags.ShowImageWhenNotAlignedWithScreen;

/** The default flags plus "transparency on" (bit 8), so a PNG's alpha channel shows. */
const IMAGE_FLAGS_TRANSPARENT: ImageDisplayFlags =
  IMAGE_DISPLAY_FLAGS | ImageDisplayFlags.TransparencyIsOn;

/** Font of the Standard text style: TrueType, so non-Latin labels have glyphs (SHX has none). */
const TEXT_FONT = "arial.ttf";

/** A linetype as written to the LTYPE table: DXF name, description and pattern. */
interface LinetypeDef {
  name: string;
  description: string;
  /** Dash (positive), gap (negative) and dot (0) lengths in paper millimetres. */
  pattern: readonly number[];
}

/** The drawing linetypes; Continuous is always in the library's LTYPE table. */
const LINETYPES: Readonly<Record<Linetype, LinetypeDef>> = {
  Continuous: { name: "Continuous", description: "Solid line", pattern: [] },
  Dashed: { name: "DASHED", description: "Dashed __ __ __ __", pattern: [6, -3] },
  Hidden: { name: "HIDDEN", description: "Hidden _ _ _ _ _", pattern: [3, -1.5] },
  Center: { name: "CENTER", description: "Center ____ _ ____ _", pattern: [12, -3, 3, -3] },
  Phantom: {
    name: "PHANTOM",
    description: "Phantom ____ _ _ ____",
    pattern: [12, -3, 3, -3, 3, -3],
  },
  Dot: { name: "DOT", description: "Dot . . . . .", pattern: [0, -3] },
};

/** Linetype name of ByLayer entities. */
const BY_LAYER_LINETYPE = "BYLAYER";

/** ACI colour ByBlock. */
const BY_BLOCK_COLOR = 0;

/** Linetype name ByBlock. */
const BY_BLOCK_LINETYPE = "BYBLOCK";

/** DXF lineweight ByBlock. */
const BY_BLOCK_LINEWEIGHT = -2;

/** DIMENSION type flag: the text is at a user-defined position (group 11). */
const DIM_USER_TEXT_POSITION = 128;

/** Name of the dimension style written for drawing dimensions. */
const DIM_STYLE_NAME = "GCAD";

/** Name of the library's default dimension style. */
const DIM_STYLE_STANDARD = "Standard";

/** Radians to degrees. */
const DEG = 180 / Math.PI;

/** An ATTDEF that can be marked invisible (the library always writes flags 0). */
class FlaggedAttdef extends Attdef {
  readonly #flags: number;

  constructor(at: ReturnType<typeof point3d>, tag: string, layerName: string, visible: boolean) {
    super(at, ATTRIBUTE_HEIGHT, tag, "", { layerName });
    this.#flags = visible ? 0 : ATTRIBUTE_INVISIBLE;
  }

  protected override dxfyChild(dx: Dxfier): void {
    dx.point3d(this.position);
    dx.push(40, this.height);
    dx.primaryText(this.value);
    dx.textStyle(this.textStyle);
    dx.subclassMarker("AcDbAttributeDefinition");
    dx.push(280, 0);
    dx.push(3, "");
    dx.push(2, this.tag);
    dx.push(70, this.#flags);
  }
}

/** An ATTRIB that can be marked invisible (the library always writes flags 0). */
class FlaggedAttrib extends Attrib {
  readonly #flags: number;

  constructor(at: ReturnType<typeof point3d>, attribute: CadAttribute, layerName: string) {
    super(at, ATTRIBUTE_HEIGHT, attribute.tag, cleanText(attribute.value), { layerName });
    this.#flags = attribute.visible ? 0 : ATTRIBUTE_INVISIBLE;
  }

  protected override dxfyChild(dx: Dxfier): void {
    dx.point3d(this.position);
    dx.push(40, this.height);
    dx.primaryText(this.value);
    dx.textStyle(this.textStyle);
    dx.subclassMarker("AcDbAttribute");
    dx.push(280, 0);
    dx.push(2, this.tag);
    dx.push(70, this.#flags);
  }
}

/** Path type flags ezdxf writes for hatch boundaries: polyline, plus external for the outer ring. */
const HATCH_OUTER_PATH = 3;
const HATCH_HOLE_PATH = 2;

/** Hatch boundaries whose outer ring is flagged external and holes are not (the library flags all alike). */
class RingBoundaryPaths extends HatchBoundaryPaths {
  override dxfy(dx: Dxfier): void {
    this.polylineBoundaries.forEach((boundary, i) => {
      dx.push(92, i === 0 ? HATCH_OUTER_PATH : HATCH_HOLE_PATH);
      boundary.dxfy(dx);
    });
  }
}

/** Entity transparency (group 440) is 0x02000000 plus the alpha, 0 (clear) to 255 (opaque). */
const TRANSPARENCY_BY_ALPHA = 0x02000000;

/** A patterned hatch written with pure ISO pattern definitions (no shared singleton mutation). */
class PatternedHatch extends Hatch {
  readonly #spec: HatchSpec;

  constructor(paths: HatchBoundaryPaths, spec: HatchSpec, options: CommonEntityOptions) {
    super(paths, pattern({ name: HatchPredefinedPatterns.SOLID }), options);
    this.#spec = spec;
  }

  protected override dxfyChild(dx: Dxfier): void {
    dx.point3d(point3d(0, 0, this.elevation));
    dx.push(210, 0);
    dx.push(220, 0);
    dx.push(230, 1);
    dx.name(this.#spec.pattern);
    dx.push(70, this.#spec.pattern === "SOLID" ? 1 : 0);
    dx.push(71, 0);
    dx.push(91, this.boundaryPath.length);
    this.boundaryPath.dxfy(dx);
    dx.push(75, 0);
    dx.push(76, 1);
    if (this.#spec.pattern !== "SOLID") writeHatchPattern(dx, this.#spec);
    dx.push(47, 1);
    dx.push(98, 0);
  }
}

/** A layer record that also writes the lineweight (the library always writes 0). */
class WeightedLayer extends DxfLayer {
  readonly #lineweight: number;
  readonly #aci: number;
  readonly #trueColor: number | null;

  constructor(layer: CadLayer) {
    super(layer.name, layer.color.aci, LINETYPES[layer.linetype ?? "Continuous"].name);
    this.#trueColor = layer.color.trueColor;
    this.#aci = layer.color.aci;
    this.#lineweight = layer.lineweight;
  }

  override dxfy(dx: Dxfier): void {
    dx.type("LAYER");
    dx.handle(this.handle);
    dx.push(330, this.ownerObjectHandle);
    dx.subclassMarker("AcDbSymbolTableRecord");
    dx.subclassMarker("AcDbLayerTableRecord");
    dx.name(this.name);
    dx.push(70, this.flags);
    dx.colorNumber(this.#aci);
    if (this.#trueColor !== null) dx.push(420, this.#trueColor);
    dx.lineType(this.lineType);
    dx.push(370, this.#lineweight);
    dx.push(390, 0);
  }
}

/**
 * Replaces CR, LF, tab and every other C0 control character (and DEL) with a space, because DXF
 * group values are single-line. All other Unicode is kept.
 *
 * @param text - Raw text or attribute value.
 * @returns The single-line text.
 */
function cleanText(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? " " : ch;
  }
  return out;
}

/**
 * Escapes text for MTEXT and dimension text: `\` becomes `\\`, braces `\{` and `\}`, line
 * breaks the paragraph code `\P`, and other control characters spaces.
 *
 * @param text - Raw text.
 * @returns The escaped text.
 */
function mtextEscape(text: string): string {
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/[{}]/g, (brace) => `\\${brace}`)
    .replace(/\r\n|\r|\n/g, "\\P");
  return cleanText(escaped);
}

/**
 * Drops the closing vertex of a ring that repeats its first vertex.
 *
 * @param points - A polyline or ring.
 * @returns The points without a duplicated closing vertex.
 */
function withoutClosingPoint<T extends readonly number[]>(points: readonly T[]): readonly T[] {
  const first = points[0];
  const last = points[points.length - 1];
  if (points.length > 1 && first && last && first.every((v, i) => v === last[i])) {
    return points.slice(0, -1);
  }
  return points;
}

/** Per-write state shared by every entity writer. */
interface WriteContext {
  /** Number of IMAGE entities written so far, for unique IMAGEDEF names. */
  images: number;
  /** The dimension style that dimensions refer to. */
  dimStyleName: string;
  /** Creates the next anonymous dimension geometry block (`*D1`, `*D2`, …). */
  newDimBlock: () => DxfBlock;
}

/**
 * Splices one DXF group code/value into an entity's `AcDbEntity` header section.
 *
 * @param entity - The entity, before it is serialised.
 * @param code - DXF group code (for example `370` or `440`).
 * @param value - Numeric group value.
 */
function spliceAcDbEntityGroup(
  entity: { dxfy(dx: Dxfier): void },
  code: number,
  value: number,
): void {
  const write = entity.dxfy.bind(entity);
  entity.dxfy = (dx: Dxfier): void => {
    const start = dx.lines.length;
    write(dx);
    const lines = dx.lines;
    let inEntity = false;
    // Groups are code/value pairs: insert before the subclass marker after AcDbEntity.
    for (let i = start; i + 1 < lines.length; i += 2) {
      if (lines[i] !== 100) continue;
      if (inEntity) {
        lines.splice(i, 0, code, value);
        return;
      }
      inEntity = lines[i + 1] === "AcDbEntity";
    }
  };
}

/**
 * Adds group 370 (lineweight) to an entity's AcDbEntity groups, which the library cannot write.
 *
 * @param entity - The entity, before it is serialised.
 * @param lineweight - The lineweight in 1/100 mm, or -1 ByLayer, -2 ByBlock, -3 default.
 */
function addLineweight(entity: { dxfy(dx: Dxfier): void }, lineweight: number): void {
  spliceAcDbEntityGroup(entity, 370, lineweight);
}

/**
 * Adds group 440 (transparency) to an entity's AcDbEntity groups, which the library cannot write.
 *
 * @param entity - The entity, before it is serialised.
 * @param opacity - Opacity strictly between 0 (clear) and 1 (opaque).
 */
function addTransparency(entity: { dxfy(dx: Dxfier): void }, opacity: number): void {
  spliceAcDbEntityGroup(entity, 440, TRANSPARENCY_BY_ALPHA + Math.round(opacity * 255));
}

/**
 * Builds the library options that carry a drawing entity's layer, colour and linetype.
 *
 * @param layerName - The layer.
 * @param style - The entity style, or `undefined` for a plain ByLayer entity.
 * @returns The options.
 */
function styleOptions(layerName: string, style: CadEntityStyle | undefined): CommonEntityOptions {
  if (!style) return { layerName };
  const lineType =
    style.linetype === "ByLayer" ? BY_LAYER_LINETYPE : LINETYPES[style.linetype].name;
  return { ...colorOptions(layerName, style.color), lineType };
}

/**
 * Builds the library options that carry an entity's layer and its own colour: the ACI (group 62)
 * plus the true colour (group 420) when it has one.
 *
 * @param layerName - The layer.
 * @param color - The entity's colour, or `undefined` for ByLayer.
 * @returns The options.
 */
function colorOptions(layerName: string, color: CadColor | undefined): CommonEntityOptions {
  if (!color) return { layerName };
  const options: CommonEntityOptions = { layerName, colorNumber: color.aci };
  if (color.trueColor !== null) options.trueColor = String(color.trueColor);
  return options;
}

/**
 * Applies the entity style's lineweight to a created entity.
 *
 * @param entity - The created entity.
 * @param style - The entity style, if any.
 */
function styled(entity: { dxfy(dx: Dxfier): void }, style: CadEntityStyle | undefined): void {
  if (style) addLineweight(entity, style.lineweight);
}

/**
 * Draws a dimension's picture into its geometry block on layer 0, BYBLOCK in colour, linetype
 * and lineweight so the DIMENSION's own style shows: LINE or LWPOLYLINE for the lines, solid
 * HATCH triangles for the arrows and a middle-centred MTEXT.
 *
 * @param block - The anonymous block.
 * @param graphics - The dimension's picture.
 */
function drawDimBlock(block: DxfBlock, graphics: CadDimGraphics): void {
  const options: CommonEntityOptions = {
    layerName: ZERO_LAYER,
    colorNumber: BY_BLOCK_COLOR,
    lineType: BY_BLOCK_LINETYPE,
  };
  const byBlock = (entity: { dxfy(dx: Dxfier): void }): void => {
    addLineweight(entity, BY_BLOCK_LINEWEIGHT);
  };
  for (const line of graphics.lines) {
    const [a, b] = line;
    if (line.length === 2 && a && b) {
      byBlock(block.addLine(point3d(a[0], a[1], 0), point3d(b[0], b[1], 0), options));
    } else if (line.length > 2) {
      byBlock(
        block.addLWPolyline(
          line.map(([x, y]) => ({ point: point2d(x, y) })),
          options,
        ),
      );
    }
  }
  for (const arrow of graphics.arrows) {
    const paths = new RingBoundaryPaths();
    paths.addPolylineBoundary(new HatchPolylineBoundary(arrow.map(([x, y]) => vertex(x, y))));
    byBlock(block.addHatch(paths, pattern({ name: HatchPredefinedPatterns.SOLID }), options));
  }
  const { text } = graphics;
  const at = point3d(text.at[0], text.at[1], 0);
  const mtext = block.addMText(at, text.height, mtextEscape(text.value), {
    ...options,
    rotation: text.rotationDeg,
    attachmentPoint: MTextAttachmentPoint.MiddleCenter,
  });
  byBlock(mtext);
}

/**
 * Gives the point on an angular dimension's arc halfway between its legs.
 *
 * @param d - The angular dimension.
 * @param sweep - Its counter-clockwise sweep from p1 to p2, in radians.
 * @returns The point at the location's distance from the vertex, on the sweep's bisector.
 */
function angularArcPoint(d: Extract<DimensionDef, { kind: "angular" }>, sweep: number): Vec2 {
  const [vx, vy] = d.vertex;
  const r = Math.hypot(d.at[0] - vx, d.at[1] - vy);
  const mid = Math.atan2(d.p1[1] - vy, d.p1[0] - vx) + sweep / 2;
  return [vx + r * Math.cos(mid), vy + r * Math.sin(mid)];
}

/**
 * Writes a drawing dimension as a true DIMENSION entity with its measurement, text position and
 * text override, and its picture in an anonymous geometry block.
 *
 * @param target - The model space or block that receives the dimension.
 * @param entity - The dimension.
 * @param ctx - Per-write state: the dimension style name and the block factory.
 */
function writeDimension(
  target: EntitiesManager,
  entity: Extract<CadEntity, { kind: "dimension" }>,
  ctx: WriteContext,
): void {
  const d = entity.dim;
  const block = ctx.newDimBlock();
  drawDimBlock(block, entity.graphics);
  const textAt = entity.graphics.text.at;
  const options = {
    ...styleOptions(entity.layer, entity.style),
    blockName: block.name,
    styleName: ctx.dimStyleName,
    ActualMeasurement: entity.measurement,
    middlePoint: point3d(textAt[0], textAt[1], 0),
    ...(entity.text === null ? {} : { text: mtextEscape(entity.text) }),
  };
  const p = (q: Vec2): ReturnType<typeof point3d> => point3d(q[0], q[1], 0);
  let created: Dimension;
  switch (d.kind) {
    case "linear": {
      // The definition point is where the dimension line passes p2's extension line.
      const u: Vec2 = [Math.cos(d.rotation), Math.sin(d.rotation)];
      const s = (d.p2[0] - d.at[0]) * u[0] + (d.p2[1] - d.at[1]) * u[1];
      const def: Vec2 = [d.at[0] + s * u[0], d.at[1] + s * u[1]];
      created = target.addLinearDim(p(d.p1), p(d.p2), {
        ...options,
        definitionPoint: p(def),
        angle: d.rotation * DEG,
      });
      break;
    }
    case "aligned": {
      const dx = d.p2[0] - d.p1[0];
      const dy = d.p2[1] - d.p1[1];
      const len = Math.hypot(dx, dy);
      const n: Vec2 = len === 0 ? [0, 0] : [-dy / len, dx / len];
      const h = (d.at[0] - d.p1[0]) * n[0] + (d.at[1] - d.p1[1]) * n[1];
      const def: Vec2 = len === 0 ? d.at : [d.p2[0] + h * n[0], d.p2[1] + h * n[1]];
      created = target.addAlignedDim(p(d.p1), p(d.p2), { ...options, definitionPoint: p(def) });
      break;
    }
    case "angular": {
      // A two-line angle measures the region holding its arc point and never exceeds 180°:
      // the arc point goes on the bisector, and wider angles are written as three-point ones.
      const sweep = entity.measurement;
      const arc = p(angularArcPoint(d, sweep));
      created =
        sweep >= Math.PI
          ? target.addAngularPointsDim(p(d.vertex), p(d.p1), p(d.p2), {
              ...options,
              definitionPoint: arc,
            })
          : target.addAngularLinesDim(
              { start: p(d.vertex), end: p(d.p1) },
              { start: p(d.vertex), end: p(d.p2) },
              arc,
              options,
            );
      break;
    }
    case "radius":
    case "diameter": {
      const u: Vec2 = [Math.cos(d.angle), Math.sin(d.angle)];
      const rim: Vec2 = [d.c[0] + u[0] * d.r, d.c[1] + u[1] * d.r];
      // Radius: 10 is the centre, 15 the rim; diameter: 10 and 15 are opposite rim points.
      created =
        d.kind === "radius"
          ? target.addRadialDim(p(rim), p(d.c), options)
          : target.addDiameterDim(p(rim), p([d.c[0] - u[0] * d.r, d.c[1] - u[1] * d.r]), options);
      break;
    }
  }
  // The library keeps the type protected; bit 128 marks the text position as user-placed.
  const typed = created as unknown as { dimensionType: number };
  typed.dimensionType |= DIM_USER_TEXT_POSITION;
  styled(created, entity.style);
}

/**
 * Writes one scene entity into a model space or block.
 *
 * @param target - The model space or block that receives the entity.
 * @param entity - The scene entity.
 * @param ctx - Per-write state.
 */
function writeEntity(target: EntitiesManager, entity: CadEntity, ctx: WriteContext): void {
  const layerName = entity.layer;
  switch (entity.kind) {
    case "point": {
      const [x, y, z] = entity.at;
      target.addPoint(x, y, z, colorOptions(layerName, entity.color));
      break;
    }
    case "polyline": {
      const points = entity.closed ? withoutClosingPoint(entity.points) : entity.points;
      const options = colorOptions(layerName, entity.color);
      if (entity.is3d) {
        target.addPolyline3D(
          points.map(([x, y, z]) => ({ point: point3d(x, y, z) })),
          { ...options, flags: entity.closed ? POLYLINE_3D_CLOSED : PolylineFlags.Polyline3D },
        );
      } else {
        target.addLWPolyline(
          points.map(([x, y]) => ({ point: point2d(x, y) })),
          { ...options, flags: entity.closed ? LWPolylineFlags.Closed : LWPolylineFlags.None },
        );
      }
      break;
    }
    case "hatch": {
      const paths = new RingBoundaryPaths();
      if (entity.loops && entity.loops.length > 0) {
        for (const loop of entity.loops) {
          const boundary = loop.map((v) =>
            vertex(v.p[0], v.p[1], v.bulge !== 0 ? v.bulge : undefined),
          );
          paths.addPolylineBoundary(new HatchPolylineBoundary(boundary));
        }
      } else {
        for (const ring of entity.rings) {
          const boundary = withoutClosingPoint<Vec2>(ring).map(([x, y]) => vertex(x, y));
          paths.addPolylineBoundary(new HatchPolylineBoundary(boundary));
        }
      }
      const options = entity.style
        ? styleOptions(layerName, entity.style)
        : colorOptions(layerName, entity.color);
      const hatch =
        entity.pattern && entity.pattern.pattern !== "SOLID"
          ? new PatternedHatch(paths, entity.pattern, options)
          : new Hatch(paths, pattern({ name: HatchPredefinedPatterns.SOLID }), options);
      target.addEntity(hatch);
      if (entity.style) styled(hatch, entity.style);
      if (entity.opacity !== undefined) addTransparency(hatch, entity.opacity);
      break;
    }
    case "mesh":
      target.addEntity(
        new PolyfaceMesh(entity.vertices, entity.faces, colorOptions(layerName, entity.color)),
      );
      break;
    case "text": {
      const text = target.addText(
        point3d(entity.at[0], entity.at[1], entity.z ?? 0),
        entity.height,
        cleanText(entity.text),
        { ...styleOptions(layerName, entity.style), rotation: entity.rotationDeg },
      );
      styled(text, entity.style);
      break;
    }
    case "line": {
      const options = styleOptions(layerName, entity.style);
      const [a, b] = [entity.a, entity.b];
      styled(target.addLine(point3d(a[0], a[1], 0), point3d(b[0], b[1], 0), options), entity.style);
      break;
    }
    case "arc": {
      const c = point3d(entity.c[0], entity.c[1], 0);
      const options = styleOptions(layerName, entity.style);
      styled(target.addArc(c, entity.r, entity.startDeg, entity.endDeg, options), entity.style);
      break;
    }
    case "circle": {
      const c = point3d(entity.c[0], entity.c[1], 0);
      styled(target.addCircle(c, entity.r, styleOptions(layerName, entity.style)), entity.style);
      break;
    }
    case "lwpolyline": {
      const polyline = target.addLWPolyline(
        entity.vertices.map((v) => ({ point: point2d(v.p[0], v.p[1]), bulge: v.bulge })),
        {
          ...styleOptions(layerName, entity.style),
          flags: entity.closed ? LWPolylineFlags.Closed : LWPolylineFlags.None,
        },
      );
      styled(polyline, entity.style);
      break;
    }
    case "dimension":
      writeDimension(target, entity, ctx);
      break;
    case "insert":
      writeInsert(target, entity, layerName);
      break;
    case "image": {
      // IMAGEDEF pixel-size groups stay at the library default 1: the IMAGE u/v vectors carry the size.
      ctx.images += 1;
      target.addImage(
        entity.path,
        `IMG${String(ctx.images)}`,
        point3d(entity.origin[0], entity.origin[1], 0),
        entity.widthPx,
        entity.heightPx,
        entity.widthPx * entity.pixelSize,
        0,
        {
          layerName,
          imageDisplayFlags: entity.transparent ? IMAGE_FLAGS_TRANSPARENT : IMAGE_DISPLAY_FLAGS,
        },
      );
      break;
    }
  }
}

/**
 * Writes an INSERT followed by its ATTRIB entities and one SEQEND.
 *
 * @param target - The model space or block that receives the insert.
 * @param entity - The insert entity.
 * @param layerName - The layer of the INSERT and its ATTRIBs.
 */
function writeInsert(
  target: EntitiesManager,
  entity: Extract<CadEntity, { kind: "insert" }>,
  layerName: string,
): void {
  const [x, y, z] = entity.at;
  const insert: Insert = target.addInsert(entity.block, point3d(x, y, z), {
    ...colorOptions(layerName, entity.color),
    scaleFactor: point3d(entity.scale, entity.scale, entity.scale),
  });
  if (entity.attributes.length === 0) return;
  insert.attributesFollowFlag = 1;
  for (const attribute of entity.attributes) {
    const attrib = target.addEntity(new FlaggedAttrib(point3d(x, y, z), attribute, layerName));
    attrib.ownerBlockRecord = insert.handle;
  }
  const seqEnd = target.addEntity(new SeqEnd());
  seqEnd.ownerBlockRecord = insert.handle;
  seqEnd.layerName = layerName;
}

/**
 * Collects which attribute tags are shown by at least one insert of each block.
 *
 * @param entities - Scene entities, including those inside blocks.
 * @returns A map from block name to the set of tags that some insert displays.
 */
function visibleTags(entities: readonly CadEntity[]): Map<string, Set<string>> {
  const shown = new Map<string, Set<string>>();
  for (const entity of entities) {
    if (entity.kind !== "insert") continue;
    const tags = shown.get(entity.block) ?? new Set<string>();
    for (const a of entity.attributes) if (a.visible) tags.add(a.tag);
    shown.set(entity.block, tags);
  }
  return shown;
}

/**
 * Lists the linetypes that layers and entities use, other than Continuous.
 *
 * @param scene - The scene.
 * @returns The linetypes, each once.
 */
function usedLinetypes(scene: CadScene): Linetype[] {
  const used = new Set<Linetype>();
  for (const layer of scene.layers) if (layer.linetype) used.add(layer.linetype);
  const visit = (entities: readonly CadEntity[]): void => {
    for (const e of entities) {
      const style = "style" in e ? e.style : undefined;
      if (style && style.linetype !== "ByLayer") used.add(style.linetype);
    }
  };
  visit(scene.entities);
  for (const block of scene.blocks) visit(block.entities);
  used.delete("Continuous");
  return [...used];
}

/**
 * Writes the LTYPE records of the linetypes the scene uses.
 *
 * @param writer - The writer.
 * @param scene - The scene; its `paperUnit` scales the patterns from paper millimetres.
 */
function addLinetypes(writer: DxfWriter, scene: CadScene): void {
  const k = scene.paperUnit ?? 1;
  for (const linetype of usedLinetypes(scene)) {
    const def = LINETYPES[linetype];
    writer.addLType(
      def.name,
      def.description,
      def.pattern.map((v) => v * k),
    );
  }
}

/**
 * Writes the `GCAD` dimension style: sizes in drawing units, DIMSCALE 1, DIMLFAC from the
 * style (so recomputed values read in metres) and the given decimals for linear and angular
 * values.
 *
 * @param writer - The writer.
 * @param style - The scaled dimension style.
 */
function addDimStyle(writer: DxfWriter, style: CadDimStyle): void {
  const record = writer.addDimStyle(DIM_STYLE_NAME);
  record.DIMTXT = style.textHeight;
  record.DIMASZ = style.arrowSize;
  record.DIMEXO = style.extOffset;
  record.DIMEXE = style.extBeyond;
  record.DIMDEC = style.decimals;
  record.DIMADEC = style.decimals;
  record.DIMSCALE = 1;
  record.DIMLFAC = style.linearFactor;
  record.DIMTXSTY = writer.document.styleStandard.handle;
}

/** Margin added on each side of the opening view, as a fraction of the extents. */
const VIEW_MARGIN = 0.05;

/** Height of the opening view when the extents are a single point, in drawing units. */
const POINT_VIEW_HEIGHT = 10;

/** Aspect ratio (width / height) the library writes for the active viewport. */
const VIEW_ASPECT = 2;

/**
 * Writes `$EXTMIN` and `$EXTMAX`, and makes the opening view frame the extents. The library
 * derives the view from its own bounding boxes, which count hatches and block contents at the
 * origin, so the view is set explicitly.
 *
 * @param writer - The writer, whose header and model space are updated.
 * @param extents - The drawing extents.
 */
function frameView(writer: DxfWriter, extents: Extents): void {
  const [minX, minY, minZ] = extents.min;
  const [maxX, maxY, maxZ] = extents.max;
  writer.setVariable("$EXTMIN", { 10: minX, 20: minY, 30: minZ });
  writer.setVariable("$EXTMAX", { 10: maxX, 20: maxY, 30: maxZ });
  const spanY = maxY - minY;
  const spanX = maxX - minX;
  const fitted = Math.max(spanY, spanX / VIEW_ASPECT) * (1 + 2 * VIEW_MARGIN);
  const height = fitted > 0 ? fitted : POINT_VIEW_HEIGHT;
  const centre = point3d((minX + maxX) / 2, (minY + maxY) / 2, 0);
  writer.modelSpace.centerView = () => centre;
  writer.modelSpace.viewHeight = () => height;
  writer.setVariable("$VIEWSIZE", { 40: height });
}

/**
 * Serialises a CadScene into DXF (AC1021, UTF-8). Layers carry ACI, true colour, linetype and
 * lineweight; map entities are written ByLayer and drawing entities with their own colour,
 * linetype and lineweight (ACI 256, BYLAYER and -1 when ByLayer). The LTYPE table holds every
 * linetype in use, its pattern scaled from paper millimetres by `paperUnit`; a scene layer "0"
 * replaces the default layer 0. Drawing entities are written exactly: LINE, true ARC and
 * CIRCLE, LWPOLYLINE with bulges, and true DIMENSION entities (linear, aligned, angular from
 * two lines up to 180° and from three points beyond, radial, diameter) with their measurement,
 * user text position, escaped text override and a BYBLOCK picture in an anonymous `*D<n>`
 * block, on the dimension style `GCAD` from `dimStyle`. Text uses the Standard style with the
 * TrueType font Arial. Blocks are defined once with ATTDEFs and each INSERT carries ATTRIBs.
 * IMAGE entities reference their file by the scene's relative path. A mesh is a polyface
 * POLYLINE (flag 64) whose face records hide the edges marked hidden. A point, polyline, hatch,
 * mesh or insert with its own colour gets ACI group 62 and, when it has one, true colour group
 * 420; without one it is ByLayer. `$EXTMIN`, `$EXTMAX`, `$VIEWCTR`, `$VIEWSIZE` and the active
 * viewport frame what the scene draws.
 *
 * @param scene - The scene to write.
 * @returns The DXF file content.
 * @throws Error when the DXF library rejects an entity (for example an empty hatch boundary).
 */
export function writeDxf(scene: CadScene): string {
  const writer = new DxfWriter();
  writer.setUnits(INSUNITS[scene.units]);
  writer.document.styleStandard.fontFileName = TEXT_FONT;

  addLinetypes(writer, scene);
  if (scene.dimStyle) addDimStyle(writer, scene.dimStyle);

  const layers = writer.tables.layerTable;
  for (const layer of scene.layers) {
    const record = new WeightedLayer(layer);
    record.ownerObjectHandle = layers.handle;
    // A scene layer "0" (the drawing's) replaces the library's default record of layer 0.
    const zero =
      layer.name === ZERO_LAYER ? layers.records.findIndex((r) => r.name === ZERO_LAYER) : -1;
    if (zero >= 0) layers.records[zero] = record;
    else layers.records.push(record);
  }

  const extents = sceneExtents(scene);
  if (extents) frameView(writer, extents);

  let dimBlocks = 0;
  const ctx: WriteContext = {
    images: 0,
    dimStyleName: scene.dimStyle ? DIM_STYLE_NAME : DIM_STYLE_STANDARD,
    newDimBlock: () => {
      dimBlocks += 1;
      const { blocks, objects } = writer.document;
      const block = blocks.addBlock(`*D${String(dimBlocks)}`, objects, false);
      block.flags = BlockFlags.AnonymousBlock;
      return block;
    },
  };
  const shown = visibleTags([...scene.entities, ...scene.blocks.flatMap((b) => b.entities)]);
  for (const block of scene.blocks) {
    const definition = writer.addBlock(block.name);
    const tags = shown.get(block.name);
    for (const tag of block.attributeTags) {
      definition.addEntity(
        new FlaggedAttdef(point3d(0, 0, 0), tag, ZERO_LAYER, tags?.has(tag) ?? false),
      );
    }
    for (const entity of block.entities) writeEntity(definition, entity, ctx);
  }
  for (const entity of scene.entities) writeEntity(writer.modelSpace, entity, ctx);
  return writer.stringify();
}
