/**
 * E2E Test Setup
 *
 * Installs the built standalone plugin into the test vault before tests run.
 * Resets fixture files to clean state.
 */

import { existsSync, mkdirSync, cpSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from "fs";
import path from "path";

const PROJECT_ROOT = path.resolve(__dirname, "../..");
const TEST_VAULT = path.resolve(__dirname, "../fixtures/test-vault");
const FIXTURES_DIR = path.resolve(__dirname, "../fixtures");

const PLUGIN_ID = "windrose-md";
const PLUGIN_FILES = ["main.js", "styles.css", "manifest.json"];
const PLUGIN_TARGET = path.join(TEST_VAULT, ".obsidian", "plugins", PLUGIN_ID);

const CLEAN_FIXTURE = path.join(FIXTURES_DIR, "dungeon-maps-data.clean.json");
const TEST_DATA_DIR = path.join(TEST_VAULT, "_test-data");
const DEV_FIXTURE_TARGET = path.join(TEST_DATA_DIR, "dungeon-maps-data.json");

const GENERATION_TEST_CLEAN = path.join(FIXTURES_DIR, "dungeon-generation-test.clean.md");
const GENERATION_TEST_TARGET = path.join(TEST_VAULT, "_testing/dungeon-generation-test.md");

const WORKSPACE_CLEAN = path.join(FIXTURES_DIR, "workspace.clean.json");
const WORKSPACE_TARGET = path.join(TEST_VAULT, ".obsidian", "workspace.json");

// Tracked vault config files Obsidian rewrites on every boot (layout, ribbon).
// Their committed content is read at setup and written back at teardown, so a
// run leaves the working tree as it found it.
const OBSIDIAN_REWRITES = [WORKSPACE_TARGET, path.join(TEST_VAULT, ".obsidian", "appearance.json")];
const committedConfig = new Map<string, string>();

/**
 * Remove run artifacts the plugin writes into the test vault: rotated data-file
 * backups (`dungeon-maps-data.bak<N>.json`, `.bak-daily.json`) in the plugin's
 * `backups` folder (and legacy copies next to the data file), and Beacon notes (`<label> - Nearby.md`) created at the vault root by
 * the party-pin tests. Left behind they dirty the tree, and a stale backup or
 * note can change what the next run sees.
 */
function cleanRunArtifacts(): void {
  const removed: string[] = [];
  const sweep = (dir: string, match: (name: string) => boolean, label: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!match(name)) continue;
      try {
        unlinkSync(path.join(dir, name));
        removed.push(`${label}${name}`);
      } catch {
        // Ignore: a locked file is retried on the next setup/teardown
      }
    }
  };
  const isBackup = (n: string) => /^dungeon-maps-data\.bak(\d+|-daily)\.json$/.test(n);
  sweep(path.join(PLUGIN_TARGET, "backups"), isBackup, "backups/");
  sweep(TEST_DATA_DIR, isBackup, "_test-data/");
  sweep(TEST_VAULT, (n) => n.endsWith(" - Nearby.md"), "");
  if (removed.length > 0) console.log(`  Removed run artifacts: ${removed.join(", ")}`);
}

