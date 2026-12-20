/**
 * End-to-end panel input in Chromium, a regression guard for fields and dropdowns that stop
 * working: in both tabs a text field, a number field and a select take the focus, a typed or
 * chosen value and fire `change`, without being replaced under the cursor, in each panel state:
 * fresh, while LINE runs, after Esc, after a command ends, after switching tabs, after closing
 * and reopening the panel and after an undo.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";
import { DRAW_CAMERA, PROJECT_STATE_KEY } from "../examples/e2e/scene";

/** The drawing CRS: UTM zone 48N. */
const UTM_48N = 32648;

/** One control of the matrix: its tab, its selector and how it is operated. */
interface Control {
  tab: "Draw" | "Export";
  label: string;
  selector: string;
  kind: "text" | "number" | "select";
}

/** The controls the user reported, in both tabs. */
const CONTROLS: readonly Control[] = [
  { tab: "Export", label: "Name", selector: 'input[name="exportName"]', kind: "text" },
  { tab: "Export", label: "m/px", selector: 'input[name="metersPerPixel"]', kind: "number" },
  { tab: "Export", label: "Label", selector: 'select[name="labelField"]', kind: "select" },
  {
    tab: "Draw",
    label: "Layer name",
    selector: '.gce-layer-row:first-child input[name="layerName"]',
    kind: "text",
  },
  { tab: "Draw", label: "Command line", selector: 'input[name="command"]', kind: "text" },
  { tab: "Draw", label: "Linetype", selector: 'select[name="layerLinetype"]', kind: "select" },
];

/** What one probe of a control saw. */
interface Probe {
  focused: boolean;
  value: string;
  changes: number;
  replaced: boolean;
  /** Why the click could not be done, or `null`. */
  blocked: string | null;
}

/** How long one click may wait for its control, in milliseconds. */
const ACTION_MS = 5_000;

/** Waits for the harness after a page load. */
async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => window.gceHarness?.ready === true, undefined, {
    timeout: 30_000,
  });
}

/** Moves the camera and waits until the map has rendered the new view. */
async function jumpTo(page: Page, camera: typeof DRAW_CAMERA): Promise<void> {
  await page.evaluate(
    (cam) =>
      new Promise<void>((done) => {
        const map = window.gceHarness?.map;
        if (!map) throw new Error("harness not ready");
        map.jumpTo(cam);
        map.once("idle", () => {
          done();
        });
        map.triggerRepaint();
      }),
    camera,
  );
}

/** Opens the CAD panel; it opens on the Draw tab. */
async function openPanel(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Open CAD panel" }).click();
  const panel = page.locator(".gce-panel");
  await expect(panel).toBeVisible();
  return panel;
}

/** Shows a tab of the panel. */
async function showTab(panel: Locator, tab: Control["tab"]): Promise<void> {
  const button = panel.getByRole("tab", { name: tab });
  if ((await button.getAttribute("aria-selected")) !== "true") await button.click();
}

/**
 * Operates a control as a user does: clicks it, then types a value (text and number fields,
 * committed with Tab) or steps the select with the keyboard (committed with Enter, as a native
 * popup is). Records whether it took the focus, its value, the `change` events it fired and
 * whether the element was replaced while it was operated.
 */
async function probe(page: Page, panel: Locator, control: Control, text: string): Promise<Probe> {
  await showTab(panel, control.tab);
  const locator = panel.locator(control.selector).first();
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate((node) => {
    const tagged = node as HTMLElement & { gceProbe?: number };
    tagged.gceProbe = 0;
    node.addEventListener("change", () => {
      tagged.gceProbe = (tagged.gceProbe ?? 0) + 1;
    });
    node.setAttribute("data-gce-probe", "");
  });
  const before = await locator.evaluate((node) => (node as HTMLSelectElement).value);
  try {
    await locator.click({ timeout: ACTION_MS });
  } catch (error) {
    await locator.evaluate((node) => {
      node.removeAttribute("data-gce-probe");
    });
    const reason = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
    return { focused: false, value: "", changes: 0, replaced: false, blocked: reason };
  }
  const focused = await locator.evaluate((node) => document.activeElement === node);
  if (control.kind === "select") {
    await page.keyboard.press(before === (await firstOption(locator)) ? "ArrowDown" : "ArrowUp");
    await page.keyboard.press("Enter");
  } else {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(text);
  }
  const value = await locator.evaluate((node) => (node as HTMLInputElement).value);
  if (control.kind !== "select" && control.label !== "Command line")
    await page.keyboard.press("Tab");
  const probed = page.locator("[data-gce-probe]");
  const replaced = (await probed.count()) === 0;
  const changes = replaced
    ? 0
    : await probed.evaluate((node) => (node as HTMLElement & { gceProbe?: number }).gceProbe ?? 0);
  if (!replaced)
    await probed.evaluate((node) => {
      node.removeAttribute("data-gce-probe");
    });
  if (control.label === "Command line") await page.keyboard.press("Escape");
  return { focused, value, changes, replaced, blocked: null };
}

