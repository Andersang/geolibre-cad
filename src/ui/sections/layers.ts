/**
 * Layers section: a Drawing row (the CAD drawing and its survey reference) when the panel has a
 * drawing, then one row per vector layer with include, label field, metadata, metadata fields,
 * point mode, for a layer with data-driven colours Map colours and for a layer the map shows in
 * 3D a 3D tick; unexportable layers are greyed with the reason.
 * @packageDocumentation
 */

import type { LayerExportOptions, SourceLayer } from "../../core/types";
import type { PanelContext, Section } from "../context";
import { checkField, el, field, sectionEl, selectEl, setValue, type OptionSpec } from "../dom";

/** Property GeoEditor stores the text of a text marker in. */
const TEXT_MARKER_FIELD = "__gm_text";

/** True when any feature of the layer has point geometry. */
function hasPoints(layer: SourceLayer): boolean {
  const visit = (g: unknown): boolean => {
    if (typeof g !== "object" || g === null) return false;
    const { type, geometries } = g as { type?: unknown; geometries?: unknown };
    if (type === "Point" || type === "MultiPoint") return true;
    return Array.isArray(geometries) && geometries.some(visit);
  };
  return layer.features.some((f) => visit(f.geometry));
}

/** Fields holding at least one finite numeric value (number or numeric string). */
function numericFields(layer: SourceLayer): string[] {
  return layer.fields.filter((name) =>
    layer.features.some((feature) => {
      const props = feature.properties;
      const raw: unknown = props && Object.hasOwn(props, name) ? props[name] : undefined;
      if (typeof raw === "number") return Number.isFinite(raw);
      if (typeof raw === "string") {
        const trimmed = raw.trim();
        return trimmed !== "" && Number.isFinite(Number(trimmed));
      }
      return false;
    }),
  );
}

/** The label field choices of a layer: none, its fields and the host's own label field. */
function labelOptions(layer: SourceLayer): OptionSpec[] {
  const options: OptionSpec[] = [{ value: "", label: "No label" }];
  for (const name of layer.fields) options.push({ value: name, label: name });
  const host = layer.hostLabelField;
  if (host !== null && !layer.fields.includes(host)) {
    options.push({ value: host, label: host === TEXT_MARKER_FIELD ? "Sketch text" : host });
  }
  return options;
}

/** Builds the row of one exportable layer and returns its refresh function. */
function layerRow(
  ctx: PanelContext,
  layer: SourceLayer,
): { row: HTMLElement; refresh: () => void } {
  const row = el("div", "gce-row");
  row.dataset.gceLayer = layer.id;
  const options = (): LayerExportOptions | undefined => ctx.settings().layers[layer.id];
  const set = (patch: Partial<LayerExportOptions>): void => {
    ctx.update((s) => {
      const current = s.layers[layer.id];
      return current ? { ...s, layers: { ...s.layers, [layer.id]: { ...current, ...patch } } } : s;
    });
  };

  const include = checkField("include", layer.name);
  include.wrapper.classList.add("gce-row-title");
  include.input.addEventListener("change", () => {
    set({ include: include.input.checked });
  });

  if (layer.terrainMesh) {
    const modeLabel = layer.terrainMesh.mode === "plinth" ? "solid plinth" : "open surface";
    const smoothLabel = layer.terrainMesh.smoothed ? ", smoothed" : "";
    const note = el("span", "gce-reason", `3D terrain mesh · ${modeLabel}${smoothLabel}`);
    row.append(include.wrapper, note);
    const refresh = (): void => {
      const o = options();
      if (!o) return;
      include.input.checked = o.include;
      note.classList.toggle("gce-off", !o.include);
    };
    return { row, refresh };
  }

  const label = selectEl("labelField", labelOptions(layer));
  label.addEventListener("change", () => {
    set({ labelField: label.value === "" ? null : label.value });
  });

  const metadata = checkField("metadata", "Metadata");
  metadata.input.addEventListener("change", () => {
    set({ metadata: metadata.input.checked });
  });

  const fields = el("details", "gce-fields");
  const summary = el("summary", "gce-fields-summary");
  const fieldChecks = layer.fields.map((name) => {
    const check = checkField("metadataField", name);
    check.input.value = name;
    check.input.addEventListener("change", () => {
      const chosen = fieldChecks.filter((c) => c.input.checked).map((c) => c.input.value);
      set({ metadataFields: chosen.length === layer.fields.length ? "all" : chosen });
    });
    return check;
  });
  fields.append(summary, ...fieldChecks.map((c) => c.wrapper));

  const controls = el("div", "gce-row-controls");
  controls.append(field("Label", label), metadata.wrapper, fields);

  let heightField: HTMLSelectElement | null = null;
  const heightCandidates = numericFields(layer);
  if (heightCandidates.length > 0) {
    const select = selectEl("heightField", [
      { value: "", label: "None" },
      ...heightCandidates.map((name) => ({ value: name, label: name })),
    ]);
    select.title = "Lift 2D lines, polygons and points to this numeric attribute (in metres).";
    select.addEventListener("change", () => {
      set({ heightField: select.value === "" ? null : select.value });
    });
    controls.append(field("Height from field", select));
    heightField = select;
  }

  let mapColours: HTMLInputElement | null = null;
  if (layer.mapColors) {
    const check = checkField("keepMapColours", "Map colours");
    check.wrapper.title = "Give each feature the colour it has on the map.";
    check.input.addEventListener("change", () => {
      set({ keepMapColours: check.input.checked });
    });
    controls.append(check.wrapper);
    mapColours = check.input;
  }

  let export3d: HTMLInputElement | null = null;
  if (layer.extrusion) {
    const check = checkField("export3d", "3D");
    check.wrapper.title = "Also export each building as a closed 3D mesh on a -3D layer.";
    check.input.addEventListener("change", () => {
      set({ export3d: check.input.checked });
    });
    controls.append(check.wrapper);
    export3d = check.input;
  }

  let pointMode: HTMLSelectElement | null = null;
  if (hasPoints(layer)) {
    const select = selectEl("pointMode", [
      { value: "block", label: "Symbol" },
      { value: "point", label: "Point" },
    ]);
    select.addEventListener("change", () => {
      set({ pointMode: select.value === "point" ? "point" : "block" });
    });
    controls.append(field("Points as", select));
    pointMode = select;
  }
  row.append(include.wrapper, controls);

  const refresh = (): void => {
    const o = options();
    if (!o) return;
    include.input.checked = o.include;
    setValue(label, o.labelField ?? "");
    metadata.input.checked = o.metadata;
    fields.hidden = !o.metadata || layer.fields.length === 0;
    const chosen = o.metadataFields;
    for (const check of fieldChecks) {
      check.input.checked = chosen === "all" || chosen.includes(check.input.value);
    }
    const count = chosen === "all" ? layer.fields.length : chosen.length;
    summary.textContent =
      chosen === "all" ? "All fields" : `${String(count)} of ${String(layer.fields.length)} fields`;
    if (heightField) setValue(heightField, o.heightField ?? "");
    if (mapColours) mapColours.checked = o.keepMapColours;
    if (export3d) export3d.checked = o.export3d;
    if (pointMode) {
      setValue(pointMode, o.pointMode);
      pointMode.disabled = o.metadata;
      pointMode.title = o.metadata ? "With metadata, points are always symbols." : "";
    }
    controls.classList.toggle("gce-off", !o.include);
  };
  return { row, refresh };
}

