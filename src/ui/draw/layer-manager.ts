/**
 * The layer manager: a table of the drawing's layers with the current layer, name, colour,
 * linetype, lineweight, on / off and lock, plus New layer and Delete. Layer "0" is listed only
 * while it holds objects, and can never be made current. Every change is one undo step.
 * @packageDocumentation
 */

import { LINETYPE_DASH } from "../../core/draw/convert/to-geojson";
import { DrawOpError } from "../../core/draw/errors";
import {
  defaultLayer,
  LAYER_ZERO,
  removeLayer,
  setCurrentLayer,
  shownLayers,
  upsertLayer,
} from "../../core/draw/model";
import type { Drawing, DrawLayer, Linetype } from "../../core/draw/types";
import { buttonEl, el, sectionEl, selectEl, setValue, type OptionSpec } from "../dom";
import { closeColorPicker, colorName, colorSwatch } from "./color-picker";
import type { DrawContext, DrawSection } from "./draw-context";

/** Active radio group names so simultaneously mounted panels never share a group. */
const activeRadioNames = new Set<string>();

function acquireRadioName(base: string): string {
  if (!activeRadioNames.has(base)) {
    activeRadioNames.add(base);
    return base;
  }
  let n = 2;
  while (activeRadioNames.has(`${base}-${String(n)}`)) n += 1;
  const name = `${base}-${String(n)}`;
  activeRadioNames.add(name);
  return name;
}

/** Reason shown on layer "0"'s current, rename and delete controls. */
const LAYER_ZERO_FIXED = 'Layer "0" cannot be renamed, deleted or made current.';
/** Refusal of a name another layer has. */
const NAME_TAKEN = "A layer with that name already exists.";
/** The DXF "Default" lineweight. */
const DEFAULT_LINEWEIGHT = -3;
/** The standard DXF lineweights, in 1/100 mm. */
const LINEWEIGHTS: readonly number[] = [
  0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200,
  211,
];
/** The drawing's linetypes. */
export const LINETYPES = Object.keys(LINETYPE_DASH) as Linetype[];

/**
 * Builds the lineweight options: Default and the standard weights in millimetres.
 * @returns The options, valued in 1/100 mm.
 */
export function lineweightOptions(): OptionSpec[] {
  return [
    { value: String(DEFAULT_LINEWEIGHT), label: "Default" },
    ...LINEWEIGHTS.map((w) => ({ value: String(w), label: `${(w / 100).toFixed(2)} mm` })),
  ];
}

/**
 * Finds the first free name "Layer 1", "Layer 2", … in a drawing.
 * @param d - The drawing.
 * @returns The name.
 */
function freeLayerName(d: Drawing): string {
  const taken = new Set(d.layers.map((l) => l.name));
  let n = 1;
  while (taken.has(`Layer ${String(n)}`)) n += 1;
  return `Layer ${String(n)}`;
}

/**
 * Builds the layer manager.
 * @param ctx - The Draw tab's context.
 * @returns The section.
 */
