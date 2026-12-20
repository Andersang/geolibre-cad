/**
 * The tool palette: one button per command, grouped as Draw, Modify, Dimension and Inquiry, and
 * the factories that create each command.
 * @packageDocumentation
 */

import type { Command } from "../../host/draw/controller";
import { createArcCommand } from "../../host/draw/commands/arc";
import { createAreaCommand } from "../../host/draw/commands/area";
import { createChamferCommand } from "../../host/draw/commands/chamfer";
import { createCircleCommand } from "../../host/draw/commands/circle";
import { createCopyCommand } from "../../host/draw/commands/copy";
import { createCopySurveyCommand } from "../../host/draw/commands/copy-survey";
import {
  createDimAlignedCommand,
  createDimAngularCommand,
  createDimDiameterCommand,
  createDimLinearCommand,
  createDimRadiusCommand,
} from "../../host/draw/commands/dimension";
import { createDistCommand } from "../../host/draw/commands/dist";
import { createEraseCommand } from "../../host/draw/commands/erase";
import { createExplodeCommand } from "../../host/draw/commands/explode";
import { createExtendCommand } from "../../host/draw/commands/extend";
import { createFilletCommand } from "../../host/draw/commands/fillet";
import { createHatchCommand } from "../../host/draw/commands/hatch";
import { createIdCommand } from "../../host/draw/commands/id";
import { createIntersectCommand } from "../../host/draw/commands/intersect";
import { createJoinCommand } from "../../host/draw/commands/join";
import { createLineCommand } from "../../host/draw/commands/line";
import { createMatchPropCommand } from "../../host/draw/commands/matchprop";
import { createMirrorCommand } from "../../host/draw/commands/mirror";
import { createMoveCommand } from "../../host/draw/commands/move";
import { createOffsetCommand } from "../../host/draw/commands/offset";
import { createPolylineCommand } from "../../host/draw/commands/polyline";
import { createRectangleCommand } from "../../host/draw/commands/rectangle";
import { createRotateCommand } from "../../host/draw/commands/rotate";
import { createScaleCommand } from "../../host/draw/commands/scale";
import { createSelectCommand } from "../../host/draw/commands/select";
import { createSubtractCommand } from "../../host/draw/commands/subtract";
import { createTextCommand } from "../../host/draw/commands/text";
import { createTrimCommand } from "../../host/draw/commands/trim";
import { createUnionCommand } from "../../host/draw/commands/union";
import type { Selection } from "../../host/draw/selection";
import { el } from "../dom";
import type { DrawSection } from "./draw-context";

/** The palette's groups and their commands, in order. */
const TOOL_GROUPS: readonly { title: string; tools: readonly string[] }[] = [
  { title: "Draw", tools: ["LINE", "PLINE", "ARC", "CIRCLE", "RECTANG", "HATCH", "TEXT"] },
  {
    title: "Modify",
    tools: [
      "SELECT",
      "MOVE",
      "COPY",
      "ROTATE",
      "SCALE",
      "MIRROR",
      "OFFSET",
      "TRIM",
      "EXTEND",
      "FILLET",
      "CHAMFER",
      "JOIN",
      "EXPLODE",
      "ERASE",
      "MATCHPROP",
      "UNION",
      "SUBTRACT",
      "INTERSECT",
    ],
  },
  {
    title: "Dimension",
    tools: ["DIMLINEAR", "DIMALIGNED", "DIMANGULAR", "DIMRADIUS", "DIMDIAMETER"],
  },
  { title: "Inquiry", tools: ["DIST", "AREA", "ID"] },
];

/** Creates each command by name; the modify commands act on the selection. */
export const COMMAND_FACTORIES: Readonly<Record<string, (selection: Selection) => Command>> = {
  LINE: createLineCommand,
  PLINE: createPolylineCommand,
  ARC: createArcCommand,
  CIRCLE: createCircleCommand,
  RECTANG: createRectangleCommand,
  HATCH: createHatchCommand,
  TEXT: createTextCommand,
  SELECT: createSelectCommand,
  MOVE: createMoveCommand,
  COPY: createCopyCommand,
  ROTATE: createRotateCommand,
  SCALE: createScaleCommand,
  MIRROR: createMirrorCommand,
  OFFSET: createOffsetCommand,
  TRIM: createTrimCommand,
  EXTEND: createExtendCommand,
  FILLET: createFilletCommand,
  CHAMFER: createChamferCommand,
  JOIN: createJoinCommand,
  EXPLODE: createExplodeCommand,
  ERASE: createEraseCommand,
  MATCHPROP: createMatchPropCommand,
  UNION: createUnionCommand,
  SUBTRACT: createSubtractCommand,
  INTERSECT: createIntersectCommand,
  DIMLINEAR: createDimLinearCommand,
  DIMALIGNED: createDimAlignedCommand,
  DIMANGULAR: createDimAngularCommand,
  DIMRADIUS: createDimRadiusCommand,
  DIMDIAMETER: createDimDiameterCommand,
  DIST: createDistCommand,
  AREA: createAreaCommand,
  ID: createIdCommand,
  COPYSURVEY: createCopySurveyCommand,
};

/** The palette: its element and a switch for the 2D map's availability. */
export interface ToolPalette extends DrawSection {
  /**
   * Enables or disables every tool.
   * @param reason - Why the tools are disabled, or `null` to enable them.
   */
  setDisabled(reason: string | null): void;
}

/**
 * Builds the tool palette: a fieldset per group with a button per command, named and titled as
 * the command. Buttons are ordinary buttons, reached with Tab.
 * @param onTool - Called with the command name of a clicked button.
 * @returns The palette.
 */
export function toolPalette(onTool: (name: string) => void): ToolPalette {
  const element = el("div", "gce-palette");
  const buttons: HTMLButtonElement[] = [];
  for (const group of TOOL_GROUPS) {
    const fieldset = el("fieldset", "gce-tool-group");
    fieldset.append(el("legend", "gce-tool-legend", group.title));
    for (const name of group.tools) {
      const button = el("button", "gce-button gce-tool", name);
      button.type = "button";
      button.name = "tool";
      button.dataset.gceTool = name;
      button.title = name;
      button.addEventListener("click", () => {
        onTool(name);
      });
      buttons.push(button);
      fieldset.append(button);
    }
    element.append(fieldset);
  }
  return {
    element,
    refresh: () => undefined,
    setDisabled(reason) {
      for (const button of buttons) {
        button.disabled = reason !== null;
        button.title = reason ?? button.dataset.gceTool ?? "";
      }
    },
  };
}
