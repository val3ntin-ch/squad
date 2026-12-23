#!/bin/bash
# 8 racers x N tasks on one team folder; checks one DISPATCH per task and prints wait percentiles.
set -euo pipefail
N=${1:-200}; FILL=${2:-0}; d=$(mktemp -d); cd "$(dirname "$0")"
awk -v n="$FILL" 'BEGIN { for (i = 1; i <= n; i++) printf "dev-x X-%d NOTE filler line %d\n", i, i }' >"$d/events.log"
for i in 1 2 3 4 5 6 7 8; do node --no-warnings race.mjs "$d" "dev-$i" "$N" >"$d/w$i" & done; sleep 2; : >"$d/go"; wait
grep ' DISPATCH ' "$d/events.log" >"$d/disp"
lines=$(wc -l <"$d/disp"); tasks=$(awk '{print $2}' "$d/disp" | sort -u | wc -l)
dup=$(awk '{print $2}' "$d/disp" | sort | uniq -d | wc -l)
echo "lines=$lines tasks=$tasks doubles=$dup (want $N $N 0)"
cat "$d"/w* | sort -n | awk '{a[NR]=$1; if ($1 > 1) c++} END {printf "lock waits ms: n=%d p50=%.1f p95=%.1f max=%.1f waited>1ms=%d\n", NR, a[int(NR*.5)], a[int(NR*.95)], a[NR], c}'
rm -r "$d"
[ "$lines" -eq "$N" ] && [ "$tasks" -eq "$N" ] && [ "$dup" -eq 0 ]
