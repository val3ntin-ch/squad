#!/usr/bin/env bash
# The watch's kill test (ticket 048d2): `squad-ts watch --once` killed with -9 at each of its herdr calls, K = 1, 2, ...
# until a look ends by itself, on a team that needs most ticks at once; then one look that is not killed. The same two
# looks with no kill are the reference. Pass, for every K: every line to the lead and every notification of the
# reference went out (never not at all), none more than twice (told twice at worst), and the watch's lock is free.
set -euo pipefail
unset ${!HERDR_@} ${!TEAM_@} ${!SQUAD_@}   # a real session's socket or seat must not reach the trial
here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ts="$here/../dist/squad-ts.mjs"
work=$(cd -P "$(mktemp -d)" && pwd); trap 'rm -rf "$work"' EXIT
sed -n "/^cat >\"\$tmp\/bin\/herdr\" <<'EOF'\$/,/^EOF\$/p" "$here/../../test/smoke.sh" | sed '1d;$d' >"$work/herdr-real"
chmod +x "$work/herdr-real"
day() { if date -r 0 >/dev/null 2>&1; then date -r "$(( $(date +%s) - $1 * 60 ))" '+%Y-%m-%d %H:%M:%S'; else date -d "@$(( $(date +%s) - $1 * 60 ))" '+%Y-%m-%d %H:%M:%S'; fi; }
agents='{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w1:p2"},{"name":"dev-b","agent_status":"blocked","pane_id":"w1:p3"},{"name":"tester","agent_status":"idle","pane_id":"w1:p4"}]}}'

team() { # <root> <kill at call K, 0: never>
  local root=$1 k=$2 now; now=$(date +%s)
  mkdir -p "$root/bin" "$root/home" "$root/repo/.team/observer/.notices" "$root/repo/.team/observer/.lead-lines" "$root/repo/.team/observer/.idle"
  cat >"$root/bin/herdr" <<EOF
#!/usr/bin/env bash
n=\$(( \$(cat "$root/calls" 2>/dev/null || echo 0) + 1 )); echo "\$n" >"$root/calls"
if [ "\$n" = "$k" ]; then echo "killed at call $k: herdr \$*" >>"$root/killed"; kill -9 "\$PPID"; exit 1; fi
exec "$work/herdr-real" "\$@"
EOF
  chmod +x "$root/bin/herdr"
  git init -q "$root/repo"
  printf 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\nseat tester claude tester\n' >"$root/repo/.team/team.conf"
  { echo "$(day 60) dev-a T-1 DISPATCH round=1"; echo "$(day 50) dev-a T-1 DONE"; echo "$(day 45) dev-b T-2 DISPATCH round=1"
    echo "$(day 40) dev-b T-3 DISPATCH_QUEUED sending id=1-1 intent=dispatch"; } >"$root/repo/.team/events.log"
  printf '%s 2 dev-a DONE T-1\n[squad] dev-a DONE T-1\n' "$((now - 3000))" >"$root/repo/.team/observer/.notices/T-1.dev-a"
  printf '[squad] kept\n' >"$root/repo/.team/observer/.lead-lines/1765000001-1-1"
  echo "$((now - 2400))" >"$root/repo/.team/observer/.idle/dev-a"
  mkdir -p "$root/repo/.team/seats/dev-a.pending"   # a queued request whose waiter is gone: the lead is told
  printf 'squad-request 1\0dev-a\0T-4\0' >"$root/repo/.team/seats/dev-a.pending/21765000000000000000-999999-T-4"
  echo "$(day 30) dev-a T-4 DISPATCH_QUEUED queue" >>"$root/repo/.team/events.log"
  ln -s squad-ts "$root/repo/.team/.runtime"
}
look() ( cd "$1/repo" && export PATH="$1/bin:$PATH" HOME="$1/home" MOCK_LOG="$1/log" MOCK_AGENTS="$agents" HERDR_ENV=1 NO_COLOR=1
         node "$ts" watch --once >/dev/null 2>&1 || true )
sent() { sed -n 's/ sock=.*//; /^herdr agent prompt lead /p; /^herdr notification show /p' "$1/log" 2>/dev/null | sed 's/[0-9][0-9]* min/N min/g; s/[0-9][0-9]:[0-9][0-9]/HH:MM/g' | sort; }

ref="$work/ref"; team "$ref" 0; look "$ref"; look "$ref"
sent "$ref" | uniq >"$work/want"
[ -s "$work/want" ] || { echo "the reference sent nothing"; exit 1; }
fails=0
for ((k = 1; ; k++)); do
  root="$work/k$k"; team "$root" "$k"; look "$root" 2>/dev/null   # bash reports the kill on stderr
  killed=$(cat "$root/killed" 2>/dev/null || true)
  echo 1000000 >"$root/calls"   # the next look is not killed
  look "$root"
  sent "$root" | uniq | comm -23 "$work/want" - >"$root/missing"; missing=$(wc -l <"$root/missing" | tr -d ' ')
  thrice=$(sent "$root" | uniq -c | awk '$1 > 2' | wc -l | tr -d ' ')
  lock=0; [ ! -e "$root/repo/.team/observer/.watch.lock" ] || lock=1
  printf 'K=%-3s %-60s missing=%s thrice=%s lock=%s\n' "$k" "$(printf '%s' "${killed:-(not killed)}" | sed 's/^killed at call [0-9]*: //' | cut -c1-60)" "$missing" "$thrice" "$lock"
  [ "$missing" = 0 ] || cut -c1-160 "$root/missing" | sed 's/^/      missing: /'
  [ "$missing" = 0 ] && [ "$thrice" = 0 ] && [ "$lock" = 0 ] || fails=$((fails + 1))
  [ -n "$killed" ] || break   # this look ended by itself: every call before it was a kill point
done
echo "kill points=$((k - 1)) failures=$fails (want 0)"
[ "$fails" = 0 ] && [ "$k" -gt 5 ]
