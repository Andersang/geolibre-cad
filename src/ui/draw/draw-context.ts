/**
 * State and actions shared by the sections of the Draw tab.
 * @packageDocumentation
 */

import type { ResolvedCrs } from "../../core/draw/types";
import type { DrawingStore } from "../../core/draw/store";
import type { HostApp } from "../../host/app-types";
import type { Command, Controller } from "../../host/draw/controller";
import type { Selection } from "../../host/draw/selection";

/** Message shown, and set as the reason on disabled drawing controls, without the 2D map. */
export const NO_MAP_MESSAGE = "Drawing needs the 2D map view.";

/** Collaborators of the Draw tab. */
export interface DrawPanelDeps {
  /** The host API. */
  app: HostApp;
  /** The drawing store. */
  store: DrawingStore;
  /** The map input controller that runs the commands. */
  controller: Controller;
  /** The selection the modify commands and the Properties section act on. */
  selection: Selection;
  /** The drawing scale denominator; defaults to the stored export settings' scale. */
  drawingScale?: () => number;
  /**
   * The instances of the commands that remember values (OFFSET, FILLET, CHAMFER), one per name,
   * kept by the caller for the plugin's lifetime so those values survive the panel being closed;
   * defaults to the tab's own map.
   */
  commands?: Map<string, Command>;
  /**
   * What the last project load has to tell the user (objects left out, a drawing that could not
   * be read), shown at the top of the tab; read on every refresh.
   */
  loadNotice?: () => LoadNotice | null;
}

/** A notice about the last project load. */
export interface LoadNotice {
  /** The text, for example `"2 objects could not be read and were left out."`. */
  text: string;
  /** Whether it reports an error (the drawing could not be read) rather than a warning. */
  isError: boolean;
}

/** The Draw tab's state and actions, handed to each of its sections. */
export interface DrawContext {
  readonly app: HostApp;
  readonly store: DrawingStore;
  readonly controller: Controller;
  readonly selection: Selection;
  /** The drawing scale denominator. */
  drawingScale(): number;
  /** Shows a message under the tools; `isError` marks a refusal. */
  message(text: string, isError: boolean): void;
  /** The CRS a drawing without one would get: the project CRS, else the export-based proposal. */
  proposedCrs(): ResolvedCrs;
  /** Runs a command by name, first giving a drawing without a CRS the proposed one. */
  runCommand(name: string): void;
  /** Whether the 2D map is available for drawing. */
  mapAvailable(): boolean;
  /** Registers a function run when the tab is removed. */
  onCleanup(fn: () => void): void;
}

/** A section of the Draw tab: its element and a function that updates it from the drawing. */
export interface DrawSection {
  element: HTMLElement;
  refresh(): void;
}