export function layerManager(ctx: DrawContext): DrawSection {
  const { section, body } = sectionEl("Layers");
  section.classList.add("gce-layer-manager");
  const table = el("table", "gce-layer-table");
  const head = el("thead");
  const headRow = el("tr");
  for (const title of ["Current", "Name", "Colour", "Linetype", "Lineweight", "On", "Lock", ""]) {
    const th = el("th", undefined, title);
    th.scope = "col";
    headRow.append(th);
  }
  head.append(headRow);
  const rows = el("tbody");
  table.append(head, rows);
  const confirm = el("div", "gce-confirm");
  confirm.hidden = true;
  confirm.setAttribute("role", "alertdialog");
  confirm.setAttribute("aria-label", "Confirm layer deletion");
  const radioName = acquireRadioName("currentLayer");
  ctx.onCleanup(() => {
    activeRadioNames.delete(radioName);
  });
  const newLayer = buttonEl("newLayer", "New layer", () => {
    const d = ctx.store.get();
    ctx.store.apply(upsertLayer(d, defaultLayer(freeLayerName(d))), "New layer");
  });
  body.append(table, confirm, newLayer);

  /** Applies a change, showing a refusal on the message line. */
  const attempt = (change: (d: Drawing) => Drawing, label: string): void => {
    try {
      ctx.store.apply(change(ctx.store.get()), label);
    } catch (error) {
      if (!(error instanceof DrawOpError)) throw error;
      ctx.message(error.message, true);
    }
  };
  const edit = (name: string, patch: Partial<DrawLayer>, label: string): void => {
    attempt((d) => {
      const layer = d.layers.find((l) => l.name === name);
      return layer ? upsertLayer(d, { ...layer, ...patch }) : d;
    }, label);
  };
  const remove = (name: string): void => {
    confirm.hidden = true;
    attempt((d) => removeLayer(d, name), `Delete layer "${name}"`);
  };
  const askRemove = (name: string): void => {
    const d = ctx.store.get();
    try {
      removeLayer(d, name);
    } catch (error) {
      // Refused (the last layer): say so before asking about its objects.
      if (!(error instanceof DrawOpError)) throw error;
      confirm.hidden = true;
      ctx.message(error.message, true);
      return;
    }
    const count = d.entities.filter((e) => e.layer === name).length;
    if (count === 0) {
      remove(name);
      return;
    }
    const keep = buttonEl("cancelDelete", "Keep", () => {
      confirm.hidden = true;
    });
    const yes = buttonEl("confirmDelete", "Delete", () => {
      remove(name);
    });
    confirm.replaceChildren(
      el("span", "gce-confirm-text", `Delete layer ${name} and its ${String(count)} objects?`),
      yes,
      keep,
    );
    confirm.hidden = false;
    keep.focus();
  };

  /**
   * Builds the row showing the shown layer at an index. Rows belong to positions, not names, so
   * a rename or a change elsewhere never rebuilds the control being edited.
   */
  const layerRow = (index: number): { row: HTMLTableRowElement; refresh: () => void } => {
    const row = el("tr", "gce-layer-row");
    const layer = (): DrawLayer | undefined => shownLayers(ctx.store.get())[index];
    const nameOf = (): string => layer()?.name ?? "";

    const current = el("input", "gce-radio");
    current.type = "radio";
    current.name = radioName;
    current.addEventListener("change", () => {
      const name = nameOf();
      if (current.checked) attempt((d) => setCurrentLayer(d, name), "Set current layer");
    });

    const nameInput = el("input", "gce-input gce-layer-name");
    nameInput.type = "text";
    nameInput.name = "layerName";
    nameInput.addEventListener("change", () => {
      const l = layer();
      if (!l) return;
      const next = nameInput.value.trim();
      if (next === l.name) return;
      if (next === "") {
        nameInput.value = l.name;
        ctx.message("Enter a layer name.", true);
        return;
      }
      if (ctx.store.get().layers.some((x) => x.name === next)) {
        nameInput.value = l.name;
        ctx.message(NAME_TAKEN, true);
        return;
      }
      attempt((d) => upsertLayer(d, { ...l, name: next }, l.name), "Rename layer");
    });

    const swatch = colorSwatch("layerColor", "Layer colour", () => {
      const picked = layer();
      const targetName = picked?.name ?? "";
      return {
        current: picked?.color ?? null,
        byLayer: false,
        onPick: (color) => {
          if (color && targetName !== "") edit(targetName, { color }, "Layer colour");
        },
      };
    });
    const colourCell = el("td", "gce-colour-cell");
    colourCell.append(swatch.button);

    const linetype = selectEl(
      "layerLinetype",
      LINETYPES.map((t) => ({ value: t, label: t })),
    );
    linetype.addEventListener("change", () => {
      const value = LINETYPES.find((t) => t === linetype.value);
      if (value) edit(nameOf(), { linetype: value }, "Layer linetype");
    });

    const lineweight = selectEl("layerLineweight", lineweightOptions());
    lineweight.addEventListener("change", () => {
      edit(nameOf(), { lineweight: Number(lineweight.value) }, "Layer lineweight");
    });

    const on = el("input", "gce-check");
    on.type = "checkbox";
    on.name = "layerOn";
    on.addEventListener("change", () => {
      edit(nameOf(), { on: on.checked }, on.checked ? "Layer on" : "Layer off");
    });

    const locked = el("input", "gce-check");
    locked.type = "checkbox";
    locked.name = "layerLocked";
    locked.addEventListener("change", () => {
      edit(nameOf(), { locked: locked.checked }, locked.checked ? "Lock layer" : "Unlock layer");
    });

    const del = buttonEl("deleteLayer", "Delete", () => {
      askRemove(nameOf());
    });

    const cells: HTMLElement[] = [current, nameInput, linetype, lineweight, on, locked, del];
    const tds = cells.map((control) => {
      const td = el("td");
      td.append(control);
      return td;
    });
    tds.splice(2, 0, colourCell);
    row.append(...tds);

    const refresh = (): void => {
      const l = layer();
      if (!l) return;
      const name = l.name;
      const fixed = name === LAYER_ZERO;
      row.dataset.gceDrawLayer = name;
      current.value = name;
      current.checked = ctx.store.get().currentLayer === name;
      current.setAttribute("aria-label", `Make ${name} the current layer`);
      current.disabled = fixed;
      current.title = fixed ? LAYER_ZERO_FIXED : "";
      setValue(nameInput, name);
      nameInput.setAttribute("aria-label", `Name of layer ${name}`);
      nameInput.disabled = fixed;
      nameInput.title = fixed ? LAYER_ZERO_FIXED : "";
      swatch.show(l.color);
      swatch.button.setAttribute("aria-label", `Colour of layer ${name}`);
      swatch.button.title = `Colour of layer ${name}: ${colorName(l.color)}`;
      setValue(linetype, l.linetype);
      linetype.setAttribute("aria-label", `Linetype of layer ${name}`);
      setValue(lineweight, String(l.lineweight));
      lineweight.setAttribute("aria-label", `Lineweight of layer ${name}`);
      on.checked = l.on;
      on.setAttribute("aria-label", `Show layer ${name}`);
      locked.checked = l.locked;
      locked.setAttribute("aria-label", `Lock layer ${name}`);
      del.setAttribute("aria-label", `Delete layer ${name}`);
      del.disabled = fixed;
      del.title = fixed ? LAYER_ZERO_FIXED : "";
    };
    return { row, refresh };
  };

  const built: { row: HTMLTableRowElement; refresh: () => void }[] = [];
  let names = "";
  return {
    element: section,
    refresh() {
      const layers = shownLayers(ctx.store.get());
      // Rows are added or dropped at the end only; existing rows show whichever layer is now at
      // their position.
      while (built.length < layers.length) {
        const made = layerRow(built.length);
        built.push(made);
        rows.append(made.row);
      }
      while (built.length > layers.length) built.pop()?.row.remove();
      const next = JSON.stringify(layers.map((l) => l.name));
      if (next !== names) {
        names = next;
        confirm.hidden = true;
        closeColorPicker(table);
      }
      for (const b of built) b.refresh();
    },
  };
}
