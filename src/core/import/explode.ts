/**
 * Walking DXF entities into drawing entities: layer and style resolution (layer `0` and ByBlock
 * inheritance), block explode for INSERT (with MINSERT arrays) and DIMENSION, OCS handling and
 * the conversion of each supported entity type.
 * @packageDocumentation
 */

import { cadColor } from "../cad/color";
import { normAngle } from "../draw/geom/angle";
import type { EntityStyle, Linetype } from "../draw/types";
import type { CadColor, Vec2 } from "../types";
import { apply, compose, FLIP_X, maxStretch, withOcs, type Affine } from "./affine";
import { ellipsePoints, isValidNurbs, nurbsPoints } from "./curves";
import {
  emitArc,
  emitPoints,
  emitPolyline,
  emitText,
  nextId,
  skip,
  tooLarge,
  type Placement,
  type WalkState,
} from "./emit";
import { num, numbers, point, points, str, type RawBlock, type RawEntity } from "./raw-entity";
import { decodeText, mtextPlain } from "./text-codes";

/** Deepest block nesting that is exploded; deeper references are skipped. */
const MAX_DEPTH = 16;

/** Linetype names (upper case) the drawing model knows. */
const LINETYPES: ReadonlyMap<string, Linetype> = new Map([
  ["CONTINUOUS", "Continuous"],
  ["DASHED", "Dashed"],
  ["HIDDEN", "Hidden"],
  ["CENTER", "Center"],
  ["PHANTOM", "Phantom"],
  ["DOT", "Dot"],
]);

/** The style of an entity with every property ByLayer, shared by all such entities. */
const BY_LAYER: EntityStyle = { color: null, linetype: null, lineweight: null };

/** The colour of a layer that is not in the LAYER table. */
const DEFAULT_LAYER_COLOR: CadColor = { trueColor: null, aci: 7 };

const DEG = Math.PI / 180;
const TWO_PI = 2 * Math.PI;

/** The layer and style an INSERT (or DIMENSION) hands down to its block's entities. */
type Inherited = Placement;

/**
 * Adds a layer to the list unless one with the same name, ignoring case, is there.
 * @param state - The walk state.
 * @param name - The layer name.
 * @param color - The layer colour.
 * @returns The listed spelling of the name.
 */
export function addLayer(state: WalkState, name: string, color: CadColor): string {
  const key = name.toUpperCase();
  const index = state.layerIndex.get(key);
  if (index !== undefined) return state.layers[index]?.name ?? name;
  state.layerIndex.set(key, state.layers.length);
  state.layers.push({ name, color });
  return name;
}

/**
 * Gives a listed layer's colour.
 * @param state - The walk state.
 * @param name - The layer name, as listed.
 * @returns The colour (ACI 7 when unknown).
 */
function layerColor(state: WalkState, name: string): CadColor {
  const index = state.layerIndex.get(name.toUpperCase());
  return (index === undefined ? undefined : state.layers[index]?.color) ?? DEFAULT_LAYER_COLOR;
}

/**
 * Gives the colour an entity sets, if any. ByBlock takes the INSERT's colour; when the INSERT is
 * itself ByLayer, that is the INSERT layer's colour, or ByLayer when the entity is on that layer.
 * @param state - The walk state.
 * @param raw - The entity.
 * @param layer - The entity's resolved layer.
 * @param inherited - What an enclosing INSERT hands down, or `null` at the top level.
 * @returns The colour, or `null` for ByLayer.
 */
function colorOf(
  state: WalkState,
  raw: RawEntity,
  layer: string,
  inherited: Inherited | null,
): CadColor | null {
  const aci = Math.abs(num(raw, 62, 256));
  if (aci === 0) {
    if (!inherited) return null;
    if (inherited.style.color) return inherited.style.color;
    return layer === inherited.layer ? null : layerColor(state, inherited.layer);
  }
  const rgb = num(raw, 420, -1);
  if (rgb >= 0) {
    const trueColor = rgb & 0xffffff;
    const nearest =
      aci >= 1 && aci <= 255
        ? aci
        : cadColor(`#${trueColor.toString(16).padStart(6, "0")}`, 0, false).aci;
    return { trueColor, aci: nearest };
  }
  return aci >= 1 && aci <= 255 ? { trueColor: null, aci } : null;
}

