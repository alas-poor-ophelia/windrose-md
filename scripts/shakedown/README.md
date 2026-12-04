# Pre-release shakedown

An agent (or a person) boots a throwaway Obsidian with the freshly built plugin, clicks
through Windrose the way a user would, and writes down anything broken or janky, with
screenshots. It complements the E2E suite: E2E checks known behavior; the shakedown looks
for what nobody wrote a test for, especially how things look and feel.

## Setup (once per orb, about 2 minutes)

```bash
bash scripts/shakedown/install.sh   # Xvfb + Obsidian (Linux tarball) under /opt/obsidian
bun run build                       # main.js + styles.css for this checkout
```

## Boot an instance

```bash
bash scripts/shakedown/launch.sh 1                 # instance 1: display :91, CDP port 9301
SD_ONBOARDING=1 bash scripts/shakedown/launch.sh 2 # keep the first-run survey
PLUGIN_DIR=/tmp/wr-242 bash scripts/shakedown/launch.sh 3   # an older build, for "is this a regression?"
```

Each launch wipes `~/shakedown/N/` and starts from `scripts/shakedown/vault/` (a grid note, a
hex note, a map inside a callout, a lore note to link, an empty scratch note). The window
is 1440x960, light theme. One instance uses about 700 MB of RAM, so an a1.small orb holds
two and an a1.medium holds four. On an a1.small, run four lanes as two waves of two.

## Drive it

```bash
S=scripts/shakedown/ab.sh                     # agent-browser bound to instance N's window
$S 1 screenshot "$PWD/.amp/in/artifacts/shakedown/x.png"
$S 1 eval 'app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath("Maps/Hex world.md"))'
scripts/shakedown/click.sh 1 '^Map settings$' # click a visible control by label, real pointer events
$S 1 mouse move 640 460; $S 1 mouse down; $S 1 mouse move 700 460; $S 1 mouse up   # drag
SD_WINDOW=Settings $S 1 screenshot ...        # Obsidian 1.15 opens Settings in its own window
node scripts/shakedown/wheel.mjs 1 700 500 -100 3   # 3 wheel notches up at 700,500 (zoom in)
```

`agent-browser mouse wheel` always fires at (0,0), so use `wheel.mjs` for wheel zoom and scroll.

Rules learned the hard way:

- Use real mouse events (`mouse move/down/up`, `click.sh`), not `element.click()`. Windrose
  keeps a hidden 0x0 copy of every map control (see "two instances per note" in the run-1
  report), and a querySelector usually finds the hidden one first.
- Move the pointer in small steps (about 10 px) when painting; big jumps skip cells because a
  real pointer never jumps.
- Read saved state from disk to confirm a save, not from the screen:
  `require("fs").readFileSync(app.vault.adapter.basePath + "/windrose-md-data.json")`.
- Hook `console.warn`/`console.error` into `window.__sdErr` after every reload and read it at
  the end of each flow; Windrose's save guards only warn.
- Look at every screenshot. Crop and place before/after side by side with `magick ... +append`
  when the difference is small.
- `app.emulateMobile(true)` plus a 400x860 window gives the phone layout;
  `app.changeTheme("obsidian")` gives dark theme.

## What to cover

Start with what changed since the last release tag (`gh release view <tag>` for the notes,
`git log <tag>..HEAD`), then the core flows. Split into lanes when running in parallel:

1. **First run and settings**: onboarding survey (every step, Back, Skip), the Windrose
   settings tab and each sub-page, Features toggles hiding and showing tools.
2. **Grid core**: draw, rectangle, erase, edges, walls, objects, note pins, text labels,
   undo/redo by button and keyboard, layers, fog, measure; then persistence across
   `app:reload`, across Live Preview ↔ Reading toggles, and across two panes of one note.
3. **Hex core**: painting, regions, outlines, sub-maps, coordinates, detail levels (enable,
   jump levels, paint at depth, zoom out, undo per level, export).
4. **Views and output**: full-pane view and map picker, random dungeon (command and die
   button), export dialog and the written PNG, beacons, shape overlays, map inside a callout.
5. **Assets**: tiles, tile bundles (needs a Dungeondraft pack in the vault), weather (needs
   the U+13080 plugin).
6. **Form factors and themes**: phone emulation, narrow pane, dark theme, a community theme.

For each lane check that it works, then how it looks and feels: alignment, spacing, clipped
or overflowing text, focus and hover states, dialogs jumping, controls drawn over other
controls, wording.

## Report

One document per run, grouped by severity, real bugs separate from polish nits. Each entry
gets the build, steps, expected vs actual, and a cropped screenshot. Note whether a bug
reproduces on the previous release (`PLUGIN_DIR` with a worktree of the tag).
