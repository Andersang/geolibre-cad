/**
 * The Copy section: copy features of a GeoLibre layer (all, or GeoLibre's selected ones) into the
 * drawing, and copy drawing objects out to a new ordinary GeoLibre layer.
 * @packageDocumentation
 */

import type { Feature, Geometry } from "geojson";
import { DrawOpError } from "../../core/draw/errors";
import { shownLayers } from "../../core/draw/model";
import { CAD_LAYER_PREFIX } from "../../host/draw/layer-style";
import { VECTOR_TYPES } from "../../host/collect-layers";
import { copyFeaturesIntoDrawing, copyToGeoLibreLayer } from "../../host/draw/copy";
import { buttonEl, el, field, sectionEl, selectEl, setOptions, setValue } from "../dom";
import type { DrawContext, DrawSection } from "./draw-context";

/** Prefix of the plugin's own GeoLibre layers. */
const OWN_LAYER_PREFIX = "gce-";
/** Source value of the selected drawing objects. */
const SELECTION_SOURCE = "selection";
/** Prefix of the source value of a drawing layer. */
const LAYER_SOURCE = "layer:";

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

/** Canonical JSON with object keys sorted, so reordered property maps compare equal. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The ids GeoLibre's selection gives its selected features: the feature id, or the feature's
 * index in its layer for a feature without one.
 * @param selected - The selected features.
 * @param all - The layer's features.
 * @returns The ids; a feature not found in the layer is left out.
 */
function selectedIds(
  selected: readonly Feature<Geometry | null>[],
  all: readonly Feature<Geometry | null>[],
): (string | number)[] {
  const used = new Set<number>();
  let keys: string[] | null = null;
  const ids: (string | number)[] = [];
  for (const f of selected) {
    if (f.id !== undefined) {
      ids.push(f.id);
      continue;
    }
    let index = all.findIndex((cand, i) => !used.has(i) && cand === f);
    if (index < 0) {
      keys ??= all.map(canonicalJson);
      const targetKey = canonicalJson(f);
      index = keys.findIndex((k, i) => !used.has(i) && k === targetKey);
    }
    if (index >= 0) {
      used.add(index);
      ids.push(index);
    }
  }
  return ids;
}

/**
 * Builds the Copy section.
 * @param ctx - The Draw tab's context.
 * @returns The section.
 */
