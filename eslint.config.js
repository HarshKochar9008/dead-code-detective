import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import sonarjs from "eslint-plugin-sonarjs";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    "**/dist/",
    "coverage/",
    "data/",
    "runs/",
    "data-fakes/",
    "runs-fakes/",
    "docs/",
    "packages/analysis/test/fixtures/",
  ]),
  js.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommendedTypeChecked, sonarjs.configs.recommended],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Wrong about optional values and generics (`node.initializer === node`); the compiler rejects impossible comparisons.
      "sonarjs/different-types-comparison": "off",
    },
  },
  {
    files: ["packages/*/test/**/*.{ts,tsx}"],
    rules: {
      // Tests run the developer's own git, on repositories they make themselves.
      "sonarjs/no-os-command-from-path": "off",
      // Tests pass paths such as /tmp/s1 as hostile input and never write to them.
      "sonarjs/publicly-writable-directories": "off",
    },
  },
);
