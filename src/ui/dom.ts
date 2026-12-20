/**
 * Small DOM builders for the panel. Every class name carries the `gce-` prefix.
 * @packageDocumentation
 */

/** One option of a select. */
export interface OptionSpec {
  value: string;
  label: string;
  disabled?: boolean;
}

/**
 * Creates an element with an optional class and text.
 * @param tag - The tag name.
 * @param className - Space-separated classes, each starting with `gce-`.
 * @param text - Text content.
 * @returns The element.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Wraps a control in a labelled field.
 * @param label - The label text.
 * @param control - The control.
 * @returns A `label.gce-field` holding the text and the control.
 */
export function field(label: string, control: HTMLElement): HTMLLabelElement {
  const wrapper = el("label", "gce-field");
  wrapper.append(el("span", "gce-label", label), control);
  return wrapper;
}

/**
 * Creates a select.
 * @param name - The control name.
 * @param options - The options.
 * @returns The select.
 */
export function selectEl(name: string, options: readonly OptionSpec[]): HTMLSelectElement {
  const select = el("select", "gce-select");
  select.name = name;
  setOptions(select, options);
  return select;
}

/**
 * Replaces the options of a select, keeping its value when it is still offered. Nothing is
 * rebuilt when the options are unchanged, or while the select has the focus (the next refresh
 * after it loses the focus catches up).
 * @param select - The select.
 * @param options - The new options.
 * @returns Nothing.
 */
export function setOptions(select: HTMLSelectElement, options: readonly OptionSpec[]): void {
  const current = [...select.options];
  const same =
    current.length === options.length &&
    options.every((spec, i) => {
      const option = current[i];
      return (
        option?.value === spec.value &&
        option.textContent === spec.label &&
        option.disabled === (spec.disabled ?? false)
      );
    });
  if (same || (document.activeElement === select && current.length > 0)) return;
  const value = select.value;
  select.replaceChildren(
    ...options.map((spec) => {
      const option = el("option", undefined, spec.label);
      option.value = spec.value;
      option.disabled = spec.disabled ?? false;
      return option;
    }),
  );
  if (options.some((spec) => spec.value === value)) select.value = value;
}

/**
 * Creates a checkbox.
 * @param name - The control name.
 * @returns The checkbox.
 */
function checkboxEl(name: string): HTMLInputElement {
  const input = el("input", "gce-check");
  input.type = "checkbox";
  input.name = name;
  return input;
}

/**
 * Creates a checkbox with a label after it.
 * @param name - The control name.
 * @param label - The label text.
 * @returns The label element and the checkbox.
 */
export function checkField(
  name: string,
  label: string,
): { wrapper: HTMLLabelElement; input: HTMLInputElement } {
  const input = checkboxEl(name);
  const wrapper = el("label", "gce-field gce-check-field");
  wrapper.append(input, el("span", "gce-label", label));
  return { wrapper, input };
}

/**
 * Creates a number input.
 * @param name - The control name.
 * @param attrs - Optional `min`, `max` and `step`.
 * @returns The input.
 */
export function numberEl(
  name: string,
  attrs: { min?: number; max?: number; step?: number | "any" } = {},
): HTMLInputElement {
  const input = el("input", "gce-input gce-number");
  input.type = "number";
  input.name = name;
  if (attrs.min !== undefined) input.min = String(attrs.min);
  if (attrs.max !== undefined) input.max = String(attrs.max);
  input.step = String(attrs.step ?? "any");
  return input;
}

/**
 * Creates a button.
 * @param name - The control name.
 * @param label - The button text.
 * @param onClick - Click handler.
 * @returns The button.
 */
export function buttonEl(name: string, label: string, onClick: () => void): HTMLButtonElement {
  const button = el("button", "gce-button", label);
  button.type = "button";
  button.name = name;
  button.addEventListener("click", onClick);
  return button;
}

/**
 * Creates a hidden file input and a button that opens it.
 * @param name - The file input's name.
 * @param label - The button text.
 * @param onFile - Receives the chosen file.
 * @returns The button and the input, to be appended together.
 */
export function fileButton(
  name: string,
  label: string,
  onFile: (file: File) => void,
): { button: HTMLButtonElement; input: HTMLInputElement } {
  const input = el("input", "gce-file");
  input.type = "file";
  input.name = name;
  input.accept = ".json,application/json";
  input.hidden = true;
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.value = "";
    if (file) onFile(file);
  });
  const button = buttonEl(`${name}Button`, label, () => {
    input.click();
  });
  return { button, input };
}

/**
 * Creates a titled panel section.
 * @param title - The heading text.
 * @returns The section and its body.
 */
export function sectionEl(title: string): { section: HTMLElement; body: HTMLElement } {
  const section = el("section", "gce-section");
  const body = el("div", "gce-body");
  section.append(el("h3", "gce-heading", title), body);
  return { section, body };
}

/**
 * Sets an input's value unless the user is typing in it.
 * @param input - The input, select or textarea.
 * @param value - The value to show.
 * @returns Nothing.
 */
export function setValue(
  input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
): void {
  if (document.activeElement !== input && input.value !== value) input.value = value;
}

/**
 * Reads a number input.
 * @param input - The input.
 * @param min - The smallest accepted value.
 * @param max - The largest accepted value.
 * @returns The value, or `null` when empty, not a number or out of range.
 */
export function readNumber(
  input: HTMLInputElement,
  min = -Infinity,
  max = Infinity,
): number | null {
  if (input.value.trim() === "") return null;
  const value = Number(input.value);
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}
