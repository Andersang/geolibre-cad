import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const root = dirname(fileURLToPath(import.meta.url));
/** Port of the harness; `GCE_E2E_PORT` overrides it (playwright.config.ts reads the same). */
const port = Number(process.env.GCE_E2E_PORT ?? 47913);

/**
 * Serves every glyph range as an empty protobuf, so label layers load without a network.
 * @returns The Vite plugin.
 */
function emptyGlyphs(): Plugin {
  return {
    name: "gce-e2e:empty-glyphs",
    configureServer(server) {
      server.middlewares.use("/glyphs/", (_req, res) => {
        res.setHeader("Content-Type", "application/x-protobuf");
        res.end(Buffer.alloc(0));
      });
    },
  };
}

// Dev server of the end-to-end harness only; the plugin build uses vite.geolibre.config.ts.
export default defineConfig({
  root,
  publicDir: false,
  server: { port, strictPort: true, fs: { allow: [dirname(dirname(root))] } },
  // MapLibre finds its worker next to its own module; pre-bundling would move it away.
  optimizeDeps: { exclude: ["maplibre-gl"] },
  plugins: [emptyGlyphs()],
});
