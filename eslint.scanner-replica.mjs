// Scanner-replica lint config: the RAW eslint-plugin-obsidianmd recommended
// preset with NO local rule customizations, approximating what the Obsidian
// store scan runs. Local gate opt-outs and option-tuning deliberately absent.
// Not part of npm run lint — invoke explicitly:
//   npx eslint --config eslint.scanner-replica.mjs "src/**/*.{ts,tsx}"
// SCANNER_OBSIDIANMD names another copy of the plugin (its dist/lib/index.js).
// scripts/release/storePreflight.ts sets it to the version the store runs,
// which is older than the pinned one.
import { pathToFileURL } from "node:url";
import tsparser from "@typescript-eslint/parser";

const storeCopy = process.env.SCANNER_OBSIDIANMD;
const { default: obsidianmd } = await import(
  storeCopy ? pathToFileURL(storeCopy).href : "eslint-plugin-obsidianmd"
);

export default [
  ...obsidianmd.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        ecmaVersion: 2022,
        sourceType: "module",
        ecmaFeatures: { jsx: true }
      }
    }
  },
  // 0.4.x's no-unsupported-api crashes on this repo (semver given an object);
  // the store reported nothing from it.
  ...(storeCopy ? [{ rules: { "obsidianmd/no-unsupported-api": "off" } }] : []),
  { ignores: ["node_modules/**", "main.js", "**/*.json", "**/*.mjs"] }
];
