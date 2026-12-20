import { DrawOpError } from "../../src/core/draw/errors";
import { parseInput } from "../../src/core/draw/input/parse";
import { constrain, DEFAULT_SNAP_SETTINGS } from "../../src/core/draw/snap/snap";
import { emptyDrawing } from "../../src/core/draw/model";
import type { DrawingStore } from "../../src/core/draw/store";
import type { Drawing, EntityId, NewEntity } from "../../src/core/draw/types";
import type { Vec2 } from "../../src/core/types";
import {
  formatPrompt,
  type Command,
  type CommandInput,
  type CommandIO,
  type PromptOptions,
} from "../../src/host/draw/controller";

/** A command driven without a map, the way the controller drives it. */
export interface FakeRun {
  /** The command's IO. */
  io: CommandIO;
  /** Every prompt shown, formatted like the command line (`text [A/B]`). */
  prompts: string[];
  /** The latest prompt, with any error message in front. */
  prompt(): string;
  /** Every commit, in order. */
  commits: { drawing: Drawing; label: string }[];
  /** The latest preview. */
  preview(): readonly NewEntity[];
  /** Whether the command has ended. */
  done(): boolean;
  /** The drawing as it is now. */
  drawing(): Drawing;
  /** The ids the command highlighted last. */
  highlighted(): readonly EntityId[];
  /** Clicks a point (snapped in point mode, raw in object mode), optionally with Shift held. */
  click(p: Vec2, opts?: { shift?: boolean }): void;
  /** Moves the cursor (ortho-constrained from the base point when the run has ortho on). */
  move(p: Vec2): void;
  /** Types a line at the command line; empty for Enter. */
  type(text: string): void;
  /** Presses Esc. */
  escape(): void;
}

/** A drawing with a CRS, for driving commands. */
export function commandDrawing(): Drawing {
  return { ...emptyDrawing(), crs: { kind: "epsg", code: 3414 } };
}

/**
 * Runs a command against a fake command IO with the controller's rules: typed points are parsed
 * against the last point, DrawOpErrors are shown with the prompt, points become the base point
 * unless the command set one itself, digit-led keywords must be offered, text mode passes lines
 * unparsed and ignores clicks. These mirror `submit`, `onClick` and `moveFrame` in
 * src/host/draw/controller.ts; keep them in step.
 * @param cmd - The command.
 * @param drawing - The starting drawing.
 * @param opts - The pick tolerance and drawing scale the IO reports, whether ortho constrains
 *   moves, and a store that commits go to (it then holds the drawing; `drawing` is ignored).
 * @returns The run.
 */
export function runCommand(
  cmd: Command,
  drawing: Drawing = commandDrawing(),
  opts: {
    pickTolerance?: number;
    drawingScale?: number;
    ortho?: boolean;
    store?: DrawingStore;
  } = {},
): FakeRun {
  let current = opts.store ? opts.store.get() : drawing;
  let lit: readonly EntityId[] = [];
  let last: Vec2 | null = null;
  let base = "";
  let message: string | null = null;
  let mode: NonNullable<PromptOptions["mode"]> = "point";
  let keywords: string[] = [];
  let previewed: readonly NewEntity[] = [];
  let ended = false;
  let baseSets = 0;
  const prompts: string[] = [];
  const commits: { drawing: Drawing; label: string }[] = [];
  const io: CommandIO = {
    prompt(text, kw, o) {
      base = formatPrompt(text, kw, o?.default);
      prompts.push(base);
      message = o?.note ?? null;
      mode = o?.mode ?? "point";
      keywords = (kw ?? []).map((k) => k.toUpperCase());
    },
    setBasePoint(p) {
      last = p;
      baseSets += 1;
    },
    preview(entities) {
      previewed = entities;
    },
    highlight(ids) {
      lit = [...ids];
    },
    commit(next, label) {
      if (opts.store) {
        opts.store.apply(next, label);
        current = opts.store.get();
      } else {
        current = next;
      }
      commits.push({ drawing: next, label });
    },
    get drawing() {
      return opts.store ? opts.store.get() : current;
    },
    get lastPoint() {
      return last;
    },
    pickTolerance: opts.pickTolerance ?? 0.5,
    drawingScale: opts.drawingScale ?? 500,
  };
  const step = (call: () => "continue" | "done"): boolean => {
    if (ended) throw new Error("the command has ended");
    message = null;
    try {
      if (call() === "done") ended = true;
      return true;
    } catch (error) {
      if (!(error instanceof DrawOpError)) throw error;
      message = error.message;
      return false;
    }
  };
  step(() => cmd.start(io));
  return {
    io,
    prompts,
    prompt: () => (message ? `${message} ${base}` : base),
    commits,
    preview: () => previewed,
    done: () => ended,
    drawing: () => (opts.store ? opts.store.get() : current),
    highlighted: () => lit,
    click(p, o) {
      if (mode === "text") return;
      const pointMode = mode === "point";
      const before = baseSets;
      const info = { raw: p, shift: o?.shift === true };
      if (step(() => cmd.onPoint(p, io, info)) && pointMode) {
        if (baseSets === before) last = p;
      }
    },
    move(p) {
      if (ended) return;
      const ortho = { ...DEFAULT_SNAP_SETTINGS, ortho: true };
      const q = opts.ortho && last && mode === "point" ? constrain(last, p, ortho) : p;
      cmd.onMove?.(q, io);
    },
    type(text) {
      if (ended) throw new Error("the command has ended");
      let input: CommandInput;
      if (mode === "text") {
        input = { kind: "text", value: text };
      } else {
        const parsed = parseInput(text, last);
        if (parsed.kind === "error") {
          message = parsed.message;
          return;
        }
        if (parsed.kind === "keyword" && /^\d/.test(parsed.value)) {
          if (!keywords.includes(parsed.value)) {
            message = "Invalid input.";
            return;
          }
        }
        input = parsed;
      }
      const before = baseSets;
      if (step(() => cmd.onInput(input, io)) && input.kind === "point" && baseSets === before) {
        last = input.p;
      }
    },
    escape() {
      if (!ended) cmd.cancel?.(io);
      ended = true;
    },
  };
}
