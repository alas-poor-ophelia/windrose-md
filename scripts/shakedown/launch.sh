#!/usr/bin/env bash
# Boots a disposable Obsidian instance with the freshly built Windrose plugin,
# under its own Xvfb display, with Chrome DevTools on a port agent-browser can attach to.
#
#   scripts/shakedown/launch.sh [instance-number]   (default 1)
#
# Instance N uses display :(90+N), CDP port 9300+N (9223-9225 are taken by Amp in orbs), and ~/shakedown/N/{vault,config}.
# Re-running wipes that instance's vault so every run starts from a known state.
set -euo pipefail

N="${1:-1}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# PLUGIN_DIR: where main.js/styles.css/manifest.json come from (default: this checkout), e.g. a worktree of an older tag.
PLUGIN_DIR="${PLUGIN_DIR:-$REPO}"
ROOT="$HOME/shakedown/$N"
VAULT="$ROOT/vault"
CONFIG="$ROOT/config"
DISPLAY_NUM=$((90 + N))
PORT=$((9300 + N))
OBSIDIAN=/opt/obsidian/obsidian

[ -x "$OBSIDIAN" ] || { echo "Obsidian missing: run scripts/shakedown/install.sh" >&2; exit 1; }
[ -f "$PLUGIN_DIR/main.js" ] || { echo "Build the plugin first: bun run build" >&2; exit 1; }

pkill -f -- "--remote-debugging-port=$PORT" 2>/dev/null || true
pkill -f -- "Xvfb :$DISPLAY_NUM" 2>/dev/null || true
sleep 1

rm -rf "$ROOT"
mkdir -p "$VAULT/.obsidian/plugins/windrose-md" "$CONFIG"
cp -f "$PLUGIN_DIR"/{main.js,styles.css,manifest.json} "$VAULT/.obsidian/plugins/windrose-md/"
cp -rf "$REPO/scripts/shakedown/vault/." "$VAULT/"
echo '["windrose-md"]' > "$VAULT/.obsidian/community-plugins.json"
# Skip the first-run survey unless SD_ONBOARDING=1 (the onboarding lane tests it).
[ "${SD_ONBOARDING:-0}" = 1 ] || echo '{"onboardingState":"done"}' > "$VAULT/.obsidian/plugins/windrose-md/data.json"

HASH=shakedown$N
printf '{"vaults":{"%s":{"path":"%s","ts":%s,"open":true}}}' "$HASH" "$VAULT" "$(date +%s000)" > "$CONFIG/obsidian.json"
echo '{}' > "$CONFIG/$HASH.json"

Xvfb ":$DISPLAY_NUM" -screen 0 1600x1000x24 -nolisten tcp >"$ROOT/xvfb.log" 2>&1 &
sleep 1
DISPLAY=":$DISPLAY_NUM" "$OBSIDIAN" --no-sandbox --disable-gpu \
  --remote-debugging-port="$PORT" --user-data-dir="$CONFIG" \
  "obsidian://open?vault=$HASH" >"$ROOT/obsidian.log" 2>&1 &

for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:$PORT/json/version" >/dev/null && break
  sleep 1
done
curl -sf "http://127.0.0.1:$PORT/json/version" >/dev/null || { echo "Obsidian did not open CDP on $PORT; see $ROOT/obsidian.log" >&2; exit 1; }

# Accept the first-open "Trust author and enable plugins" prompt, close the settings
# modal it opens, and size the window to a typical laptop viewport.
AB="$REPO/scripts/shakedown/ab.sh $N"
for _ in $(seq 1 30); do
  $AB eval '!!document.querySelector(".modal button")' 2>/dev/null | grep -q true && break
  sleep 1
done
$AB eval '(()=>{const b=[...document.querySelectorAll(".modal button")].find(b=>/Trust author/.test(b.innerText)); b?.click(); return !!b})()' >/dev/null
for _ in $(seq 1 30); do
  $AB eval '!!window.app?.plugins?.plugins?.["windrose-md"]' 2>/dev/null | grep -q true && break
  sleep 1
done
$AB eval '(()=>{document.querySelectorAll(".modal-close-button").forEach(b=>b.click()); require("@electron/remote").getCurrentWindow().setBounds({x:0,y:0,width:1440,height:960}); return true})()' >/dev/null
$AB eval '!!window.app.plugins.plugins["windrose-md"]' | grep -q true || { echo "Windrose did not load; see $ROOT/obsidian.log" >&2; exit 1; }
echo "Obsidian instance $N: display :$DISPLAY_NUM, CDP port $PORT, vault $VAULT"
echo "Drive it: scripts/shakedown/ab.sh $N <agent-browser command>"
