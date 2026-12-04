#!/usr/bin/env bash
# Fetches the Dungeondraft packs for the tiles and tile bundles lanes into ~/shakedown/packs/.
# The packs are licensed assets, so they never live in this repo: WINDROSE_SD_PACKS lists
# them as whitespace-separated name=url pairs, where each url is an Amp file URL that
# `amp files get` can download (a personal Amp environment variable, so every orb gets it).
# Without WINDROSE_SD_PACKS this prints a note and exits 0, and those lanes are skipped. Idempotent.
#
# In a lane, open Settings > Windrose > Add tiles, pick "Dungeondraft pack", then:
#   SD_WINDOW=Settings scripts/shakedown/ab.sh 1 upload 'input[accept=".dungeondraft_pack"]' ~/shakedown/packs/<name>
set -euo pipefail

DEST="$HOME/shakedown/packs"
if [ -z "${WINDROSE_SD_PACKS:-}" ]; then
  echo "WINDROSE_SD_PACKS is not set: no Dungeondraft packs, skip the tiles and tile bundles lanes"
  exit 0
fi
mkdir -p "$DEST"
for pair in $WINDROSE_SD_PACKS; do
  name="${pair%%=*}"; url="${pair#*=}"
  [ -s "$DEST/$name" ] || amp files get "$url" -o "$DEST/$name"
done
ls -l "$DEST"
