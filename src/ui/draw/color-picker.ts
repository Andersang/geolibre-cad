/**
 * The colour swatch and its picker: the 255 AutoCAD Color Index colours, a true-colour input and,
 * for object overrides, ByLayer. Swatch colours are CAD data, not UI colours.
 * @packageDocumentation
 */

import { ACI_PALETTE } from "../../core/cad/aci-palette";
import { cadColor } from "../../core/cad/color";
import type { CadColor } from "../../core/types";
import { el, field } from "../dom";

/** Highest ACI index offered (0 is ByBlock, 256 ByLayer). */
const ACI_MAX = 255;
/** Counter for unique picker dialog ids. */
let pickerCount = 0;
/** Cleanup of the currently open picker, so only one stays open at a time. */
let activePicker: { anchor: HTMLButtonElement; close: (restoreFocus: boolean) => void } | null =
  null;

/**
 * Closes any open colour picker (optionally scoped to a container element).
 * @param within - If given, only closes the picker when it belongs inside this element.
 */
export function closeColorPicker(within?: ParentNode): void {
  if (!activePicker) return;
  if (within && !within.contains(activePicker.anchor)) return;
  activePicker.close(false);
}

/**
 * Converts a colour to CSS for a swatch.
 * @param color - The colour.
 * @returns `#rrggbb`.
 */
function swatchCss(color: CadColor): string {
  const rgb = color.trueColor ?? ACI_PALETTE[color.aci] ?? 0xffffff;
  return `#${rgb.toString(16).padStart(6, "0")}`;
}

/**
 * Names a colour for a swatch's text.
 * @param color - The colour; `null` is ByLayer.
 * @returns `"ByLayer"`, `"ACI 3"` or `"#ff8000"`.
 */
export function colorName(color: CadColor | null): string {
  if (color === null) return "ByLayer";
  return color.trueColor === null ? `ACI ${String(color.aci)}` : swatchCss(color);
}

/** Options of {@link openColorPicker}. */
export interface ColorPickerOptions {
  /** The colour shown as chosen. */
  current: CadColor | null;
  /** Whether ByLayer is offered (object overrides). */
  byLayer: boolean;
  /** Receives the picked colour (`null` for ByLayer); the picker then closes. */
  onPick: (color: CadColor | null) => void;
}

/**
 * Opens the colour picker right after its swatch button, closing any picker already open there.
 * Esc or Close shuts it and gives focus back to the swatch.
 * @param anchor - The swatch button.
 * @param opts - The current colour, whether ByLayer is offered and the pick handler.
 * @returns Nothing.
 */
function openColorPicker(anchor: HTMLButtonElement, opts: ColorPickerOptions): void {
  if (activePicker?.anchor === anchor) {
    activePicker.close(true);
    return;
  }
  activePicker?.close(false);
  const existing = anchor.parentElement?.querySelector(".gce-color-picker");
  existing?.remove();
  pickerCount += 1;
  const pickerId = `gce-color-picker-${String(pickerCount)}`;
  const picker = el("div", "gce-color-picker");
  picker.id = pickerId;
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", "Colour");
  anchor.setAttribute("aria-controls", pickerId);
  anchor.setAttribute("aria-expanded", "true");

  const onOutsideClick = (event: MouseEvent): void => {
    const target = event.target as Node | null;
    if (target && (picker.contains(target) || anchor.contains(target))) return;
    close(false);
  };
  const onDocumentKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  };
  const close = (restoreFocus: boolean): void => {
    if (activePicker?.anchor === anchor) activePicker = null;
    document.removeEventListener("mousedown", onOutsideClick, true);
    document.removeEventListener("keydown", onDocumentKey, true);
    picker.remove();
    anchor.removeAttribute("aria-controls");
    anchor.setAttribute("aria-expanded", "false");
    if (restoreFocus) anchor.focus();
  };
  activePicker = { anchor, close };
  const pick = (color: CadColor | null): void => {
    close(true);
    opts.onPick(color);
  };

  const grid = el("div", "gce-aci-grid");
  for (let aci = 1; aci <= ACI_MAX; aci++) {
    const button = el("button", "gce-aci");
    button.type = "button";
    button.name = "aci";
    button.value = String(aci);
    button.title = `ACI ${String(aci)}`;
    button.setAttribute("aria-label", `ACI ${String(aci)}`);
    button.style.background = swatchCss({ aci, trueColor: null });
    if (opts.current?.trueColor === null && opts.current.aci === aci) {
      button.setAttribute("aria-pressed", "true");
    }
    button.addEventListener("click", () => {
      pick({ aci, trueColor: null });
    });
    grid.append(button);
  }

  const trueColor = el("input", "gce-true-color");
  trueColor.type = "color";
  trueColor.name = "trueColor";
  trueColor.value = opts.current ? swatchCss(opts.current) : "#ffffff";
  trueColor.addEventListener("change", () => {
    pick(cadColor(trueColor.value, 0, false));
  });

  const actions = el("div", "gce-inline");
  actions.append(field("True colour", trueColor));
  if (opts.byLayer) {
    const byLayer = el("button", "gce-button", "ByLayer");
    byLayer.type = "button";
    byLayer.name = "byLayer";
    byLayer.addEventListener("click", () => {
      pick(null);
    });
    actions.append(byLayer);
  }
  const closeButton = el("button", "gce-button", "Close");
  closeButton.type = "button";
  closeButton.name = "closeColor";
  closeButton.addEventListener("click", () => {
    close(true);
  });
  actions.append(closeButton);

  picker.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  });
  picker.append(grid, actions);
  anchor.after(picker);
  document.addEventListener("mousedown", onOutsideClick, true);
  document.addEventListener("keydown", onDocumentKey, true);
  const initialFocus =
    grid.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ??
    grid.querySelector<HTMLButtonElement>("button") ??
    closeButton;
  initialFocus.focus();
}

/**
 * Creates a colour swatch button that opens the picker.
 * @param name - The button's name.
 * @param label - Its accessible name, for example `"Colour of layer walls"`.
 * @param getOptions - Gives the picker options when the swatch is clicked.
 * @returns The button and a function that shows a colour on it.
 */
export function colorSwatch(
  name: string,
  label: string,
  getOptions: () => ColorPickerOptions,
): { button: HTMLButtonElement; show: (color: CadColor | null, text?: string) => void } {
  const button = el("button", "gce-button gce-swatch");
  button.type = "button";
  button.name = name;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  const chip = el("span", "gce-chip");
  chip.setAttribute("aria-hidden", "true");
  const text = el("span", "gce-swatch-text");
  button.append(chip, text);
  button.addEventListener("click", () => {
    openColorPicker(button, getOptions());
  });
  return {
    button,
    show(color, override) {
      chip.hidden = color === null;
      if (color) chip.style.background = swatchCss(color);
      text.textContent = override ?? colorName(color);
      button.title = `${label}: ${text.textContent}`;
    },
  };
}
