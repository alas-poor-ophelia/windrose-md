#!/usr/bin/env bash
# agent-browser bound to shakedown instance N's Obsidian window.
#
#   scripts/shakedown/ab.sh N <agent-browser command...>
#   scripts/shakedown/ab.sh 1 screenshot "$PWD/.amp/in/artifacts/shakedown/x.png"
#
# Obsidian exposes a second about:blank target that agent-browser may select after
# a reload, so this re-selects the app://obsidian.md window before every command.
# Obsidian 1.15 opens Settings in its own window: SD_WINDOW=Settings targets it.
set -euo pipefail
N="$1"; shift
PORT=$((9300 + N))
AB=(agent-browser --session "sd$N" --cdp "$PORT")
pattern="${SD_WINDOW:+\] $SD_WINDOW - }"
tab="$("${AB[@]}" tab list 2>/dev/null | grep -- "${pattern:-app://obsidian.md}" | head -1 | sed -E 's/.*\[(t[0-9]+)\].*/\1/')"
if [ -n "$tab" ] && ! "${AB[@]}" tab list 2>/dev/null | grep -q "→ \[$tab\]"; then
  "${AB[@]}" tab "$tab" >/dev/null
fi
exec "${AB[@]}" "$@"
