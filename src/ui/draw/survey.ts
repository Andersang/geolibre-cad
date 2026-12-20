/**
 * The Survey section: import a survey DXF as the drawing's reference, reload or remove it, turn
 * its DXF layers on and off, and copy picked survey objects into the drawing.
 * @packageDocumentation
 */

import { importSurvey, reloadSurvey } from "../../host/draw/import";
import { viewCentre } from "../../host/export-context";
import { buttonEl, checkField, el, sectionEl } from "../dom";
import type { DrawContext, DrawSection } from "./draw-context";
import { askSurveyPlacement } from "./import-dialog";

/** Reason on Import and Reload when the host cannot open files. */
const NO_FILE_PICKER = "This GeoLibre version cannot open files.";

/**
 * Describes what an import skipped.
 * @param skipped - Counts by DXF type or reason.
 * @returns For example `" Skipped: 2 HATCH, 1 IMAGE."`, or an empty string.
 */
function skippedText(skipped: Readonly<Record<string, number>>): string {
  const parts = Object.entries(skipped).map(([kind, n]) => `${String(n)} ${kind}`);
  return parts.length === 0 ? "" : ` Skipped: ${parts.join(", ")}.`;
}

/**
 * Builds the Survey section.
 * @param ctx - The Draw tab's context.
 * @returns The section.
 */
export function surveySection(ctx: DrawContext): DrawSection {
  const { section, body } = sectionEl("Survey");
  section.classList.add("gce-survey");
  const info = el("p", "gce-note gce-survey-info");
  const result = el("p", "gce-survey-result");
  result.hidden = true;
  const dialogHost = el("div");
  const layers = el("div", "gce-body gce-survey-layers");
  let busy = false;
  // Answers an open import dialog with cancel when the panel goes away.
  const unmounted = new AbortController();
  ctx.onCleanup(() => {
    unmounted.abort();
  });

  const show = (text: string, isError: boolean): void => {
    result.textContent = text;
    result.hidden = false;
    result.classList.toggle("gce-error", isError);
  };
  const run = (task: () => Promise<string | null>): void => {
    if (busy) return;
    busy = true;
    refresh();
    task()
      .then(
        (text) => {
          if (!unmounted.signal.aborted && text !== null) show(text, false);
        },
        (error: unknown) => {
          if (!unmounted.signal.aborted) {
            show(error instanceof Error ? error.message : String(error), true);
          }
        },
      )
      .finally(() => {
        busy = false;
        if (!unmounted.signal.aborted) refresh();
      });
  };

  const importButton = buttonEl("importSurvey", "Import DXF…", () => {
    run(async () => {
      const outcome = await importSurvey(ctx.app, ctx.store, (read) =>
        askSurveyPlacement(dialogHost, read, {
          crs: ctx.store.get().crs ?? ctx.proposedCrs(),
          siteLngLat: viewCentre(ctx.app) ?? [0, 0],
          signal: unmounted.signal,
        }),
      );
      if (!outcome) return null;
      return `Imported ${String(outcome.imported)} objects.${skippedText(outcome.skipped)}`;
    });
  });
  const reload = buttonEl("reloadSurvey", "Reload", () => {
    run(async () => ((await reloadSurvey(ctx.app, ctx.store)) ? "Survey reloaded." : null));
  });
  const remove = buttonEl("removeSurvey", "Remove", () => {
    const d = ctx.store.get();
    if (d.reference) ctx.store.apply({ ...d, reference: null }, "Remove survey");
  });
  const copy = buttonEl("copySurvey", "Copy selected into drawing", () => {
    ctx.runCommand("COPYSURVEY");
  });
  copy.title = "Pick survey objects on the map, then press Enter to copy them.";
  const actions = el("div", "gce-inline");
  actions.append(importButton, reload, remove);
  body.append(info, actions, dialogHost, result, layers, copy);

  let layerKey = "";
  const refresh = (): void => {
    const d = ctx.store.get();
    const ref = d.reference;
    const canOpen = typeof ctx.app.importTextFile === "function";
    importButton.disabled = busy || !canOpen;
    importButton.title = canOpen ? "" : NO_FILE_PICKER;
    reload.disabled = busy || !canOpen || !ref;
    reload.title = canOpen ? "" : NO_FILE_PICKER;
    remove.disabled = busy || !ref;
    copy.disabled = !ref || !ctx.mapAvailable();
    info.textContent = ref
      ? `${ref.fileName}: ${String(ref.entities.length)} objects` +
        (ref.approximate ? " (curves approximated by segments)." : ".")
      : "No survey imported.";
    const next = JSON.stringify(ref?.layers.map((l) => l.name) ?? []);
    if (next !== layerKey) {
      layerKey = next;
      layers.replaceChildren(
        ...(ref?.layers ?? []).map((l) => {
          const check = checkField("surveyLayer", l.name);
          check.input.value = l.name;
          check.input.addEventListener("change", () => {
            const cur = ctx.store.get();
            if (!cur.reference) return;
            const on = check.input.checked;
            const updated = cur.reference.layers.map((x) => (x.name === l.name ? { ...x, on } : x));
            ctx.store.apply(
              { ...cur, reference: { ...cur.reference, layers: updated } },
              on ? "Survey layer on" : "Survey layer off",
            );
          });
          return check.wrapper;
        }),
      );
    }
    for (const input of layers.querySelectorAll<HTMLInputElement>('input[name="surveyLayer"]')) {
      input.checked = ref?.layers.find((l) => l.name === input.value)?.on ?? false;
    }
  };
  return { element: section, refresh };
}
