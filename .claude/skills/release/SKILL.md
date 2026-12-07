---
name: release
description: Automate Windrose standalone plugin release - bump version, build, run the Obsidian store preflight, test, tag, publish via GitHub Actions, then follow the store scan (account dashboard, or the public scorecard) and fix what it flags. Use when preparing a new version of Windrose.
---

# Release Windrose

Guides you through the complete release process for the Windrose standalone Obsidian plugin.

## Prerequisites

Before running this skill:
1. All source changes should be committed
2. Know the new version number (semver; BRAT allows suffixes like `2.0.0-preview`)
3. Changelog for this version should already be written in `CHANGELOG.md`

## Commit Messages

**CRITICAL:** Do NOT include any AI/LLM attribution in commit messages. No "Co-Authored-By: Claude", no "Generated with Claude Code", nothing. Keep commit messages clean and professional.

## Release Process

### Step 1: Extract and Confirm Changelog

1. Read `CHANGELOG.md`
2. Find the changelog section for the version being released
3. Present the extracted changelog to the user for confirmation
4. **Do NOT generate or modify changelog content** - only extract what's already there. Exception: when the user asks you to cut a release that has no entry yet, draft one in the existing style and point them to it in your report

### Step 2: Run Release Pipeline

From the dev root (`C:\Dev\windrose`):

```bash
# Dry run first (builds and tests, but doesn't tag/push)
npm run release:dry

# With version bump:
npm run release -- --bump 2.1.0 --dry-run

# If dry run passes, do the real release:
npm run release

# From a non-main branch (e.g. standalone-conversion):
npm run release -- --allow-branch
```

The release pipeline (`scripts/release/index.ts`) performs these steps:

1. **Bump version** (if `--bump` provided) - updates `manifest.json`, `package.json`, `versions.json` atomically
2. **Check prerequisites** - correct branch, no existing tag, verify gitignore
3. **Build production** - `npm run build:prod` (esbuild minified + SCSS compilation)
3b. **Store preflight** - `scripts/release/storePreflight.ts` (also `bun run preflight:store`): the checks the Obsidian store scorecard runs. Fails the release on any finding:
   - source lint: eslint-plugin-obsidianmd's raw recommended preset, warnings included, run twice: with the pinned plugin (`lint:scanner`) and with `STORE_OBSIDIANMD_VERSION` (0.4.2), the older plugin the store actually runs, cached under `node_modules/.cache` on first use (that first run needs the network). The store does NOT follow new plugin releases: 2.6.2 passed 0.6.0 and failed the store on two findings only 0.4.x reports. `lint:scanner` alone is not the gate
   - CSS: doiuse on the built `styles.css` against the store's Obsidian target, plus any `:has(` selector
   - dependencies: `bun audit`, minus the allowlist in the script (electron, the E2E chassis)
4. **Run tests** - unit tests always run; E2E runs BY DEFAULT (20-30+ min, boots Obsidian) - pass `--skip-e2e` to run unit tests only. Never start an E2E run without the user's explicit go-ahead (root `CLAUDE.md`): ask, or pass `--skip-e2e` and say so
5. **Commit version bump** - only if files changed (manifest.json, package.json, versions.json)
6. **Tag and push** - creates annotated `X.Y.Z` tag (NO v prefix - the Obsidian store requires the tag to exactly match the manifest.json version), pushes branch + tag to origin
7. **Verify release** - polls GitHub for release with correct assets (main.js, styles.css, manifest.json)

Run `bun run preflight:store` before the dry run as well: it is quick, and its findings are cheaper to fix before the version bump. ESLint alone is not enough: obsidianmd lints source only and never sees `styles.css` or the lockfile, and the 2.6.0 scorecard's 39 findings were all CSS and dependency advisories.

### Step 3: Verify Release

After `npm run release` succeeds:
1. Check GitHub Actions for release workflow status
2. Verify the release appears at: https://github.com/alas-poor-ophelia/windrose-md/releases
3. For BRAT users: the release is automatically available once GitHub Actions completes
4. For manual install: download `main.js`, `styles.css`, `manifest.json` from the release

### Step 3b: Watch the Store Scan

Use the account dashboard first. It uses the owner's store session: the `obs_token` cookie from Firefox, or `OBSIDIAN_STORE_TOKEN`. It starts a scan at once and shows every finding as soon as the scan completes, in about 15-20 minutes. Call the script directly, because PowerShell drops `--` after `npm run`:

```bash
npx tsx scripts/release/storeAccount.ts review main --wait  # "Review branch": scan a pushed branch, tag or SHA without a release
npx tsx scripts/release/storeAccount.ts check --wait        # "Check for new releases", once the GitHub release exists
npx tsx scripts/release/storeAccount.ts status              # newest scans and their findings
```

Order: push the branch (with the user's go-ahead, like any push), run `review <branch> --wait` until it exits 0, then release, then `check --wait` once the release workflow has published the GitHub release (before that, the store still sees the old version). `--wait` follows only the scan this run started. When `check` starts none (the release was already scanned, or the store's few-minute cooldown after the last check), it prints "No new scan was started" and follows the newest release scan.

Exit codes: 0 = the scan Completed with no errors or warnings; 1 = it Failed or has errors or warnings (findings listed); 2 = still pending; 3 = no session (sign in at community.obsidian.md in Firefox), an unknown scan state, or the page layout changed.

Without a session, fall back to the public scorecard. The store picks up a GitHub release by itself and rescans it later: 2.6.1 was scanned within half an hour, 2.6.0 within about 10 hours. The scorecard lags the dashboard.

```bash
bun run store:watch                  # version from manifest.json
bun run store:watch -- --json        # machine-readable
```

