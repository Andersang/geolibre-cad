/**
 * The Properties section: the layer and the colour, linetype and lineweight overrides of the
 * selected objects (one undoable step per change; mixed values show "(varies)"; layer "0" is
 * offered only while it holds objects), and the length, radius and area of a single selected
 * object.
 * @packageDocumentation
 */

import { DrawOpError } from "../../core/draw/errors";
import { entityLength } from "../../core/draw/geom/measure";
import { areaPerimeter } from "../../core/draw/inquiry";
import { shownLayers } from "../../core/draw/model";
import { setEntityProps } from "../../core/draw/ops/basic";
import { setHatchProps } from "../../core/draw/ops/hatch";
import type { DrawEntity, DrawHatchPattern, EntityStyle } from "../../core/draw/types";
import { HATCH_PATTERNS } from "../../core/dxf/hatch-patterns";
import type { CadColor } from "../../core/types";
import {
  buttonEl,
  el,
  field,
  numberEl,
  readNumber,
  sectionEl,
  selectEl,
  setOptions,
  setValue,
  type OptionSpec,
} from "../dom";
import { closeColorPicker, colorSwatch } from "./color-picker";
import type { DrawContext, DrawSection } from "./draw-context";
import { LINETYPES, lineweightOptions } from "./layer-manager";

/** Shown for a property whose value differs between the selected objects. */
const VARIES = "(varies)";
/** Select value of "(varies)", never applied. */
const VARIES_VALUE = "";
/** Select value of ByLayer. */
const BY_LAYER_VALUE = "bylayer";
/** Undo label of a property change. */
const CHANGE_LABEL = "Change properties";

/**
 * The common value of a property over objects.
 * @param entities - The objects.
 * @param read - Reads the property as a comparable key.
 * @returns The key shared by all, or `null` when they differ.
 */
function common(entities: readonly DrawEntity[], read: (e: DrawEntity) => string): string | null {
  const first = entities[0];
  if (!first) return null;
  const key = read(first);
  return entities.every((e) => read(e) === key) ? key : null;
}

/**
 * Describes one object's size.
 * @param e - The object.
 * @returns Lines such as `"Length 5.000"`, `"Radius 2.000"`, `"Area 12.566"`.
 */
function measures(e: DrawEntity): string[] {
  const out: string[] = [];
  if (e.type === "line" || e.type === "arc" || e.type === "polyline") {
    out.push(`Length ${entityLength(e).toFixed(3)}`);
  }
  if (e.type === "arc" || e.type === "circle") out.push(`Radius ${e.r.toFixed(3)}`);
  if (e.type === "circle" || e.type === "hatch" || (e.type === "polyline" && e.closed)) {
    out.push(`Area ${areaPerimeter(e).area.toFixed(3)}`);
  }
  return out;
}

/**
 * Builds the Properties section, which follows the selection and the drawing.
 * @param ctx - The Draw tab's context.
 * @returns The section.
 */