/**
 * Resolves an entity's layer and style: block entities on layer `0` take the INSERT's layer,
 * ByBlock properties take the INSERT's, and layer names take the listed spelling.
 * @param state - The walk state.
 * @param raw - The entity.
 * @param inherited - What an enclosing INSERT hands down, or `null` at the top level.
 * @returns The layer and style.
 */
function placementOf(state: WalkState, raw: RawEntity, inherited: Inherited | null): Placement {
  const own = str(raw, 8) ?? "0";
  const layer =
    own === "0" && inherited ? inherited.layer : addLayer(state, own, DEFAULT_LAYER_COLOR);
  const color = colorOf(state, raw, layer, inherited);
  const lt = str(raw, 6)?.toUpperCase() ?? "BYLAYER";
  const linetype =
    lt === "BYBLOCK" ? (inherited?.style.linetype ?? null) : (LINETYPES.get(lt) ?? null);
  const lw = num(raw, 370, -1);
  const lineweight = lw === -2 ? (inherited?.style.lineweight ?? null) : lw >= 0 ? lw : null;
  const style =
    color === null && linetype === null && lineweight === null
      ? BY_LAYER
      : { color, linetype, lineweight };
  return { layer, style };
}

/**
 * Builds the map of one INSERT cell, mirrored in x for an extrusion of −Z:
 * `T(insert) · R(rotation) · T(cell offset) · S(sx, sy) · T(−base)`.
 * @param raw - The INSERT entity.
 * @param base - The block's base point.
 * @param col - The column index (MINSERT).
 * @param row - The row index (MINSERT).
 * @returns The map from block to parent coordinates.
 */
function insertMap(raw: RawEntity, base: Vec2, col: number, row: number): Affine {
  const [ix, iy] = point(raw, 10);
  const sx = num(raw, 41, 1);
  const sy = num(raw, 42, 1);
  const rot = num(raw, 50, 0) * DEG;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const ox = col * num(raw, 44, 0);
  const oy = row * num(raw, 45, 0);
  const a = cos * sx;
  const b = -sin * sy;
  const d = sin * sx;
  const e = cos * sy;
  const c = ix + cos * ox - sin * oy - (a * base[0] + b * base[1]);
  const f = iy + sin * ox + cos * oy - (d * base[0] + e * base[1]);
  const m: Affine = { a, b, c, d, e, f, identity: false };
  return num(raw, 230, 1) < 0 ? compose(FLIP_X, m) : m;
}

/**
 * Finds the block an INSERT or DIMENSION refers to, counting it as skipped when it cannot be
 * exploded (too deep, circular or missing).
 * @param state - The walk state.
 * @param raw - The INSERT or DIMENSION.
 * @param depth - The nesting depth of its container.
 * @param missing - The skipped key for a missing block.
 * @returns The block name and definition, or `null` when skipped.
 */
function blockFor(
  state: WalkState,
  raw: RawEntity,
  depth: number,
  missing: string,
): { name: string; block: RawBlock } | null {
  const name = str(raw, 2) ?? "";
  const block = Object.hasOwn(state.blocks, name) ? state.blocks[name] : undefined;
  if (!block) skip(state, missing);
  else if (depth >= MAX_DEPTH) skip(state, `${raw.type} (too deeply nested)`);
  else if (state.stack.has(name)) skip(state, `${raw.type} (circular block)`);
  else return { name, block };
  return null;
}

/**
 * Walks a block once per map, marking it as being exploded meanwhile.
 * @param state - The walk state.
 * @param name - The block name.
 * @param block - The block definition.
 * @param maps - The maps from block to file coordinates, one per placement.
 * @param handed - The layer and style handed down.
 * @param depth - The block's nesting depth.
 * @throws {@link ImportError} When the object limit is exceeded.
 */
function walkBlock(
  state: WalkState,
  name: string,
  block: RawBlock,
  maps: Iterable<Affine>,
  handed: Inherited,
  depth: number,
): void {
  state.stack.add(name);
  try {
    for (const m of maps) walk(state, block.entities ?? [], m, handed, depth);
  } finally {
    state.stack.delete(name);
  }
}

