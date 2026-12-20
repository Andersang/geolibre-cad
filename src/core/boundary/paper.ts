import type { BoundaryChoice, PaperSize, Vec2 } from "../types";
import type { LocalFrame } from "../crs/local-frame";

/** Paper sizes in millimetres, portrait width by height. */
const PAPER_SIZES_MM: Readonly<Record<Exclude<PaperSize, "custom">, Vec2>> = {
  A4: [210, 297],
  A3: [297, 420],
  A2: [420, 594],
  A1: [594, 841],
  A0: [841, 1189],
  ArchD: [609.6, 914.4],
};

/**
 * Builds the ground rectangle of a paper sheet at its drawing scale, in local coordinates.
 *
 * The sheet is laid out in projected metres, turned counter-clockwise by its own rotation about
 * its centre, and only then converted to local coordinates. Its ground footprint therefore does
 * not depend on the base point or its rotation (ruling R26); a base rotation of minus the frame
 * rotation makes the sheet axis-aligned in the drawing.
 *
 * @param choice - The paper boundary choice.
 * @param frame - The local frame.
 * @param fallbackCenter - WGS84 `[lon, lat]` centre used when the choice has none.
 * @returns A closed ring of five vertices, counter-clockwise on the ground.
 * @throws Error when a custom paper has no size.
 */
export function paperFrameRing(
  choice: Extract<BoundaryChoice, { kind: "paper" }>,
  frame: LocalFrame,
  fallbackCenter: Vec2,
): Vec2[] {
  const mm = choice.paper === "custom" ? choice.customMm : PAPER_SIZES_MM[choice.paper];
  if (!mm) throw new Error("Custom paper size is missing");
  const long = Math.max(mm[0], mm[1]);
  const short = Math.min(mm[0], mm[1]);
  const [wMm, hMm] = choice.orientation === "landscape" ? [long, short] : [short, long];
  const metresPerMm = choice.scale / 1000;
  const hw = (wMm * metresPerMm) / 2;
  const hh = (hMm * metresPerMm) / 2;
  const [cx, cy] = frame.lngLatToProjected(choice.centerLngLat ?? fallbackCenter);
  const rot = (choice.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const corner = (x: number, y: number): Vec2 =>
    frame.projectedToLocal([cx + x * cos - y * sin, cy + x * sin + y * cos]);
  const first = corner(-hw, -hh);
  return [first, corner(hw, -hh), corner(hw, hh), corner(-hw, hh), first];
}