export function propertiesSection(ctx: DrawContext): DrawSection {
  const { section, body } = sectionEl("Properties");
  section.classList.add("gce-properties");
  const summary = el("p", "gce-note gce-selection-summary");
  const layer = selectEl("propLayer", []);
  const linetype = selectEl("propLinetype", []);
  const lineweight = selectEl("propLineweight", []);
  const hatchPattern = selectEl("propHatchPattern", []);
  const hatchScale = numberEl("propHatchScale", { min: 0.001, step: "any" });
  const hatchAngle = numberEl("propHatchAngle", { step: "any" });
  const hatchBox = el("div", "gce-subgroup gce-hatch-props");
  const hatchRow = el("div", "gce-inline");
  hatchRow.append(field("Scale", hatchScale), field("Angle °", hatchAngle));
  hatchBox.append(field("Pattern", hatchPattern), hatchRow);
  let colorValue: CadColor | null = null;
  const swatch = colorSwatch("propColor", "Colour", () => ({
    current: colorValue,
    byLayer: true,
    onPick: (color) => {
      change({ style: (s) => ({ ...s, color }) });
    },
  }));
  const measureBox = el("p", "gce-note gce-measure");
  const clear = buttonEl("clearSelection", "Clear selection", () => {
    ctx.selection.clear();
  });
  const controls = el("div", "gce-body");
  const top = el("div", "gce-inline");
  // Not a <label>: a click inside the open picker would otherwise re-open it through the label.
  const colour = el("div", "gce-field gce-colour-cell");
  colour.append(el("span", "gce-label", "Colour"), swatch.button);
  top.append(field("Layer", layer), colour);
  const bottom = el("div", "gce-inline");
  bottom.append(field("Linetype", linetype), field("Lineweight", lineweight));
  controls.append(top, bottom, hatchBox, measureBox, clear);
  body.append(summary, controls);

  const selected = (): DrawEntity[] => {
    const ids = new Set(ctx.selection.ids());
    return ctx.store.get().entities.filter((e) => ids.has(e.id));
  };

  /** Applies a layer or style change to every selected object as one step. */
  const change = (patch: { layer?: string; style?: (s: EntityStyle) => EntityStyle }): void => {
    const ids = ctx.selection.ids();
    if (ids.length === 0) return;
    try {
      const d = ctx.store.get();
      let next = d;
      if (patch.layer !== undefined) next = setEntityProps(next, ids, { layer: patch.layer });
      const restyle = patch.style;
      if (restyle) {
        // Styles differ per object: each keeps its other overrides.
        const idSet = new Set(ids);
        for (const e of next.entities.filter((x) => idSet.has(x.id))) {
          next = setEntityProps(next, [e.id], { style: restyle(e.style) });
        }
      }
      if (next !== d) ctx.store.apply(next, CHANGE_LABEL);
    } catch (error) {
      if (!(error instanceof DrawOpError)) throw error;
      ctx.message(error.message, true);
      refresh();
    }
  };

  /** Applies a hatch property change to every selected hatch as one step. */
  const changeHatch = (
    patch: Partial<{ pattern: DrawHatchPattern; scale: number; angle: number }>,
  ): void => {
    const ids = ctx.selection.ids();
    if (ids.length === 0) return;
    try {
      const d = ctx.store.get();
      const next = setHatchProps(d, ids, patch);
      if (next !== d) ctx.store.apply(next, CHANGE_LABEL);
    } catch (error) {
      if (!(error instanceof DrawOpError)) throw error;
      ctx.message(error.message, true);
      refresh();
    }
  };

  layer.addEventListener("change", () => {
    if (layer.value !== VARIES_VALUE) change({ layer: layer.value });
  });
  linetype.addEventListener("change", () => {
    if (linetype.value === VARIES_VALUE) return;
    const value = LINETYPES.find((t) => t === linetype.value) ?? null;
    change({ style: (s) => ({ ...s, linetype: value }) });
  });
  lineweight.addEventListener("change", () => {
    if (lineweight.value === VARIES_VALUE) return;
    const value = lineweight.value === BY_LAYER_VALUE ? null : Number(lineweight.value);
    change({ style: (s) => ({ ...s, lineweight: value }) });
  });
  hatchPattern.addEventListener("change", () => {
    if (hatchPattern.value === VARIES_VALUE) return;
    const value = HATCH_PATTERNS.find((p) => p === hatchPattern.value);
    if (value) changeHatch({ pattern: value });
  });
  hatchScale.addEventListener("change", () => {
    const value = readNumber(hatchScale, Number.MIN_VALUE);
    if (value !== null && value > 0) changeHatch({ scale: value });
    else {
      ctx.message("The hatch scale must be greater than zero.", true);
      refresh();
    }
  });
  hatchAngle.addEventListener("change", () => {
    const value = readNumber(hatchAngle);
    if (value !== null) changeHatch({ angle: (value * Math.PI) / 180 });
    else {
      ctx.message("The hatch angle must be a finite number.", true);
      refresh();
    }
  });

  /** Fills a select with its options, prefixed with "(varies)" when the values differ. */
  const show = (select: HTMLSelectElement, options: OptionSpec[], value: string | null): void => {
    setOptions(
      select,
      value === null ? [{ value: VARIES_VALUE, label: VARIES }, ...options] : options,
    );
    setValue(select, value ?? VARIES_VALUE);
  };

  const refresh = (): void => {
    const entities = selected();
    controls.hidden = entities.length === 0;
    summary.textContent =
      entities.length === 0
        ? "Nothing selected. Click objects on the map, or use SELECT."
        : `${String(entities.length)} ${entities.length === 1 ? "object" : "objects"} selected.`;
    if (entities.length === 0) {
      closeColorPicker(controls);
      return;
    }
    const d = ctx.store.get();
    show(
      layer,
      shownLayers(d).map((l) => ({ value: l.name, label: l.name })),
      common(entities, (e) => e.layer),
    );
    show(
      linetype,
      [
        { value: BY_LAYER_VALUE, label: "ByLayer" },
        ...LINETYPES.map((t) => ({ value: t, label: t })),
      ],
      common(entities, (e) => e.style.linetype ?? BY_LAYER_VALUE),
    );
    show(
      lineweight,
      [{ value: BY_LAYER_VALUE, label: "ByLayer" }, ...lineweightOptions()],
      common(entities, (e) =>
        e.style.lineweight === null ? BY_LAYER_VALUE : String(e.style.lineweight),
      ),
    );
    const color = common(entities, (e) =>
      e.style.color === null
        ? "null"
        : `${String(e.style.color.aci)}:${String(e.style.color.trueColor)}`,
    );
    colorValue = color === null ? null : (entities[0]?.style.color ?? null);
    swatch.show(colorValue, color === null ? VARIES : undefined);
    const hatches = entities.filter(
      (e): e is Extract<DrawEntity, { type: "hatch" }> => e.type === "hatch",
    );
    const allHatches = hatches.length === entities.length;
    hatchBox.hidden = !allHatches;
    if (allHatches) {
      const lockedNames = new Set(d.layers.filter((l) => l.locked).map((l) => l.name));
      const anyLocked = hatches.some((h) => lockedNames.has(h.layer));
      show(
        hatchPattern,
        HATCH_PATTERNS.map((p) => ({ value: p, label: p })),
        common(hatches, (e) => (e.type === "hatch" ? e.pattern : "")),
      );
      const scaleKey = common(hatches, (e) => (e.type === "hatch" ? String(e.scale) : ""));
      setValue(hatchScale, scaleKey ?? "");
      hatchScale.placeholder = scaleKey === null ? VARIES : "";
      const angleKey = common(hatches, (e) =>
        e.type === "hatch" ? String(Math.round(((e.angle * 180) / Math.PI) * 1e6) / 1e6) : "",
      );
      setValue(hatchAngle, angleKey ?? "");
      hatchAngle.placeholder = angleKey === null ? VARIES : "";
      hatchPattern.disabled = anyLocked;
      hatchScale.disabled = anyLocked;
      hatchAngle.disabled = anyLocked;
    }
    const only = entities.length === 1 ? entities[0] : undefined;
    measureBox.textContent = only ? measures(only).join(" · ") : "";
    measureBox.hidden = measureBox.textContent === "";
  };

  ctx.onCleanup(ctx.selection.subscribe(refresh));
  return { element: section, refresh };
}