export function copySection(ctx: DrawContext): DrawSection {
  const { section, body } = sectionEl("Copy");
  section.classList.add("gce-copy");

  // Into the drawing.
  const layer = selectEl("copyLayer", []);
  layer.addEventListener("focus", () => {
    listLayers();
  });
  const which = el("div", "gce-inline");
  which.setAttribute("role", "radiogroup");
  which.setAttribute("aria-label", "Features to copy");
  const radioName = acquireRadioName("copyWhich");
  ctx.onCleanup(() => {
    activeRadioNames.delete(radioName);
  });
  const radio = (value: string, label: string): HTMLLabelElement => {
    const input = el("input", "gce-radio");
    input.type = "radio";
    input.name = radioName;
    input.value = value;
    input.checked = value === "all";
    const wrapper = el("label", "gce-field gce-check-field");
    wrapper.append(input, el("span", "gce-label", label));
    return wrapper;
  };
  const allRadio = radio("all", "All features");
  const selectedRadio = radio("selected", "Selected features");
  which.append(allRadio, selectedRadio);
  const copyIn = buttonEl("copyFeatures", "Copy features into drawing", () => {
    copyFeatures();
  });

  // Out of the drawing.
  const source = selectEl("copyOutSource", []);
  const name = el("input", "gce-input");
  name.type = "text";
  name.name = "copyOutName";
  name.placeholder = "CAD objects";
  const copyOut = buttonEl("copyOut", "Copy to GeoLibre layer", () => {
    copyToLayer();
  });

  const inRow = el("div", "gce-inline");
  inRow.append(field("GeoLibre layer", layer), which);
  const outRow = el("div", "gce-inline");
  outRow.append(field("Objects", source), field("New layer name", name));
  body.append(inRow, copyIn, outRow, copyOut);

  /** Shows why a copy failed: a refusal as it is, anything else after "Could not copy:". */
  function showFailure(error: unknown): void {
    if (error instanceof DrawOpError) ctx.message(error.message, true);
    else {
      const reason = error instanceof Error ? error.message : String(error);
      ctx.message(`Could not copy: ${reason}`, true);
    }
  }

  function listLayers(): void {
    let layers: { id: string; name: string; type: string }[];
    try {
      layers = ctx.app.listLayers?.() ?? [];
    } catch {
      layers = [];
    }
    setOptions(
      layer,
      layers
        .filter(
          (l) =>
            VECTOR_TYPES.has(l.type) &&
            !l.id.startsWith(CAD_LAYER_PREFIX) &&
            !l.id.startsWith(OWN_LAYER_PREFIX),
        )
        .map((l) => ({ value: l.id, label: l.name })),
    );
  }

  function copyFeatures(): void {
    const layerId = layer.value;
    if (layerId === "") {
      ctx.message("There is no GeoLibre layer to copy from.", true);
      return;
    }
    const pickSelected =
      selectedRadio.querySelector<HTMLInputElement>("input")?.checked === true &&
      !selectedRadio.hidden;
    try {
      let ids: (string | number)[] | "all" = "all";
      if (pickSelected) {
        const selectedLayer = ctx.app.getSelectedLayerId?.() ?? null;
        const features = selectedLayer === layerId ? (ctx.app.getSelectedFeatures?.() ?? []) : [];
        if (features.length === 0) {
          ctx.message("Select features of that layer in GeoLibre first.", true);
          return;
        }
        ids = selectedIds(features, ctx.app.getLayerFeatures?.(layerId) ?? []);
      }
      const { added, skipped } = copyFeaturesIntoDrawing(ctx.app, ctx.store, layerId, ids);
      const skippedText = skipped > 0 ? ` Skipped ${String(skipped)} points or empty parts.` : "";
      ctx.message(`Copied ${String(added)} objects.${skippedText}`, added === 0);
    } catch (error) {
      showFailure(error);
    }
  }

  function copyToLayer(): void {
    const d = ctx.store.get();
    if (!d.crs) {
      ctx.message("Set the drawing coordinate system first.", true);
      return;
    }
    const value = source.value;
    const fromLayer = value.startsWith(LAYER_SOURCE) ? value.slice(LAYER_SOURCE.length) : null;
    const ids = fromLayer === null ? ctx.selection.ids() : null;
    if (ids?.length === 0) {
      ctx.message("Select objects first, or choose a layer.", true);
      return;
    }
    const layerName =
      name.value.trim() || (fromLayer === null ? "CAD objects" : `CAD ${fromLayer}`);
    let added: { id: string; skipped: number } | null;
    try {
      added = copyToGeoLibreLayer(
        ctx.app,
        ctx.store,
        ids ?? { layer: fromLayer ?? "" },
        layerName,
        ctx.drawingScale(),
      );
    } catch (error) {
      showFailure(error);
      return;
    }
    if (added === null) {
      ctx.message("That layer has no objects to copy.", true);
      return;
    }
    const skipped =
      added.skipped > 0 ? ` Skipped ${String(added.skipped)} closed polylines without area.` : "";
    ctx.message(`Added the GeoLibre layer "${layerName}".${skipped}`, false);
  }

  listLayers();
  return {
    element: section,
    refresh() {
      listLayers();
      const canSelect = typeof ctx.app.getSelectedFeatures === "function";
      selectedRadio.hidden = !canSelect;
      if (!canSelect) {
        const all = allRadio.querySelector("input");
        if (all) all.checked = true;
      }
      const d = ctx.store.get();
      const previous = source.value;
      setOptions(source, [
        { value: SELECTION_SOURCE, label: "Selected objects" },
        ...shownLayers(d).map((l) => ({ value: `${LAYER_SOURCE}${l.name}`, label: l.name })),
      ]);
      setValue(source, previous === "" ? SELECTION_SOURCE : source.value);
      const canAdd = typeof ctx.app.addGeoJsonLayer === "function";
      copyOut.disabled = !canAdd;
      copyOut.title = canAdd ? "" : "This GeoLibre version cannot add layers.";
      const canRead = typeof ctx.app.getLayerFeatures === "function";
      copyIn.disabled = !canRead;
      copyIn.title = canRead ? "" : "This GeoLibre version cannot read layer features.";
    },
  };
}