/** The value of a select's first option. */
async function firstOption(select: Locator): Promise<string> {
  return select.evaluate((node) => (node as HTMLSelectElement).options[0]?.value ?? "");
}

/** Checks one probe; soft, so that every state and control is recorded. */
function check(state: string, control: Control, got: Probe, text: string): void {
  const where = `${state} / ${control.tab} ${control.label}`;
  expect.soft(got.blocked, `${where}: can be clicked`).toBeNull();
  expect.soft(got.focused, `${where}: takes the focus`).toBe(true);
  expect.soft(got.replaced, `${where}: not replaced`).toBe(false);
  if (control.kind === "select") {
    expect.soft(got.changes, `${where}: fires change`).toBeGreaterThan(0);
  } else {
    expect.soft(got.value, `${where}: takes typed text`).toBe(text);
    if (control.label !== "Command line") {
      expect.soft(got.changes, `${where}: fires change`).toBeGreaterThan(0);
    }
  }
}

/** Probes every control in one state. */
async function probeAll(page: Page, panel: Locator, state: string, n: number): Promise<void> {
  for (const control of CONTROLS) {
    if (state === "while LINE runs" && control.label === "Command line") continue;
    const text =
      control.kind === "number"
        ? `${String(n + 1)}.5`
        : `${control.label.replace(/ /g, "")}${String(n)}`;
    check(state, control, await probe(page, panel, control, text), text);
  }
}

test("panel fields and dropdowns take input in every state", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  await ready(page);
  await jumpTo(page, DRAW_CAMERA);
  let panel = await openPanel(page);
  await panel.locator('select[name="drawingCrs"]').selectOption(`epsg:${String(UTM_48N)}`);
  const command = panel.locator('input[name="command"]');
  const prompt = panel.locator(".gce-command-prompt");
  const map = page.locator("#map");
  let n = 0;

  await probeAll(page, panel, "fresh", n++);

  await showTab(panel, "Draw");
  await panel.locator('button[data-gce-tool="LINE"]').click();
  await expect(prompt).toHaveText("First point");
  await map.click({ position: { x: 300, y: 300 } });
  await expect(prompt).toContainText("Next point");
  await probeAll(page, panel, "while LINE runs", n++);

  await showTab(panel, "Draw");
  await command.click();
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveText("");
  await probeAll(page, panel, "after Esc", n++);

  await showTab(panel, "Draw");
  await panel.locator('button[data-gce-tool="LINE"]').click();
  await map.click({ position: { x: 320, y: 320 } });
  await map.click({ position: { x: 420, y: 320 } });
  await command.press("Enter");
  await expect(prompt).toHaveText("");
  await probeAll(page, panel, "after a command ends", n++);

  await showTab(panel, "Export");
  await showTab(panel, "Draw");
  await showTab(panel, "Export");
  await probeAll(page, panel, "after switching tabs", n++);

  // The harness host has no close button: a reload with the saved project closes the panel and
  // the plugin, and opening it again mounts a new panel on the same drawing.
  await page.evaluate((key) => {
    sessionStorage.setItem(key, JSON.stringify(window.gceHarness?.projectState()));
  }, PROJECT_STATE_KEY);
  await page.reload();
  await ready(page);
  await jumpTo(page, DRAW_CAMERA);
  panel = await openPanel(page);
  await probeAll(page, panel, "after reopening", n++);

  // Undo with Ctrl+Z from a non-text control of the panel: the drawn line goes.
  await showTab(panel, "Draw");
  await panel.getByRole("tab", { name: "Draw" }).focus();
  await page.keyboard.press("ControlOrMeta+z");
  await probeAll(page, panel, "after undo", n);

  expect(pageErrors).toEqual([]);
});