/** Builds the Drawing row and returns its refresh function. */
function drawingRow(ctx: PanelContext): { row: HTMLElement; refresh: () => void } {
  const row = el("div", "gce-row");
  row.dataset.gceDrawing = "";
  const set = (patch: Partial<{ include: boolean; reference: boolean }>): void => {
    ctx.update((s) => ({ ...s, drawing: { ...s.drawing, ...patch } }));
  };
  const include = checkField("drawingInclude", "Drawing");
  include.wrapper.classList.add("gce-row-title");
  include.input.addEventListener("change", () => {
    set({ include: include.input.checked });
  });
  const reference = checkField("drawingReference", "Survey reference (XREF-)");
  reference.input.addEventListener("change", () => {
    set({ reference: reference.input.checked });
  });
  const controls = el("div", "gce-row-controls");
  controls.append(reference.wrapper);
  row.append(include.wrapper, controls);
  const refresh = (): void => {
    const s = ctx.settings();
    const hasReference = (ctx.drawing()?.reference ?? null) !== null;
    include.input.checked = s.drawing.include;
    reference.input.checked = s.drawing.reference;
    reference.input.disabled = !hasReference;
    reference.wrapper.title = hasReference ? "" : "Import a survey first.";
    reference.wrapper.classList.toggle("gce-off", !hasReference);
  };
  return { row, refresh };
}

/**
 * Builds the Layers section.
 * @param ctx - The panel context.
 * @returns The section.
 */
export function layersSection(ctx: PanelContext): Section {
  const { section, body } = sectionEl("Layers");
  let key = "";
  let refreshers: (() => void)[] = [];

  const rebuild = (): void => {
    const { vectors, unexportable } = ctx.collected();
    const rows: HTMLElement[] = [];
    refreshers = [];
    if (ctx.drawing()) {
      const { row, refresh } = drawingRow(ctx);
      rows.push(row);
      refreshers.push(refresh);
    }
    for (const layer of vectors) {
      const { row, refresh } = layerRow(ctx, layer);
      rows.push(row);
      refreshers.push(refresh);
    }
    for (const layer of unexportable) {
      const row = el("div", "gce-row gce-disabled");
      row.dataset.gceLayer = layer.id;
      const check = checkField("include", layer.name);
      check.input.disabled = true;
      row.append(check.wrapper, el("span", "gce-reason", layer.reason));
      rows.push(row);
    }
    if (!ctx.drawing() && vectors.length === 0 && unexportable.length === 0)
      rows.push(el("p", "gce-empty", "No layers to export. Add a layer first."));
    body.replaceChildren(...rows);
  };

  return {
    element: section,
    refresh() {
      const { vectors, unexportable } = ctx.collected();
      const next = JSON.stringify([
        ctx.drawing() !== null,
        vectors.map((l) => [
          l.id,
          l.name,
          l.fields,
          numericFields(l),
          l.hostLabelField,
          hasPoints(l),
          l.mapColors !== undefined,
          l.extrusion !== undefined,
          l.terrainMesh !== undefined,
          l.terrainMesh?.mode ?? null,
          l.terrainMesh?.smoothed ?? false,
        ]),
        unexportable.map((l) => [l.id, l.name, l.reason]),
      ]);
      if (next !== key) {
        key = next;
        rebuild();
      }
      for (const refresh of refreshers) refresh();
    },
  };
}
