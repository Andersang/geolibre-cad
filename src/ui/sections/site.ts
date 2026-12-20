/**
 * Site section: boundary, offset, clip mode, drawing scale and the paper frame.
 * @packageDocumentation
 */

import type { BoundaryChoice, ExportSettings, PaperSize } from "../../core/types";
import { viewCentre } from "../../host/export-context";
import type { PanelContext, Section } from "../context";
import {
  buttonEl,
  el,
  field,
  numberEl,
  readNumber,
  sectionEl,
  selectEl,
  setValue,
  type OptionSpec,
} from "../dom";

type PaperChoice = Extract<BoundaryChoice, { kind: "paper" }>;

const PAPERS: readonly PaperSize[] = ["A4", "A3", "A2", "A1", "A0", "ArchD", "custom"];
const PAPER_LABELS: Readonly<Record<PaperSize, string>> = {
  A4: "A4",
  A3: "A3",
  A2: "A2",
  A1: "A1",
  A0: "A0",
  ArchD: "Arch D",
  custom: "Custom",
};

/** The boundary options, greyed when the host lacks what they need. */
function boundaryOptions(ctx: PanelContext): OptionSpec[] {
  const { app } = ctx;
  const unavailable = (label: string, ok: boolean): OptionSpec["label"] =>
    ok ? label : `${label} (not available)`;
  return [
    { value: "extent", label: "Extent of ticked layers" },
    {
      value: "view",
      label: unavailable("Current view", app.getViewBounds !== undefined),
      disabled: app.getViewBounds === undefined,
    },
    {
      value: "selected",
      label: unavailable("Selected polygon", app.getSelectedFeatures !== undefined),
      disabled: app.getSelectedFeatures === undefined,
    },
    {
      value: "sketch",
      label: unavailable("Sketch polygon", app.getDrawnFeatures !== undefined),
      disabled: app.getDrawnFeatures === undefined,
    },
    { value: "paper", label: "Paper frame" },
  ];
}

/** A new paper boundary centred on the view. */
function newPaper(ctx: PanelContext, s: ExportSettings): PaperChoice {
  return {
    kind: "paper",
    paper: "A3",
    customMm: null,
    orientation: "landscape",
    scale: s.drawingScale,
    rotationDeg: 0,
    centerLngLat: viewCentre(ctx.app),
  };
}

/**
 * Builds the Site section.
 * @param ctx - The panel context.
 * @returns The section.
 */
