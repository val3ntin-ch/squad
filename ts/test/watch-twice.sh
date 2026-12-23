#!/usr/bin/env bash
# Two watches at once (ticket 048d2): bash allows two (the strip, and `squad watch --once`). Both look at the same team
# at the same moment, ROUNDS times, each round on a new copy of a team that needs most ticks at once. Counts every line
# typed into the lead and every notification to the owner that went out more than once in a round.
# Usage: watch-twice.sh [rounds] [ts|bash]. Prints the duplicates by kind; exit 1 when squad-ts sent any twice, or when
# a line or notification that the round needs was not sent at all.
set -euo pipefail
unset ${!HERDR_@} ${!TEAM_@} ${!SQUAD_@}   # a real session's socket or seat must not reach the trial
here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ts="$here/../dist/squad-ts.mjs"; sq="$here/../../bin/squad"
rounds=${1:-10}; who=${2:-ts}
work=$(cd -P "$(mktemp -d)" && pwd); trap 'rm -rf "$work"' EXIT
sed -n "/^cat >\"\$tmp\/bin\/herdr\" <<'EOF'\$/,/^EOF\$/p" "$here/../../test/smoke.sh" | sed '1d;$d' >"$work/herdr"
chmod +x "$work/herdr"
day() { if date -r 0 >/dev/null 2>&1; then date -r "$(( $(date +%s) - $1 * 60 ))" '+%Y-%m-%d %H:%M:%S'; else date -d "@$(( $(date +%s) - $1 * 60 ))" '+%Y-%m-%d %H:%M:%S'; fi; }
dups=0 missing=0
for ((r = 1; r <= rounds; r++)); do
  root="$work/r$r"; mkdir -p "$root/bin" "$root/home" "$root/repo/.team/observer/.notices" "$root/repo/.team/observer/.lead-lines" "$root/repo/.team/observer/.idle"
  cp "$work/herdr" "$root/bin/herdr"
  git init -q "$root/repo"
  printf 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\nseat tester claude tester\n' >"$root/repo/.team/team.conf"
  now=$(date +%s)
  { echo "$(day 60) dev-a T-1 DISPATCH round=1"; echo "$(day 50) dev-a T-1 DONE"; echo "$(day 45) dev-b T-2 DISPATCH round=1"; } >"$root/repo/.team/events.log"
  printf '%s 2 dev-a DONE T-1\n[squad] dev-a DONE T-1\n' "$((now - 3000))" >"$root/repo/.team/observer/.notices/T-1.dev-a"
  printf '[squad] kept\n' >"$root/repo/.team/observer/.lead-lines/1765000001-1-1"
  echo "$((now - 2400))" >"$root/repo/.team/observer/.idle/dev-a"
  [ "$who" = bash ] || ln -s squad-ts "$root/repo/.team/.runtime"
  agents='{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w1:p2"},{"name":"dev-b","agent_status":"blocked","pane_id":"w1:p3"},{"name":"tester","agent_status":"idle","pane_id":"w1:p4"}]}}'
  run() ( cd "$root/repo" && export PATH="$root/bin:$PATH" HOME="$root/home" MOCK_LOG="$root/log" MOCK_AGENTS="$agents" HERDR_ENV=1 NO_COLOR=1
          if [ "$who" = bash ]; then bash "$sq" watch --once; else node "$ts" watch --once; fi >/dev/null 2>&1 || true )
  run & run & wait
  sed -n 's/ sock=.*//; /^herdr agent prompt lead /p; /^herdr notification show /p' "$root/log" | sort | uniq -c | awk '$1 > 1 { $1 = $1 - 1; print }' >"$root/dups"
  n=$(awk '{ s += $1 } END { print s + 0 }' "$root/dups")
  dups=$((dups + n))
  [ "$n" = 0 ] || { echo "round $r: $n sent twice:"; cut -c1-150 "$root/dups"; }
  # and each one went out at least once: two watches that send nothing have no duplicates either
  for want in '^herdr agent prompt lead \[squad\] kept$' '^herdr agent prompt lead \[squad\] dev-a DONE T-1 ' '^herdr agent prompt lead \[squad\] dev-a has had no task ' '^herdr notification show squad: T-1 DONE waits for the lead '; do
    sed 's/ sock=.*//' "$root/log" 2>/dev/null | grep -q "$want" || { echo "round $r: not sent: $want"; missing=$((missing + 1)); }
  done
done
echo "$who: rounds=$rounds duplicates=$dups not sent=$missing"
[ "$missing" = 0 ] && { [ "$who" = bash ] || [ "$dups" = 0 ]; }