export async function setup() {
  console.log("Setting up test vault...");

  for (const file of OBSIDIAN_REWRITES) {
    if (existsSync(file) && !committedConfig.has(file)) committedConfig.set(file, readFileSync(file, "utf8"));
  }

  // Clean up debug screenshots from previous test runs
  // Done at setup (not teardown) so screenshots remain observable after failures
  const screenshotsDir = path.resolve(__dirname, "screenshots");
  if (existsSync(screenshotsDir)) {
    const fs = await import("fs/promises");
    try {
      const files = await fs.readdir(screenshotsDir);
      if (files.length > 0) {
        for (const file of files) {
          await fs.unlink(path.join(screenshotsDir, file));
        }
        console.log(`  Cleaned ${files.length} screenshots from previous run`);
      }
    } catch {
      // Ignore errors
    }
  }

  // Reset the JSON fixture to a clean state before tests run
  if (existsSync(CLEAN_FIXTURE)) {
    if (!existsSync(TEST_DATA_DIR)) {
      mkdirSync(TEST_DATA_DIR, { recursive: true });
    }
    cpSync(CLEAN_FIXTURE, DEV_FIXTURE_TARGET);
    console.log("  Reset: _test-data/dungeon-maps-data.json to clean state");
    cleanRunArtifacts();
  } else {
    throw new Error(`Clean fixture not found at ${CLEAN_FIXTURE} — tests cannot run with stale state`);
  }

  // Reset the generation test file (gets modified by dungeon generation tests)
  if (existsSync(GENERATION_TEST_CLEAN)) {
    cpSync(GENERATION_TEST_CLEAN, GENERATION_TEST_TARGET);
    console.log("  Reset: dungeon-generation-test.md to clean state");
  }

  // Reset workspace.json — every Obsidian boot writes its layout back on exit,
  // and a dirty layout (e.g. left sidedock open) squeezes the editor pane so
  // canvas centers land below the window, silently killing every canvas-click
  // test with "0 cells" assertions (root-caused 2026-07-26).
  if (existsSync(WORKSPACE_CLEAN)) {
    cpSync(WORKSPACE_CLEAN, WORKSPACE_TARGET);
    console.log("  Reset: .obsidian/workspace.json to clean state");
  }

  // Install the standalone plugin into the test vault
  console.log("Installing standalone plugin into test vault...");

  if (!existsSync(PLUGIN_TARGET)) {
    mkdirSync(PLUGIN_TARGET, { recursive: true });
  }

  for (const file of PLUGIN_FILES) {
    const source = path.join(PROJECT_ROOT, file);
    const target = path.join(PLUGIN_TARGET, file);
    if (existsSync(source)) {
      cpSync(source, target);
      console.log(`  Installed: ${file} -> plugins/${PLUGIN_ID}/`);
    } else {
      if (file === "main.js") {
        throw new Error(
          `Built plugin not found at ${source}. Run 'npm run build' before E2E tests.`
        );
      }
      console.warn(`  Plugin file not found: ${source}`);
    }
  }

  // Pin onboardingState to 'done' in the plugin settings so neither the
  // first-run survey nor the What's-New banner appears during tests. The
  // settings data.json is plugin-owned and gitignored — on a fresh clone it
  // is absent, and the map fixture existing would otherwise resolve the
  // state to 'whatsnew' (banner in every test).
  const settingsFile = path.join(PLUGIN_TARGET, "data.json");
  let settings: Record<string, unknown> = {};
  if (existsSync(settingsFile)) {
    try {
      settings = JSON.parse(readFileSync(settingsFile, "utf-8")) as Record<string, unknown>;
    } catch {
      settings = {};
    }
  }
  let settingsChanged = false;
  if (settings.onboardingState !== "done") {
    settings.onboardingState = "done";
    settingsChanged = true;
    console.log("  Pinned: plugin settings onboardingState = 'done'");
  }

  // Register the walls-fixture folder as a tileset so the wall/path strips and
  // the portal (Door_256.png) get scanned into `availableTilesets`. Their
  // ddSourceType metadata lives in the committed windrose-tile-metadata.json;
  // without this folder in tilesetFolders the tiles are never scanned, so the
  // structure-tier depth band never appears (the historical cause of the
  // wall/opening E2E timeouts). Additive — leaves any existing folders intact.
  const folders = Array.isArray(settings.tilesetFolders) ? (settings.tilesetFolders as string[]) : [];
  if (!folders.includes("walls-fixture")) {
    settings.tilesetFolders = [...folders, "walls-fixture"];
    settingsChanged = true;
    console.log("  Registered: tilesetFolders += 'walls-fixture'");
  }

  // Pin one enabled travel pack so the measure card's Travel block renders
  // deterministically from boot (travel-time and unit E2E tests depend on
  // it). Stable ids; March at 300 ft/h gives exact minutes on the default
  // 5 ft/cell grid fixture. Idempotent — matched by pack id.
  const E2E_TRAVEL_PACK = {
    id: "travel-pack-e2e-fixture",
    name: "E2E Pack",
    enabled: true,
    units: [{ id: "unit-e2e-hex", name: "Hex", abbreviation: "hex", factor: 6, baseUnit: "mi" }],
    terrains: [
      { id: "terrain-e2e-forest", name: "Forest", multiplier: 0.5, color: "#2d5a27" },
      { id: "terrain-e2e-road", name: "Road", multiplier: 1.25, color: "#a58d5f" },
    ],
    modes: [{ id: "mode-e2e-march", name: "March", distance: 300, unit: { type: "standard", unit: "ft" }, timeValue: 1, timeUnit: "hours" }],
    allowances: [{ id: "allow-e2e-normal", name: "Normal pace", timeValue: 8, timeUnit: "hours" }],
  };
  const packs = Array.isArray(settings.travelPacks) ? (settings.travelPacks as { id: string }[]) : [];
  if (!packs.some(p => p.id === E2E_TRAVEL_PACK.id)) {
    settings.travelPacks = [...packs, E2E_TRAVEL_PACK];
    settingsChanged = true;
    console.log("  Pinned: travel pack 'E2E Pack' in plugin settings");
  }

  if (settingsChanged) {
    writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  }

  console.log("Test vault setup complete.");
}

export async function teardown() {
  console.log("Cleaning up test artifacts...");

  // Reset fixture to prevent accumulation
  if (existsSync(CLEAN_FIXTURE) && existsSync(TEST_DATA_DIR)) {
    cpSync(CLEAN_FIXTURE, DEV_FIXTURE_TARGET);
    console.log("  Reset: _test-data/dungeon-maps-data.json to clean state");
  }
  cleanRunArtifacts();
  for (const [file, content] of committedConfig) writeFileSync(file, content);

  // Clean up obsidian-test-* temp directories created by obsidian-testing-framework
  const os = await import("os");
  const fs = await import("fs/promises");

  const tempDir = os.tmpdir();

  try {
    const entries = await fs.readdir(tempDir);
    const testDirs = entries.filter(name => name.startsWith("obsidian-test-"));

    if (testDirs.length > 0) {
      console.log(`  Found ${testDirs.length} obsidian-test-* directories to clean`);

      for (const dir of testDirs) {
        const fullPath = path.join(tempDir, dir);
        try {
          await fs.rm(fullPath, { recursive: true, force: true });
        } catch {
          // Ignore errors for individual directories (may be in use)
        }
      }
      console.log("  Cleanup complete");
    }
  } catch (e) {
    console.warn("  Cleanup warning:", e);
  }
}
