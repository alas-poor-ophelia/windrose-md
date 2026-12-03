#!/usr/bin/env bash
# Clicks the first visible button whose aria-label, title, or text matches LABEL
# (a JavaScript regex), with real pointer events at its center.
#
#   scripts/shakedown/click.sh N 'Map settings'
#
# Real pointer events matter: element.click() skips pointerdown/up, and Windrose
# keeps hidden 0x0 duplicate controls (see the report), which querySelector finds first.
set -euo pipefail
N="$1"; LABEL="$2"
AB="$(dirname "${BASH_SOURCE[0]}")/ab.sh"
js="(()=>{const re=new RegExp($(printf '%s' "$LABEL" | python3 -c 'import json,sys;print(json.dumps(sys.stdin.read()))'));const b=[...document.querySelectorAll('button,[role=button],.clickable-icon')].find(b=>{const r=b.getBoundingClientRect();const t=b.getAttribute('aria-label')||b.title||b.innerText.trim();return r.width>0&&r.height>0&&re.test(t)});if(!b)return '';const r=b.getBoundingClientRect();return Math.round(r.x+r.width/2)+' '+Math.round(r.y+r.height/2)})()"
xy="$("$AB" "$N" eval "$js" | tr -d '"')"
[ -n "$xy" ] || { echo "no visible control matches /$LABEL/" >&2; exit 1; }
read -r x y <<<"$xy"
"$AB" "$N" mouse move "$x" "$y" >/dev/null
"$AB" "$N" mouse down >/dev/null
"$AB" "$N" mouse up >/dev/null
echo "clicked /$LABEL/ at $x,$y"
