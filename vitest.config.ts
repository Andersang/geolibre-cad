import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = dirname(fileURLToPath(import.meta.url));
const alias = { "@": resolve(root, "src") };

export default defineConfig({
  test: {
    globals: false,
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          // Files under tests/ui/** opt in to jsdom with a `// @vitest-environment jsdom` docblock.
          environment: "node",
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/roundtrip/**", "node_modules/**"],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "roundtrip",
          environment: "node",
          include: ["tests/roundtrip/**/*.test.ts"],
          testTimeout: 30000,
        },
      },
    ],
  },
});