export function siteSection(ctx: PanelContext): Section {
  const { section, body } = sectionEl("Site");

  const boundary = selectEl("boundary", boundaryOptions(ctx));
  boundary.addEventListener("change", () => {
    const kind = boundary.value;
    ctx.update((s) => {
      if (kind === "paper") return { ...s, boundary: newPaper(ctx, s) };
      if (kind === "extent" || kind === "view" || kind === "selected" || kind === "sketch") {
        return { ...s, boundary: { kind } };
      }
      return s;
    });
  });

  const offset = numberEl("offset", { min: 0 });
  offset.addEventListener("change", () => {
    const value = readNumber(offset, 0);
    if (value === null) ctx.message("Offset must be zero or more metres.", true);
    else ctx.update((s) => ({ ...s, offsetM: value }));
  });

  const clip = selectEl("clipMode", [
    { value: "exact", label: "Exact" },
    { value: "intersecting", label: "Keep whole features" },
  ]);
  clip.addEventListener("change", () => {
    const value = clip.value === "intersecting" ? "intersecting" : "exact";
    ctx.update((s) => ({ ...s, clipMode: value }));
  });

  const scale = numberEl("drawingScale", { min: 1 });
  const scaleField = field("Drawing scale 1:", scale);
  scale.addEventListener("change", () => {
    const value = readNumber(scale, Number.MIN_VALUE);
    if (value === null) ctx.message("Drawing scale must be a positive number.", true);
    else ctx.update((s) => ({ ...s, drawingScale: value }));
  });

  const setPaper = (patch: Partial<PaperChoice>): void => {
    ctx.update((s) =>
      s.boundary.kind === "paper" ? { ...s, boundary: { ...s.boundary, ...patch } } : s,
    );
  };

  const paper = selectEl(
    "paper",
    PAPERS.map((p) => ({ value: p, label: PAPER_LABELS[p] })),
  );
  paper.addEventListener("change", () => {
    const value = PAPERS.find((p) => p === paper.value);
    if (!value) return;
    const current = ctx.settings().boundary;
    const customMm = current.kind === "paper" ? current.customMm : null;
    setPaper({ paper: value, customMm: value === "custom" ? (customMm ?? [420, 297]) : customMm });
  });

  const customW = numberEl("paperWidth", { min: 1 });
  const customH = numberEl("paperHeight", { min: 1 });
  const custom = el("div", "gce-inline");
  custom.append(field("Width mm", customW), field("Height mm", customH));
  const onCustom = (): void => {
    const w = readNumber(customW, Number.MIN_VALUE);
    const h = readNumber(customH, Number.MIN_VALUE);
    if (w === null || h === null) ctx.message("Paper width and height must be positive.", true);
    else setPaper({ customMm: [w, h] });
  };
  customW.addEventListener("change", onCustom);
  customH.addEventListener("change", onCustom);

  const orientation = selectEl("orientation", [
    { value: "landscape", label: "Landscape" },
    { value: "portrait", label: "Portrait" },
  ]);
  orientation.addEventListener("change", () => {
    setPaper({ orientation: orientation.value === "portrait" ? "portrait" : "landscape" });
  });

  const paperScale = numberEl("paperScale", { min: 1 });
  paperScale.addEventListener("change", () => {
    const value = readNumber(paperScale, Number.MIN_VALUE);
    if (value === null) ctx.message("Paper scale must be a positive number.", true);
    else setPaper({ scale: value });
  });

  const rotation = numberEl("paperRotation");
  rotation.addEventListener("change", () => {
    const value = readNumber(rotation);
    if (value === null) ctx.message("Frame rotation must be a number of degrees.", true);
    else setPaper({ rotationDeg: value });
  });

  const recenter = buttonEl("recenter", "Recenter on view", () => {
    const centre = viewCentre(ctx.app);
    if (centre) setPaper({ centerLngLat: centre });
    else ctx.message("The map view isn't available. Try again once the map has loaded.", true);
  });
  // Squares the drawing to the sheet: a base rotation of minus the frame rotation makes the
  // SHEET axis-aligned in local coordinates (ruling R26). The sheet stays put on the map.
  const useRotation = buttonEl("useFrameRotation", "Use frame rotation", () => {
    ctx.update((s) =>
      s.boundary.kind === "paper" && s.basePoint.kind === "point"
        ? { ...s, basePoint: { ...s.basePoint, rotationDeg: 0 - s.boundary.rotationDeg } }
        : s,
    );
  });

  const paperBox = el("div", "gce-subgroup");
  const paperRow = el("div", "gce-inline");
  paperRow.append(field("Paper", paper), field("Orientation", orientation));
  const paperRow2 = el("div", "gce-inline");
  paperRow2.append(field("Scale 1:", paperScale), field("Rotation °", rotation));
  const buttons = el("div", "gce-inline");
  buttons.append(recenter, useRotation);
  paperBox.append(paperRow, custom, paperRow2, buttons);

  const top = el("div", "gce-inline");
  top.append(field("Boundary", boundary), field("Offset m", offset), field("Clip", clip));
  body.append(top, scaleField, paperBox);

  return {
    element: section,
    refresh() {
      const s = ctx.settings();
      const b = s.boundary;
      setValue(boundary, b.kind);
      setValue(offset, String(s.offsetM));
      setValue(clip, s.clipMode);
      setValue(scale, String(s.drawingScale));
      scaleField.hidden = b.kind === "paper";
      paperBox.hidden = b.kind !== "paper";
      if (b.kind === "paper") {
        setValue(paper, b.paper);
        setValue(orientation, b.orientation);
        setValue(paperScale, String(b.scale));
        setValue(rotation, String(b.rotationDeg));
        custom.hidden = b.paper !== "custom";
        setValue(customW, b.customMm ? String(b.customMm[0]) : "");
        setValue(customH, b.customMm ? String(b.customMm[1]) : "");
      }
      useRotation.disabled = s.basePoint.kind !== "point";
      useRotation.title =
        s.basePoint.kind === "point" ? "" : "Set a base point first; rotation needs one.";
    },
  };
}
