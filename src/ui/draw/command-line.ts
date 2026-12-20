/**
 * The command line: the running command's prompt (announced to screen readers), a text input that
 * handles its own keys, and a status line with the cursor, length, angle, snap and ortho.
 * @packageDocumentation
 */

import type { ControllerStatus } from "../../host/draw/controller";
import { el, field } from "../dom";
import type { DrawContext, DrawSection } from "./draw-context";
import { COMMAND_LINE_ATTRIBUTE } from "./undo-keys";

/** Most lines kept in the command history. */
const HISTORY_LIMIT = 50;

/** Counter giving each command line prompt a unique id. */
let commandLineCount = 0;

/** Display names of the snap kinds. */
const SNAP_NAMES: Readonly<Record<string, string>> = {
  endpoint: "Endpoint",
  midpoint: "Midpoint",
  center: "Centre",
  quadrant: "Quadrant",
  intersection: "Intersection",
  perpendicular: "Perpendicular",
  tangent: "Tangent",
  nearest: "Nearest",
};

/** What the command line asks of the Draw tab. */
export interface CommandLineActions {
  /**
   * Runs a command typed by name while none runs.
   * @param name - The upper-case name.
   * @returns `false` when there is no such command.
   */
  run(name: string): boolean;
  /** Runs the last command again (Enter on an empty line while none runs). */
  repeat(): void;
}

/** The command line section. */
export interface CommandLine extends DrawSection {
  /**
   * Enables or disables the input.
   * @param reason - Why it is disabled, or `null` to enable it.
   */
  setDisabled(reason: string | null): void;
  /** Moves the keyboard focus to the input. */
  focus(): void;
}

/**
 * Formats the status line.
 * @param s - The controller's status.
 * @returns For example `"X 12.000  Y 4.500 · Length 5.000 · Angle 90.0000° · Endpoint · ORTHO"`.
 */
function statusText(s: ControllerStatus): string {
  const parts: string[] = [];
  if (s.cursor) parts.push(`X ${s.cursor[0].toFixed(3)}  Y ${s.cursor[1].toFixed(3)}`);
  if (s.length !== null) parts.push(`Length ${s.length.toFixed(3)}`);
  if (s.angle !== null) parts.push(`Angle ${((s.angle * 180) / Math.PI).toFixed(4)}°`);
  if (s.snap) parts.push(SNAP_NAMES[s.snap.kind] ?? s.snap.kind);
  if (s.ortho) parts.push("ORTHO");
  return parts.join(" · ");
}

/**
 * Builds the command line. Keys in its input: Enter submits the line (empty for Enter alone),
 * Space too except at a text prompt (TEXT's string), Esc cancels the command, F8 toggles ortho,
 * Up and Down step through earlier lines. While no command runs, a typed command name starts it
 * and Enter alone repeats the last command.
 * @param ctx - The Draw tab's context.
 * @param actions - Runs commands by name.
 * @returns The section.
 */
export function commandLine(ctx: DrawContext, actions: CommandLineActions): CommandLine {
  const element = el("div", "gce-command-line");
  const prompt = el("p", "gce-command-prompt");
  prompt.id = `gce-command-prompt-${String(++commandLineCount)}`;
  prompt.setAttribute("aria-live", "polite");
  const input = el("input", "gce-input gce-command-input");
  input.type = "text";
  input.name = "command";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = "Type a command or a value";
  input.setAttribute(COMMAND_LINE_ATTRIBUTE, "");
  input.setAttribute("aria-describedby", prompt.id);
  const status = el("p", "gce-command-status");
  element.append(prompt, field("Command", input), status);

  const history: string[] = [];
  let browse = history.length;
  let draft = "";
  let current: ControllerStatus | null = null;

  const submit = (text: string): void => {
    input.value = "";
    draft = "";
    if (text.trim() !== "" && history[history.length - 1] !== text) {
      history.push(text);
      if (history.length > HISTORY_LIMIT) history.shift();
    }
    browse = history.length;
    if (ctx.controller.isRunning()) {
      ctx.controller.submitText(text);
      return;
    }
    const name = text.trim().toUpperCase();
    if (name === "") actions.repeat();
    else if (!actions.run(name)) ctx.message(`Unknown command "${text.trim()}".`, true);
  };

  const step = (delta: number): void => {
    if (browse === history.length && delta < 0) draft = input.value;
    browse = Math.min(history.length, Math.max(0, browse + delta));
    input.value = browse === history.length ? draft : (history[browse] ?? "");
  };

  input.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    switch (event.key) {
      case "Enter":
        event.preventDefault();
        if (!event.repeat) submit(input.value);
        break;
      case " ":
        if (current?.mode === "text") return;
        event.preventDefault();
        if (!event.repeat) submit(input.value);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        input.value = "";
        draft = "";
        ctx.controller.cancel();
        break;
      case "F8":
        event.preventDefault();
        if (!event.repeat) ctx.controller.setOrtho(!(current?.ortho ?? false));
        break;
      case "ArrowUp":
        event.preventDefault();
        step(-1);
        break;
      case "ArrowDown":
        event.preventDefault();
        step(1);
        break;
      default:
    }
  });

  const unsubscribe = ctx.controller.onStatus((s) => {
    current = s;
    // Rewriting an unchanged live region would announce the prompt again on every mouse move.
    if (prompt.textContent !== s.prompt) prompt.textContent = s.prompt;
    const text = statusText(s);
    if (status.textContent !== text) status.textContent = text;
  });
  ctx.onCleanup(unsubscribe);

  return {
    element,
    refresh: () => undefined,
    setDisabled(reason) {
      input.disabled = reason !== null;
      input.title = reason ?? "";
    },
    focus() {
      input.focus();
    },
  };
}
