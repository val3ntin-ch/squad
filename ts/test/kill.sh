#!/usr/bin/env bash
# The kill test of ticket 048b: `squad-ts dispatch` killed with -9 at each of its steps. A wrapper in front of the smoke
# test's herdr stand-in counts herdr's calls and kills the dispatch at call K, for K = 1, 2, ... until a dispatch ends
# by itself. Each kill falls at a step: before the intent, after it, after the clear, during the task prompt (after the
# DISPATCH line), during the wait for the start. Then the watch's intents_tick (bash's, sourced from bin/squad: the
# TypeScript watch is 048d) runs once on the same team.
# Pass, for every K: nothing was typed for the task without its DISPATCH line (0 lost), and no intent is left open.
set -euo pipefail
here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ts="$here/../dist/squad-ts.mjs"
work=$(cd -P "$(mktemp -d)" && pwd); trap 'rm -rf "$work"' EXIT
sed -n "/^cat >\"\$tmp\/bin\/herdr\" <<'EOF'\$/,/^EOF\$/p" "$here/../../test/smoke.sh" | sed '1d;$d' >"$work/herdr-real"
chmod +x "$work/herdr-real"
sed '/^cmd=\${1:-help}/,$d' "$here/../../bin/squad" >"$work/squad-lib"
fails=0
for ((k = 1; ; k++)); do
  root="$work/k$k"; mkdir -p "$root/bin" "$root/home" "$root/repo/.team"
  cat >"$root/bin/herdr" <<EOF
#!/usr/bin/env bash
n=\$(( \$(cat "$root/calls" 2>/dev/null || echo 0) + 1 )); echo "\$n" >"$root/calls"
if [ "\$n" = "$k" ]; then echo "killed at call $k: herdr \$*" >>"$root/log"; kill -9 "\$PPID"; exit 1; fi
exec "$work/herdr-real" "\$@"
EOF
  chmod +x "$root/bin/herdr"
  git init -q "$root/repo"
  printf 'seat lead claude lead\nseat dev-a claude dev\n' >"$root/repo/.team/team.conf"
  : >"$root/repo/.team/events.log"
  ln -s squad-ts "$root/repo/.team/.runtime"   # decision 3: a team of squad-ts
  rc=0; ( cd "$root/repo" && PATH="$root/bin:$PATH" HOME="$root/home" MOCK_LOG="$root/log" MOCK_DYNAMIC=1 SQUAD_MODEL_WAIT=0 SQUAD_DISPATCH_WAIT=3 \
      node "$ts" dispatch dev-a T-1 >/dev/null 2>&1 ) 2>/dev/null || rc=$?
  killed=$(grep -c '^killed at call' "$root/log" 2>/dev/null || true)
  at=$(sed -n 's/^killed at call [0-9]*: herdr //p' "$root/log" 2>/dev/null | cut -c1-40)
  # the watch's look at the open intents, on this team: bash's, until the squad-ts watch has it (048d2); bash changes no
  # team of squad-ts (decision 3), so the team is bash's again for this step
  rm -f "$root/repo/.team/.runtime"
  ( cd "$root/repo" && PATH="$root/bin:$PATH" HOME="$root/home" MOCK_LOG="$root/log" bash -c '. "$1"; find_repo; load_conf; intents_tick' _ "$work/squad-lib" ) >/dev/null 2>&1 || true
  log="$root/repo/.team/events.log"
  typed=$(grep -c '^herdr agent prompt dev-a Task T-1' "$root/log" 2>/dev/null || true)
  dispatched=$(awk '$5 == "DISPATCH"' "$log" | wc -l | tr -d ' ')
  open=$(awk '$5 == "DISPATCH_QUEUED" && / intent=dispatch/ { for (i = 6; i <= NF; i++) if ($i ~ /^id=/) o[$i] = 1 }
              ($5 == "DISPATCH" || ($5 == "DISPATCH_FAILED" && / intent=ended/)) { for (i = 6; i <= NF; i++) if ($i ~ /^id=/) delete o[$i] }
              END { n = 0; for (x in o) n++; print n }' "$log")
  left=$(awk '{ printf "%s%s", (NR > 1 ? ", " : ""), $5 }' "$log")
  lost=0; [ "$typed" = 0 ] || [ "$dispatched" -gt 0 ] || lost=1
  printf 'K=%-2s %-42s exit=%-3s lost=%s open_intents=%s log: %s\n' "$k" "${at:-(not killed)}" "$rc" "$lost" "$open" "${left:-nothing}"
  [ "$lost" = 0 ] && [ "$open" = 0 ] || fails=$((fails + 1))
  if [ "$killed" = 0 ]; then   # this dispatch ended by itself: every step before it was a kill point, and it must have worked
    [ "$rc" = 0 ] && [ "$typed" = 1 ] && [ "$dispatched" = 1 ] || { echo "the run with no kill did not dispatch: exit=$rc typed=$typed dispatched=$dispatched"; fails=$((fails + 1)); }
    break
  fi
done
echo "kill points=$((k - 1)) failures=$fails (want 0)"
[ "$fails" = 0 ] && [ "$k" -gt 3 ]
