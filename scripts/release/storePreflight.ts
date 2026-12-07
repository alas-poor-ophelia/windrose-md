#!/usr/bin/env npx tsx
/**
 * Obsidian store preflight: the checks the community store's scorecard runs on
 * a release, run locally BEFORE tagging, so a release cannot reach the store
 * with findings we already know how to catch.
 *
 *   1. Source lint    eslint-plugin-obsidianmd's raw recommended preset
 *                     (lint:scanner), run twice: with the pinned plugin, and with
 *                     STORE_OBSIDIANMD_VERSION, the older version the store runs.
 *                     Also warns when a newer plugin is published.
 *   2. CSS            doiuse on the built styles.css (the store's "Unexpected
 *                     browser feature" warnings: column-gap reads as multicolumn,
 *                     text-decoration styles, display: contents), plus :has(),
 *                     which the store reports separately.
 *   3. Dependencies   bun audit (the store's "Dependency has a potential
 *                     vulnerability advisory" warnings), minus AUDIT_ALLOWLIST.
 *
 * ESLint covers source only; it never sees styles.css or the lockfile, which is
 * why all three are needed.
 *
 * Usage:
 *   bun run preflight:store              # all checks; exit 1 on any failure
 *   (also run by scripts/release/index.ts after the build; --skip-preflight skips it)
 */