/**
 * Generates the maps of an INSERT's cells (MINSERT rows and columns), counting them against
 * the object limit so an array of empty blocks cannot run unbounded.
 * @param state - The walk state.
 * @param raw - The INSERT entity.
 * @param block - The block definition.
 * @param m - The map into which the INSERT is placed.
 * @returns The cell maps, in row then column order.
 * @throws {@link ImportError} When the object limit is exceeded.
 */
function* insertCells(state: WalkState, raw: RawEntity, block: RawBlock, m: Affine) {
  const base: Vec2 = [block.position?.x ?? 0, block.position?.y ?? 0];
  const cols = Math.max(1, num(raw, 70, 1));
  const rows = Math.max(1, num(raw, 71, 1));
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (++state.cells > state.limit) throw tooLarge(state.limit);
      yield compose(m, insertMap(raw, base, col, row));
    }
  }
}

/**
 * Adds a TEXT or a visible ATTRIB.
 * @param state - The walk state.
 * @param raw - The TEXT or ATTRIB entity.
 * @param where - Layer and style.
 * @param m - The map, including the entity's OCS.
 * @throws {@link ImportError} When the object limit is exceeded.
 */
function emitTextEntity(state: WalkState, raw: RawEntity, where: Placement, m: Affine): void {
  if (raw.type === "ATTRIB" && (num(raw, 70, 0) & 1) === 1) return;
  const text = decodeText(str(raw, 1) ?? "");
  emitText(state, where, m, point(raw, 10), num(raw, 40, 1), num(raw, 50, 0) * DEG, text);
}

/**
 * Converts the entities of one container (model space or a block), exploding INSERTs and
 * DIMENSIONs.
 * @param state - The walk state.
 * @param list - The raw entities.
 * @param m - The map from container to file coordinates.
 * @param inherited - What the enclosing INSERT hands down, or `null` at the top level.
 * @param depth - The container's nesting depth (0 at the top level).
 * @throws {@link ImportError} When the object limit is exceeded.
 */
