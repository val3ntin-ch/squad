#!/bin/bash
# R rounds: a holder takes the lock and is killed with -9; a taker must then get it. Prints stuck count and waits.
set -euo pipefail
R=${1:-50}; d=$(mktemp -d); cd "$(dirname "$0")"; stuck=0; : >"$d/w"
for r in $(seq "$R"); do
  node --no-warnings holder.mjs "$d" >"$d/h" & hp=$!
  until grep -q held "$d/h" 2>/dev/null; do sleep 0.01; done
  kill -9 "$hp"; wait "$hp" 2>/dev/null || true
  if out=$(perl -e 'alarm 5; exec @ARGV' node --no-warnings taker.mjs "$d" 2>&1); then echo "$out" >>"$d/w"; else stuck=$((stuck+1)); fi
done
echo "rounds=$R stuck=$stuck"
sort -n "$d/w" | awk '{a[NR]=$1} END {printf "wait after kill ms: p50=%.1f p95=%.1f max=%.1f\n", a[int(NR*.5)], a[int(NR*.95)], a[NR]}'
rm -r "$d"
[ "$stuck" -eq 0 ]
