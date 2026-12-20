import js from "@eslint/js";
import globals from "globals";
import tsdoc from "eslint-plugin-tsdoc";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "geolibre-plugin/**",
      "coverage/**",
      "node_modules/**",
      "docs/**",
      "playwright-report/**",
      "test-results/**",
      "tmp/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    files: ["**/*.ts"],
    plugins: { tsdoc },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "tsdoc/syntax": "error",
      "@typescript-eslint/naming-convention": [
        "error",
        { selector: "default", format: ["camelCase"], leadingUnderscore: "allow" },
        { selector: "variable", format: ["camelCase", "UPPER_CASE", "PascalCase"] },
        { selector: "typeLike", format: ["PascalCase"] },
        { selector: "enumMember", format: ["UPPER_CASE", "PascalCase"] },
        { selector: "property", format: null },
        { selector: "import", format: null },
      ],
    },
  },
  {
    // The host contract is vendored from the template and uses `void` in callback unions.
    files: ["src/lib/geolibre/host-api.ts"],
    rules: { "@typescript-eslint/no-invalid-void-type": "off" },
  },
  {
    // Pure core: no host, UI or DOM dependencies.
    files: ["src/core/**/*.ts"],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "no-restricted-globals": [
        "error",
        ...Object.keys(globals.browser).filter((name) => !(name in globals.node)),
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/host/**", "**/ui/**", "**/lib/geolibre/**"],
              message: "src/core must not import from host, ui or the GeoLibre host API.",
            },
          ],
        },
      ],
    },
  },
  {
    // Node helper scripts and JS config files (not type-checked).
    files: ["**/*.{js,mjs,cjs,mts}"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node },
    },
  },
);
