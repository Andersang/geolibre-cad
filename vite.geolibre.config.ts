import { defineConfig } from "vite";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { forbidBundledHostLibraries } from "./scripts/forbid-bundled-host-libraries.mjs";

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(rootDir, "src"),
    },
  },
  build: {
    lib: {
      entry: resolve(rootDir, "src/geolibre.ts"),
      formats: ["es"],
      fileName: () => "index.js",
    },
    outDir: "geolibre-plugin/dist",
    emptyOutDir: true,
    rolldownOptions: {
      external: [],
      output: {
        assetFileNames: () => "style.css",
      },
    },
    cssCodeSplit: false,
    sourcemap: false,
    minify: false,
  },
  // Fail the build if deck.gl, luma.gl, maplibre-gl-raster or maplibre-gl-lidar
  // would be bundled: use the host's copy instead (see the README).
  plugins: [forbidBundledHostLibraries() /*, bundlePluginAssets() */],
});
