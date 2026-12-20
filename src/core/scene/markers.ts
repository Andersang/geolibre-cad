/**
 * Block naming, point marker blocks and the base-point reference symbol.
 * @packageDocumentation
 */

import { MM_PER_PX } from "../cad/constants";
import { DXF_NAME_MAX, sanitizeDxfName, truncateText } from "../cad/names";
import type { CadBlock, CadColor, CadEntity, LayerStyle, Vec2, Vec3 } from "../types";

/** Longest icon name kept in a stand-in block name. */
const MAX_ICON_LEN = 64;

/** Segments used to approximate a circle (the IR has no circle entity). */
const CIRCLE_SEGMENTS = 32;

/** Length of the north arrow in metres. */
const NORTH_ARROW_M = 3;

/**
 * Builds a unique DXF block name `<prefix><layerName><suffix>`.
 *
 * The layer part is truncated so the name fits in 255 characters; on a case-insensitive
 * collision `-2`, `-3`... is appended (again truncating the layer part).
 *
 * @param prefix - Leading text, e.g. `M_` or `F_`.
 * @param layerName - The final, already sanitised layer name.
 * @param suffix - Trailing text, e.g. `_12`.
 * @param used - Lower-cased block names already taken; mutated here.
 * @returns The unique block name.
 */
export function blockNameFor(
  prefix: string,
  layerName: string,
  suffix: string,
  used: Set<string>,
): string {
  for (let i = 1; ; i++) {
    const dedupe = i === 1 ? "" : `-${String(i)}`;
    const room = DXF_NAME_MAX - prefix.length - suffix.length - dedupe.length;
    const name = `${prefix}${truncateText(layerName, Math.max(0, room))}${suffix}${dedupe}`;
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase());
      return name;
    }
  }
}

/**
 * Computes the marker radius in drawing units.
 *
 * @param markerSizePx - Marker diameter in screen pixels.
 * @param drawingScale - Drawing scale denominator.
 * @param unitsPerMeter - Drawing units per metre.
 * @returns `markerSizePx / 2 × 0.25 mm` on paper at the drawing scale, in drawing units.
 */
export function markerRadius(
  markerSizePx: number,
  drawingScale: number,
  unitsPerMeter: number,
): number {
  return (((markerSizePx / 2) * MM_PER_PX * drawingScale) / 1000) * unitsPerMeter;
}

function segment(layer: string, a: Vec2, b: Vec2): CadEntity {
  return {
    kind: "polyline",
    layer,
    points: [
      [...a, 0],
      [...b, 0],
    ],
    closed: false,
    is3d: false,
  };
}

function circle(layer: string, radius: number): CadEntity {
  const points = Array.from({ length: CIRCLE_SEGMENTS }, (_, i): Vec3 => {
    const a = (2 * Math.PI * i) / CIRCLE_SEGMENTS;
    return [radius * Math.cos(a), radius * Math.sin(a), 0];
  });
  return { kind: "polyline", layer, points, closed: true, is3d: false };
}

/**
 * Creates the marker block of a point layer: a circle, or for icon markers a circle plus a cross
 * named after the icon (`M_<layerName>_<iconName>`).
 *
 * @param layerName - The layer name.
 * @param style - The layer style (shape, icon name).
 * @param radius - Circle radius in drawing units.
 * @param attributeTags - ATTDEF tags of the block, empty when metadata is off.
 * @param used - Lower-cased block names already taken; mutated here.
 * @param color - The colour of the block's entities (ByBlock when inserts carry their own
 *   colours), or `null` for ByLayer.
 * @returns The block definition, centred on its origin.
 */
export function markerBlock(
  layerName: string,
  style: LayerStyle,
  radius: number,
  attributeTags: readonly string[],
  used: Set<string>,
  color: CadColor | null = null,
): CadBlock {
  const entities = [circle(layerName, radius)];
  let suffix = "";
  if (style.markerShape === "icon") {
    const icon = truncateText(sanitizeDxfName(style.iconName ?? ""), MAX_ICON_LEN);
    suffix = `_${icon === "" ? "icon" : icon}`;
    entities.push(
      segment(layerName, [-radius, 0], [radius, 0]),
      segment(layerName, [0, -radius], [0, radius]),
    );
  }
  const name = blockNameFor("M_", layerName, suffix, used);
  return {
    name,
    entities: color ? entities.map((e) => ({ ...e, color })) : entities,
    attributeTags,
  };
}

/**
 * Creates the base-point reference symbol: a 2 × 2 m crosshair at the origin and a north arrow
 * (line plus "N") pointing to grid north, which the frame rotation turns by `rotationDeg`.
 *
 * @param layer - The reference layer.
 * @param rotationDeg - Base-point rotation in degrees (counter-clockwise).
 * @param unitsPerMeter - Drawing units per metre.
 * @param textHeight - Height of the "N" in drawing units.
 * @returns The entities.
 */
export function referenceEntities(
  layer: string,
  rotationDeg: number,
  unitsPerMeter: number,
  textHeight: number,
): CadEntity[] {
  const half = unitsPerMeter;
  const rot = (rotationDeg * Math.PI) / 180;
  const length = NORTH_ARROW_M * unitsPerMeter;
  const tip: Vec2 = [-Math.sin(rot) * length, Math.cos(rot) * length];
  return [
    segment(layer, [-half, 0], [half, 0]),
    segment(layer, [0, -half], [0, half]),
    segment(layer, [0, 0], tip),
    { kind: "text", layer, at: tip, text: "N", height: textHeight, rotationDeg },
  ];
}