Exit codes: 0 = store shows the version and Review is 4/4 bars; 1 = shown, fewer than 4 bars (findings listed); 2 = scan pending (store still on another version); 3 = page could not be parsed (the scorecard layout changed: open the page and update `scripts/release/storeWatch.ts`).

With a session, `check --wait` replaces the schedule. Without one, set a thread schedule (`building-schedules` skill) to run `store:watch` every couple of hours until it no longer exits 2, then clear the schedule. On exit 1 from either script:
1. Map each finding to a fix (Store scan gotchas below), fix it, and run `bun run preflight:store` until it passes. If a finding has no local check, add one to `storePreflight.ts` so it cannot recur.
2. Commit, write the patch's changelog entry, and **ask the user before releasing** the patch. Releasing pushes and tags: it always needs the user's go-ahead, even inside the watch loop.
3. Stop and report instead of releasing again when a second patch leaves the same finding: the local check does not match the store's.

Disclosures (network calls, base64) and the "Other" items (vault enumeration, clipboard) are informational: 2.6.1 had both and still scored 4/4.

### Step 4: Merge to Main (when ready)

After the release is verified and any beta testing is complete:

```bash
git checkout main
git merge standalone-conversion --no-edit
git push origin main
```

## Store Scan Gotchas

What the store flags, and the fix that clears it:

| Store finding | Cause | Fix |
|---|---|---|
| Avoid `:has` | any `:has(` selector in `styles.css` | toggle a class from code (`windrose-holds-expanded` in `useUILayout` is the pattern) |
| "multicolumn" partially supported | `column-gap` (doiuse reads it as CSS multi-column) | `gap: 0 Npx` |
| "text-decoration" partially supported | `text-decoration` with a style or color (`underline dotted`) | plain `underline` |
| "css-display-contents" partially supported | `display: contents` | restructure the markup (Almanac facts list) or use flex/block |
| Dependency has a potential vulnerability advisory | `bun audit` advisory in any installed package, dev tooling included | bump within range, or a scoped `overrides` entry; check the consumer still loads (see the `//overrides` note in `package.json`) |
| Source lint warnings/errors | the store's own (older) eslint-plugin-obsidianmd, `STORE_OBSIDIANMD_VERSION` in `storePreflight.ts` | reproduce with `bun run preflight:store`; if it passes there, the store moved: update `STORE_OBSIDIANMD_VERSION` to the version that reports the finding |

New advisories get published against versions already pinned, so a release can fail the dependency scan with an unchanged lockfile; the preflight's `bun audit` catches that.

## Available Flags

| Flag | Effect |
|------|--------|
| `--dry-run` | Build + test only, no commit/tag/push (NOTE: `--bump` still writes the version files under `--dry-run`) |
| `--bump X.Y.Z` | Bump version in manifest.json, package.json, versions.json before building |
| `--skip-tests` | Skip the test step entirely |
| `--skip-e2e` | Skip E2E tests (unit tests only) |
| `--allow-branch` | Allow release from any branch (default: main or release/*) |
| `--skip-preflight` | Skip the store preflight; only with the user's agreement and a stated reason |

## GitHub Actions Workflow

`.github/workflows/release.yml` triggers on:
- **Tag push** matching a bare semver tag (`[0-9]*`; legacy `v*` also matches) (normal flow from `npm run release`)
- **Manual dispatch** with a tag input (fallback)

The workflow:
1. Checks out the tagged commit
2. Installs dependencies (`bun install --frozen-lockfile`; bun.lock is the single lockfile)
3. Builds production bundle (`npm run build:prod`)
4. Verifies `main.js`, `styles.css`, `manifest.json` exist
5. Creates a GitHub Release with those three files attached
6. Auto-marks as prerelease if version contains `-` (e.g. `2.0.0-preview`)

## Release Artifacts

Obsidian Community Plugins require exactly three files:

| File | Source |
|------|--------|
| `main.js` | esbuild production bundle (minified, single file) |
| `styles.css` | SCSS compilation (`sass scss/main.scss styles.css`) |
| `manifest.json` | Plugin metadata (id, version, minAppVersion, author) |

Additionally, `versions.json` maps plugin versions to minimum Obsidian versions for compatibility checking.

## Troubleshooting

### Build Fails

```bash
# Test build independently
npm run build:prod

# Check SCSS compilation
npm run build:css

# Verify outputs
ls -la main.js styles.css
```

### Tag Already Exists

```bash
# Delete local tag
git tag -d X.Y.Z

# Delete remote tag (if pushed)
git push origin :refs/tags/X.Y.Z

# Bump to new version and retry
npm run release -- --bump X.Y.Z+1
```

### GitHub Actions Didn't Trigger

```bash
# Manual dispatch as fallback
gh workflow run release.yml -f tag=X.Y.Z
```

### Tests Fail During Release

Run tests in isolation:
```bash
npm run test:unit                    # Unit tests only
npm run test:e2e                     # E2E tests only
npx vitest run tests/unit/path.ts --config vitest.unit.config.ts  # Single file
```

## Quick Commands

```bash
# Full release
npm run release

# Store preflight only
bun run preflight:store

# Store scan after a release (owner's session), or a branch before tagging
npx tsx scripts/release/storeAccount.ts check --wait
npx tsx scripts/release/storeAccount.ts review <branch> --wait

# Public store scorecard (no session)
bun run store:watch

# Dry run
npm run release:dry

# Bump + release
npm run release -- --bump 2.1.0

# Release from feature branch
npm run release -- --allow-branch

# Skip tests (use sparingly)
npm run release -- --skip-tests

# Build only (no release)
npm run build:prod
```
