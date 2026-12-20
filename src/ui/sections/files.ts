/**
 * Files section: the export name and which of the DXF, origin file and `.prj` go in the zip.
 * @packageDocumentation
 */

import type { ExportSettings } from "../../core/types";
import type { PanelContext, Section } from "../context";
import { checkField, el, field, sectionEl, setValue } from "../dom";

type FileKey = keyof ExportSettings["files"];

const FILES: readonly { key: FileKey; label: string }[] = [
  { key: "dxf", label: "Drawing (.dxf)" },
  { key: "origin", label: "Origin (.cad-origin.json)" },
  { key: "prj", label: "Projection (.prj)" },
];

/**
 * Builds the Files section.
 * @param ctx - The panel context.
 * @returns The section.
 */
export function filesSection(ctx: PanelContext): Section {
  const { section, body } = sectionEl("Files in zip");

  const name = el("input", "gce-input");
  name.type = "text";
  name.name = "exportName";
  name.addEventListener("change", () => {
    const value = name.value.trim();
    if (value === "") ctx.message("Enter a name for the export.", true);
    else ctx.update((s) => ({ ...s, exportName: value }));
  });

  const checks = FILES.map(({ key, label }) => {
    const check = checkField(key, label);
    check.input.addEventListener("change", () => {
      ctx.update((s) => ({ ...s, files: { ...s.files, [key]: check.input.checked } }));
    });
    return { key, input: check.input, wrapper: check.wrapper };
  });
  const row = el("div", "gce-inline");
  row.append(...checks.map((c) => c.wrapper));
  body.append(field("Name", name), row);

  return {
    element: section,
    refresh() {
      const s = ctx.settings();
      setValue(name, s.exportName);
      for (const check of checks) check.input.checked = s.files[check.key];
    },
  };
}