export function walk(
  state: WalkState,
  list: readonly RawEntity[],
  m: Affine,
  inherited: Inherited | null,
  depth: number,
): void {
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!raw) continue;
    // Paper-space and invisible entities are not part of the plan.
    if (num(raw, 67, 0) === 1 || num(raw, 60, 0) === 1) {
      if (raw.type === "INSERT") {
        while (list[i + 1]?.type === "ATTRIB" || list[i + 1]?.type === "SEQEND") i++;
      }
      continue;
    }
    const ocs = withOcs(m, num(raw, 230, 1));
    switch (raw.type) {
      case "LINE":
      case "POINT": {
        const { layer, style } = placementOf(state, raw, inherited);
        const a = apply(m, point(raw, 10));
        const b = raw.type === "LINE" ? apply(m, point(raw, 11)) : a;
        state.entities.push({ id: nextId(state), layer, style, type: "line", a, b });
        break;
      }
      case "CIRCLE":
        emitArc(
          state,
          placementOf(state, raw, inherited),
          ocs,
          point(raw, 10),
          num(raw, 40, 0),
          null,
        );
        break;
      case "ARC": {
        const angles: [number, number] = [
          normAngle(num(raw, 50, 0) * DEG),
          normAngle(num(raw, 51, 360) * DEG),
        ];
        const where = placementOf(state, raw, inherited);
        emitArc(state, where, ocs, point(raw, 10), num(raw, 40, 0), angles);
        break;
      }
      case "LWPOLYLINE": {
        const pts = points(raw, 10);
        if (pts.length < 2) {
          skip(state, "LWPOLYLINE (degenerate)");
          break;
        }
        const bulges = pts.map(() => 0);
        let vertex = -1;
        raw.codes.forEach((code, k) => {
          const v = raw.values[k];
          if (code === 10) vertex++;
          else if (code === 42 && vertex >= 0 && typeof v === "number") bulges[vertex] = v;
        });
        const closed = (num(raw, 70, 0) & 1) === 1;
        emitPolyline(state, placementOf(state, raw, inherited), ocs, pts, bulges, closed);
        break;
      }
      case "POLYLINE": {
        const flags = num(raw, 70, 0);
        const pts: Vec2[] = [];
        const bulges: number[] = [];
        while (list[i + 1]?.type === "VERTEX") {
          i++;
          const v = list[i];
          if (!v || (num(v, 70, 0) & 16) !== 0) continue;
          pts.push(point(v, 10));
          bulges.push(num(v, 42, 0));
        }
        if ((flags & (16 | 64)) !== 0) skip(state, "POLYLINE (mesh)");
        else if (pts.length < 2) skip(state, "POLYLINE (degenerate)");
        else {
          // A 3D polyline (flag 8) has no OCS and no bulges; its z is dropped.
          const map = (flags & 8) !== 0 ? m : ocs;
          const where = placementOf(state, raw, inherited);
          emitPolyline(state, where, map, pts, bulges, (flags & 1) === 1);
        }
        break;
      }
      case "TEXT":
      case "ATTRIB":
        emitTextEntity(state, raw, placementOf(state, raw, inherited), ocs);
        break;
      case "MTEXT": {
        let text = "";
        raw.codes.forEach((code, k) => {
          if (code === 3 || code === 1) text += String(raw.values[k] ?? "");
        });
        const rotation = raw.codes.includes(11)
          ? Math.atan2(num(raw, 21, 0), num(raw, 11, 1))
          : num(raw, 50, 0) * DEG;
        const where = placementOf(state, raw, inherited);
        emitText(state, where, m, point(raw, 10), num(raw, 40, 1), rotation, mtextPlain(text));
        break;
      }
      case "ELLIPSE": {
        // The minor axis is extrusion × major axis: an extrusion of −Z turns it clockwise.
        const ellipse = {
          center: point(raw, 10),
          major: point(raw, 11),
          ratio: num(raw, 40, 1) * (num(raw, 230, 1) < 0 ? -1 : 1),
          start: num(raw, 41, 0),
          end: num(raw, 42, TWO_PI),
        };
        const { pts, closed } = ellipsePoints(ellipse, state.tol / maxStretch(m));
        state.approximate = true;
        emitPoints(state, placementOf(state, raw, inherited), m, pts, closed);
        break;
      }
      case "SPLINE": {
        const nurbs = {
          degree: num(raw, 71, 3),
          knots: numbers(raw, 40),
          ctrl: points(raw, 10),
          weights: numbers(raw, 41),
        };
        const fit = points(raw, 11);
        const tol = state.tol / maxStretch(m);
        const pts = isValidNurbs(nurbs) ? nurbsPoints(nurbs, tol) : fit.length >= 2 ? fit : null;
        if (pts === null) skip(state, "SPLINE");
        else {
          state.approximate = true;
          const where = placementOf(state, raw, inherited);
          emitPoints(state, where, m, pts, (num(raw, 70, 0) & 1) === 1);
        }
        break;
      }
      case "INSERT": {
        const handed = placementOf(state, raw, inherited);
        const found = blockFor(state, raw, depth, "INSERT (missing block)");
        if (found) {
          const cells = insertCells(state, raw, found.block, m);
          walkBlock(state, found.name, found.block, cells, handed, depth + 1);
        }
        // Attributes follow their INSERT and belong to it, like the block's own entities.
        while (list[i + 1]?.type === "ATTRIB") {
          i++;
          const attrib = list[i];
          if (!attrib || num(attrib, 67, 0) === 1 || num(attrib, 60, 0) === 1) continue;
          const where = placementOf(state, attrib, handed);
          emitTextEntity(state, attrib, where, withOcs(m, num(attrib, 230, 1)));
        }
        break;
      }
      case "DIMENSION": {
        // The rendered block (`*D…`) is in world coordinates: an INSERT at the origin.
        const found = blockFor(state, raw, depth, "DIMENSION (no block)");
        if (found) {
          const handed = placementOf(state, raw, inherited);
          walkBlock(state, found.name, found.block, [m], handed, depth + 1);
        }
        break;
      }
      case "VERTEX":
      case "SEQEND":
      case "ATTDEF":
        // Parts of a POLYLINE or INSERT, and attribute templates that are never drawn.
        break;
      default:
        skip(state, raw.type);
    }
  }
}
