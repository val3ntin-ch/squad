#!/bin/bash
# The lock inside Codex's seatbelt sandbox (default profile, team folder as the working directory).
P=$(cd "$(dirname "$0")" && pwd); d=$P/sbx; rm -rf "$d"; mkdir -p "$d"; N=$(command -v node)
sb() { perl -e 'alarm shift; exec @ARGV' "$1" codex sandbox -P :workspace -C "$d" -- "${@:2}"; }
waitheld() { for _ in $(seq 300); do grep -q held "$1" 2>/dev/null && return 0; sleep 0.02; done; echo "no held line in $1"; cat "$1"; return 1; }
echo "== 1 taker inside, lock free"; sb 10 "$N" --no-warnings "$P/taker.mjs" "$d"; echo "rc=$?"
echo "== 2 holder outside, taker inside (want 142)"; node --no-warnings "$P/holder.mjs" "$d" >"$d/h" & hp=$!; waitheld "$d/h"
sb 3 "$N" --no-warnings "$P/taker.mjs" "$d"; echo "rc=$?"; kill -9 $hp; wait $hp 2>/dev/null
echo "== 3 after kill -9, taker inside"; sb 10 "$N" --no-warnings "$P/taker.mjs" "$d"; echo "rc=$?"
echo "== 4 holder inside, killed -9; taker outside"; sb 30 "$N" --no-warnings "$P/holder.mjs" "$d" >"$d/h2" 2>&1 & waitheld "$d/h2"
hp2=$(pgrep -f "holder.mjs $d" | head -1); echo "holder pid=$hp2"; kill -9 "$hp2"; sleep 0.2
perl -e 'alarm 3; exec @ARGV' "$N" --no-warnings "$P/taker.mjs" "$d"; echo "rc=$?"; wait
