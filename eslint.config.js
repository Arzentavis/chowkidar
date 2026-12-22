import js from "@eslint/js";
import sonarjs from "eslint-plugin-sonarjs";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "coverage/", "runs/", ".omega/", "node_modules/"] },
  js.configs.recommended,
  sonarjs.configs.recommended,
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname } }
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly" } }
  },
  {
    files: ["tests/**/*.ts"],
    rules: {
      // node:test returns promises from describe/it that the runner itself awaits.
      "@typescript-eslint/no-floating-promises": "off",
      // The git tests drive the developer's own git, wherever it is installed.
      "sonarjs/no-os-command-from-path": "off"
    }
  }
);
