/**
 * The snap bar: a toggle per object snap, Ortho, and Polar tracking with its increment.
 * @packageDocumentation
 */

import { type SnapKind, type SnapSettings } from "../../core/draw/snap/snap";
import { checkField, el, field, numberEl, readNumber } from "../dom";
import type { DrawContext, DrawSection } from "./draw-context";

/** The snaps in the bar, with their labels. */
const SNAPS: readonly { kind: SnapKind; label: string }[] = [
  { kind: "endpoint", label: "Endpoint" },
  { kind: "midpoint", label: "Midpoint" },
  { kind: "center", label: "Centre" },
  { kind: "quadrant", label: "Quadrant" },
  { kind: "intersection", label: "Intersection" },
  { kind: "perpendicular", label: "Perpendicular" },
  { kind: "tangent", label: "Tangent" },
  { kind: "nearest", label: "Nearest" },
];

/**
 * Builds the snap bar. It starts from the controller's settings, hands every change to the
 * controller and follows ortho changes made with F8.
 * @param ctx - The Draw tab's context.
 * @returns The section.
 */
export function snapBar(ctx: DrawContext): DrawSection {
  let settings: SnapSettings = ctx.controller.getSnapSettings();
  const element = el("div", "gce-snap-bar");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Snaps");

  const apply = (next: SnapSettings): void => {
    settings = next;
    ctx.controller.setSnapSettings(next);
  };

  const snapChecks = SNAPS.map(({ kind, label }) => {
    const check = checkField("snap", label);
    check.input.value = kind;
    check.input.checked = settings.enabled[kind];
    check.input.addEventListener("change", () => {
      apply({ ...settings, enabled: { ...settings.enabled, [kind]: check.input.checked } });
    });
    return check;
  });

  const ortho = checkField("ortho", "Ortho (F8)");
  ortho.input.checked = settings.ortho;
  ortho.input.addEventListener("change", () => {
    settings = { ...settings, ortho: ortho.input.checked };
    ctx.controller.setOrtho(ortho.input.checked);
  });

  const polar = checkField("polar", "Polar");
  polar.input.checked = settings.polar;
  polar.input.addEventListener("change", () => {
    apply({ ...settings, polar: polar.input.checked });
  });
  const increment = numberEl("polarIncrement", { min: 0.1, max: 180 });
  increment.value = String((settings.polarIncrement * 180) / Math.PI);
  increment.addEventListener("change", () => {
    const deg = readNumber(increment, 0.1, 180);
    if (deg === null) {
      ctx.message("Enter a polar increment between 0.1 and 180 degrees.", true);
      return;
    }
    apply({ ...settings, polarIncrement: (deg * Math.PI) / 180 });
  });

  const snapRow = el("div", "gce-inline gce-snaps");
  snapRow.append(...snapChecks.map((c) => c.wrapper));
  const modeRow = el("div", "gce-inline");
  modeRow.append(ortho.wrapper, polar.wrapper, field("Increment °", increment));
  element.append(snapRow, modeRow);

  ctx.onCleanup(
    ctx.controller.onStatus((s) => {
      settings = { ...settings, ortho: s.ortho };
      ortho.input.checked = s.ortho;
    }),
  );

  return { element, refresh: () => undefined };
}
