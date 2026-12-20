import { defineConfig, devices } from "@playwright/test";

/** Port of the harness dev server; `GCE_E2E_PORT` overrides it (see examples/e2e/vite.config.ts). */
const PORT = Number(process.env.GCE_E2E_PORT ?? 47913);

export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${String(PORT)}`,
    acceptDownloads: true,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
      },
    },
    {
      // GeoLibre Desktop on Linux runs in WebKitGTK; the image capture must work in WebKit too.
      name: "webkit",
      testMatch: "export.spec.ts",
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
      },
    },
  ],
  webServer: {
    command: "npx vite --config examples/e2e/vite.config.ts",
    url: `http://localhost:${String(PORT)}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
