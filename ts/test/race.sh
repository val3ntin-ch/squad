#!/usr/bin/env bash
# The race of ticket 048b, through the real `squad-ts dispatch`: 8 processes dispatch the same N tasks to 2 dev seats at
# the same time, against the smoke test's stand-in for herdr. Every call sees the log from line 0 (SQUAD_DISPATCH_SINCE=0),
# so a task sent to one dev is refused to the other ("one dev per task") and to its own dev again ("sent meanwhile").
# Pass: N DISPATCH lines, one per task (0 doubles); every intent ends (0 lost); every line whole; N task prompts typed, each the (seat, task) of a DISPATCH line.
# usage: test/race.sh [N] [processes]; RACE_CMD=<command> runs another squad (bash: RACE_CMD=bin/squad)
set -euo pipefail
unset ${!HERDR_@} ${!TEAM_@} ${!SQUAD_@}   # a real session's socket or seat must not reach the trial
N=${1:-200}; P=${2:-8}
here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ts="$here/../dist/squad-ts.mjs"
# the command under test, as words; a relative path is taken from where the script was started (the racers cd)
if [ -n "${RACE_CMD:-}" ]; then case "$RACE_CMD" in /*) cmd=("$RACE_CMD") ;; *) cmd=("$PWD/$RACE_CMD") ;; esac; else cmd=(node "$ts"); fi
root=$(cd -P "$(mktemp -d)" && pwd); trap 'rm -rf "$root"' EXIT
mkdir -p "$root/bin" "$root/home" "$root/repo/.team"
sed -n "/^cat >\"\$tmp\/bin\/herdr\" <<'EOF'\$/,/^EOF\$/p" "$here/../../test/smoke.sh" | sed '1d;$d' >"$root/bin/herdr"
chmod +x "$root/bin/herdr"
git init -q "$root/repo"
printf 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\n' >"$root/repo/.team/team.conf"
: >"$root/repo/.team/events.log"
[ -n "${RACE_CMD:-}" ] || ln -s squad-ts "$root/repo/.team/.runtime"   # decision 3: squad-ts changes only its own team
export PATH="$root/bin:$PATH" HOME="$root/home" MOCK_LOG="$root/log" SQUAD_MODEL_WAIT=0 SQUAD_DISPATCH_WAIT=5 SQUAD_DISPATCH_SINCE=0 SQUAD_QUEUE_POLL=0.2
export MOCK_AGENTS='{"result":{"agents":[{"name":"dev-a","agent_status":"idle"},{"name":"dev-b","agent_status":"idle"},{"name":"lead","agent_status":"idle"}]}}'
export MOCK_PANE_TEXT='✻ Working… (esc to interrupt)
❯ '
cd "$root/repo"
racer() { # <seat>: waits for the start, then dispatches every task; one that finds the seat taken waits in its queue, and so does the racer
  while [ ! -e "$root/go" ]; do sleep 0.05; done
  local i k; for ((i = 1; i <= N; i++)); do
    "${cmd[@]}" dispatch "$1" "T-$i" >/dev/null 2>&1 || true
    for ((k = 0; k < 300; k++)); do compgen -G ".team/seats/$1.pending/*-T-$i" >/dev/null || break; sleep 0.1; done
  done
}
for ((p = 1; p <= P; p++)); do if [ $((p % 2)) = 1 ]; then racer dev-a & else racer dev-b & fi; done
sleep 1; t0=$(date +%s); : >"$root/go"; wait; t1=$(date +%s)
log="$root/repo/.team/events.log"
lines=$(awk '$5 == "DISPATCH"' "$log" | wc -l | tr -d ' ')
tasks=$(awk '$5 == "DISPATCH" { print $4 }' "$log" | sort -u | wc -l | tr -d ' ')
doubles=$(awk '$5 == "DISPATCH" { print $4 }' "$log" | sort | uniq -d | wc -l | tr -d ' ')
open=$(awk '$5 == "DISPATCH_QUEUED" && / intent=dispatch/ { for (i = 6; i <= NF; i++) if ($i ~ /^id=/) o[$i] = 1 }
            ($5 == "DISPATCH" || ($5 == "DISPATCH_FAILED" && / intent=ended/)) { for (i = 6; i <= NF; i++) if ($i ~ /^id=/) delete o[$i] }
            END { n = 0; for (x in o) n++; print n }' "$log")
typed=$(grep -c "^herdr agent prompt dev-[ab] Task T-" "$root/log" || true)
# the (seat, task) pairs typed to herdr are the (seat, task) pairs of the DISPATCH lines, one for one
pairs=$(diff <(sed -n 's/^herdr agent prompt \(dev-[ab]\) Task \(T-[0-9]*\) .*/\1 \2/p' "$root/log" | sort) <(awk '$5 == "DISPATCH" { print $3, $4 }' "$log" | sort) | grep -c '^[<>]' || true)
torn=$(awk '!/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2} [^ ]+ [^ ]+ [A-Z_]+( |$)/' "$log" | wc -l | tr -d ' ')
echo "lines=$lines tasks=$tasks doubles=$doubles open_intents=$open torn=$torn typed=$typed unmatched_pairs=$pairs calls=$((N * P)) seconds=$((t1 - t0)) (want $N $N 0 0 0 $N 0)"
[ "$lines" -eq "$N" ] && [ "$tasks" -eq "$N" ] && [ "$doubles" -eq 0 ] && [ "$open" -eq 0 ] && [ "$torn" -eq 0 ] && [ "$typed" -eq "$N" ] && [ "$pairs" -eq 0 ]
