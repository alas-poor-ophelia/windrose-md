#!/usr/bin/env bash
# Installs what the shakedown needs on a Linux orb: Xvfb, Electron's shared libraries,
# and Obsidian's Linux build under /opt/obsidian. Idempotent.
set -euo pipefail

VERSION="${OBSIDIAN_VERSION:-$(curl -fsSL https://api.github.com/repos/obsidianmd/obsidian-releases/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')}"

if ! command -v Xvfb >/dev/null; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb x11-utils libnss3 libgbm1 libasound2t64 libgtk-3-0 libxss1 libsecret-1-0
fi

if [ "$(cat /opt/obsidian/.version 2>/dev/null)" != "$VERSION" ]; then
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/obsidian.tar.gz" "https://github.com/obsidianmd/obsidian-releases/releases/download/v$VERSION/obsidian-$VERSION.tar.gz"
  sudo rm -rf /opt/obsidian && sudo mkdir -p /opt/obsidian
  sudo tar -xzf "$tmp/obsidian.tar.gz" -C /opt/obsidian --strip-components=1
  echo "$VERSION" | sudo tee /opt/obsidian/.version >/dev/null
  rm -rf "$tmp"
fi
echo "Obsidian $VERSION at /opt/obsidian"