import { execSync, spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import * as path from "path";
import postcss from "postcss";
import doiuse from "doiuse";

const DEV_ROOT = path.resolve(import.meta.dirname, "../..");

/**
 * Browser the store's CSS scan targets. Its warnings name "Obsidian 1.11.4"
 * (Electron 39, Chromium 142); doiuse with this target reproduced the store's
 * 2.6.0 findings line for line.
 */
const STORE_CSS_BROWSER = "Chrome 142";

/**
 * Packages whose advisories the store does not report, and why. Keep this short:
 * every entry hides real advisories from the gate.
 */
const AUDIT_ALLOWLIST: Record<string, string> = {
  electron:
    "E2E chassis only (obsidian-testing-framework runs Obsidian's app.asar on npm electron); " +
    "never ships, and the store scorecard has not listed it",
};

interface CheckResult {
  name: string;
  ok: boolean;
  lines: string[];
  warnings?: string[];
}

/**
 * The eslint-plugin-obsidianmd version the store's scan runs. It is NOT the
 * newest: 2.6.2 failed the store on a setCssProps call with quoted standard
 * property names and on a require() import. 0.6.0 (pinned) reports neither;
 * 0.4.2 reports exactly those two. Both versions are run, since the pinned one
 * has rules the store may adopt. Change this only on evidence from a store scan.
 */
const STORE_OBSIDIANMD_VERSION = "0.4.2";

function run(cmd: string, args: string[], cwd: string): string {
  const res = spawnSync(cmd, args, { cwd, encoding: "utf-8", shell: process.platform === "win32" });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${res.stdout ?? ""}${res.stderr ?? ""}`);
  return (res.stdout ?? "").trim();
}

/** Installs the store's plugin version under node_modules/.cache on first use; returns its entry file. */
function storePluginCopy(): string {
  const dir = path.join(DEV_ROOT, "node_modules/.cache/obsidianmd-store", STORE_OBSIDIANMD_VERSION);
  const entry = path.join(dir, "package/dist/lib/index.js");
  const ready = path.join(dir, ".ready");
  if (existsSync(ready)) return entry;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const packed = run("npm", ["pack", `eslint-plugin-obsidianmd@${STORE_OBSIDIANMD_VERSION}`, "--silent"], dir);
  const tgz = packed.split(/\r?\n/).reverse().find(l => l.trim().endsWith(".tgz"))?.trim() ?? "";
  run("tar", ["-xzf", tgz], dir);
  run("bun", ["install", "--ignore-scripts"], path.join(dir, "package"));
  // Its own TypeScript 5.4 crashes typescript-eslint rules on this repo; the root copy is used instead.
  rmSync(path.join(dir, "package/node_modules/typescript"), { recursive: true, force: true });
  writeFileSync(ready, "");
  return entry;
}

function lintWithReplica(pluginEntry?: string): { ok: boolean; lines: string[] } {
  const res = spawnSync(
    "npx",
    ["eslint", "--config", "eslint.scanner-replica.mjs", "--max-warnings", "0", "src/**/*.ts", "src/**/*.tsx"],
    {
      cwd: DEV_ROOT, encoding: "utf-8", shell: process.platform === "win32",
      env: pluginEntry == null ? process.env : { ...process.env, SCANNER_OBSIDIANMD: pluginEntry },
    }
  );
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}${res.error != null ? String(res.error) : ""}`.trim();
  return { ok: res.status === 0, lines: res.status === 0 ? [] : out.split("\n").slice(-40) };
}

function checkStoreVersionLint(): CheckResult {
  const name = `Source lint (obsidianmd ${STORE_OBSIDIANMD_VERSION}, the store's version)`;
  try {
    return { name, ...lintWithReplica(storePluginCopy()) };
  } catch (err) {
    return { name, ok: false, lines: [String(err)] };
  }
}

function checkSourceLint(): CheckResult {
  const warnings: string[] = [];
  const { ok, lines } = lintWithReplica();

  // The store does not follow new plugin releases (see STORE_OBSIDIANMD_VERSION),
  // but a newer plugin's rules show what it may adopt.
  try {
    const installed = JSON.parse(
      readFileSync(path.join(DEV_ROOT, "node_modules/eslint-plugin-obsidianmd/package.json"), "utf-8")
    ).version as string;
    const latest = execSync("npm view eslint-plugin-obsidianmd version", {
      cwd: DEV_ROOT, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (latest !== "" && latest !== installed) {
      warnings.push(`eslint-plugin-obsidianmd ${installed} is installed; ${latest} is published. Bump it and re-run to see rules the store may adopt.`);
    }
  } catch {
    warnings.push("Could not check the published eslint-plugin-obsidianmd version (offline?).");
  }
  return { name: "Source lint (obsidianmd recommended, pinned version)", ok, lines, warnings };
}

async function checkCss(): Promise<CheckResult> {
  const file = path.join(DEV_ROOT, "styles.css");
  const css = readFileSync(file, "utf-8");
  const lines: string[] = [];

  await postcss([
    doiuse({
      browsers: [STORE_CSS_BROWSER],
      onFeatureUsage: (usage: { feature: string; usage: { source?: { start?: { line: number } } } }) => {
        lines.push(`styles.css:${usage.usage.source?.start?.line ?? "?"}  ${usage.feature} (partially supported by the store's Obsidian target)`);
      },
    }),
  ]).process(css, { from: file });

  // :has() is reported by the store as a performance warning, not by doiuse.
  const root = postcss.parse(css, { from: file });
  root.walkRules(rule => {
    if (rule.selector.includes(":has(")) {
      lines.push(`styles.css:${rule.source?.start?.line ?? "?"}  :has() selector (the store flags it: broad selector invalidation)`);
    }
  });

  return { name: "CSS (doiuse + :has)", ok: lines.length === 0, lines };
}

function checkDependencies(): CheckResult {
  const res = spawnSync("bun", ["audit", "--json"], {
    cwd: DEV_ROOT, encoding: "utf-8", shell: process.platform === "win32",
  });
  const lines: string[] = [];
  const warnings: string[] = [];
  let report: Record<string, Array<{ url: string; title: string; severity: string; vulnerable_versions: string }>>;
  try {
    report = JSON.parse(res.stdout || "{}");
  } catch {
    return { name: "Dependencies (bun audit)", ok: false, lines: [`bun audit returned unreadable output:\n${res.stdout}${res.stderr}`] };
  }
  for (const [pkg, advisories] of Object.entries(report)) {
    if (pkg in AUDIT_ALLOWLIST) {
      warnings.push(`${pkg}: ${advisories.length} advisories allowlisted (${AUDIT_ALLOWLIST[pkg]})`);
      continue;
    }
    for (const a of advisories) {
      lines.push(`${pkg}  ${a.severity}: ${a.title} (${a.vulnerable_versions}) ${a.url}`);
    }
  }
  return { name: "Dependencies (bun audit)", ok: lines.length === 0, lines, warnings };
}

/** Runs every check, prints a report, and returns whether all passed. */
async function runStorePreflight(): Promise<boolean> {
  console.log("Store preflight (the Obsidian store scorecard's checks)...\n");
  const results = [checkSourceLint(), checkStoreVersionLint(), await checkCss(), checkDependencies()];
  for (const r of results) {
    console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}`);
    for (const l of r.lines) console.log(`        ${l}`);
    for (const w of r.warnings ?? []) console.log(`        warning: ${w}`);
  }
  console.log("");
  return results.every(r => r.ok);
}

export { runStorePreflight };

if (process.argv[1] != null && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  runStorePreflight().then(ok => process.exit(ok ? 0 : 1), err => {
    console.error(err);
    process.exit(1);
  });
}
