/**
 * The COPYSURVEY command: picks objects of the survey reference on the map and copies them into
 * the drawing, onto the current layer.
 * @packageDocumentation
 */

import { SURVEY_CRS_DIFFERS, surveyInDrawingCrs } from "../../../core/draw/model";
import { stripId } from "../../../core/draw/ops/basic";
import type { DrawEntity, Drawing, DrawLayer, EntityId } from "../../../core/draw/types";
import type { Command, CommandIO } from "../controller";
import { COPY_FROM_SURVEY, withReferenceCopies } from "../copy";
import { fail, INVALID_INPUT, refuseLockedLayer } from "./common";
import { createObjectSelector, type ObjectSelector } from "./select-objects";

/** Prompt of the command. */
const SELECT_SURVEY_OBJECTS = "Select survey objects";
/** Shown when the drawing has no survey reference. */
const NO_SURVEY = "There is no survey to copy from.";
/** Prefix of the stand-in ids of reference objects: `ref0` is the first one. */
const REF_ID = "ref";

/**
 * Builds a stand-in drawing of the survey reference to pick from: its layers (with their on / off
 * state, never locked) and its objects, with ids `ref<index>`.
 * @param d - The drawing.
 * @returns The stand-in drawing; it has no objects without a reference.
 */
function surveyDrawing(d: Drawing): Drawing {
  const ref = d.reference;
  const layers: DrawLayer[] = (ref?.layers ?? []).map((l) => ({
    name: l.name,
    color: l.color,
    linetype: "Continuous",
    lineweight: -3,
    on: l.on,
    locked: false,
  }));
  const entities: DrawEntity[] = (ref?.entities ?? []).map((e, i) => ({
    ...e,
    id: `${REF_ID}${String(i)}`,
  }));
  return { ...d, layers, entities };
}

/**
 * Turns stand-in ids back into reference indices.
 * @param ids - Ids `ref<index>`.
 * @returns The indices.
 */
function indicesOf(ids: readonly EntityId[]): number[] {
  return ids.map((id) => Number(id.slice(REF_ID.length)));
}

/**
 * Wraps a command's IO so the selector picks from the survey and shows the gathered survey
 * objects as the preview (the highlight only knows drawing objects).
 * @param io - The command's IO.
 * @returns The wrapped IO.
 */
function surveyIo(io: CommandIO): CommandIO {
  const wrapped: CommandIO = Object.create(io) as CommandIO;
  Object.defineProperty(wrapped, "drawing", { get: () => surveyDrawing(io.drawing) });
  wrapped.highlight = (ids) => {
    const source = io.drawing.reference?.entities ?? [];
    const shown: DrawEntity[] = [];
    for (const index of indicesOf(ids)) {
      const e = source[index];
      if (e) shown.push(e);
    }
    io.preview(shown.map(stripId));
  };
  return wrapped;
}

/**
 * Creates the COPYSURVEY command: "Select survey objects" (click, window, crossing, Shift
 * removes; only survey layers that are on), then Enter copies them onto the current layer, by
 * layer, in one step undoable as "Copy from survey". It ends at once without a survey, or when
 * the survey is in another CRS than the drawing.
 * @returns The command.
 */
export function createCopySurveyCommand(): Command {
  let selector: ObjectSelector = createObjectSelector(SELECT_SURVEY_OBJECTS);
  return {
    name: "COPYSURVEY",
    start(io) {
      if (!io.drawing.reference) {
        io.prompt(NO_SURVEY);
        return "done";
      }
      if (!surveyInDrawingCrs(io.drawing)) {
        io.prompt(SURVEY_CRS_DIFFERS);
        return "done";
      }
      if (refuseLockedLayer(io)) return "done";
      selector = createObjectSelector(SELECT_SURVEY_OBJECTS);
      selector.show(surveyIo(io));
      return "continue";
    },
    onPoint(p, io, info) {
      selector.point(p, surveyIo(io), info.shift);
      return "continue";
    },
    onInput(input, io) {
      if (input.kind === "point") {
        selector.point(input.p, surveyIo(io), false);
        return "continue";
      }
      if (input.kind !== "empty") throw fail(INVALID_INPUT);
      io.preview([]);
      const copied = withReferenceCopies(io.drawing, indicesOf(selector.ids()));
      if (copied) io.commit(copied.drawing, COPY_FROM_SURVEY);
      return "done";
    },
    onMove(p, io) {
      selector.move(p, surveyIo(io));
    },
    cancel(io) {
      io.preview([]);
    },
  };
}
