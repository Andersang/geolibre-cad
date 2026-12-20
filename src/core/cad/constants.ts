/**
 * Shared CAD and geometry constants used across export, import and scene builders.
 * @packageDocumentation
 */

import type { Units } from "../types";

/** Supported drawing units. */
export const UNITS: readonly Units[] = ["m", "mm", "ft"];

/** Millimetres on paper per screen pixel of stroke width or marker size. */
export const MM_PER_PX = 0.25;

/** Layer name that always exists in a DXF drawing. */
export const ZERO_LAYER = "0";

/** Reserved DXF attribute tag storing the source feature id. */
export const ID_TAG = "GL_ID";

/** Largest chord-to-curve distance for tessellation, in metres (1 mm). */
export const CHORD_TOL_M = 0.001;
