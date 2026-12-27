#!/usr/bin/env bash
# Smoke test: runs squad against a stand-in for herdr and checks the commands
# it sends, the worktrees it creates and its error paths. Needs git and jq.
# This does not start real agents; it checks squad's own logic.
set -euo pipefail

here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
squad="$here/../bin/squad"
# resolved path: on macOS mktemp gives /var/..., which git reports as /private/var/...
tmp=$(cd -P "$(mktemp -d)" && pwd); trap 'rm -rf "$tmp"; [ -n "${finished:-}" ] || { echo "the smoke test stopped before its end" >&2; exit 1; }' EXIT   # on macOS a crash (an unset variable) ended with the 0 of the rm: CI was green
mkdir -p "$tmp/bin" "$tmp/home"

cat >"$tmp/bin/herdr" <<'EOF'
#!/usr/bin/env bash
echo "herdr $* sock=${HERDR_SOCKET_PATH:-}" >>"$MOCK_LOG"
# MOCK_DOWN=1: herdr cannot be reached at all (a command that runs in Codex's sandbox)
[ -z "${MOCK_DOWN:-}" ] || { echo 'Error: PermissionDenied: Operation not permitted (os error 1)' >&2; exit 1; }
nf="$(dirname "$MOCK_LOG")/n"; n=$(cat "$nf" 2>/dev/null || echo 1)
case "$1 $2" in
  "workspace create") echo '{"result":{"root_pane":{"pane_id":"w2:p1"},"workspace":{"workspace_id":"w2"},"tab":{"tab_id":"w2:t1"}}}' ;;
  "pane layout") echo "{\"result\":{\"layout\":{\"area\":{\"width\":${MOCK_WIDTH:-160},\"height\":${MOCK_HEIGHT:-40}}}}}" ;;
  "tab create") n=$((n + 1)); echo "$n" >"$nf"; echo "{\"result\":{\"root_pane\":{\"pane_id\":\"w2:p$n\"}}}" ;;
  "pane split") n=$((n + 1)); echo "$n" >"$nf"; echo "{\"result\":{\"pane\":{\"pane_id\":\"w2:p$n\"}}}" ;;
  # JSON shaped like herdr 0.9.3; set MOCK_AGENTS / MOCK_WS / MOCK_PANES to override
  # MOCK_DYNAMIC=1: dev-a answers prompts like a real seat (a clear or /model leaves it
  # idle, a task makes it work; MOCK_NEVER_WORK=1: it never starts)
  "agent list") if [ "${MOCK_DYNAMIC:-}" = 1 ]; then st=$(cat "$(dirname "$MOCK_LOG")/state" 2>/dev/null || echo idle)
                  echo "{\"result\":{\"agents\":[{\"name\":\"dev-a\",\"agent_status\":\"$st\"},{\"name\":\"observer\",\"agent_status\":\"idle\"},{\"name\":\"lead\",\"agent_status\":\"working\"},{\"name\":\"tester\",\"agent_status\":\"${MOCK_TESTER:-idle}\"}]}}"
                # MOCK_AGENTS_GONE: the list once a seat was told to exit (/exit or /quit)
                elif [ -n "${MOCK_AGENTS_GONE:-}" ] && [ -e "$(dirname "$MOCK_LOG")/exited" ]; then echo "$MOCK_AGENTS_GONE"
                # MOCK_AGENTS_LATER: the list once a pane's process was read (a seat that changes state inside one tick)
                elif [ -n "${MOCK_AGENTS_LATER:-}" ] && [ -e "$(dirname "$MOCK_LOG")/pinfo" ]; then echo "$MOCK_AGENTS_LATER"
                elif [ -n "${MOCK_AGENTS:-}" ]; then echo "$MOCK_AGENTS"; else echo '{"result":{"agents":[]}}'; fi ;;
  # MOCK_PROMPT_SLEEP: the prompt takes this many seconds; MOCK_ON_PROMPT: a command that runs when a prompt arrives
  # ($3: the seat, $4: the text): a seat whose state or screen changes because of the prompt
  "agent prompt") if [ "$3" = "${MOCK_FAIL_PROMPT:-}" ]; then echo '{"error":"agent_not_found"}' >&2; exit 1; fi
                [ -z "${MOCK_PROMPT_SLEEP:-}" ] || sleep "$MOCK_PROMPT_SLEEP"
                [ -z "${MOCK_ON_PROMPT:-}" ] || eval "$MOCK_ON_PROMPT" >/dev/null 2>&1
                case "$4" in /exit|/quit) : >"$(dirname "$MOCK_LOG")/exited" ;; esac
                if [ "${MOCK_DYNAMIC:-}" = 1 ] && [ "$3" = dev-a ]; then
                    case "$4" in /*) echo idle ;; *) if [ "${MOCK_NEVER_WORK:-}" = 1 ]; then echo idle; else echo working; fi ;; esac >"$(dirname "$MOCK_LOG")/state"; fi
                  echo '{}' ;;
  # MOCK_PANE_FILE: every pane shows this file while it exists (a dialog that goes away during a test)
  # MOCK_PANE_ONLY: only this seat's pane shows MOCK_PANE_TEXT; every other pane shows an empty prompt
  "agent read") if [ -n "${MOCK_PANE_ONLY:-}" ] && [ "$3" != "$MOCK_PANE_ONLY" ]; then printf 'Claude Code\n❯ \n'
                elif [ -s "${MOCK_PANE_FILE:-}" ]; then cat "$MOCK_PANE_FILE"
                elif [ -n "${MOCK_PANE_TEXT:-}" ]; then echo "$MOCK_PANE_TEXT"
                elif [ "${MOCK_DYNAMIC:-}" = 1 ]; then st=$(cat "$(dirname "$MOCK_LOG")/state" 2>/dev/null || echo idle)
                  if [ "$st" = working ]; then printf '✻ Working… (esc to interrupt)\n❯ \n'; else printf 'Claude Code\n❯ \n'; fi
                fi ;;
  "agent send-keys") echo '{}' ;;
  # MOCK_BUSY_PANES: panes whose program runs; any other pane has only its shell
  # MOCK_CMDLINE: the command line of the program in every pane
  "pane process-info") [ -z "${MOCK_AGENTS_LATER:-}" ] || : >"$(dirname "$MOCK_LOG")/pinfo"
                       if [ -n "${MOCK_CMDLINE:-}" ]; then echo "{\"result\":{\"process_info\":{\"foreground_processes\":[{\"cmdline\":\"$MOCK_CMDLINE\"}]}}}"; exit 0; fi
                       case " ${MOCK_BUSY_PANES:-} " in *" $4 "*) echo "{\"result\":{\"process_info\":{\"foreground_processes\":[{\"cmdline\":\"-zsh -c /x/check.sh\"}]}}}" ;;
                         *) echo '{"result":{"process_info":{"foreground_processes":[{"cmdline":"-zsh"}]}}}' ;; esac ;;
  "config check") if [ "${MOCK_BAD_CONFIG:-}" = 1 ]; then echo '{"error":"bad config"}'; exit 1; fi; echo '{}' ;;
  # MOCK_NOTIFY_SLEEP: the notification takes this many seconds
  "notification show") [ -z "${MOCK_NOTIFY_SLEEP:-}" ] || sleep "$MOCK_NOTIFY_SLEEP"
                if [ -n "${MOCK_NOTIFY:-}" ]; then echo "$MOCK_NOTIFY"; else echo '{}'; fi ;;
  "session list") echo "${MOCK_SESSIONS:-{\}}" ;;
  "workspace list") if [ -n "${MOCK_STOPPED:-}" ] && [ -e "$(dirname "$MOCK_LOG")/stopped" ]; then echo '{"id":"cli:workspace:list","error":{"code":"server_not_running","message":"no herdr server is running"}}' >&2; exit 1; fi
                if [ -n "${MOCK_WS:-}" ]; then echo "$MOCK_WS"; else echo '{"result":{"workspaces":[]}}'; fi ;;
  "pane list") if [ -n "${MOCK_PANES:-}" ]; then echo "$MOCK_PANES"; else echo '{"result":{"panes":[]}}'; fi ;;
  "pane read") echo "${MOCK_PANE_TEXT:-}" ;;
  "pane run") case "$*" in *TEAM_ROLE=*)
                if [ "${MOCK_STOPPED_RUN:-}" = 1 ]; then echo '{"id":"cli:pane:run","error":{"code":"server_not_running","message":"no herdr server is running"}}' >&2; exit 1; fi
                if [ "${MOCK_FAIL_RUN:-}" = 1 ]; then echo '{"error":{"code":"pane_not_found"}}' >&2; exit 1; fi ;; esac; echo '{}' ;;
  "agent start")
    # MOCK_STOPPED=<seat>: the herdr server stops while this seat starts (MOCK_STOPPED_RUN=1: just before the first start)
    if [ "$3" = "${MOCK_STOPPED:-}" ]; then : >"$(dirname "$MOCK_LOG")/stopped"; echo '{"error":{"code":"server_not_running","message":"no herdr server is running"},"id":"cli:agent:start"}' >&2; exit 1; fi
    if [ "$3" = "${MOCK_FAIL:-}" ]; then echo '{"error":"agent_not_ready"}' >&2; exit 1; fi
    if [ "$3" = "${MOCK_TAKEN:-}" ]; then echo "{\"error\":{\"code\":\"agent_name_taken\",\"message\":\"agent name $3 is already used\"}}" >&2; exit 1; fi
    # MOCK_FAIL_RESUME=1: the agent refuses an old conversation (=<seat>: only that seat's)
    if { [ "${MOCK_FAIL_RESUME:-}" = 1 ] || [ "${MOCK_FAIL_RESUME:-}" = "$3" ]; } && case " $* " in *" --resume "*|*" -- resume "*) true ;; *) false ;; esac; then echo '{"error":"agent_not_ready"}' >&2; exit 1; fi
    # MOCK_BUSY=N: the first N starts answer like a shell that is still starting
    bf="$(dirname "$MOCK_LOG")/busy"; b=$(cat "$bf" 2>/dev/null || echo 0)
    if [ "$b" -lt "${MOCK_BUSY:-0}" ]; then echo $((b + 1)) >"$bf"
      echo '{"error":{"code":"agent_pane_busy","message":"agent target pane is not an available shell"}}'; exit 1; fi
    echo '{}' ;;
  *) echo '{}' ;;
esac
EOF
chmod +x "$tmp/bin/herdr"
for a in claude codex opencode lazygit; do printf '#!/bin/sh\n' >"$tmp/bin/$a"; chmod +x "$tmp/bin/$a"; done
# the operating system's notification (notify_os): a stand-in that only records the call
printf '#!/bin/sh\necho "osascript $*" >>"$MOCK_LOG"\n' >"$tmp/bin/osascript"; chmod +x "$tmp/bin/osascript"

export PATH="$tmp/bin:$PATH" HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/home/.config" MOCK_LOG="$tmp/log"
# never touch the real caches/configs: shells often export these explicitly
export XDG_CACHE_HOME="$tmp/home/.cache" CODEX_HOME="$tmp/home/.codex"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
# The engine tests run on mixed teams (several agent kinds, reviewer seats):
# they live in test/fixtures/presets. The shipped presets are tested at the end.
export SQUAD_PRESETS="$here/fixtures/presets"
unset HERDR_ENV

pass=0; fail=0
check() { # <description> <command...>
  local d=$1; shift
  if "$@" >/dev/null 2>&1; then pass=$((pass + 1)); echo "ok   $d"; else fail=$((fail + 1)); echo "FAIL $d"; fi
}
evid() { # <task>: the tester's PASS and a reviewer's verdict on the task's commit, as the lead's APPROVE needs them (038)
  local h r; h=$(git rev-parse -q --verify "refs/heads/task/$1") || return 0; r=$(awk '$1 == "seat" && $4 == "reviewer" { print $2; exit }' .team/team.conf)
  printf '%s tester %s PASS head=%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" "$h" >>.team/events.log
  [ -z "$r" ] || printf '%s %s %s CHANGES head=%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$r" "$1" "$h" >>.team/events.log
}
refuses() { ! "$@"; }
says_not() { local t=$1 o; shift; o=$("$@" 2>&1) || true; case $'\n'"$o" in $'\n'|*": line "[0-9]*|*"$t"*) return 1 ;; esac; }   # <text> <command...>: it said something, no error of the shell and not the text
log_has() { grep -qF -- "$1" "$MOCK_LOG"; }
wait_log() { local k=0; until log_has "$1"; do k=$((k + 1)); [ "$k" -lt 80 ] || return 1; sleep 0.1; done; }   # a line a background command writes
reset_log() { : >"$MOCK_LOG"; rm -f "$tmp/n"; }

cd "$tmp"
check "new creates a project with the default team" "$squad" new proj
cd proj
check "team files exist" test -f .team/team.conf -a -f .team/ROSTER.md -a -f .team/roles/lead.md
check "team files are excluded from git" test -z "$(git status --porcelain)"
# Codex 0.161: "/new" in a git checkout opens the menu "Where should the new conversation run?", and squad types
# nothing into a menu, so every dispatch failed (the live team, 22 Nov 2026); "/clear" starts a new conversation with no menu
check "roster gives a Codex seat /clear as its clear command, not /new" sh -c "grep 'rev-sol' .team/ROSTER.md | grep -qF '/clear'"
export HERDR_ENV=1

reset_log
check "up starts the default team" "$squad" up
check "six agents started" test "$(grep -c '^herdr agent start' "$MOCK_LOG")" = 6
check "lead runs codex with the Sol model" log_has "agent start lead --kind codex --pane w2:p1 --timeout 90000 -- -m gpt-6.1-sol --add-dir $tmp/proj/.team --add-dir $tmp/proj/.git -c developer_instructions="
check "codex seats get a short pointer to their seat file as developer_instructions" grep -qE '^herdr agent start lead .* -c developer_instructions="You are seat lead on an agent team. Before anything else, read [^ ]+/seats/lead[^ ]*: it is your identity' "$MOCK_LOG"
check "codex seats run in workspace-write" grep -qE '^herdr agent start lead .* -s workspace-write sock=' "$MOCK_LOG"
check "claude seats get write access to .team" log_has "agent start dev-a --kind claude --pane w2:p3 --timeout 90000 -- --model claude-opus-5-6 --add-dir $tmp/proj/.team --add-dir $tmp/proj/.git --append-system-prompt-file $tmp/proj/.team/seats/dev-a.md"
check "dev-a runs in its own worktree" log_has "--cwd $tmp/proj-team/dev-a"
check "reviewers share the integration worktree" test "$(grep -c "pane split.*--cwd $tmp/proj-team/integration" "$MOCK_LOG")" = 2
check "no typed briefing for seats that load their role" test "$(grep -c '^herdr agent prompt' "$MOCK_LOG")" = 1
check "only the lead gets a start line" log_has "agent prompt lead Start: read GOAL.md (ask me for the goal only if it is empty), write the spec, then run the team until everything is green."
check "every seat is marked briefed" sh -c "for s in lead dev-a dev-b rev-sol rev-claude tester; do test -f .team/.briefed/\$s || exit 1; done"
check "a seat file holds its name, protocol and role" sh -c "grep -q 'You are seat .dev-a. (role: dev)' .team/seats/dev-a.md && grep -q 'Team protocol' .team/seats/dev-a.md && grep -q 'Role: dev' .team/seats/dev-a.md"
check "the lead is briefed last" sh -c "tail -1 '$MOCK_LOG' | grep -q 'agent prompt lead'"
check "worktrees were created" test "$(git worktree list | wc -l | tr -d ' ')" = 5
check "integration branch exists" git show-ref --verify --quiet refs/heads/team/integration
check "up works from inside a team worktree" sh -c "cd '$tmp/proj-team/dev-a' && '$squad' status"
other='{"result":{"agents":[{"name":"lead","pane_id":"w9:p1","workspace_id":"w9","agent":"codex"}]}}'
check "up refuses when a seat name runs in another workspace" refuses env MOCK_AGENTS="$other" "$squad" up

# ticket 032: the reset that a dispatch types into a Codex seat is /clear (the team's state is put back: later checks count events)
cp .team/events.log "$tmp/ev032" 2>/dev/null || : >"$tmp/ev032"; reset_log
MOCK_AGENTS='{"result":{"agents":[{"name":"rev-sol","agent_status":"idle","pane_id":"w2:p4","agent":"codex"}]}}' MOCK_PANE_TEXT='› ' SQUAD_DISPATCH_WAIT=2 "$squad" dispatch rev-sol T-032 >/dev/null 2>&1 || true
check "032: a dispatch resets a Codex seat with /clear" sh -c "grep -q '^herdr agent prompt rev-sol /clear ' '$MOCK_LOG' && ! grep -q '^herdr agent prompt rev-sol /new' '$MOCK_LOG'"
cp "$tmp/ev032" .team/events.log; rm -rf .team/seats/rev-sol.pending .team/seats/rev-sol.dispatching .team/observer/.watchdog

# resume: the team workspace exists; lead runs, rev-sol's agent runs unnamed
reset_log
ws='{"result":{"workspaces":[{"workspace_id":"w2","label":"proj team"}]}}'
panes='{"result":{"panes":[{"pane_id":"w2:p1","label":"lead"},{"pane_id":"w2:p2","label":"dev-a"},{"pane_id":"w2:p3","label":"dev-b"},{"pane_id":"w2:p4","label":"rev-sol"},{"pane_id":"w2:p5","label":"rev-claude"},{"pane_id":"w2:p6","label":"tester"}]}}'
agents='{"result":{"agents":[{"name":"lead","pane_id":"w2:p1","workspace_id":"w2","agent":"codex"},{"name":null,"pane_id":"w2:p4","workspace_id":"w2","agent":"codex"}]}}'
check "up resumes an existing team workspace" env MOCK_WS="$ws" MOCK_PANES="$panes" MOCK_AGENTS="$agents" "$squad" up
check "resume creates no new workspace" refuses log_has "workspace create"
check "resume keeps the running lead" refuses log_has "agent start lead"
check "resume adopts the unnamed agent in its seat's pane" log_has "agent rename w2:p4 rev-sol"
check "resume starts only the missing seats" test "$(grep -c '^herdr agent start' "$MOCK_LOG")" = 4
check "resume types nothing to seats that load their role" test "$(grep -c '^herdr agent prompt' "$MOCK_LOG")" = 0
check "resume does not re-brief the lead" refuses log_has "agent prompt lead"
# 019: after a herdr restart the helper panes hold only a shell: resume runs them again
reset_log
hp='{"result":{"panes":[{"pane_id":"w2:p1","label":"lead"},{"pane_id":"w2:p2","label":"dev-a"},{"pane_id":"w2:p3","label":"dev-b"},{"pane_id":"w2:p4","label":"rev-sol"},{"pane_id":"w2:p5","label":"rev-claude"},{"pane_id":"w2:p6","label":"tester"},{"pane_id":"w2:p7","label":"watch"},{"pane_id":"w2:p8","label":"report"},{"pane_id":"w2:p9","label":"changes"}]}}'
env MOCK_WS="$ws" MOCK_PANES="$hp" MOCK_AGENTS="$agents" MOCK_BUSY_PANES="w2:p8" "$squad" up >/dev/null 2>&1 || true
check "019: resume starts the strip again in a pane that holds only a shell" grep -q 'pane run w2:p7 .*/squad watch sock' "$MOCK_LOG"
check "019: resume starts lazygit again in its pane" grep -q 'pane run w2:p9 lazygit' "$MOCK_LOG"
check "019: a helper pane whose program runs is left alone" refuses grep -q 'pane run w2:p8' "$MOCK_LOG"

# a seat that runs but was never briefed (its first run stopped early) gets briefed
reset_log; rm -f .team/.briefed/dev-a
agents2='{"result":{"agents":[{"name":"lead","pane_id":"w2:p1","workspace_id":"w2","agent":"codex"},{"name":"dev-a","pane_id":"w2:p2","workspace_id":"w2","agent":"claude"}]}}'
check "up on a running team succeeds" env MOCK_WS="$ws" MOCK_PANES="$panes" MOCK_AGENTS="$agents2" "$squad" up
check "a running seat that was never briefed gets marked briefed" test -f .team/.briefed/dev-a
check "a running seat that was briefed is left alone" refuses log_has "agent prompt lead"

# agents get literal values, not environment variables (Codex runs commands
# through a daemon whose environment can belong to another pane)
check "role files get the absolute team directory" grep -qF "$tmp/proj/.team/TASKS.md" .team/roles/lead.md
check "role files have no unexpanded \$TEAM_DIR" refuses grep -qF '$TEAM_DIR' .team/roles/lead.md .team/roles/dev.md .team/PROTOCOL.md
squad_abs=$(cd -P "$(dirname "$squad")" && pwd)/squad
check "the lead reads panes through 'squad herdr'" grep -qF "$squad_abs herdr agent read" .team/roles/lead.md
check "the lead dispatches through squad dispatch" grep -qF "$squad_abs dispatch dev-a T-001" .team/roles/lead.md
check "up remembers the session's socket" sh -c "HERDR_SOCKET_PATH=/s/x.sock '$squad' brief >/dev/null; grep -qxF /s/x.sock .team/herdr.sock"
check "squad herdr uses the team's socket, not the caller's" sh -c "HERDR_SOCKET_PATH=/other.sock '$squad' herdr agent list >/dev/null; tail -1 '$MOCK_LOG' | grep -q 'sock=/s/x.sock'"
check "squad herdr works from a team worktree" sh -c "cd '$tmp/proj-team/dev-a' && '$squad' herdr agent list >/dev/null"
check "role files send git writes through squad git" grep -qF "$squad_abs git switch -c task/" .team/roles/dev.md
check "061: the lead pushes outside the test lane for 90 seconds, then through it" sh -c "grep -qF '$squad_abs timed 90 -- $squad_abs git push' .team/roles/lead.md && grep -qF '$squad_abs heavy <your seat name> PUSH -- $squad_abs git push' .team/roles/lead.md"
check "061: the tester splits a long run into runs that fit the limit, and hides no exit code" sh -c "grep -q 'runs as several .*heavy. runs that each fit the time limit' .team/roles/tester.md && grep -qF 'Never end a command with \`echo \$?\`' .team/roles/tester.md"
check "061: a stopped candidate runs its whole list again" sh -c "grep -q 'a candidate: run its whole check list again' .team/roles/tester.md && grep -q 'A candidate is stricter' .team/PROTOCOL.md"
check "the lead merges through squad merge" grep -qF "$squad_abs merge CANDIDATE-<n>" .team/roles/lead.md
check "056: the lead and the planner make one task of parts that one dev builds in order, up to a size" sh -c "grep -q 'one dev would build one after the other into one task. Split when the task would pass that size' .team/roles/lead.md && grep -q 'at most about 1,000 changed lines' .team/roles/lead.md && grep -q 'one task, at most about 1,000 changed lines' .team/roles/planner.md && grep -q 'a migration), a part that another dev waits for and a part that waits for something outside the task are tasks of their own' .team/roles/planner.md && ! grep -q 'split it;' .team/roles/lead.md"
check "057: the reviewer checks the brief and the spec against the goal; the lead gives each limit a reason and compares the end with the goal" sh -c "grep -qF 'Read the goal too: \`$tmp/proj/.team/GOAL.md\`' .team/roles/reviewer.md && grep -q 'refuse an input which the goal does not exclude' .team/roles/reviewer.md && grep -q 'needs a reason from outside your design' .team/roles/lead.md && grep -qF 'delete \`$tmp/proj/.team/reports/<ID>-contract.md\`' .team/roles/lead.md && grep -q 'Converge.*GOAL.md' .team/roles/lead.md"
check "squad git runs an allowed write" sh -c "cd '$tmp/proj-team/dev-a' && '$squad' git switch -c t-probe >/dev/null 2>&1 && git branch --show-current | grep -qx t-probe"
# 022: the integration branch, and only it, is pushed to origin, with no arguments
git init -q --bare "$tmp/origin.git"; git remote add origin "$tmp/origin.git"
check "022: squad git push refuses a task branch" refuses sh -c "cd '$tmp/proj-team/dev-a' && '$squad' git push"
check "022: squad git push refuses main" refuses sh -c "cd '$tmp/proj' && '$squad' git push"
check "022: squad git push refuses any argument" refuses sh -c "cd '$tmp/proj-team/integration' && '$squad' git push --force"
check "022: squad git push refuses a refspec" refuses sh -c "cd '$tmp/proj-team/integration' && '$squad' git push origin team/integration:main"
cp .team/team.conf "$tmp/team.conf.bak"; echo "base team/custom" >>.team/team.conf
check "022: squad git push follows the base in team.conf (team/integration is not it any more)" refuses sh -c "cd '$tmp/proj-team/integration' && '$squad' git push"
echo "base main" >>.team/team.conf
check "022: squad git push refuses a base named main" refuses sh -c "cd '$tmp/proj' && '$squad' git push"
cp "$tmp/team.conf.bak" .team/team.conf; echo "base production" >>.team/team.conf
git switch -q -c production
check "022: squad git push refuses a base named production" refuses "$squad" git push
git switch -q -
cp "$tmp/team.conf.bak" .team/team.conf
check "022: a refused push leaves the remote empty" test -z "$(git -C "$tmp/origin.git" for-each-ref)"
git -C "$tmp/proj-team/integration" -c user.name=t -c user.email=t@t tag -a v-probe -m probe
git config push.followTags true
check "022: squad git push pushes the integration branch" sh -c "cd '$tmp/proj-team/integration' && '$squad' git push >/dev/null 2>&1"
git config --unset push.followTags
# 061: the same push outside the test lane, then a push check that takes too long, then through the lane
git -C "$tmp/origin.git" update-ref -d refs/heads/team/integration
check "061: a timed push refuses an argument" refuses sh -c "cd '$tmp/proj-team/integration' && '$squad' timed 90 -- '$squad' git push --force"
printf '#!/bin/sh\necho $$ >"%s"\nexec sleep 60\n' "$tmp/push.pid" >.git/hooks/pre-push; chmod +x .git/hooks/pre-push
check "061: a push check that takes too long: 124" sh -c "cd '$tmp/proj-team/integration' && { '$squad' timed 10 -- '$squad' git push >/dev/null 2>&1; [ \$? = 124 ]; }"
check "061: that push check is stopped, and nothing was pushed" sh -c "grep -qx '[0-9][0-9]*' '$tmp/push.pid' && ! kill -0 \"\$(cat '$tmp/push.pid')\" 2>/dev/null && [ -z \"\$(git -C '$tmp/origin.git' for-each-ref)\" ]"
printf '#!/bin/sh\nexit 0\n' >.git/hooks/pre-push
check "061: the push through the lane" sh -c "cd '$tmp/proj-team/integration' && '$squad' heavy lead PUSH -- '$squad' git push >/dev/null 2>&1 && git -C '$tmp/origin.git' rev-parse -q --verify refs/heads/team/integration"
git -C "$tmp/origin.git" update-ref -d refs/heads/team/integration; rm .git/hooks/pre-push
check "061: the timed push" sh -c "cd '$tmp/proj-team/integration' && '$squad' timed 90 -- '$squad' git push >/dev/null 2>&1"
check "022: origin has the integration branch, and only it" test "$(git -C "$tmp/origin.git" for-each-ref --format='%(refname)')" = refs/heads/team/integration
check "squad git refuses force" refuses sh -c "cd '$tmp/proj-team/dev-a' && '$squad' git switch -f t-probe"
for g53 in 'switch -qf t-probe' 'switch --forc t-probe' 'switch --discard-changes t-probe' 'switch -C t-probe' 'branch -Dq t-probe' 'branch --del t-probe' 'branch --forc t-probe' 'rebase --exec true HEAD' 'rebase -qx true HEAD' 'rebase --strategy -- --exec true HEAD' 'switch --conflict -- -f t-probe' 'rebase --strategy --message --exec true HEAD' 'branch --format -u -D t-probe' 'rebase --keep-base -X -X -x true HEAD' 'rebase --no-ff HEAD' 'rebase --update-refs HEAD' 'stash clear' 'stash export --to-ref refs/heads/t-probe'; do
  check "053: squad git refuses '$g53'" sh -c "cd '$tmp/proj-team/dev-a' && '$squad' git $g53 2>&1 | grep 'is not allowed'"
done
check "053: a letter inside a message is no force" sh -c "cd '$tmp/proj-team/dev-a' && '$squad' git commit -q --allow-empty -m '-f: a word' >/dev/null"
check "053: every command of an agent in the role files has the full path" sh -c "test -s '$tmp/proj/.team/roles/dev.md' && ! grep -nE '(^ *|\`)squad (done|heavy|dispatch|queue|merge|consult|notify|decisions|wait-owner|seen|candidate|plan|timed) ' '$tmp/proj/.team/roles/'*.md '$tmp/proj/.team/PROTOCOL.md'"
check "053: 'git push', 'nightly' and 'report' have it too" sh -c "test -s '$tmp/proj/.team/PROTOCOL.md' && ! grep -nE '(^ *|\`)squad (git push|nightly|report)' '$tmp/proj/.team/roles/'*.md '$tmp/proj/.team/PROTOCOL.md'"
check "squad git refuses deleting branches" refuses sh -c "cd '$tmp/proj-team/dev-a' && '$squad' git branch -D t-probe"
check "squad git refuses read commands (plain git is fine)" refuses sh -c "cd '$tmp/proj-team/dev-a' && '$squad' git log"
check "squad git refuses outside a team" refuses sh -c "cd '$tmp' && '$squad' git switch -c nope"
git -C "$tmp/proj-team/dev-a" switch -q --detach team/integration
codex_home="$tmp/codexhome"
check "permissions adds one Codex rule" env CODEX_HOME="$codex_home" "$squad" permissions
check "the rule allows squad herdr" grep -qF "\"$squad_abs\", \"herdr\"" "$codex_home/rules/default.rules"
check "permissions is idempotent" sh -c "CODEX_HOME='$codex_home' '$squad' permissions >/dev/null; test \$(grep -c herdr '$codex_home/rules/default.rules') = 1"
layout_up() { # <width> -> fresh team workspace laid out at that width
  reset_log; rm -f .team/.briefed/*
  MOCK_WIDTH=$1 "$squad" up >/dev/null 2>&1
}
layout_up 160
talk_out=$(MOCK_WIDTH=160 "$squad" up 2>/dev/null || true)
check "talk layout at 160 columns" grep -qF "layout: talk" <<<"$talk_out"
check "talk: the strip runs squad watch" grep -qF "$squad_abs watch" "$MOCK_LOG"
check "talk: reviewers and tester get a review tab" grep -q 'tab create --workspace w2 --label review' "$MOCK_LOG"
check "talk: lazygit gets a changes tab" grep -q 'tab create --workspace w2 --label changes' "$MOCK_LOG"
layout_up 240
check "mission layout at 240 columns: no extra tabs but changes" sh -c "! grep -q 'label review' '$MOCK_LOG' && ! grep -q 'label devs' '$MOCK_LOG'"
layout_up 100
check "focus layout at 100 columns: devs get their own tab" grep -q 'tab create --workspace w2 --label devs' "$MOCK_LOG"
reset_log; rm -f .team/.briefed/*
MOCK_FAIL=lead MOCK_PANE_TEXT='Trust this folder?' MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1 || true  # exits 1: seats held
check "held seats' panes are named too (so resume finds them)" sh -c "for s in dev-b rev-sol; do grep -q \"pane rename w2:p[0-9]* \$s\" '$MOCK_LOG' || exit 1; done"
check "SQUAD_LAYOUT overrides the width" sh -c "SQUAD_LAYOUT=mission MOCK_WIDTH=100 '$squad' up | grep -q 'layout: mission'"

# squad done: a worker tells the lead, even while it is busy
reset_log
echo "STATUS: DONE" >.team/reports/T-009-dev.md
check "squad done tells the lead" sh -c "'$squad' done dev-a T-009 DONE >/dev/null && grep -q 'agent prompt lead \[squad\] dev-a finished T-009: DONE' '$MOCK_LOG'"
check "squad done names the report" grep -qF "report: $tmp/proj/.team/reports/T-009-dev.md" "$MOCK_LOG"
check "squad done records the event" grep -q 'dev-a T-009 DONE' .team/events.log
check "squad done refuses an unknown seat" refuses "$squad" "done" nobody T-009 DONE
check "role files tell workers to run squad done" grep -qF "$squad_abs done <your seat name>" .team/roles/dev.md
check "the lead no longer blocks on agent wait" refuses grep -q 'agent wait' .team/roles/lead.md

# usage: Codex from its session files, Claude from the status line
cx="$tmp/codex"; mkdir -p "$cx/sessions/2026/01/01"
printf '%s\n' '{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":42.0,"window_minutes":300,"resets_at":4102444800},"secondary":{"used_percent":7.0,"window_minutes":10080,"resets_at":4102444800}}}}' >"$cx/sessions/2026/01/01/rollout-x.jsonl"
check "usage reads Codex's rate limits" sh -c "CODEX_HOME='$cx' '$squad' usage | grep -qE 'Codex 5h [▓░]+ +42%'"
check "statusline saves Claude's usage" sh -c "echo '{\"model\":{\"display_name\":\"Opus\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":61,\"resets_at\":4102444800},\"seven_day\":{\"used_percentage\":20,\"resets_at\":4102444800}}}' | '$squad' statusline | grep -q '61%'"
check "usage shows Claude after the status line ran" sh -c "'$squad' usage | grep -qE 'Claude 5h [▓░]+ +61%'"
check "a window past its reset shows 0%" sh -c "echo '{\"rate_limits\":{\"five_hour\":{\"used_percentage\":90,\"resets_at\":1}}}' | '$squad' statusline >/dev/null; '$squad' usage | grep -qE 'Claude 5h ░+ +0%'"
check "watch --once shows usage, tasks and seats" sh -c "'$squad' watch --once | grep -q 'T-001' && '$squad' watch --once | grep -q 'lead'"
check "permissions sets Claude's status line when none is set" sh -c "CODEX_HOME='$codex_home' CLAUDE_CONFIG_DIR='$tmp/cl1' '$squad' permissions >/dev/null; jq -e '.statusLine.command | contains(\"squad statusline\")' '$tmp/cl1/settings.json'"
mkdir -p "$tmp/cl2" && echo '{"statusLine":{"type":"command","command":"mine"},"model":"opus"}' >"$tmp/cl2/settings.json"
check "permissions keeps an existing Claude status line" sh -c "CODEX_HOME='$codex_home' CLAUDE_CONFIG_DIR='$tmp/cl2' '$squad' permissions >/dev/null; jq -e '.statusLine.command == \"mine\" and .model == \"opus\"' '$tmp/cl2/settings.json'"
check "squad done tells the lead to finish its current step first" grep -q 'first finish what you were doing' "$MOCK_LOG"
check "061: permissions allows the lead's push after a merge, and no other timed run" sh -c "test \$(grep -c timed '$codex_home/rules/default.rules') = 1 && grep -qF '\"$squad_abs\", \"timed\", \"90\", \"--\", \"$squad_abs\", \"git\", \"push\"]' '$codex_home/rules/default.rules'"
check "permissions also allows squad git" grep -qF "\"$squad_abs\", \"git\"" "$codex_home/rules/default.rules"

check "a seat that fails to start stops before briefing" refuses env MOCK_FAIL=dev-b "$squad" up
check "a stuck seat's trust dialog is named" sh -c "MOCK_FAIL=dev-b MOCK_PANE_TEXT='Trust this folder?' '$squad' up | grep -q 'trust this folder'"
reset_log
check "a trust dialog holds that agent's other seats" sh -c "MOCK_FAIL=lead MOCK_PANE_TEXT='Trust this folder?' '$squad' up | grep -q 'dev-b waits'"
check "held seats are not started" refuses grep -qE '^herdr agent start (dev-b|rev-sol) ' "$MOCK_LOG"
check "other agents' seats still start" grep -qE '^herdr agent start dev-a ' "$MOCK_LOG"
check "a stuck seat's update prompt is named" sh -c "MOCK_FAIL=dev-b MOCK_PANE_TEXT='Update available' '$squad' up | grep -q 'check_for_update_on_startup'"
reset_log; rm -f "$tmp/busy"
check "a seat on a still-starting shell is retried, not failed" env MOCK_BUSY=3 "$squad" up
check "the busy seat was retried until it started" test "$(grep -c '^herdr agent start lead ' "$MOCK_LOG")" = 4
check "brief alone works" "$squad" brief
reset_log; cp .team/SPEC.md "$tmp/spec.bak"; sed -i.x 's/^Status:.*/Status: APPROVED/' .team/SPEC.md
check "a lead with an approved spec resumes instead of starting over" sh -c "'$squad' brief >/dev/null && grep -q 'agent prompt lead Resume after a restart' '$MOCK_LOG' && ! grep -q 'ask me what we are building' '$MOCK_LOG'"
cp "$tmp/spec.bak" .team/SPEC.md; rm -f .team/SPEC.md.x
check "status prints the task table" sh -c "'$squad' status | grep -q 'T-001'"
check "status shows each seat's agent state" sh -c "MOCK_AGENTS='{\"result\":{\"agents\":[{\"name\":\"dev-a\",\"agent_status\":\"working\"}]}}' '$squad' status | grep -qE 'dev-a +working'"
check "status marks seats without an agent" sh -c "'$squad' status | grep -qE 'tester +not running'"
reset_log
check "down refuses nothing when no team is open" "$squad" down
check "down closes the team workspace" sh -c "MOCK_WS='{\"result\":{\"workspaces\":[{\"workspace_id\":\"w7\",\"label\":\"proj team\"}]}}' '$squad' down >/dev/null; grep -q 'workspace close w7' '$MOCK_LOG'"
check "down forgets who was briefed" sh -c "ls .team/.briefed 2>/dev/null | grep -q . && exit 1 || exit 0"
check "doctor passes" "$squad" doctor

echo "dirty" >"$tmp/proj-team/dev-a/scratch.txt"
check "clean keeps a worktree with uncommitted work" refuses "$squad" clean
check "the dirty worktree is still there" test -f "$tmp/proj-team/dev-a/scratch.txt"
check "clean removed the clean worktrees" test ! -d "$tmp/proj-team/dev-b"
rm "$tmp/proj-team/dev-a/scratch.txt"
check "clean removes it once it is clean" "$squad" clean

cd "$tmp"
mkdir -p "$tmp/pnpmrepo" && (cd "$tmp/pnpmrepo" && git init -q && touch pnpm-lock.yaml && git add -A && git commit -qm i)
# capture first: 'squad … | grep -q' would kill squad mid-write once grep matches
check "init detects the install command from the lockfile" sh -c "cd '$tmp/pnpmrepo' && out=\$('$squad' init) && echo \"\$out\" | grep -q 'pnpm install --frozen-lockfile'"
check "init finishes writing every team file" test -f "$tmp/pnpmrepo/.team/TASKS.md" -a -f "$tmp/pnpmrepo/.team/PROTOCOL.md" -a -f "$tmp/pnpmrepo/.team/ROSTER.md"
check "watch works on a fresh team with no events yet" sh -c "cd '$tmp/pnpmrepo' && '$squad' watch --once | grep -q 'Claude'"
check "the detected command lands in team.conf" grep -qx 'setup pnpm install --frozen-lockfile' "$tmp/pnpmrepo/.team/team.conf"
check "init keeps a team.conf it did not create" sh -c "cd '$tmp/pnpmrepo' && '$squad' init | grep -q 'kept'"

check "new accepts the opencode preset" "$squad" new proj2 --preset opencode
cd proj2; reset_log
check "up starts the opencode team" "$squad" up
check "opencode seat starts with no extra arguments" grep -qE '^herdr agent start dev-c --kind opencode --pane [^ ]+ --timeout 90000 sock=[^ ]*$' "$MOCK_LOG"
check "opencode (no system-prompt flag) still gets a typed briefing" grep -q "^herdr agent prompt dev-c You are 'dev-c' on an agent team" "$MOCK_LOG"
check "roster pairs rev-claude with dev-b and dev-c" grep -qF 'dev-b,dev-c' .team/ROSTER.md
check "roster gives opencode its clear command" sh -c "grep 'dev-c' .team/ROSTER.md | grep -qF '/new'"

cd "$tmp"
check "config writes a personal default" "$squad" config --preset small
check "init uses the personal default" sh -c "'$squad' new proj3 && test \"\$(grep -c '^seat ' proj3/.team/team.conf)\" = 3"

cd "$tmp/proj3"
printf 'seat lead codex lead -\nseat lead2 codex lead -\n' >.team/team.conf
check "two leads are rejected" refuses "$squad" status
printf 'seat lead codex lead -\nseat rev claude reviewer dev-x\n' >.team/team.conf
check "a reviewer of an unknown dev is rejected" refuses "$squad" status
printf 'seat Lead codex lead -\n' >.team/team.conf
check "an invalid seat name is rejected" refuses "$squad" status
check "init keeps an existing team.conf" sh -c "'$squad' init 2>&1 | grep -q 'kept     .team/team.conf'"

# ---- the shipped presets: one Claude lead that plans and reviews, Claude devs, a cheap tester
unset SQUAD_PRESETS
rm -f "$XDG_CONFIG_HOME/squad/team.conf"
shipped="$here/../presets"
check "the shipped default has a GPT Sol reviewer at medium effort" grep -qE '^seat +rev-gpt +codex +reviewer +dev-a,dev-b,dev-c +-m gpt-6.1-sol -c model_reasoning_effort=medium -a never$' "$shipped/default.conf"
check "the shipped default has an observer on Sonnet" grep -qE '^seat +observer +claude +observer +- +--model claude-sonnet-5-5' "$shipped/default.conf"
check "every shipped preset has one lead and a tester" sh -c "for f in '$shipped'/*.conf; do test \"\$(grep -cE '^seat .* lead ' \$f)\" = 1 && grep -qE '^seat .* tester ' \$f || exit 1; done"
check "041: every Claude seat of a shipped preset has only the tools of its role, and no MCP server" sh -c "for f in '$shipped'/*.conf; do ! grep -E '^seat +[^ ]+ +claude ' \$f | grep -vE -- ' --strict-mcp-config --tools Bash,Read,Edit,Write(,WebSearch)?(,WebFetch)?( |\$)' || exit 1; done"
check "every shipped preset turns the verify hook off and consults GPT Sol" sh -c "for f in '$shipped'/*.conf; do grep -qx 'verify_hook off' \$f && grep -q '^consult codex --search exec -m gpt-6.1-sol' \$f || exit 1; done"
cd "$tmp"
check "new creates a project with the shipped default team" "$squad" new proj4
cd proj4; reset_log
check "init creates the goal, the decisions log and the task template" test -f .team/GOAL.md -a -f .team/DECISIONS.md -a -f .team/tasks/_TEMPLATE.md
check "a new team starts with a draft plan (no task before the owner approves it)" grep -qx 'Status: draft' .team/PLAN.md
# 042: plan required: a new team has the setting; with no PLAN.md the first dispatch is refused and names the command
check "042: a new team has plan required" grep -qx 'plan required' .team/team.conf
mv .team/PLAN.md "$tmp/PLAN042"; p42=$("$squad" dispatch dev-a T-042 2>&1 || true)
check "042: with no PLAN.md the first dispatch is refused with the command that starts the plan" sh -c "printf '%s' \"\$1\" | grep -q 'squad plan \"<goal>\"' && ! grep -q 'agent prompt dev-a' '$MOCK_LOG'" _ "$p42"
sed -i.bak 's/^plan required/plan optional/' .team/team.conf; p42=$("$squad" dispatch dev-a T-042 2>&1 || true)
check "042: with plan optional a missing PLAN.md stops nothing (the contract comes first)" sh -c "! printf '%s' \"\$1\" | grep -q 'squad plan'" _ "$p42"
sed -i.bak 's/^plan optional/plan maybe/' .team/team.conf
check "042: plan is required or optional" refuses "$squad" status
mv .team/team.conf.bak .team/team.conf; sed -i.bak 's/^plan .*/plan required/' .team/team.conf; rm -f .team/team.conf.bak; mv "$tmp/PLAN042" .team/PLAN.md; rm -f .team/seats/*.pending/* 2>/dev/null || true
printf '# Plan: tests\n\nStatus: approved by the owner 2026-11-16 10:00\n' >.team/PLAN.md   # the dispatch tests below start tasks
mkdir -p "$HOME/.config/squad/approvals"; { shasum -a 256 .team/PLAN.md 2>/dev/null || sha256sum .team/PLAN.md; } | cut -d' ' -f1 >"$HOME/.config/squad/approvals/proj4-PLAN.md.sha256"   # the owner's seal
check "up starts the shipped team" "$squad" up
check "the lead runs the strongest model and may read the devs' worktrees" grep -qE "^herdr agent start lead --kind claude .* -- --model claude-opus-5-6 --strict-mcp-config --tools [A-Za-z,]+ --add-dir $tmp/proj4/.team --add-dir [^ ]+ --add-dir $tmp/proj4-team/dev-a --add-dir $tmp/proj4-team/dev-b .*--add-dir $tmp/proj4-team/tester " "$MOCK_LOG"
check "no seat gets the folder above the worktrees: Claude Code asks to trust it at every start" refuses grep -qE -- "--add-dir $tmp/proj4-team( |\$)" "$MOCK_LOG"
check "devs run at medium effort" grep -qE '^herdr agent start dev-a --kind claude .* -- --model claude-opus-5-6 --effort medium ' "$MOCK_LOG"
check "devs get no access to other worktrees" refuses grep -qE "^herdr agent start dev-a .* --add-dir $tmp/proj4-team" "$MOCK_LOG"
check "the tester is the cheap seat" grep -qE '^herdr agent start tester --kind claude .* -- --model claude-sonnet-5-5 --effort low ' "$MOCK_LOG"
check "nine seats start, the reviewer on Codex" sh -c "test \"\$(grep -c '^herdr agent start' '$MOCK_LOG')\" = 9 && grep -qE '^herdr agent start rev-gpt --kind codex .* -- -m gpt-6.1-sol -c model_reasoning_effort=medium ' '$MOCK_LOG'"
check "061: the protocol writes a pipe so that a failed test in it fails the run" sh -c "grep -qF \"bash -o pipefail -c '<command>'\" .team/PROTOCOL.md && ! grep -qF \"bash -c '<command>'\" .team/PROTOCOL.md"
check "061: the protocol says what clears a stopped run" grep -qF 'When a run for your task was stopped (the time limit, or hung: exit 124), ' .team/PROTOCOL.md
check "the protocol states the review rounds" grep -qF 'Review rounds before a task goes to the human: 5.' .team/PROTOCOL.md
check "READY.md links the lessons" grep -qF "the link to \`$tmp/proj4/.team/LESSONS.md\`" .team/roles/lead.md
check "the lead role has every task reviewed and decides each finding" grep -qF 'Every task is reviewed by a fresh pair of eyes and decided by you' .team/roles/lead.md
check "the task template holds the acceptance table" grep -qF '| # | Requirement | How to check it |' .team/tasks/_TEMPLATE.md
sed -i.bak 's/^rounds .*/rounds 3/' .team/team.conf && rm -f .team/team.conf.bak
check "rounds in team.conf reaches the role files" sh -c "'$squad' init >/dev/null && grep -qF 'After round 3 without approval' .team/roles/lead.md"
sed -i.bak 's/^rounds .*/rounds many/' .team/team.conf && rm -f .team/team.conf.bak
check "an invalid rounds value is rejected" refuses "$squad" status
sed -i.bak 's/^rounds .*/rounds 5/' .team/team.conf && rm -f .team/team.conf.bak
cat >.team/TASKS.md <<'TASKS'
| ID | Title | Owner | Status | Depends on |
|---|---|---|---|---|
| T-001 | a | dev-a | merged | - |
| T-002 | b | dev-b | review-2 | - |
| T-003 | c | dev-c | dev | T-001 |
| T-004 | d | dev-a | todo | T-002 |
TASKS
board=$("$squad" watch --once)
check "the board shows the progress of the goal" sh -c "printf '%s' \"\$1\" | grep -qF '1/4 merged · review 1 · dev 1 · todo 1'" _ "$board"
check "the board shows each task with its state and owner" sh -c "printf '%s' \"\$1\" | grep -qF '◆ T-002 review-2 dev-b' && printf '%s' \"\$1\" | grep -qF '● T-003 dev dev-c' && printf '%s' \"\$1\" | grep -qF '✔ T-001'" _ "$board"
check "the board is plain text when it is not a terminal" sh -c "! printf '%s' \"\$1\" | grep -q '\[3[0-9]m'" _ "$board"
check "usage shows no other vendor without data" says_not Codex "$squad" usage

# ---- v2 (tickets 001-006), on the shipped default team in proj4 ----------------
ev() { grep -qE "$1" .team/events.log; }

# 001 · squad heavy: one at a time, first come first served, an owner, a time limit
export SQUAD_HEAVY_POLL=1 SQUAD_HEAVY_DIR="$tmp/heavy"; HV="$tmp/heavy"
rm -f "$tmp/order"
"$squad" heavy dev-a T-1 -- sh -c "sleep 2; echo A >>'$tmp/order'" >/dev/null 2>&1 &
sleep 0.5
"$squad" heavy dev-b T-2 -- sh -c "echo B >>'$tmp/order'" >/dev/null 2>&1
wait
check "heavy runs one command at a time, in arrival order" test "$(tr -d '\n' <"$tmp/order")" = AB
check "heavy logs start and end with the seat and the task" sh -c "grep -qE ' dev-a T-1 HEAVY_START ' .team/events.log && grep -qE ' dev-a T-1 HEAVY_END rc=0 ' .team/events.log"
check "the lock names its owner while it runs" sh -c "'$squad' heavy tester T-3 -- sh -c 'readlink $HV/lock; cat $HV/lock.cmd' | tr '\n' ' ' | grep -qE '^tester@proj4:[0-9]+:[0-9]+:[0-9]+ @[0-9a-f]+ \\(20 min\\): sh -c'"
check "the lock is free after a run" test ! -L "$HV"/lock
ln -s "dev-c:999999:$(date +%s)" "$HV"/lock
check "a lock whose owner process is gone is cleared" "$squad" heavy dev-a T-4 -- true
check "the cleared lock is in the events" ev 'dev-c - HEAVY_STALE'
check "a run over the time limit is stopped (exit 124) and frees the lock" sh -c "SQUAD_HEAVY_LIMIT_SECONDS=1 '$squad' heavy dev-a T-5 -- sleep 20; test \$? = 124 && test ! -L $HV/lock"
printf 'echo one\nsh -c "exit 3"\n# a comment\necho three\n' >"$tmp/batch.cmds"
brc=0; "$squad" heavy tester CANDIDATE-90 --batch "$tmp/batch.cmds" >/dev/null 2>&1 || brc=$?
check "a batch runs every command of a candidate under one lock, each with its own start and end" sh -c "grep -c ' tester CANDIDATE-90 HEAVY_START .*step=[123]/3' .team/events.log | grep -qx 4 && grep -q ' tester CANDIDATE-90 HEAVY_END rc=3 .* step=2/3' .team/events.log && test $brc = 3"
# the lock's time budget has room for the flake rule: each step can run twice (026)
printf 'readlink %s/lock >%s/lockval\ntrue\n' "$HV" "$tmp" >"$tmp/batch2.cmds"
SQUAD_HEAVY_LIMIT_SECONDS=50 "$squad" heavy tester CANDIDATE-92 --batch "$tmp/batch2.cmds" >/dev/null 2>&1 || true
check "026: the lock's time budget of a batch covers a second run of each step (flake_rerun)" grep -qE ':200$' "$tmp/lockval"
printf 'sleep 20\necho after\n' >"$tmp/batch3.cmds"
brc=0; SQUAD_HEAVY_LIMIT_SECONDS=1 "$squad" heavy tester CANDIDATE-93 --batch "$tmp/batch3.cmds" >/dev/null 2>&1 || brc=$?
check "026: a batch step stopped by the time limit (exit 124) is not run again" sh -c "test $brc = 124 && grep -c ' tester CANDIDATE-93 HEAVY_START ' .team/events.log | grep -qx 1"
check "--limit gives a candidate step its own time limit" sh -c "'$squad' heavy tester CANDIDATE-91 --limit 30 -- true && grep -q ' tester CANDIDATE-91 HEAVY_START .*limit=30m' .team/events.log"
check "--limit is refused for a dev" refuses "$squad" heavy dev-a T-6 --limit 30 -- true
check "squad timed stops a command that hangs (exit 124)" sh -c "start=\$(date +%s); '$squad' timed 1 -- sleep 30 >/dev/null 2>&1; rc=\$?; test \$rc = 124 && test \$(( \$(date +%s) - start )) -lt 15"
check "squad timed passes a command's own exit code" sh -c "'$squad' timed 10 -- sh -c 'exit 7'; test \$? = 7"
check "061: the time still stops the command when squad timed itself was killed" sh -c "'$squad' timed 10 -- sh -c 'trap \"\" HUP; echo \$\$ >\"$tmp/tl.pid\"; exec sleep 60' >/dev/null 2>&1 & p=\$!; for k in 1 2 3 4 5 6 7 8; do test -s '$tmp/tl.pid' && break; sleep 1; done; sleep 0.5; kill -KILL \$p; c=\$(cat '$tmp/tl.pid'); kill -0 \$c || exit 1; for k in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25; do kill -0 \$c 2>/dev/null || exit 0; sleep 1; done; kill -KILL \$c; exit 1"
mkdir -p "$tmp/tl"; printf '#!/bin/sh\nexit 1\n' >"$tmp/tl/pgrep"; chmod +x "$tmp/tl/pgrep"
check "061: squad timed returns when its command ends, also where pgrep finds nothing" sh -c "start=\$(date +%s); PATH='$tmp/tl':\"\$PATH\" o=\$('$squad' timed 30 -- sleep 1 2>&1) && test \$(( \$(date +%s) - start )) -lt 15"
check "061: squad timed ends a command that ignores TERM, and says 124" sh -c "start=\$(date +%s); o=\$('$squad' timed 1 -- sh -c 'trap : TERM; while :; do sleep 1; done' 2>&1); test \$? = 124 && test \$(( \$(date +%s) - start )) -lt 20 && printf '%s' \"\$o\" | grep -q 'stopped after 1 s'"
check "061: the time ends while a child of the command that ended is stopped: 124" sh -c "'$squad' timed 1 -- sh -c 'trap \"\" TERM; sleep 30 & exit 0' >/dev/null 2>&1; test \$? = 124"
# a stopped wrapper frees the lock only after its command is gone
"$squad" heavy dev-a T-6 -- sh -c "sleep 31.4159" >/dev/null 2>&1 & hp=$!
sleep 1.5; kill -TERM "$hp"; wait "$hp" 2>/dev/null || true
check "a stopped heavy run leaves no command behind and frees the lock" sh -c "! pgrep -f 'sleep 31[.]4159' >/dev/null && test ! -L $HV/lock"
# callers in the same second keep their arrival order while the lock is held
sleep 60 & holder=$!
ln -s "tester:$holder:$(date +%s)" "$HV"/lock; rm -f "$tmp/order"
"$squad" heavy dev-a T-7 -- sh -c "echo A >>'$tmp/order'" >/dev/null 2>&1 & a=$!
sleep 0.3
"$squad" heavy dev-b T-8 -- sh -c "echo B >>'$tmp/order'" >/dev/null 2>&1 & b=$!
sleep 1.5; kill "$holder"; wait "$holder" 2>/dev/null || true; wait "$a" "$b"
sleep 60 & holder=$!; ln -s "tester:$holder:$(date +%s)" "$HV"/lock
"$squad" heavy dev-a T-77 -- true >"$tmp/orphan.out" 2>&1 & w=$!
sleep 1.5; rm -f "$HV"/queue/*-dev-a@*; sleep 1.5
check "a waiter whose queue entry is removed stops and says so" sh -c "! kill -0 $w 2>/dev/null && grep -q 'place in the heavy queue was removed' '$tmp/orphan.out'"
kill "$holder"; wait "$holder" "$w" 2>/dev/null || true; rm -f "$HV"/lock
check "the queue keeps arrival order within one second" test "$(tr -d '\n' <"$tmp/order")" = AB
check "heavy refuses a task id with a slash or markup" refuses "$squad" heavy dev-a '../x' -- true
check "heavy refuses an unknown seat" refuses "$squad" heavy nobody -- true

# 007 · a dev's run proves a commit; a dev's run has its own, shorter limit
echo wip >"$tmp/proj4-team/dev-c/wip.txt"
check "heavy refuses a dev worktree with an untracked file" sh -c "'$squad' heavy dev-c T-9 -- true 2>&1 | grep -q 'commit first'"
git -C "$tmp/proj4-team/dev-c" add wip.txt
check "heavy refuses a dev worktree with a staged change" refuses "$squad" heavy dev-c T-9 -- true
check "a refused run takes no lock and leaves no queue entry" sh -c "test ! -L $HV/lock && test -z \"\$(ls $HV/queue)\""
git -C "$tmp/proj4-team/dev-c" reset -q wip.txt; rm "$tmp/proj4-team/dev-c/wip.txt"
check "heavy runs a clean dev worktree" "$squad" heavy dev-c T-9 -- true
check "the run names the commit and the dev limit" grep -qE " dev-c T-9 HEAVY_START sha=[0-9a-f]{7,} limit=10m in=.runs/dev-c true" .team/events.log
echo shot >"$tmp/proj4-team/tester/artefact.png"
check "the tester's run is not held to the commit rule" "$squad" heavy tester T-9 -- true
check "the tester keeps the longer limit" grep -qE " tester T-9 HEAVY_START sha=[0-9a-f]{7,} limit=20m true" .team/events.log
rm "$tmp/proj4-team/tester/artefact.png"
check "the dev role says commit before squad heavy" grep -qF 'after a commit (it refuses uncommitted changes)' .team/roles/dev.md
check "heavy --status says the lock is free" sh -c "'$squad' heavy --status | grep -q 'lock: free'"

# 001 · squad dispatch: clear, wait for idle, send, confirm the start, log it
reset_log; rm -f "$tmp/state"; printf 'x\n' >.team/reports/T-100-contract.md
check "dispatch gives dev-a its task once it is idle again" env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-100
check "dispatch sends the clear first, then the task line" sh -c "grep -n 'agent prompt dev-a' '$MOCK_LOG' | head -1 | grep -q '/clear' && grep -q 'agent prompt dev-a Task T-100 is yours. Read $tmp/proj4/.team/tasks/T-100.md' '$MOCK_LOG'"
check "dispatch logs the event with the round" ev ' dev-a T-100 DISPATCH round=1'
check "dispatch fails when the seat never starts, and logs it" sh -c "rm -f '$tmp/state'; ! MOCK_DYNAMIC=1 MOCK_NEVER_WORK=1 SQUAD_DISPATCH_WAIT=2 '$squad' dispatch dev-a T-100 2>/dev/null && grep -q ' dev-a T-100 DISPATCH_NOT_STARTED' .team/events.log"
echo working >"$tmp/state"; printf 'x\n' >.team/reports/T-131-contract.md
check "dispatch to a busy seat queues it and returns at once" sh -c "MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=3 '$squad' dispatch dev-a T-131 | grep -q 'is busy: T-131 waits' && grep -q ' dev-a T-131 DISPATCH_QUEUED' .team/events.log"
echo idle >"$tmp/state"
check "the queued task is sent when the seat is free" sh -c "for k in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do grep -q ' dev-a T-131 DISPATCH round' .team/events.log && exit 0; sleep 1; done; exit 1"
sleep 3; rm -f "$tmp/state"
printf 'x\n' >.team/reports/T-132-contract.md; printf 'x\n' >.team/reports/T-133-contract.md; printf 'x\n' >.team/reports/T-134-contract.md
echo working >"$tmp/state"; MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 "$squad" dispatch dev-a T-132 >/dev/null 2>&1; echo blocked >"$tmp/state"; sleep 4
check "a queued task never goes to a seat that waits on a prompt or a question" refuses grep -q ' dev-a T-132 DISPATCH round' .team/events.log
echo idle >"$tmp/state"
check "it goes once the seat is idle" sh -c "for k in \$(seq 1 15); do grep -q ' dev-a T-132 DISPATCH round' .team/events.log && exit 0; sleep 1; done; exit 1"
sleep 3; echo working >"$tmp/state"; MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 "$squad" dispatch dev-a T-133 >/dev/null 2>&1
printf '%s dev-a T-133 DISPATCH round=1 (sent by hand)\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log; echo idle >"$tmp/state"
check "a queued task already sent by hand is dropped, not sent twice" sh -c "for k in \$(seq 1 15); do grep -q ' dev-a T-133 DISPATCH_DROPPED' .team/events.log && exit 0; sleep 1; done; exit 1"
sleep 2; rm -f "$tmp/state"; mkdir -p .team/seats; ln -sfn 999999 .team/seats/dev-a.dispatching
check "a lock left by a killed queue is cleared, so the seat is not blocked" sh -c "MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=3 '$squad' dispatch dev-a T-134 2>&1 | grep -qv 'is busy' && test ! -L .team/seats/dev-a.dispatching"
rm -f "$tmp/state"
cp .team/events.log "$tmp/events.keep"; printf '2026-01-01 10:00:00 rev-gpt T-160 CHANGES review=3\n' >>.team/events.log; reset_log
"$squad" watch --once >/dev/null 2>&1
check "the watchdog tells the owner and the lead when the team stalls while a verdict waits" sh -c "grep -q ' lead - STALLED .*T-160 CHANGES' .team/events.log && grep -q 'notification show squad: proj4 stalled' '$MOCK_LOG' && grep -q 'agent prompt lead .*T-160 CHANGES' '$MOCK_LOG'"
check "a notification herdr did not show is in events.log, on one line" grep -q ' lead - NOTIFY_NOT_SHOWN no answer: squad: proj4 stalled$' .team/events.log
reset_log; "$squad" watch --once >/dev/null 2>&1
check "it tells them once per stall" refuses grep -q 'notification show squad: proj4 stalled' "$MOCK_LOG"
cp "$tmp/events.keep" .team/events.log
agents_on='{"result":{"agents":[{"name":"lead","agent_status":"blocked","pane_id":"w2:p1","agent":"claude"}]}}'
reset_log; MOCK_AGENTS="$agents_on" MOCK_PANE_TEXT="You've hit your Opus limit · resets Nov 20 at 9am" "$squad" watch --once >/dev/null 2>&1
check "a seat at its usage limit: the owner gets a notification, events.log a LIMIT line" sh -c "grep -q ' lead - LIMIT resets Nov 20 at 9am' .team/events.log && grep -q 'notification show squad: lead at its usage limit' '$MOCK_LOG'"
rm -f .team/observer/.watchdog/limit-lead; printf 'limit_fallback claude-test-tier\n' >>.team/team.conf
agents_li='{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w2:p1","agent":"claude"}]}}'
# 2c: nothing is sent to a seat that shows a dialog (herdr: blocked, or a menu in its pane): only the owner is told
rm -f .team/observer/.watchdog/held-limit-lead
reset_log; MOCK_AGENTS="$agents_on" MOCK_PANE_TEXT="You've hit your Opus limit · resets Nov 20 at 9am" "$squad" watch --once >/dev/null 2>&1
check "2c: with limit_fallback a seat that herdr shows blocked gets no key and no /model: only the owner is told" sh -c "! grep -qE 'agent (send-keys|prompt) lead' '$MOCK_LOG' && grep -q 'notification show squad: lead at its usage limit' '$MOCK_LOG' && ! grep -q ' lead - FALLBACK' .team/events.log"
rm -f .team/observer/.watchdog/held-limit-lead
reset_log; MOCK_AGENTS="$agents_li" MOCK_PANE_TEXT="$(printf "You've hit your Opus limit · resets Nov 20 at 9am\n❯ 1. Stop and wait for the reset\n  2. Upgrade")" "$squad" watch --once >/dev/null 2>&1
check "2c: nor a seat whose pane shows a menu" sh -c "! grep -qE 'agent (send-keys|prompt) lead' '$MOCK_LOG' && grep -q 'notification show squad: lead at its usage limit' '$MOCK_LOG' && ! grep -q ' lead - FALLBACK' .team/events.log"
reset_log; MOCK_AGENTS="$agents_li" MOCK_PANE_TEXT="You've hit your Opus limit · resets Nov 20 at 9am" "$squad" watch --once >/dev/null 2>&1
check "with limit_fallback the seat switches to that model" sh -c "grep -q 'agent prompt lead /model claude-test-tier' '$MOCK_LOG' && grep -q ' lead - FALLBACK model=claude-test-tier' .team/events.log"
sed -i.bak '/^limit_fallback /d' .team/team.conf; rm -f .team/team.conf.bak .team/observer/.watchdog/limit-lead .team/observer/.watchdog/held-limit-lead
agents_w='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1","agent":"claude"}]}}'
reset_log; MOCK_AGENTS="$agents_w" MOCK_PANE_TEXT="reading a diff that says: You've hit your limit" "$squad" watch --once >/dev/null 2>&1
check "a seat at work that only shows the words is left alone" refuses grep -q 'notification show squad: lead at its usage limit' "$MOCK_LOG"
reset_log; MOCK_AGENTS="$agents_on" MOCK_PANE_TEXT="You've hit your limit · resets 3pm" "$squad" watch --once >/dev/null 2>&1
check "the short wording 'hit your limit' is recognized" grep -q 'notification show squad: lead at its usage limit' "$MOCK_LOG"
rm -f .team/observer/.watchdog/limit-lead
cp .team/events.log "$tmp/events.keep"; printf '2026-01-01 10:00:00 rev-gpt T-161 CHANGES review=3\n' >>.team/events.log; ln -s "tester@proj4:$$:$(date +%s):1200" "$HV/lock"
reset_log; "$squad" watch --once >/dev/null 2>&1
check "no stall alert while a heavy run holds the lock" refuses grep -q 'notification show squad: proj4 stalled' "$MOCK_LOG"
rm -f "$HV/lock"; cp "$tmp/events.keep" .team/events.log
rm -rf .team/observer/.watchdog; printf '2026-01-01 09:00:00 lead T-170 APPROVE\n2026-01-01 09:05:00 tester CANDIDATE-70 DISPATCH round=1\n2026-01-01 09:40:00 tester CANDIDATE-70 FAIL\n' >>.team/events.log
reset_log; "$squad" watch --once >/dev/null 2>&1
check "an approved task whose candidate failed waits for the lead again (the stall alert names it)" grep -q ' lead - STALLED .*T-170 APPROVE' .team/events.log
cp "$tmp/events.keep" .team/events.log
rm -f "$tmp/state"
check "a dev starts without a contract while the tester is in a run, and the contract is queued for the tester" sh -c "MOCK_DYNAMIC=1 MOCK_TESTER=working SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 '$squad' dispatch dev-a T-102 >/dev/null 2>&1 && grep -q ' dev-a T-102 CONTRACT_DEFERRED' .team/events.log && grep -q ' tester T-102 DISPATCH_QUEUED contract=1' .team/events.log"
agents_ti='{"result":{"agents":[{"name":"tester","agent_status":"idle","pane_id":"w2:p9","agent":"claude"},{"name":"dev-a","agent_status":"idle","pane_id":"w2:p3","agent":"claude"}]}}'
check "with an idle tester the contract still comes first" sh -c "MOCK_AGENTS='$agents_ti' '$squad' dispatch dev-a T-103 2>&1 | grep -q 'no contract for T-103'"
check "dispatch refuses a dev task with no contract from the tester" refuses env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=2 "$squad" dispatch dev-a T-101
printf '19:09:44 dev-a T-150 DONE\n' >>.team/events.log; reset_log; rm -f "$tmp/state"
check "a task already under way (an older squad) goes on without a contract" env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-150
check "dispatch --contract goes to the tester only" refuses env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=2 "$squad" dispatch dev-a T-101 --contract
reset_log; rm -f "$tmp/state"
printf 'RESULT: FAIL\n' >.team/reports/T-100-test.md; reset_log; rm -f "$tmp/state"
check "a dev sent back after a tester FAIL gets the correction line" sh -c "MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 '$squad' dispatch dev-a T-100 >/dev/null && grep -q 'agent prompt dev-a T-100 needs changes' '$MOCK_LOG'"
rm -f .team/reports/T-100-test.md; reset_log; rm -f "$tmp/state"
check "dispatch refuses a task id with markup" refuses env MOCK_DYNAMIC=1 "$squad" dispatch dev-a '<img>'
cp .team/team.conf "$tmp/esc.conf0"; sed 's/^escalate_model .*/escalate_model claude-test-tier/' "$tmp/esc.conf0" >.team/team.conf   # not the seat's own model, so the test can tell them apart
check "dispatch --escalate runs the fix on the stronger model" sh -c "MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 '$squad' dispatch dev-a T-100 --escalate >/dev/null && grep -q 'agent prompt dev-a /model claude-test-tier' '$MOCK_LOG'"
reset_log; rm -f "$tmp/state"
check "the next dispatch puts the seat back on its own model" sh -c "MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 '$squad' dispatch dev-a T-100 >/dev/null && grep -q 'agent prompt dev-a /model claude-opus-5-6' '$MOCK_LOG'"
cp "$tmp/esc.conf0" .team/team.conf

# 027 · the round limit is in code: round 5 goes out, round 6 is refused and the owner is told once
reset_log; rm -f "$tmp/state"; printf 'x\n' >.team/reports/T-R27-contract.md
for r in 1 2 3 4; do printf 'VERDICT: CHANGES\n' >".team/reports/T-R27-review-$r.md"; printf '%s rev-gpt T-R27 CHANGES x\n%s dev-a T-R27 DONE x\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log; done
check "027: a dispatch of round 5 (the limit) goes out" env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-R27
printf 'VERDICT: CHANGES\n' >.team/reports/T-R27-review-5.md; printf '%s lead T-R27 CHANGES x\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log; reset_log; rm -f "$tmp/state"
check "027: a dispatch of round 6 is refused with a message" sh -c "out=\$(MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 '$squad' dispatch dev-a T-R27 2>&1); test \$? != 0 && printf '%s' \"\$out\" | grep -q 'T-R27 is at round 6: the round limit is 5'"
check "027: the refusal is logged as ROUND_LIMIT" ev ' dev-a T-R27 ROUND_LIMIT round=6 limit=5$'
check "027: nothing is sent to the seat" refuses log_has "agent prompt dev-a"
check "027: the owner gets a notification that names the task and its review files" grep -q 'notification show squad: T-R27 reached the round limit --body .*T-R27-review-1.md.*T-R27-review-5.md' "$MOCK_LOG"
MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-R27 >/dev/null 2>&1 || true
check "027: a second refused dispatch sends no second notification" test "$(grep -c 'notification show squad: T-R27' "$MOCK_LOG")" = 1
reset_log; rm -f "$tmp/state"; cp .team/team.conf "$tmp/conf27"; printf 'round_limit 6\n' >>.team/team.conf
check "027: round_limit in team.conf moves the limit" env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-R27
check "027: round_limit needs a number" sh -c "printf 'round_limit many\n' >>.team/team.conf; ! '$squad' status >/dev/null 2>&1"
cp "$tmp/conf27" .team/team.conf; reset_log; rm -f "$tmp/state"
# a task the lead approved at the limit goes back to its dev when its candidate fails
printf '2026-11-21 08:00:00 lead T-R27 APPROVE head=x\n' >>.team/events.log
check "027: a task whose newest verdict of the lead is APPROVE is sent past the limit (a failed candidate)" env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-R27
printf '2026-11-21 08:10:00 lead T-R27 CHANGES head=x\n' >>.team/events.log; reset_log; rm -f "$tmp/state"
check "027: after the lead's CHANGES the limit holds again" refuses env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-R27
reset_log; rm -f "$tmp/state"

# 027 · squad tokens: numbers from the seats' session files (fixtures with invented numbers), per seat and per task
( cd "$tmp" && "$squad" new proj27 >/dev/null 2>&1 ); cd "$tmp/proj27"
printf 'seat %s\n' 'lead codex lead -' 'dev-a claude dev -' 'dev-b claude dev -' 'rev-sol codex reviewer dev-a' 'tester claude tester -' >.team/team.conf
export CLAUDE_CONFIG_DIR="$tmp/home/.claude"
mkdir -p "$CLAUDE_CONFIG_DIR/projects/-fixture-dev-a" "$CODEX_HOME/sessions/2026/11/20" .team/seats
cp "$here/fixtures/sessions/claude-1.jsonl" "$CLAUDE_CONFIG_DIR/projects/-fixture-dev-a/aaaaaaaa-0000-4000-8000-000000000001.jsonl"
cp "$here/fixtures/sessions/claude-2.jsonl" "$CLAUDE_CONFIG_DIR/projects/-fixture-dev-a/aaaaaaaa-0000-4000-8000-000000000002.jsonl"
cp "$here/fixtures/sessions/codex-1.jsonl" "$CODEX_HOME/sessions/2026/11/20/rollout-2026-11-20T10-06-00-bbbbbbbb-0000-4000-8000-000000000001.jsonl"
# a /clear starts a new session: the hook keeps every id of the seat, not only the newest
printf '{"session_id":"aaaaaaaa-0000-4000-8000-000000000001"}' | "$squad" session-id dev-a
printf '{"session_id":"aaaaaaaa-0000-4000-8000-000000000002"}' | "$squad" session-id dev-a
printf 'bbbbbbbb-0000-4000-8000-000000000001\n' >.team/seats/rev-sol.session
printf '%s\n' '2026-11-20 10:00:00 dev-a T-701 DISPATCH round=1' '2026-11-20 10:05:00 dev-a T-701 DONE' \
  '2026-11-20 10:06:00 rev-sol T-701 DISPATCH round=1' '2026-11-20 10:09:00 rev-sol T-701 APPROVE' \
  '2026-11-20 11:00:00 dev-a T-702 DISPATCH round=1' '2026-11-20 12:00:00 dev-a T-702 DONE' \
  '2026-11-20 12:01:00 tester T-702 DISPATCH round=1' '2026-11-20 12:05:00 tester T-702 PASS' \
  '2026-11-20 12:06:00 dev-b T-703 DISPATCH round=1' '2026-11-20 12:08:00 dev-b T-703 DONE' \
  '2026-11-20 12:10:00 lead T-701 MERGE' '2026-11-20 12:10:00 lead T-702 MERGE' '2026-11-20 12:10:00 lead T-703 MERGE' >.team/events.log
tok=$(TZ=UTC "$squad" tokens 2>&1 || true)
check "027: tokens shows a Claude seat's calls and input, cache-read, cache-write and output tokens (one model call counted once)" grep -qE '^dev-a +all +4 +113 +3301 +241 +80$' <<<"$tok"
check "027: tokens shows a task's part of a seat (dispatch to report)" grep -qE '^T-701 +dev-a +2 +105 +3000 +200 +70$' <<<"$tok"
check "027: a later task of the same seat is read from its later session" grep -qE '^T-702 +dev-a +1 +7 +300 +40 +9$' <<<"$tok"
check "027: a Codex seat shows its token counts when its session file holds them" grep -qE '^T-701 +rev-sol +2 +300 +1200 +0 +600$' <<<"$tok"
check "027: a task's total is the sum of its seats" grep -qE '^T-701 +all +4 +405 +4200 +200 +670$' <<<"$tok"
check "027: a seat with no session file shows 'not measured', not 0" bash -c "grep -qE '^lead +all +not measured\$' <<<\"\$1\" && grep -qE '^T-702 +tester +not measured\$' <<<\"\$1\"" _ "$tok"
check "027: a task total with a part not measured says so" grep -qE '^T-702 +all +1 +7 +300 +40 +9 +\+ not measured$' <<<"$tok"
check "027: tokens prints numbers only, no text from a session" refuses grep -qE 'fixture' <<<"$tok"
TZ=UTC "$squad" report >/dev/null 2>&1 || true
check "027: the report shows the tokens of a merged task" grep -q '<td>T-701</td>.*<td class=n>405 · 4200 · 200 · 670</td></tr>' .team/report.html
check "027: the report marks a merged task with a part not measured" grep -q '<td>T-702</td>.*<td class=n>7 · 300 · 40 · 9 + ?</td></tr>' .team/report.html
check "027: the report shows ? for a merged task with no measured tokens, never 0" grep -q '<td>T-703</td><td class=n>[0-9]*</td><td class=n>[^<]*</td><td class=n>[^<]*</td><td class=n>?</td></tr>' .team/report.html
# a session file with no token records is no measurement; lines added in the second of the cache write are read
cp "$here/fixtures/sessions/codex-empty.jsonl" "$CODEX_HOME/sessions/2026/11/20/rollout-2026-11-20T09-00-00-cccccccc-0000-4000-8000-000000000001.jsonl"
printf 'cccccccc-0000-4000-8000-000000000001\n' >.team/seats/lead.session
printf '%s\n' '{"type":"assistant","timestamp":"2026-11-20T12:40:00.000Z","message":{"id":"msg_fixture_5","model":"fixture-model","content":[],"usage":{"input_tokens":2,"cache_creation_input_tokens":2,"cache_read_input_tokens":2,"output_tokens":2}}}' >>"$CLAUDE_CONFIG_DIR/projects/-fixture-dev-a/aaaaaaaa-0000-4000-8000-000000000002.jsonl"
touch .team/seats/tokens/*.tsv   # the cache is not older than the session file (bash 3.2 compares whole seconds)
tok=$(TZ=UTC "$squad" tokens 2>&1 || true)
check "027: a Codex session file with no token records shows 'not measured', not 0" grep -qE '^lead +all +not measured$' <<<"$tok"
check "027: lines added to a session file in the second of the cache write are read" grep -qE '^dev-a +all +5 +115 +3303 +243 +82$' <<<"$tok"
unset CLAUDE_CONFIG_DIR; cd "$tmp/proj4"

# 027 · the templates: the class of a defect, correctness before style, consumers in the brief, the tests of the changed files
T27="$here/../templates"
check "027: a review finding names the class of the defect and the places (reviewer, lead)" sh -c "grep -q 'names the class of the defect' '$T27/roles/reviewer.md' && grep -q 'names the class of the defect' '$T27/roles/lead.md'"
check "027: the dev fixes the class, not only the places named" grep -q 'Fix the class' "$T27/roles/dev.md"
check "027: the reviewer checks correctness against the brief and skips style" grep -q 'correctness against the brief.*[Ss]kip style' "$T27/roles/reviewer.md"
check "027: a brief lists the consumers of a changed part" grep -q 'Consumers' "$T27/roles/lead.md"
check "027: a dev runs the tests of the changed files; never the full suite" sh -c "grep -q 'tests of the files you changed' '$T27/roles/dev.md' && grep -q 'full suite is the tester' '$T27/roles/dev.md' && grep -q 'Never the full suite\.' '$T27/PROTOCOL.md'"
check "027: the round limit is named in the protocol as enforced by squad dispatch" grep -q 'squad dispatch. refuses a later round' "$T27/PROTOCOL.md"

# 001 · squad merge and the ledger
( cd "$tmp/proj4-team/dev-a" && git switch -q -c task/T-100 team/integration && echo x >t100.txt && git add t100.txt && git commit -qm "T-100" )
check "a task alone is not merged: it goes through a tested candidate (018)" refuses "$squad" merge T-100
check "event lines carry the date and the time" grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2} ' .team/events.log

# 001 · the verify switch
check "verify_hook off marks every team worktree" sh -c "for w in integration dev-a dev-b dev-c tester; do test -f '$tmp/proj4-team/'\$w/.agents-verify-off || exit 1; done"
check "the marker stays out of commits" grep -qxF '.agents-verify-off' "$tmp/proj4/.git/info/exclude"
check "a team without verify_hook off leaves the worktrees unmarked" test ! -e "$tmp/proj-team/integration/.agents-verify-off"

# 001 · squad notify: a rule change reaches the seats at work
reset_log; printf '%s dev-b T-200 DISPATCH round=1\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
check "notify tells each seat with an open task" sh -c "'$squad' notify 'SPEC Checks' 'run vitest related first' >/dev/null && grep -q 'agent prompt dev-b \[squad\] Rule changed' '$MOCK_LOG' && grep -q ' RULE SPEC Checks' .team/events.log"
check "053: notify names a seat when herdr refuses the message" sh -c "MOCK_FAIL_PROMPT=dev-b '$squad' notify 'SPEC Checks' 'rule one' | grep 'dev-b (herdr refused the message)'"
# 2b: a seat that shows a dialog is skipped and named, so the lead can send the rule again
reset_log; nout=$(MOCK_AGENTS='{"result":{"agents":[{"name":"dev-b","agent_status":"blocked"}]}}' "$squad" notify 'SPEC Checks' 'rule two' 2>&1) || true
check "2b: notify types nothing into a seat that herdr shows blocked" refuses log_has "agent prompt dev-b"
check "2b: and prints which seats it skipped" grep -qE 'nothing may be typed into the pane now\):.* dev-b' <<<"$nout"
reset_log; nout=$(MOCK_PANE_TEXT=$(printf 'Do you want to proceed?\n❯ 1. Yes\n  2. No') "$squad" notify 'SPEC Checks' 'rule three' 2>&1) || true
check "2b: nor into a seat whose pane shows a menu" refuses log_has "agent prompt dev-b"
check "2b: that seat is named too" grep -qE 'nothing may be typed into the pane now\):.* dev-b' <<<"$nout"
reset_log; mkdir -p .team/seats; date +%s >.team/seats/tester.heartbeat
check "061: notify tells a seat in a run that has no open task" sh -c "'$squad' notify 'SPEC Checks' 'rule four' >/dev/null && grep -q 'agent prompt tester \[squad\] Rule changed' '$MOCK_LOG'"
rm -f .team/seats/tester.heartbeat

# 002 · the gate in squad done
mkdir -p .team/tasks
cat >.team/tasks/T-300.md <<'BRIEF'
# T-300: probe
## Acceptance
| # | Requirement | How to check it |
|---|---|---|
| 1 | a | `true` |
| 2 | b | `true` |
## Dev check
`test -f ok.txt`
## Check command
`true`
BRIEF
printf 'STATUS: DONE\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | exit 0 |\n' >.team/reports/T-300-dev.md
check "done refuses DONE when a row of the brief is missing" refuses "$squad" "done" dev-a T-300 DONE
printf '| 2 | fail | 16 px, expected 18 |\n' >>.team/reports/T-300-dev.md
check "done refuses DONE when a row failed" refuses "$squad" "done" dev-a T-300 DONE
sed -i.bak 's/| 2 | fail .*/| 2 | pending | dark mode: tester |/' .team/reports/T-300-dev.md && rm -f .team/reports/T-300-dev.md.bak
check "done refuses DONE when the dev check fails" refuses "$squad" "done" dev-a T-300 DONE
touch "$tmp/proj4-team/dev-a/ok.txt"; reset_log
check "done accepts DONE with every row and a passing dev check" "$squad" "done" dev-a T-300 DONE
check "the lead hears which rows are not verified" grep -q 'not verified: rows 2(pending)' "$MOCK_LOG"
check "BLOCKED always goes through" "$squad" "done" dev-a T-301 BLOCKED
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Value |\n|---|---|---|\n| 1 | pass | x |\n| 2 | FAIL | y |\n' >.team/reports/T-300-test.md
check "done refuses the tester's PASS with a failed row" refuses "$squad" "done" tester T-300 PASS
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Value |\n|---|---|---|\n| 1 | pass | Acceptance test exited 0 |\n| 2 | **fail** | y |\n' >.team/reports/T-300-test.md
check "a bold fail is still a fail" refuses "$squad" "done" tester T-300 PASS
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Value |\n|---|---|---|\n| 1 | pass | Acceptance test exited 0 |\n| 2 | looks fine | y |\n' >.team/reports/T-300-test.md
check "a result that is none of the five words is refused" sh -c "! '$squad' done tester T-300 PASS 2>&1 | grep -q 'has no valid result' && exit 1 || exit 0"
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Value |\n|---|---|---|\n| 1 | pass | Acceptance test exited 0 |\n| 2 | `pass` | y |\n' >.team/reports/T-300-test.md
check "evidence that says Acceptance keeps its row, and code-formatted pass counts" "$squad" "done" tester T-300 PASS
check "done refuses a task id with markup" refuses "$squad" "done" dev-a '<script>' DONE
reset_log
check "a reviewer's done with no review file yet still reaches the lead" sh -c "'$squad' done rev-gpt T-302 CHANGES >/dev/null 2>&1; grep -q 'agent prompt lead \[squad\] rev-gpt finished T-302: CHANGES' '$MOCK_LOG' && grep -q ' rev-gpt T-302 CHANGES' .team/events.log"
check "the tester's contract is logged" sh -c "printf 'CONTRACT\n' >.team/reports/T-300-contract.md && '$squad' done tester T-300 CONTRACT >/dev/null && grep -q ' tester T-300 CONTRACT report=T-300-contract.md' .team/events.log"
check "the task template has dev check, consumers, outside breaks and red run" sh -c "for h in 'Dev check' 'Consumers to run' 'If a check outside your files breaks' 'Red run'; do grep -q \"## \$h\" .team/tasks/_TEMPLATE.md || exit 1; done"
check "the protocol defines the five results" grep -qF '`inconclusive`' .team/PROTOCOL.md
check "the tester writes the contract before the dev starts" grep -qF 'The contract (before the dev starts)' .team/roles/tester.md

# 003 · the observer and report tabs
layout_up 160
check "the observer gets its own tab" grep -q 'tab create --workspace w2 --label observer' "$MOCK_LOG"
check "the observer tab runs the watcher that starts its passes" grep -qF "$squad_abs watch --observe" "$MOCK_LOG"
check "the report gets its own tab, live" sh -c "grep -q 'tab create --workspace w2 --label report' '$MOCK_LOG' && grep -qF '$squad_abs report --live' '$MOCK_LOG'"
check "the tabs come in order: review, changes, plan, observer, report" sh -c "grep -o 'label [a-z]*' '$MOCK_LOG' | tr '\n' ' ' | grep -q 'label review label changes label plan label observer label report'"
check "the planner has its own tab, plan" grep -q 'tab create --workspace .* --label plan' "$MOCK_LOG"
check "the plan tab has two agents: Claude plans, GPT Sol critiques with -a never" sh -c "grep -qE '^herdr agent start planner --kind claude .* --model claude-opus-5-6' '$MOCK_LOG' && grep -qE '^herdr agent start plan-gpt --kind codex .* -m gpt-6.1-sol .*-a never' '$MOCK_LOG'"
# ---- 012: the plan -----------------------------------------------------------------
cp .team/PLAN.md "$tmp/plan.keep"; rm -f .team/PLAN.md
sed -i.bak 's/^plan required/plan optional/' .team/team.conf; rm -f .team/team.conf.bak   # 042: a team from before the planner has plan optional
sha() { { shasum -a 256 "$1" 2>/dev/null || sha256sum "$1"; } | cut -d' ' -f1; }
# the owner types APPROVE at a terminal: the tests give the command a pseudo-terminal
approve() { if grep -q util-linux < <(script --version 2>/dev/null); then (sleep 2; printf 'APPROVE\n'; sleep 2) | script -qec "$squad plan --approve" /dev/null; else (sleep 2; printf 'APPROVE\n'; sleep 2) | script -q /dev/null "$squad" plan --approve; fi; }
check "a team without a PLAN.md (started before the planner) goes on: the gate asks only for feature plans" says_not 'approves the plan' "$squad" dispatch dev-a T-779
check "a goal that starts with F- stays a goal" sh -c "rm -f .team/PLAN.md; '$squad' plan 'F-35 flight sim' >/dev/null && grep -qx '# Plan: F-35 flight sim' .team/PLAN.md"
check "a feature id with more than F-<number> never becomes a path" says_not 'F-1/../x' "$squad" plan --check 'F-1/../x'
printf '# Plan: (the goal: squad plan "<goal>")\n\nStatus: draft\n' >.team/PLAN.md
check "the draft plan from init gets the goal" sh -c "'$squad' plan 'a notes app' >/dev/null && grep -qx '# Plan: a notes app' .team/PLAN.md"
rm -f .team/PLAN.md
check "plan writes PLAN.md with every section and gives the planner the goal" sh -c "'$squad' plan 'a todo app' >/dev/null && for h in 'Goal' 'Platform and versions' 'Sources' 'Limits of the platform' 'Feasibility' 'Risks' 'Tasks' 'Open decisions for the owner'; do grep -q \"^## \$h\" .team/PLAN.md || exit 1; done && grep -q 'agent prompt planner .*Plan this: a todo app' '$MOCK_LOG'"
check "dispatch refuses a task before the owner approves the plan" sh -c "out=\$('$squad' dispatch dev-a T-777 2>&1); test \$? != 0 && printf '%s' \"\$out\" | grep -q 'before the owner approves the plan'"
mkdir -p .team/plan/proofs; echo "ran: node --version -> v24" >.team/plan/proofs/F1-node.txt
good='| F-1 | Node 24 runs the app | https://nodejs.org/docs/latest-v24.x/api/ | F1-node.txt | proven |'
cp .team/PLAN.md .team/PLAN.keep2
mkplan() { awk '/^## Feasibility/ { print; print "| # | Claim | Official source | Proof | Result |"; print "|:--|:--|:--|:--|:--|"; while ((getline l < "/dev/stdin") > 0) print l; skip = 1; next } skip && /^\|/ { next } /^## / { skip = 0 } { print }' .team/PLAN.keep2 >.team/PLAN.md; }
printf '# Critique\n- [x] F-1: holds — Answer: the Node docs say so\nITEMS: 1\n' >.team/plan/critique.md
printf '%s\n' "$good" '| F-2 | runs `a \| b` in the shell | https://www.gnu.org/software/bash/manual/ | F1-node.txt | proven |' | mkplan
check "plan --check passes a complete plan (aligned separator, a pipe inside a cell)" "$squad" plan --check
printf '%s\n' '| F-1 | Node 24 runs the app | node docs | F1-node.txt | proven |' | mkplan
check "plan --check fails a claim without an official URL, and names it" sh -c "'$squad' plan --check 2>&1 | grep -q 'F-1: no official source URL'"
printf '%s\n' '| F-1 | Node 24 runs the app | https://nodejs.org/ | F9-missing.txt | proven |' | mkplan
check "plan --check fails a missing proof file" sh -c "'$squad' plan --check 2>&1 | grep -q 'F-1: proof file missing'"
printf '%s\n' '| F-1 | Node 24 runs the app | https://nodejs.org/ | . | proven |' | mkplan
check "plan --check fails a folder given as a proof" sh -c "'$squad' plan --check 2>&1 | grep -q 'F-1: proof file missing or empty'"
printf '%s\n' '| F-1 | Node 24 runs the app | https://nodejs.org/ | /etc/hosts | proven |' | mkplan
check "plan --check fails a proof outside .team/plan/proofs" sh -c "'$squad' plan --check 2>&1 | grep -q 'F-1: the proof must be a file in .team/plan/proofs/'"
printf '%s\n' '| F-1 | Node 24 runs the app | https://nodejs.org/ | F1-node.txt | unproven: no machine |' | mkplan
check "plan --check fails an unproven claim" sh -c "'$squad' plan --check 2>&1 | grep -q 'F-1: not proven'"
printf '%s\n' '| F-1 | Node 24 runs the app | https://nodejs.org/ | F1-node.txt | pending |' | mkplan
check "plan --check fails any result that is not proven" sh -c "'$squad' plan --check 2>&1 | grep -q 'F-1: not proven (pending)'"
sed -i.bak 's/^- (each part the goal touches.*/- herdr terminal, bash 3.2/' .team/PLAN.keep2; rm -f .team/PLAN.keep2.bak; echo '<html>' >.team/plan/proofs/F2-look.html
printf '%s\n' "$good" '| F-2 | the sidebar colours | https://herdr.dev/docs | F2-look.html | proven |' | mkplan
check "plan --check fails an HTML proof on a terminal platform" sh -c "'$squad' plan --check 2>&1 | grep -q 'F-2: a mockup for a terminal must be a capture of a real program'"
sed -i.bak 's/^- herdr terminal, bash 3.2/- Next.js client 15, Supabase client/' .team/PLAN.keep2; rm -f .team/PLAN.keep2.bak
printf '%s\n' "$good" '| F-2 | the page look | https://nextjs.org/docs | F2-look.html | proven |' | mkplan
check "a web platform with a 'client' library may prove a look with HTML" "$squad" plan --check
printf '%s\n' "$good" | mkplan; printf '# Critique\n- [ ] F-1: the version is not in the lock file\nITEMS: 1\n' >.team/plan/critique.md
check "plan --check fails while a critique item has no answer" sh -c "'$squad' plan --check 2>&1 | grep -q 'has no answer: F-1: the version'"
check "the critique goes to the GPT critic seat in the plan tab" sh -c "'$squad' plan --critique >/dev/null && grep -q 'agent prompt plan-gpt .*Critique the plan' '$MOCK_LOG'"
printf '# Critique\n- [x] F-1: holds\n' >.team/plan/critique.md
check "a critique without its ITEMS line is not complete" sh -c "'$squad' plan --check 2>&1 | grep -q \"no 'ITEMS: <n>' line\""
printf '# Critique\n- [x] F-1: holds\nITEMS: 2\n' >.team/plan/critique.md
check "a critique whose ITEMS count does not match is not complete" sh -c "'$squad' plan --check 2>&1 | grep -q 'says ITEMS: 2 but has 1'"
printf '# Critique\n- [x] F-1: the proof is missing\nITEMS: 1\n' >.team/plan/critique.md
check "an item marked done without an Answer is not complete" sh -c "'$squad' plan --check 2>&1 | grep -q 'marked done but has no'"
printf '%s\n' "$good" '| | unsupported claim | | | unproven |' | mkplan; printf '# Critique\nITEMS: 0\n' >.team/plan/critique.md
check "a claim row without an id fails the check" sh -c "'$squad' plan --check 2>&1 | grep -q 'a feasibility row has no id'"
printf '%s\n' "$good" | mkplan
check "team.conf owner_name names the human in squad's messages" sh -c "printf 'owner_name Maria\n' >>.team/team.conf; TEAM_ROLE=lead '$squad' plan --approve 2>&1 | grep -q 'only Maria approves'; rc=\$?; sed -i.bak '/^owner_name /d' .team/team.conf; rm -f .team/team.conf.bak; exit \$rc"
check "an agent cannot approve a plan" sh -c "TEAM_ROLE=lead '$squad' plan --approve 2>&1 | grep -q 'only the owner approves'"
printf '# Critique\n- [x] F-1: the version — Answer: added the lock file line\nITEMS: 1\n' >.team/plan/critique.md
check "approve without a terminal is refused" sh -c "'$squad' plan --approve </dev/null 2>&1 | grep -q 'from your own terminal'"
check "a 'Status: approved' line written into the plan does not open the gate" sh -c "sed -i.bak 's/^Status: draft/Status: approved by the owner 2026-01-01 00:00/' .team/PLAN.md; rm -f .team/PLAN.md.bak; '$squad' dispatch dev-a T-777 2>&1 | grep -q 'before the owner approves the plan'"
sed -i.bak 's/^Status: approved by the owner 2026-01-01 00:00/Status: draft/' .team/PLAN.md; rm -f .team/PLAN.md.bak
approve >/dev/null 2>&1 || true
check "the owner approves a complete plan at a terminal, with the date" grep -qE '^Status: approved by the owner [0-9]{4}-' .team/PLAN.md
check "dispatch passes the plan gate once the plan is approved" says_not 'approves the plan' "$squad" dispatch dev-a T-777
printf '# T-778\n- Plan: F-1\n' >.team/tasks/T-778.md
check "a task of a feature plan waits for that plan's approval" sh -c "'$squad' dispatch dev-a T-778 2>&1 | grep -q 'feature plan F-1, which the owner has not approved'"
echo "- one more task" >>.team/PLAN.md
check "an edit after the approval voids it" sh -c "'$squad' dispatch dev-a T-777 2>&1 | grep -q 'before the owner approves the plan'"
rm -f .team/tasks/T-778.md .team/PLAN.keep2; rm -rf .team/plan .team/consult "$tmp/bin/codex"; printf '#!/bin/sh\n' >"$tmp/bin/codex"; chmod +x "$tmp/bin/codex"; cp "$tmp/plan.keep" .team/PLAN.md; { shasum -a 256 .team/PLAN.md 2>/dev/null || sha256sum .team/PLAN.md; } | cut -d' ' -f1 >"$HOME/.config/squad/approvals/proj4-PLAN.md.sha256"
check "the observer is not a reviewer pane" refuses grep -qE 'pane split .* --cwd [^ ]+ .*observer' "$MOCK_LOG"
check "the observer reads the devs' worktrees" grep -qE "^herdr agent start observer --kind claude .* --add-dir $tmp/proj4-team/dev-a " "$MOCK_LOG"

# 003 · trouble: stalled, login; the observer's passes
reset_log; rm -rf .team/observer/.seen .team/observer/.alerted "$tmp/state"
printf '%s dev-a T-400 DISPATCH round=1\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
mkdir -p .team/observer/.seen && echo $(( $(date +%s) - 3600 )) >.team/observer/.seen/dev-a
check "a seat with an open task and no work is stalled" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once | grep -q 'dev-a ○ stalled'"
check "the stall is logged once and the lead is told" sh -c "grep -q ' dev-a T-400 SEAT_STALLED' .team/events.log && grep -q 'agent prompt lead \[squad\] dev-a is stalled on T-400' '$MOCK_LOG'"
MOCK_DYNAMIC=1 "$squad" watch --once >/dev/null
check "the lead is told only once" test "$(grep -c 'dev-a is stalled' "$MOCK_LOG")" = 1
reset_log; rm -rf .team/observer/.alerted
check "a sign-in error is named" sh -c "MOCK_DYNAMIC=1 MOCK_PANE_TEXT='API Error: 403 · Please run /login' '$squad' watch --once | grep -q 'dev-a ○ login'"
reset_log; rm -rf .team/observer/.alerted
login_out=$(MOCK_DYNAMIC=1 MOCK_PANE_TEXT='Added the /login route' "$squad" watch --once)
check "a pane that only mentions /login is not a sign-in error" refuses grep -qF 'dev-a ○ login' <<<"$login_out"
check "the watcher records each running seat's conversation from herdr" sh -c "MOCK_AGENTS='{\"result\":{\"agents\":[{\"name\":\"rev-gpt\",\"agent_status\":\"idle\",\"agent_session\":{\"value\":\"cdx-0001\"}}]}}' '$squad' watch --once >/dev/null && grep -qx cdx-0001 .team/seats/rev-gpt.session"
reset_log; rm -f .team/observer/.last-pass .team/observer/.pass
check "the watcher starts the observer's first pass" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once --observe >/dev/null && grep -q 'agent prompt observer Observer pass 1 (first pass)' '$MOCK_LOG' && grep -q ' observer - OBSERVE pass=1' .team/events.log"
reset_log
check "no second pass while nothing happened" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once --observe >/dev/null; ! grep -q 'Observer pass 2' '$MOCK_LOG'"
printf '%s lead T-401 MERGE abc\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
check "a merge starts the next pass" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once --observe >/dev/null; grep -q 'Observer pass 2 (new events)' '$MOCK_LOG'"
check "041: a later pass starts with an empty conversation and names the first new line" sh -c "sed -n '/agent prompt observer \/clear/,\$p' '$MOCK_LOG' | grep -qE 'Observer pass 2 .* new from line [0-9]+\.'"
printf '# Now — pass 2\nLargest loss: 45 min\n' >.team/observer/NOW.md; echo 0 >.team/observer/.last-pass; reset_log
check "a loss over 30 min gets a deep pass on the stronger model" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once --observe >/dev/null; grep -q 'agent prompt observer /model claude-opus-5-6' '$MOCK_LOG' && grep -q 'deep pass' '$MOCK_LOG'"
echo 0 >.team/observer/.last-pass; reset_log
check "the pass after a deep pass is back on the observer's own model" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once --observe >/dev/null; grep -q 'agent prompt observer /model claude-sonnet-5-5' '$MOCK_LOG'"
printf '# Now\nLargest loss: 5 min (T-012, at 14:30)\n' >.team/observer/NOW.md; echo 0 >.team/observer/.last-pass; rm -f .team/observer/.deep-for; reset_log
check "a small loss next to other numbers gets no deep pass" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once --observe >/dev/null; ! grep -q 'agent prompt observer /model claude-opus' '$MOCK_LOG'"

# 004 · consult and decisions
cat >"$tmp/bin/codex" <<'CODEX'
#!/usr/bin/env bash
echo "codex $*" >>"$MOCK_LOG"
while [ $# -gt 0 ]; do [ "$1" = -o ] && { printf '### Options\n1. A\n### Recommendation\nA, per https://www.w3.org/WAI/WCAG22/\n' >"$2"; }; shift; done
CODEX
chmod +x "$tmp/bin/codex"; reset_log
check "consult runs GPT Sol read-only with web search and writes the file" sh -c "'$squad' consult --wait 'Which contrast rule applies?' src/a.css >/dev/null && test -s .team/consult/1.md"
check "consult passes the model, the effort and read-only" grep -qE '^codex --search exec -m gpt-6.1-sol -c model_reasoning_effort=medium -s read-only --skip-git-repo-check -o [^ ]+/consult/1.md.tmp You are a senior engineer' "$MOCK_LOG"
check "the consult prompt carries the question, the files and the source order" sh -c "grep -q '^Which contrast rule applies?' '$MOCK_LOG' && grep -q '^- src/a.css' '$MOCK_LOG' && grep -q 'W3C and WCAG' '$MOCK_LOG'"
check "the consult file names the question and the answer" sh -c "grep -q 'Question: Which contrast rule applies?' .team/consult/1.md && grep -q 'w3.org' .team/consult/1.md"
"$squad" consult 'first question' >/dev/null; "$squad" consult 'second question' >/dev/null; sleep 2
check "two consults started together get their own numbers" sh -c "grep -q 'Question: first question' .team/consult/2.md && grep -q 'Question: second question' .team/consult/3.md"
check "consult is in the events" sh -c "grep -q ' CONSULT n=1 Which contrast' .team/events.log && grep -q ' CONSULT_READY n=1' .team/events.log"
cat >>.team/DECISIONS.md <<'DEC'

## D-001 · Contrast of the muted text
- Time: 2026-11-13 16:00
- Question: Which ratio applies to the muted label?
- Options: 1. 4.5:1 2. 3:1
- Claude: 4.5:1, it is text
- GPT: consult/1.md — 4.5:1
- Sources: https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum (WCAG 2.2, read 2026-11-13)
- Decision: 4.5:1
- Why: SC 1.4.3 covers text
- Status: provisional — open decision for the owner
DEC
check "decisions --check passes a full block" "$squad" decisions --check
check "decisions --check writes each decision into the ledger once" sh -c "'$squad' decisions --check >/dev/null; test \$(grep -c ' - DECISION D-001 provisional' .team/events.log) = 1"
check "the template's example block is not a decision" sh -c "test \"\$('$squad' decisions | wc -l | tr -d ' ')\" = 1"
printf '\n## D-002 · Half done\n- Time: 2026-11-13\n- Question: q\n- Options: o\n- Claude: c\n- GPT: none: not a real issue\n- Sources: s\n- Decision: d\n- Why:\n- Status: final\n' >>.team/DECISIONS.md
check "decisions --check fails a block with an empty field" refuses "$squad" decisions --check
cp .team/team.conf "$tmp/conf.keep"; printf 'consult claude -p\n' >>.team/team.conf
check "consult refuses an agent other than Codex" refuses "$squad" consult --wait 'x'
cp "$tmp/conf.keep" .team/team.conf

# 003/004/005 · the report page
cat >.team/events.log <<'EVENTS'
2026-11-13 10:00:00 dev-a T-500 DISPATCH round=1 u=10/5 c=20/3
2026-11-13 10:20:00 dev-a T-500 DONE report=T-500-dev.md u=14/5 c=23/3
2026-11-13 10:25:00 tester T-500 DISPATCH round=1
2026-11-13 10:40:00 tester T-500 FAIL report=T-500-test.md
2026-11-13 10:45:00 dev-a T-500 DISPATCH round=1 u=15/5
2026-11-13 10:55:00 dev-a T-500 DONE report=T-500-dev.md u=17/5
2026-11-13 11:00:00 tester T-500 DISPATCH round=1
2026-11-13 11:10:00 tester T-500 PASS report=T-500-test.md
2026-11-13 11:12:00 rev-gpt T-500 DISPATCH round=1
2026-11-13 11:20:00 rev-gpt T-500 APPROVE report=T-500-review-1.md
2026-11-13 11:30:00 lead T-500 MERGE abc123
EVENTS
printf '# Now — pass 3\nLargest loss: 12 min\nT-500 waited 5 min for the tester.\n' >.team/observer/NOW.md
printf '## S-1 · Batch the tester queue\n- Status: open\n- Problem: queue\n' >.team/observer/SUGGESTIONS.md
html=$("$squad" report)
check "report writes one HTML page" test -s "$html"
check "the page has its seven tabs, To test first" sh -c "for t in To-test Decisions Observer Timeline QA Cost Events; do grep -q \"data-t=.\$t.\" '$html' || exit 1; done"
check "the page shows each decision with its status and the GPT consult" sh -c "grep -q 'D-001' '$html' && grep -q 'open decision for the owner' '$html' && grep -q 'GPT consult (consult/1.md)' '$html'"
check "the page shows the observer's now and suggestions" sh -c "grep -q 'T-500 waited 5 min for the tester' '$html' && grep -q 'Batch the tester queue' '$html'"
check "the timeline has the task's minutes: total 90, dev 30, test 25, review 8" grep -qE '<tr><td>T-500</td><td>merged</td><td class=n>90</td><td class=n>30</td><td class=n>25</td><td class=n>8</td>' "$html"
check "the cost tab sums the seat minutes and the Claude and Codex usage points" grep -qE '<tr><td>T-500</td><td class=n>63</td><td class=n>6</td><td class=n>3</td><td class=n>\?</td></tr>' "$html"
check "the live report shows the cost too" sh -c "printf q | '$squad' report --live | grep -qE 'T-500 +merged .*│ 6 · 3\$'"
check "an event records Codex usage when Codex has data" sh -c "CODEX_HOME='$cx' '$squad' done dev-a T-303 BLOCKED >/dev/null; grep -E ' dev-a T-303 BLOCKED .* c=42/7' .team/events.log"
check "the QA tab counts the tester's FAIL" grep -qE '<tr><td>T-500</td><td>[a-z]+</td><td class=n>[0-9]+</td><td class=n>0</td><td class=n>1</td>' "$html"
check "the page escapes HTML in the files" sh -c "printf '<script>x</script>\n' >>.team/observer/NOW.md; '$squad' report >/dev/null; ! grep -q '<script>x' '$html'"
printf 'see http://x"onmouseover="alert(1) now\n' >>.team/observer/NOW.md
printf '\n## D-9<b>x</b> · t\n- Status: final\n' >>.team/DECISIONS.md
"$squad" report >/dev/null
check "a quote in a link cannot add an attribute" refuses grep -q '" *onmouseover=' "$html"
check "a decision id with markup is escaped" refuses grep -q 'D-9<b>' "$html"
printf '## S-1 · Batch\n- Status: adopted\n' >.team/observer/SUGGESTIONS.md
check "the live report runs with no open suggestion" sh -c "printf q | '$squad' report --live | grep -q 'OBSERVER' "
check "init copies the lessons file" test -f .team/LESSONS.md
printf '10:00:00 dev-a T-9 DONE\n10:30:00 tester T-9 PASS\n' >.team/events.log
check "the report reads an older events.log (time only)" sh -c "'$squad' report >/dev/null && grep -q '<td>T-9</td>' '$html'"

# 006 · one herdr session per repository, and resume
reset_log
check "outside herdr, up brings the team up in the repository's own session" sh -c "env -u HERDR_ENV SQUAD_NO_ATTACH=1 '$squad' up >/dev/null 2>&1; grep -q 'sock=$tmp/home/.config/herdr/sessions/proj4/herdr.sock' '$MOCK_LOG'"
reset_log
check "outside herdr, up then attaches the session" sh -c "env -u HERDR_ENV '$squad' up >/dev/null 2>&1; grep -q '^herdr session attach proj4' '$MOCK_LOG'"
check "inside another repository's session, up refuses and names the session" sh -c "echo /x.sock >.team/herdr.sock; HERDR_SOCKET_PATH=/other/herdr.sock '$squad' up 2>&1 | grep -q 'herdr session attach proj4'"
rm -f .team/herdr.sock
check "a Claude seat records its session id from its SessionStart hook" sh -c "echo '{\"session_id\":\"11111111-2222-3333-4444-555555555555\",\"source\":\"clear\"}' | '$squad' session-id dev-b && grep -qx 11111111-2222-3333-4444-555555555555 .team/seats/dev-b.session"
check "the session-id hook never fails" sh -c "echo 'not json' | '$squad' session-id dev-b"
check "Claude seats start with the hook settings" grep -qE "^herdr agent start dev-b --kind claude .* --settings $tmp/proj4/.team/seats/dev-b.settings.json" "$MOCK_LOG"
check "the settings run squad session-id for the seat" sh -c "jq -e '.hooks.SessionStart[0].hooks[0].command | contains(\"session-id\") and contains(\"dev-b\")' .team/seats/dev-b.settings.json"
# a conversation that can be resumed has at least one user turn (an empty one is refused by Claude Code)
mkdir -p "$tmp/home/.claude/projects/x" && printf '{"type":"user","message":{"role":"user","content":"hi"}}\n' >"$tmp/home/.claude/projects/x/11111111-2222-3333-4444-555555555555.jsonl"
echo 22222222-0000-0000-0000-000000000000 >.team/seats/dev-c.session
mkdir -p "$CODEX_HOME/sessions/2026/11/13"
printf '{"type":"session_meta","payload":{"id":"cdx-0001"}}\n' >"$CODEX_HOME/sessions/2026/11/13/rollout-2026-11-13T10-00-00-cdx-0001.jsonl"
printf '{"type":"session_meta","payload":{"id":"cdx-other"}}\n' >"$CODEX_HOME/sessions/2026/11/13/rollout-2026-11-13T11-00-00-cdx-other.jsonl"
echo cdx-0001 >.team/seats/rev-gpt.session   # the fresh starts above forgot it (054)
cp .team/team.conf "$tmp/conf058" && sed -i.bak 's#^\(seat *rev-gpt .*\)$#\1 --add-dir /opt/two --add-dir=/opt/one --add-dir=-work#' .team/team.conf
layout_up 160
cp "$tmp/conf058" .team/team.conf
check "after a restart a Claude seat resumes its own conversation" grep -qE '^herdr agent start dev-b --kind claude .* -- --resume 11111111-2222-3333-4444-555555555555 --model claude-opus-5-6' "$MOCK_LOG"
check "a seat whose conversation is gone starts fresh and says so" sh -c "grep -qE '^herdr agent start dev-c --kind claude .* -- --model' '$MOCK_LOG' && grep -q ' dev-c - FRESH_START' .team/events.log"
check "the Codex reviewer resumes its own recorded session, not a newer one" grep -qE '^herdr agent start rev-gpt --kind codex .* -- resume cdx-0001 -m gpt-6.1-sol' "$MOCK_LOG"
check "058: a resumed Codex seat gets its folders as config, also both forms of --add-dir in team.conf" grep -qE '^herdr agent start rev-gpt .* resume cdx-0001 .* -c sandbox_workspace_write\.writable_roots=\["/opt/two","/opt/one","-work","[^"]*/proj4/\.team","[^"]*/proj4/\.git"\]' "$MOCK_LOG"
check "058: and no --add-dir, which codex 0.178 and later refuse on resume" refuses grep -qE '^herdr agent start rev-gpt .* resume cdx-0001 .*--add-dir' "$MOCK_LOG"
check "a restart is logged with the resumed seats" grep -qE ' squad - RESTART resumed: .*dev-b' .team/events.log
reset_log; rm -f .team/.briefed/*
SQUAD_FRESH=1 MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1
check "up --fresh starts new conversations" refuses grep -qE '^herdr agent start .* (--resume|-- resume) ' "$MOCK_LOG"
reset_log; rm -f .team/.briefed/*
# the fresh start above set the floor and cleared .session: dev-b's conversation counts again
echo 0 >.team/seats/dev-b.floor; echo 11111111-2222-3333-4444-555555555555 >.team/seats/dev-b.session; echo cdx-0001 >.team/seats/rev-gpt.session
MOCK_FAIL_RESUME=dev-b MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1 || true
# 036: a refused resume never starts the seat fresh (the live team, 23 Nov 2026: a fresh lead began "continue Phase 3" while the team was stopped)
check "036: a refused resume leaves the seat stopped: no fresh start" sh -c "grep -qE '^herdr agent start dev-b .* -- --resume ' '$MOCK_LOG' && ! grep -qE '^herdr agent start dev-b --kind claude .* -- --model claude-opus-5-6' '$MOCK_LOG'"
check "036: and logs RESUME_FAILED and tells the owner" sh -c "grep -q ' dev-b - RESUME_FAILED the resume of 11111111-2222-3333-4444-555555555555 did not start' .team/events.log && grep -q 'notification show squad: dev-b could not resume' '$MOCK_LOG'"
check "036 (review): a seat resumed in a run that stopped early keeps its mark for the restart note" test -f .team/seats/rev-gpt.resumed
reset_log; rm -f .team/.briefed/rev-gpt
ws4='{"result":{"workspaces":[{"workspace_id":"w5","label":"proj4 team"}]}}'
panes4='{"result":{"panes":[{"pane_id":"w5:p1","label":"lead"},{"pane_id":"w5:p2","label":"dev-a"},{"pane_id":"w5:p3","label":"dev-b"},{"pane_id":"w5:p4","label":"dev-c"},{"pane_id":"w5:p5","label":"tester"},{"pane_id":"w5:p6","label":"rev-gpt"},{"pane_id":"w5:p7","label":"observer"},{"pane_id":"w5:p8","label":"planner"},{"pane_id":"w5:p9","label":"plan-gpt"}]}}'
evn=$(wc -l <.team/events.log)
MOCK_WS="$ws4" MOCK_PANES="$panes4" MOCK_AGENTS='{"result":{"agents":[{"name":"rev-gpt","agent_status":"idle","pane_id":"w5:p6","workspace_id":"w5","agent":"codex"}]}}' MOCK_WIDTH=160 "$squad" up --fresh dev-b >/dev/null 2>&1 || true
check "036 (review): the next run counts that seat as resumed, not as started blank" sh -c "tail -n +$((evn + 1)) .team/events.log | grep -qE ' squad - RESTART resumed: .*rev-gpt' && test ! -f .team/seats/rev-gpt.resumed"
# 036 (CodeRabbit): a briefed observer that a stopped run resumed still gets the restart note
reset_log; mkdir -p .team/.briefed; : >.team/.briefed/observer; : >.team/seats/observer.resumed
MOCK_WS="$ws4" MOCK_PANES="$panes4" MOCK_AGENTS='{"result":{"agents":[{"name":"observer","agent_status":"idle","pane_id":"w5:p7","workspace_id":"w5","agent":"claude"}]}}' MOCK_WIDTH=160 "$squad" up --fresh dev-b >/dev/null 2>&1 || true
check "036 (CodeRabbit): a briefed observer with the resumed mark gets the restart note" sh -c "grep -q '^herdr agent prompt observer .*restart' '$MOCK_LOG' && test ! -f .team/seats/observer.resumed"
# 036 (CodeRabbit): the observer's mark stays when its note could not be sent, so a later run sends it again
reset_log; : >.team/seats/observer.resumed
MOCK_FAIL_PROMPT=observer MOCK_WS="$ws4" MOCK_PANES="$panes4" MOCK_AGENTS='{"result":{"agents":[{"name":"observer","agent_status":"idle","pane_id":"w5:p7","workspace_id":"w5","agent":"claude"}]}}' MOCK_WIDTH=160 "$squad" up --fresh dev-b >/dev/null 2>&1 || true
check "036 (CodeRabbit): a restart note that could not be sent keeps the observer's mark" test -f .team/seats/observer.resumed
rm -f .team/seats/observer.resumed
# 036 (CodeRabbit): a resumed lead that is already briefed gets its restart note by prompt
reset_log; : >.team/.briefed/lead; : >.team/seats/lead.resumed
MOCK_WS="$ws4" MOCK_PANES="$panes4" MOCK_AGENTS='{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w5:p1","workspace_id":"w5","agent":"claude"}]}}' MOCK_WIDTH=160 "$squad" up --fresh dev-b >/dev/null 2>&1 || true
check "036 (CodeRabbit): a briefed lead with the resumed mark gets the restart note" sh -c "grep -q '^herdr agent prompt lead .*restarted the team' '$MOCK_LOG' && test ! -f .team/seats/lead.resumed"
# 036 (CodeRabbit): a fresh start clears a pending resumed mark; an adopted agent whose resume timed out keeps it
reset_log; : >.team/seats/dev-b.resumed
MOCK_WIDTH=160 "$squad" up --fresh dev-b >/dev/null 2>&1 || true
check "036 (CodeRabbit): a fresh start clears the seat's resumed mark" test ! -f .team/seats/dev-b.resumed
reset_log; rm -f .team/.briefed/* .team/seats/dev-b.resumed; echo 0 >.team/seats/dev-b.floor; echo 11111111-2222-3333-4444-555555555555 >.team/seats/dev-b.session
MOCK_FAIL_RESUME=dev-b MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1 || true
check "036 (CodeRabbit): a resume that did not become ready leaves the resumed mark for an adoption" test -f .team/seats/dev-b.resumed
reset_log; evn=$(wc -l <.team/events.log)
MOCK_WS="$ws4" MOCK_PANES="$panes4" MOCK_AGENTS='{"result":{"agents":[{"name":null,"agent_status":"idle","pane_id":"w5:p3","workspace_id":"w5","agent":"claude"}]}}' MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1 || true
check "036 (CodeRabbit): the adopted agent is counted as resumed" sh -c "tail -n +$((evn + 1)) .team/events.log | grep -qE ' squad - RESTART resumed: .*dev-b'"
rm -f .team/seats/dev-b.resumed
# 046: a seat that herdr restored without its squad options (29 Nov 2026): squad up says so, names the setting, and types nothing
a46() { printf '{"result":{"agents":[{"name":%s,"agent_status":"idle","pane_id":"%s","workspace_id":"w5","agent":"claude"}]}}' "$1" "$2"; }
up46() { reset_log; MOCK_AGENTS=$1 MOCK_WS="$ws4" MOCK_PANES="$panes4" MOCK_WIDTH=160 "$squad" up >"$tmp/up46" 2>&1 || true; }
MOCK_CMDLINE='claude --resume 11111111-2222-3333-4444-555555555555' up46 "$(a46 '"dev-b"' w5:p3)"
check "046: up names a running seat without its squad options, what to do and the herdr setting" grep -q "dev-b runs without its squad options: .*resume_agents_on_restore = false" "$tmp/up46"
for n46 in lead:w5:p1 observer:w5:p7; do p46=${n46#*:}; n46=${n46%%:*}; rm -f .team/.briefed/$n46; : >.team/seats/$n46.resumed
MOCK_CMDLINE='claude --resume 11111111-2222-3333-4444-555555555555' up46 "$(a46 "\"$n46\"" "$p46")"
check "046: it types nothing into it, and keeps its marks for the right start ($n46)" sh -c "grep -q '$n46 runs without its squad options' '$tmp/up46' && ! grep -qE 'agent (prompt|start|send-keys) $n46|pane run $p46 ' '$MOCK_LOG' && test ! -f .team/.briefed/$n46 && test -f .team/seats/$n46.resumed"
rm -f .team/seats/$n46.resumed; done
rm -f .team/.briefed/dev-b; MOCK_CMDLINE='claude --resume 11111111-2222-3333-4444-555555555555' up46 "$(a46 null w5:p3)"
check "046: an agent that herdr restored without a name is named too, and is not briefed" sh -c "grep -q 'dev-b runs without its squad options' '$tmp/up46' && test ! -f .team/.briefed/dev-b"
MOCK_CMDLINE="claude --append-system-prompt-file $PWD/.team/seats/dev-b.md" up46 "$(a46 '"dev-b"' w5:p3)"
check "046: a running seat with its options is only already running" sh -c "grep -q 'dev-b already running' '$tmp/up46' && ! grep -q 'dev-b runs without' '$tmp/up46'"
# 046: a herdr server that stops during a start is named as the cause (29 Nov 2026: a false RESUME_FAILED)
echo 0 >.team/seats/dev-b.floor; echo 11111111-2222-3333-4444-555555555555 >.team/seats/dev-b.session
stop46() { reset_log; rm -f .team/.briefed/* "$tmp/stopped"; evn=$(wc -l <.team/events.log); rc=0; MOCK_WIDTH=160 env "$@" >"$tmp/up46" 2>&1 || rc=$?; tail -n +$((evn + 1)) .team/events.log >"$tmp/ev46"; rm -f "$tmp/stopped"; }
one46="test \$(grep -c ' squad - HERDR_STOPPED ' '$tmp/ev46') = 1 && grep -q 'herdr is not running' '$tmp/up46'"
stop46 HERDR_ENV=1 MOCK_STOPPED=dev-b "$squad" up
check "046: herdr stops during a resume: HERDR_STOPPED once, exit 1, no RESUME_FAILED, no other seat started" sh -c "test $rc = 1 && $one46 && grep -q 'agent start dev-b .*--resume' '$MOCK_LOG' && ! grep -q RESUME_FAILED '$tmp/ev46' && ! grep -qE 'agent start (dev-c|tester|rev-gpt) ' '$MOCK_LOG'"
stop46 HERDR_ENV=1 SQUAD_FRESH=1 MOCK_STOPPED=dev-b "$squad" up
check "046: the same for a fresh start" sh -c "test $rc = 1 && $one46"
stop46 HERDR_ENV=1 MOCK_STOPPED_RUN=1 "$squad" up
check "046: the same when the server is gone before the start" sh -c "test $rc = 1 && $one46 && ! grep -q 'agent start' '$MOCK_LOG'"
stop46 -u HERDR_ENV MOCK_STOPPED=dev-b "$squad" up
check "046: from outside herdr too: exit 1, and the session is not opened again" sh -c "test $rc = 1 && $one46 && grep -q 'bringing the team up in it' '$tmp/up46' && ! grep -q 'session attach' '$MOCK_LOG'"
for s46 in planner plan-gpt; do stop46 HERDR_ENV=1 MOCK_STOPPED=$s46 MOCK_WS="$ws4" MOCK_PANES="$panes4" "$squad" start-seat planner
check "046: start-seat says only that herdr is not running ($s46)" sh -c "test $rc = 1 && $one46 && ! grep -q 'did not start' '$tmp/up46'"; done
# 046: the shipped presets
check "046: every preset runs its lead, its planner and its escalation on Opus 5.6" sh -c "for f in default large small; do f=$here/../presets/\$f.conf; grep -qE '^seat +lead +claude .*--model claude-opus-5-6' \$f && grep -qE '^seat +planner +claude .*--model claude-opus-5-6' \$f && grep -qx 'escalate_model claude-opus-5-6' \$f || exit 1; done"
check "046: no file squad ships names Fable" refuses grep -rqi fable "$here/../bin" "$here/../presets" "$here/../templates" "$here/../docs" "$here/../README.md" "$here/../install.sh"
# 036 (CodeRabbit): a watch pass does not put a session from before the floor back into .session
printf 'aaaa-old\ncccc-new\n' >.team/seats/dev-z.sessions; echo 1 >.team/seats/dev-z.floor; echo cccc-new >.team/seats/dev-z.session
printf 'seat dev-z claude dev -\n' >>.team/team.conf
MOCK_AGENTS='{"result":{"agents":[{"name":"dev-z","agent_status":"idle","agent_session":{"value":"aaaa-old"}}]}}' "$squad" watch --once >/dev/null 2>&1 || true
check "036 (CodeRabbit): a stale session from the watch does not replace the one after a /clear" grep -qx cccc-new .team/seats/dev-z.session
sed -i.bak '/^seat dev-z /d' .team/team.conf && rm -f .team/team.conf.bak .team/seats/dev-z.*
# 036 (CodeRabbit): a transcript that cannot be read is not taken for an empty one: squad tries the resume
reset_log; rm -f .team/.briefed/*; echo 0 >.team/seats/dev-b.floor; echo 11111111-2222-3333-4444-555555555555 >.team/seats/dev-b.session
chmod 000 "$tmp/home/.claude/projects/x/11111111-2222-3333-4444-555555555555.jsonl"
MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1 || true
chmod 644 "$tmp/home/.claude/projects/x/11111111-2222-3333-4444-555555555555.jsonl"
check "036 (CodeRabbit): an unreadable transcript is resumed, not replaced by a fresh start" grep -qE '^herdr agent start dev-b --kind claude .* -- --resume 11111111-2222-3333-4444-555555555555 ' "$MOCK_LOG"
reset_log; rm -f .team/.briefed/*; echo 0 >.team/seats/dev-b.floor; echo 11111111-2222-3333-4444-555555555555 >.team/seats/dev-b.session
MOCK_FAIL_RESUME=1 MOCK_PANE_TEXT='Do you trust the files in this folder?' MOCK_WIDTH=160 "$squad" up >"$tmp/up036.out" 2>&1 || true
check "036 (review): a resume that stops on a dialog gets the dialog's hint, not only the fresh-start way out" grep -q 'choose trust' "$tmp/up036.out"
# 036 (review): the owner goes back to a conversation from before the floor: it counts again
printf 'aaaa-r\ncccc-c\n' >.team/seats/dev-z.sessions; echo 1 >.team/seats/dev-z.floor
echo '{"session_id":"aaaa-r","source":"resume"}' | "$squad" session-id dev-z
check "036 (review): a conversation from before the floor in use again counts again" sh -c "test \"\$(tail -1 .team/seats/dev-z.sessions)\" = aaaa-r && test \"\$(cat .team/seats/dev-z.floor)\" = 0"
rm -f .team/seats/dev-z.*
# 036: the way out the notice names: only the named seat starts fresh, the others still resume
reset_log; rm -f .team/.briefed/*
MOCK_WIDTH=160 "$squad" up --fresh dev-b >/dev/null 2>&1
check "036: up --fresh <seat> starts only that seat fresh" sh -c "grep -qE '^herdr agent start dev-b --kind claude ' '$MOCK_LOG' && ! grep -qE '^herdr agent start dev-b .* --resume ' '$MOCK_LOG' && grep -qE '^herdr agent start rev-gpt --kind codex .* -- resume cdx-0001 ' '$MOCK_LOG'"
# 036 (review): a seat started fresh that has no turn yet does not go back to the conversation from before the fresh start
reset_log; rm -f .team/.briefed/*
printf '{"type":"ai-title","aiTitle":"x"}\n' >"$tmp/home/.claude/projects/x/88888888-0000-0000-0000-000000000000.jsonl"
echo '{"session_id":"88888888-0000-0000-0000-000000000000","source":"startup"}' | "$squad" session-id dev-b
MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1
check "036: after up --fresh <seat>, a restart does not resume the conversation from before it" sh -c "grep -qE '^herdr agent start dev-b --kind claude ' '$MOCK_LOG' && ! grep -qE '^herdr agent start dev-b .* --resume ' '$MOCK_LOG'"
check "036: up --fresh names only seats of the team" sh -c "! '$squad' up --fresh dev-zz >/dev/null 2>&1 && '$squad' up --fresh dev-zz 2>&1 | grep -q \"'dev-zz' is not a seat\""
# 036 (review): a fresh start that fails before the agent records its session does not leave the old one to resume
reset_log; rm -f .team/.briefed/*
echo 11111111-2222-3333-4444-555555555555 >.team/seats/dev-b.session
MOCK_WIDTH=160 "$squad" up --fresh dev-b >/dev/null 2>&1 || true
check "036: a fresh start clears the recorded session" test ! -s .team/seats/dev-b.session
echo 0 >.team/seats/dev-b.floor
# 036: an empty session recorded after the real one (an exit with "Move to background") is passed over for the newest one with a turn
reset_log; rm -f .team/.briefed/*
printf '{"type":"ai-title","aiTitle":"x"}\n' >"$tmp/home/.claude/projects/x/33333333-0000-0000-0000-000000000000.jsonl"
printf '11111111-2222-3333-4444-555555555555\n33333333-0000-0000-0000-000000000000\n' >.team/seats/dev-b.sessions
echo 33333333-0000-0000-0000-000000000000 >.team/seats/dev-b.session
MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1
check "036: an empty recorded session is passed over: the seat resumes its newest conversation with a turn" grep -qE '^herdr agent start dev-b --kind claude .* -- --resume 11111111-2222-3333-4444-555555555555 ' "$MOCK_LOG"
# 036 (review): a /clear, then an exit with "Move to background": the empty session after the clear wins, the seat starts fresh
reset_log; rm -f .team/.briefed/*
for c in 55555555-0000-0000-0000-000000000000 66666666-0000-0000-0000-000000000000; do printf '{"type":"ai-title","aiTitle":"x"}\n' >"$tmp/home/.claude/projects/x/$c.jsonl"; done
touch -t 202611230900 "$tmp/home/.claude/projects/x/11111111-2222-3333-4444-555555555555.jsonl"
touch -t 202611231000 "$tmp/home/.claude/projects/x/55555555-0000-0000-0000-000000000000.jsonl"
touch -t 202611231100 "$tmp/home/.claude/projects/x/66666666-0000-0000-0000-000000000000.jsonl"
printf '11111111-2222-3333-4444-555555555555\n55555555-0000-0000-0000-000000000000\n66666666-0000-0000-0000-000000000000\n' >.team/seats/dev-b.sessions
echo 1 >.team/seats/dev-b.floor   # the /clear started 55555555: the one session before it does not count
echo 66666666-0000-0000-0000-000000000000 >.team/seats/dev-b.session
MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1
check "036: a /clear then a background exit: the seat starts fresh, not in the conversation before the clear" sh -c "grep -qE '^herdr agent start dev-b --kind claude ' '$MOCK_LOG' && ! grep -qE '^herdr agent start dev-b .* --resume ' '$MOCK_LOG'"
# 036 (review): the conversation used last wins, not the one recorded last for the first time
reset_log; rm -f .team/.briefed/*; echo 0 >.team/seats/dev-b.floor
printf '{"type":"user","message":{"role":"user","content":"b"}}\n' >"$tmp/home/.claude/projects/x/77777777-0000-0000-0000-000000000000.jsonl"
touch -t 202611231200 "$tmp/home/.claude/projects/x/77777777-0000-0000-0000-000000000000.jsonl"
touch -t 202611231300 "$tmp/home/.claude/projects/x/11111111-2222-3333-4444-555555555555.jsonl"
printf '11111111-2222-3333-4444-555555555555\n77777777-0000-0000-0000-000000000000\n66666666-0000-0000-0000-000000000000\n' >.team/seats/dev-b.sessions
echo 66666666-0000-0000-0000-000000000000 >.team/seats/dev-b.session
MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1
check "036: the seat resumes the conversation it used last, not the newest one in the list" grep -qE '^herdr agent start dev-b --kind claude .* -- --resume 11111111-2222-3333-4444-555555555555 ' "$MOCK_LOG"
# 036: an empty session that a /clear started is meant to be empty: the seat starts fresh, it does not go back past the clear
reset_log; rm -f .team/.briefed/*
echo '{"session_id":"44444444-0000-0000-0000-000000000000","source":"clear"}' | "$squad" session-id dev-b
printf '{"type":"ai-title","aiTitle":"x"}\n' >"$tmp/home/.claude/projects/x/44444444-0000-0000-0000-000000000000.jsonl"
check "036: a /clear sets the floor: the sessions before it are never resumed" sh -c "test \"\$(cat .team/seats/dev-b.floor)\" = \"\$(( \$(grep -nxF 44444444-0000-0000-0000-000000000000 .team/seats/dev-b.sessions | cut -d: -f1) - 1 ))\""
MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1
check "036: after a /clear with no turn yet the seat starts fresh, not in the conversation before the clear" sh -c "grep -qE '^herdr agent start dev-b --kind claude ' '$MOCK_LOG' && ! grep -qE '^herdr agent start dev-b .* --resume ' '$MOCK_LOG'"
reset_log; rm -f .team/.briefed/*
check "a layout with no client attached (height 0) still starts" env MOCK_WIDTH=0 MOCK_HEIGHT=0 "$squad" up
sleep 30 & other_up=$!; ln -s "$other_up" .team/up.lock
check "a second squad up refuses while one runs" sh -c "'$squad' up 2>&1 | grep -q \"another 'squad up' for this team is running (pid $other_up\""
kill "$other_up"; wait "$other_up" 2>/dev/null || true; rm -f .team/up.lock
reset_log; rm -f .team/.briefed/*
taken_out=$(MOCK_TAKEN=dev-b "$squad" up 2>&1 || true)
check "a seat name taken in another workspace is named as such" grep -q 'already runs a seat named .dev-b. (usually a second .squad up.)' <<<"$taken_out"
check "up removes its lock when it ends" test ! -L .team/up.lock

# ---- 008 · snapshot runs, process groups, sample mode, team.conf kept up to date --------
cd "$tmp/proj4"
dc="$tmp/proj4-team/dev-c"
git -C "$dc" switch -q -c task/T-800 team/integration
echo one >"$dc/marker.txt"; git -C "$dc" add marker.txt; git -C "$dc" commit -qm "T-800 marker"
want=$(git -C "$dc" rev-parse --short HEAD); wantfull=$(git -C "$dc" rev-parse HEAD)
sed -i.bak "s#^setup.*#setup echo ran >>'$tmp/setup-runs'#" .team/team.conf && rm -f .team/team.conf.bak; rm -f "$tmp/setup-runs"
out=$( cd "$dc" && "$squad" heavy dev-c T-800 -- sh -c 'git rev-parse --short HEAD; pwd -P' 2>/dev/null )
check "a dev's run happens in its snapshot, at the commit it recorded" sh -c "printf '%s' \"\$1\" | grep -qx '$want' && printf '%s' \"\$1\" | grep -qx '$tmp/proj4-team/.runs/dev-c'" _ "$out"
check "the run names its snapshot" grep -qE " dev-c T-800 HEAVY_START sha=$wantfull limit=10m in=.runs/dev-c " .team/events.log
( cd "$dc" && "$squad" heavy dev-c T-801 -- sh -c 'sleep 2; cat marker.txt' >"$tmp/snapout" 2>/dev/null ) & hb=$!
sleep 1; echo two >"$dc/marker.txt"; wait "$hb"; git -C "$dc" checkout -q marker.txt
check "the dev's worktree can change while its run reads the snapshot" grep -qx one "$tmp/snapout"
check "the setup ran once in the snapshot" test "$(wc -l <"$tmp/setup-runs" | tr -d ' ')" = 1
"$squad" heavy dev-c T-802 -- true >/dev/null 2>&1
check "the setup does not run again while no lockfile changed" test "$(wc -l <"$tmp/setup-runs" | tr -d ' ')" = 1
echo '{}' >"$dc/package-lock.json"; git -C "$dc" add package-lock.json; git -C "$dc" commit -qm lock
"$squad" heavy dev-c T-803 -- true >/dev/null 2>&1
check "a changed lockfile runs the setup again" test "$(wc -l <"$tmp/setup-runs" | tr -d ' ')" = 2
sed -i.bak "s#^setup.*#setup#" .team/team.conf && rm -f .team/team.conf.bak
mkdir -p "$dc/sub"; echo x >"$dc/sub/f"; git -C "$dc" add sub; git -C "$dc" commit -qm sub
check "the run starts in the same subfolder of the snapshot" sh -c "cd '$dc/sub' && '$squad' heavy dev-c T-804 -- pwd -P 2>/dev/null | grep -qx '$tmp/proj4-team/.runs/dev-c/sub'"

# process groups
rc=0; SQUAD_HEAVY_LIMIT_SECONDS=1 "$squad" heavy tester T-805 -- sh -c 'sleep 42.25 & sleep 42.5' >/dev/null 2>&1 || rc=$?
check "a timed-out run ends every process of its group" sh -c "test $rc = 124 && ! pgrep -f 'sleep 42[.]25' >/dev/null && ! pgrep -f 'sleep 42[.]5' >/dev/null"
hid061() { ! "$squad" heavy tester T-805 -- bash -c "$1" >"$tmp/hid061" 2>&1 && grep -q 'would count as passed' "$tmp/hid061"; }
check "061: a command that hides the exit code of its test is refused" hid061 'false; echo "exit $?"'
rc=0; "$squad" heavy tester T-805 -- bash -c '(exit 1) || { echo "the log"; exit 3; }' >"$tmp/hid061" 2>&1 || rc=$?
check "061: a command that shows its log after a failure runs, and keeps the failure" sh -c "test $rc = 3 && ! grep -q 'would count as passed' '$tmp/hid061'"
check "a stopped run never passes, even when it exits 0 on the signal" sh -c "SQUAD_HEAVY_LIMIT_SECONDS=1 '$squad' heavy tester T-806 -- sh -c 'trap \"exit 0\" TERM; sleep 43.1 & wait' >/dev/null 2>&1; test \$? = 124"
perl -e 'setpgrp(0, 0); exec "sh", "-c", "sleep 44.4 & sleep 44.5"' & orphan=$!
sleep 0.5; ln -s "dev-a:999999:$(date +%s)" "$HV"/lock; printf '%s %s\n' "$orphan" "$(LC_ALL=C TZ=UTC0 ps -o lstart= -p "$orphan" | tr -s ' ' | sed 's/^ //; s/ $//')" >"$HV"/lock.pgid
check "a dead owner's leftover run is ended before the lock is free" sh -c "'$squad' heavy tester T-807 -- true >/dev/null 2>&1 && ! pgrep -f 'sleep 44.[45]' >/dev/null"
wait "$orphan" 2>/dev/null || true

# sample mode
s1=$("$squad" heavy dev-c T-808 --sample -- echo '--shard={shard}' 2>/dev/null)
s2=$("$squad" heavy dev-c T-808 --sample -- echo '--shard={shard}' 2>/dev/null)
check "--sample puts one fixed shard of ten in the command" sh -c "printf '%s' \"\$1\" | grep -qxE -- '--shard=([1-9]|10)/10' && test \"\$1\" = \"\$2\"" _ "$s1" "$s2"
check "the sample is in the events" grep -qE ' dev-c T-808 HEAVY_START .* sample=([1-9]|10)/10 ' .team/events.log
check "--sample without {shard} is refused" sh -c "'$squad' heavy dev-c T-809 --sample -- echo all 2>&1 | grep -q 'needs {shard}'"
check "{shard} without --sample is refused" refuses "$squad" heavy dev-c T-809 -- echo '--shard={shard}'

# update-conf
cd "$tmp"; mkdir -p old && ( cd old && git init -q && git commit -q --allow-empty -m i )
mkdir -p old/.team
cat >old/.team/team.conf <<'OLDCONF'
seat lead    claude  lead    -  --model claude-opus-5-6
seat dev-a   claude  dev     -  --model claude-opus-5-6 --effort medium
seat dev-b   claude  dev     -  --model claude-opus-5-6 --effort medium
seat tester  claude  tester  -  --model claude-sonnet-5-5 --effort low

base team/integration
rounds 4
setup npm ci
OLDCONF
cd old
cp .team/team.conf "$tmp/old42"; o42=$("$squad" update-conf); 
check "042: update-conf writes plan optional into an existing team and says so" sh -c "grep -qx 'plan optional' .team/team.conf && printf '%s' \"\$1\" | grep -q 'plan optional'" _ "$o42"
cp "$tmp/old42" .team/team.conf
check "update-conf adds what an old team.conf lacks and says so" sh -c "'$squad' update-conf | grep -q 'line(s) added from preset .default.'"
check "it adds the new settings" sh -c "for k in heavy_timeout heavy_timeout_dev sample_percent verify_hook consult stall_minutes observe_minutes lead_clear_tokens escalate_model; do grep -qE \"^\$k \" .team/team.conf || exit 1; done"
check "it adds the GPT reviewer for the team's own devs, and the observer" sh -c "grep -qE '^seat rev-gpt codex reviewer dev-a,dev-b -m gpt-6.1-sol' .team/team.conf && grep -qE '^seat +observer +claude +observer' .team/team.conf"
check "it keeps what was there" sh -c "grep -qx 'rounds 4' .team/team.conf && grep -qx 'setup npm ci' .team/team.conf && test \$(grep -c '^rounds' .team/team.conf) = 1"
check "the updated file is valid" "$squad" status
check "update-conf adds the planner seat (Opus 5.6), once" sh -c "test \$(grep -cE '^seat +planner +claude +planner .*--model claude-opus-5-6' .team/team.conf) = 1"
check "a second run adds nothing" sh -c "'$squad' update-conf | grep -q 'nothing to add'"
printf 'name lead Atlas mauve\nnotify on\nstep 2\n' >>.team/team.conf
check "a team.conf with the Squad Deck lines (name, notify, step) still loads" "$squad" status
printf 'seat lead claude lead -\nseat dev-a claude dev -\nupgrade off\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "upgrade off leaves team.conf alone" test "$(wc -l <.team/team.conf | tr -d ' ')" = 3
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat tester claude tester -\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "an old unmarked one-dev team is taken as small: settings, no new seats" sh -c "head -1 .team/team.conf | grep -qx '# preset: small' && ! grep -qE 'reviewer|observer' .team/team.conf && grep -q '^heavy_timeout_dev' .team/team.conf"
printf '# preset: small\nseat lead claude lead -\nseat dev-a claude dev -\nseat tester claude tester -\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "a small team gets the settings but no reviewer or observer" sh -c "! grep -qE 'reviewer|observer' .team/team.conf && grep -q '^heavy_timeout_dev' .team/team.conf"
check "init records the preset of a new team" sh -c "cd '$tmp' && '$squad' new proj8 --preset large >/dev/null && head -1 proj8/.team/team.conf | grep -qx '# preset: large'"
mkdir -p "$XDG_CONFIG_HOME/squad"; printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat dev-c claude dev -\nseat tester claude tester -\n' >"$XDG_CONFIG_HOME/squad/team.conf"
check "init from an old personal default brings it up to date" sh -c "cd '$tmp' && '$squad' new proj9 >/dev/null && grep -qE '^seat rev-gpt codex reviewer dev-a,dev-b,dev-c ' proj9/.team/team.conf && grep -q '^verify_hook off' proj9/.team/team.conf"
rm -f "$XDG_CONFIG_HOME/squad/team.conf"
cd "$tmp/proj4"
# GPT review of 007-008
cd "$tmp/proj4"
( cd "$dc" && "$squad" heavy dev-c T-820 -- sh -c 'sleep 2; cat marker.txt' >"$tmp/run1" 2>/dev/null ) & r1=$!
for _ in $(seq 1 100); do grep -q ' dev-c T-820 HEAVY_START ' .team/events.log && break; sleep 0.1; done   # run 1 holds the lock and its snapshot
echo three >"$dc/marker.txt"; git -C "$dc" commit -qam three
( cd "$dc" && "$squad" heavy dev-c T-821 -- cat marker.txt >"$tmp/run2" 2>/dev/null ) & r2=$!
wait "$r1" "$r2"
check "a second run of the same seat waits and does not reset the snapshot in use" sh -c "grep -qx one '$tmp/run1' && grep -qx three '$tmp/run2'"
SQUAD_STOP_GRACE=1 "$squad" heavy tester T-822 -- sh -c '(trap "" TERM; sleep 45.5) & exit 0' >/dev/null 2>&1 || true
check "a child that ignores TERM after its leader ended is stopped too" sh -c "! pgrep -f 'sleep 45[.]5' >/dev/null && test ! -L $HV/lock"
sleep 60 & holder=$!; ln -s "dev-a:$holder:$(( $(date +%s) - 400 )):600" "$HV"/lock
"$squad" heavy tester T-823 -- true >/dev/null 2>&1 & w=$!
sleep 2
check "a live run within its own limit is not taken for stale" sh -c "readlink $HV/lock | grep -q '^dev-a:$holder:'"
kill "$holder"; wait "$holder" "$w" 2>/dev/null || true
git -C "$tmp/proj4" worktree remove --force "$tmp/proj4-team/.runs/dev-c"
sed -i.bak "s#^setup.*#setup echo ran >>'$tmp/setup-runs'#" .team/team.conf && rm -f .team/team.conf.bak
"$squad" heavy dev-c T-824 -- true >/dev/null 2>&1
check "a new snapshot always runs its setup" test "$(wc -l <"$tmp/setup-runs" | tr -d ' ')" = 3
sed -i.bak "s#^setup.*#setup#" .team/team.conf && rm -f .team/team.conf.bak
sed -i.bak 's/^sample_percent .*/sample_percent 51/' .team/team.conf && rm -f .team/team.conf.bak
check "a share over 50 % still samples (2 shards, not the whole suite)" sh -c "'$squad' heavy dev-c T-825 --sample -- echo '--shard={shard}' 2>/dev/null | grep -qxE -- '--shard=[12]/2'"
sed -i.bak 's/^sample_percent .*/sample_percent 10/' .team/team.conf && rm -f .team/team.conf.bak
printf '19:00:00 dev-a 001 DONE\n' >>.team/events.log
printf '%s tester T-830 DISPATCH round=1\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
check "the tester's contract dispatch does not open the gate for the dev" refuses env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=2 "$squad" dispatch dev-a T-830
sleep 60 & reused=$!; printf '%s Mon Jan  1 00:00:00 2001\n' "$reused" >"$HV"/lock.pgid; ln -s "dev-a:999999:$(date +%s):600" "$HV"/lock
"$squad" heavy tester T-831 -- true >/dev/null 2>&1
check "a reused pid's group is not killed by the stale-lock cleanup" kill -0 "$reused"
kill "$reused"; wait "$reused" 2>/dev/null || true
check "only the exact task id is taken as under way (001 is not 1)" refuses env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=2 "$squad" dispatch dev-a 1
check "squad clean removes the snapshots" sh -c "cp -R . '$tmp/p4copy' >/dev/null 2>&1; true; '$squad' clean >/dev/null 2>&1; test ! -d '$tmp/proj4-team/.runs'"
cd "$tmp/old"; printf 'seat lead claude lead -\n  upgrade off\n' >.team/team.conf; "$squad" update-conf >/dev/null
check "an indented upgrade off is honoured" test "$(wc -l <.team/team.conf | tr -d ' ')" = 2
cd "$tmp/proj4"
# CodeRabbit, PR #10
cd "$tmp/proj4"
check "the heavy lock is one for the machine: another repository sees this run" sh -c "'$squad' heavy tester T-840 -- sh -c 'cd \"$tmp/proj\" && \"$squad\" heavy --status' | grep -q 'lock: tester@proj4 since'"
rm -f .team/.briefed/*; MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1 || true   # squad clean above removed the worktrees
sed -i.bak "s#^setup.*#setup sleep 30.17#" .team/team.conf && rm -f .team/team.conf.bak
git -C "$tmp/proj4" worktree remove --force "$tmp/proj4-team/.runs/dev-c" 2>/dev/null || true
setup_out=$(SQUAD_HEAVY_LIMIT_SECONDS=2 "$squad" heavy dev-c T-841 -- true 2>&1 || true)
check "a snapshot setup over the limit is stopped and nothing runs" sh -c "printf '%s' \"\$1\" | grep -q 'could not prepare the snapshot' && ! pgrep -f 'sleep 30[.]17' >/dev/null && test ! -L '$HV/lock'" _ "$setup_out"
sed -i.bak "s#^setup.*#setup#" .team/team.conf && rm -f .team/team.conf.bak
perl -e 'setpgrp(0, 0); exec "sh", "-c", "sleep 46.6 & exit 0"' & lead_pid=$!; wait "$lead_pid" 2>/dev/null || true
printf '%s %s\n' "$lead_pid" "Mon Jan  1 00:00:00 2001" >"$HV/lock.pgid"; ln -s "dev-a:999999:$(date +%s):600" "$HV/lock"
"$squad" heavy tester T-842 -- true >/dev/null 2>&1
check "a dead leader's surviving group members are stopped before the lock is free" sh -c "! pgrep -f 'sleep 46[.]6' >/dev/null"
check "the roadmap keeps the containers reminder" grep -qF 'one container per seat' "$here/../docs/ROADMAP.md"

# ---- 009 · the owner tests what can be seen and gives feedback ---------------------------
cd "$tmp/proj4"
check "the shipped presets set owner visual" sh -c "grep -qx 'owner visual' '$here/../presets/default.conf'"
"$squad" init >/dev/null 2>&1
check "with owner visual the lead decides what the eye cannot see" sh -c "grep -q 'A decision the eye cannot see' .team/roles/lead.md && ! grep -q 'The human owns every decision' .team/roles/lead.md && ! grep -q '<!-- /\?owner:' .team/roles/lead.md"
cp .team/team.conf "$tmp/conf.keep"; sed -i.bak 's/^owner .*/owner all/' .team/team.conf && rm -f .team/team.conf.bak; grep -q '^owner ' .team/team.conf || echo 'owner all' >>.team/team.conf
"$squad" init >/dev/null 2>&1
check "with owner all the v2 text stays" sh -c "grep -q 'The human owns every decision' .team/roles/lead.md && ! grep -q 'A decision the eye cannot see' .team/roles/lead.md"
cp "$tmp/conf.keep" .team/team.conf; "$squad" init >/dev/null 2>&1
cat >.team/DECISIONS.md <<'DEC'
# Decisions

## D-010 · Tooltip gap
- Time: 2026-11-13 20:00
- Question: 11 or 12 px?
- Options: 1. 11 2. 12
- Claude: 11, measured
- GPT: none: not a real issue
- Sources: reference/app-ui-v1.1.html, computed
- Decision: 11 px
- Why: the preview wins
- Status: to test by the owner
- See: overlays-tooltip--states, 1280 px, light and dark: the gap equals the preview's

## D-011 · Date picker wait
- Time: 2026-11-13 20:01
- Question: how long to wait
- Options: 1. 1 s 2. settle helper
- Claude: settle helper
- GPT: none: not a real issue
- Sources: react-aria 3.53.1 source
- Decision: settle helper
- Why: frames, not time
- Status: final
DEC
check "a decision to test with its See line passes the check" "$squad" decisions --check
check "the ledger names it to-test" grep -q ' - DECISION D-010 to-test' .team/events.log
html=$("$squad" report)
check "the To test tab lists the visual decision with where to look, not the final one" sh -c "sed -n '/id=To-test/,/<\\/section>/p' '$html' | grep -q 'overlays-tooltip--states' && ! sed -n '/id=To-test/,/<\\/section>/p' '$html' | grep -q 'D-011'"
check "the live view lists what to test" sh -c "printf q | '$squad' report --live | grep -A1 'D-010  Tooltip gap' | grep -q 'look: overlays-tooltip--states'"
printf '\n## D-012 · No place\n- Time: t\n- Question: q\n- Options: o\n- Claude: c\n- GPT: g\n- Sources: s\n- Decision: d\n- Why: w\n- Status: to test by the owner\n' >>.team/DECISIONS.md
check "a decision to test without a See line is refused" refuses "$squad" decisions --check
check "with owner visual nothing in the lead role says to decide provisionally" refuses grep -q 'decide provisionally' .team/roles/lead.md
printf '\n## D-013 · No see, provisional\n- Time: t\n- Question: q\n- Options: o\n- Claude: c\n- GPT: g\n- Sources: s\n- Decision: keep the card\n- Why: w\n- Status: provisional — open decision for the owner\n' >>.team/DECISIONS.md
"$squad" report >/dev/null
check "a decision without a See line keeps its columns in the To test tab" grep -qE '<td>D-013 · No see, provisional</td><td>-</td><td>keep the card</td>' "$html"
printf 'x\n<!-- owner:all -->\n<!-- owner:visual -->\nin\n<!-- /owner:visual -->\nleak\n<!-- /owner:all -->\n' >"$tmp/nested.md"
check "nested owner sections are a template error" sh -c "! '$squad' _owner-filter visual <'$tmp/nested.md' >'$tmp/nested.out' 2>/dev/null && ! grep -q leak '$tmp/nested.out'"
printf 'a\n<!-- owner:all -->\nhidden\n' >"$tmp/open.md"
check "an unclosed owner section is a template error" refuses "$squad" _owner-filter visual <"$tmp/open.md"
printf 'a\n<!-- owner:all -->\nold\n<!-- /owner:all -->\n<!-- owner:visual -->\nnew\n<!-- /owner:visual -->\nb\n' >"$tmp/ok.md"
check "a well-formed template keeps only its mode" sh -c "test \"\$('$squad' _owner-filter visual <'$tmp/ok.md' | tr '\n' ' ')\" = 'a new b '"
roles64() { local f; for f in PROTOCOL roles/lead roles/tester roles/reviewer; do "$squad" _owner-filter visual "$1" <"$here/../templates/$f.md" || return 1; done; }
roles64 off >"$tmp/r64.off"; roles64 on >"$tmp/r64.on"
check "064: without test_once the role files send a task to the tester first, and none names a candidate's task reports" sh -c "grep -q 'squad dispatch tester T-001' '$tmp/r64.off' && ! grep -qE 'Tested: CANDIDATE-|test_once' '$tmp/r64.off'"
check "064: with test_once the lead sends a finished task to the reviewer, and builds candidates of at most two" sh -c "grep -q 'dispatch the reviewer seat if the roster has one, else review it yourself; no test run of its own' '$tmp/r64.on' && grep -q 'Put the approved tasks into a candidate, at most two' '$tmp/r64.on'"
check "064: with test_once the tester writes a report for each task of the candidate" grep -qF 'Tested: CANDIDATE-<n> @ <short sha>' "$tmp/r64.on"
check "064: with test_once no role file sends a task to the tester alone before its review" sh -c "! grep -qE 'dispatch the tester, then the reviewer|dispatch the tester, and the reviewer' '$tmp/r64.on' && grep -q 'dispatch the tester, then the reviewer on it' '$tmp/r64.off'"
check "064: with test_once the reviewer reads a test report of the commit under review, and no older one" sh -c "grep -qF 'only when its \`Tested:\` line names the commit that you review' '$tmp/r64.on' && ! grep -qF 'names the commit that you review' '$tmp/r64.off'"
check "064: with test_once no role file asks the whole list of a shared-file task alone" sh -c "! grep -q 'the whole list is for a shared-file task' '$tmp/r64.on' && grep -q 'the whole list is for a shared-file task' '$tmp/r64.off'"
check "064: with test_once a row that only the tester can prove holds back no approval, and the lead and the reviewer read that" sh -c "test \"\$(grep -c 'because only the tester can prove it' '$tmp/r64.on')\" = 2 && ! grep -q 'because only the tester can prove it' '$tmp/r64.off'"
check "064: with test_once the tester reads how to run a command that is not in the check list" sh -c "grep -qF 'A row whose command is not in the check list' '$tmp/r64.on' && ! grep -qF 'A row whose command is not in the check list' '$tmp/r64.off'"
check "064: with test_once no role file names one candidate for every approved task" sh -c "! grep -q 'the candidate for every approved task' '$tmp/r64.on' && grep -q 'the candidate for every approved task' '$tmp/r64.off'"
check "064: with test_once no role file says that a PASS needs every row passed, and the lead looks at the open ones" sh -c "! grep -q 'only when every row of each brief passed' '$tmp/r64.on' && grep -q 'look at each row that the message names as left open' '$tmp/r64.on' && ! grep -q 'left open' '$tmp/r64.off'"
check "064: with test_once no check is lost: the brief's check command, and the whole list for a shared file" sh -c "grep -qF 'the check command of each task' '$tmp/r64.on' && grep -qF 'that no command of the list covers' '$tmp/r64.on' && grep -qF 'the check list of that candidate is the whole list' '$tmp/r64.on' && ! grep -qE 'the check command of each task|that no command of the list covers|the check list of that candidate' '$tmp/r64.off'"
check "064: no marker is left in a role file" refuses grep -q '<!-- /*test_once' "$tmp/r64.on" "$tmp/r64.off"
reset_log
check "squad feedback saves, logs and tells the lead" sh -c "'$squad' feedback 'The tooltip gap looks 1 px too tight in dark' | grep -q 'F-1 saved and sent' && grep -q '^## F-1 · ' .team/FEEDBACK.md && grep -q 'too tight in dark' .team/FEEDBACK.md && grep -q ' owner - FEEDBACK F-1 The tooltip gap' .team/events.log && grep -q 'agent prompt lead \[squad\] Feedback F-1 from the owner' '$MOCK_LOG'"
printf 'Card raised: the shadow is too strong at 390 px\nCompare with the preview.\n' >"$tmp/fb.txt"
check "squad feedback --file takes a longer note as F-2" sh -c "'$squad' feedback --file '$tmp/fb.txt' >/dev/null && grep -q '^## F-2 · ' .team/FEEDBACK.md && grep -q 'Compare with the preview.' .team/FEEDBACK.md"
check "empty feedback is refused" refuses "$squad" feedback '   '
# root ignores folder write permissions: this case needs a non-root run
if [ "$(id -u)" -ne 0 ]; then
  chmod a-w .team
  check "a lock that cannot be created fails with a message instead of hanging" sh -c "SQUAD_MUTEX_TRIES=3 '$squad' feedback 'x' 2>&1 | grep -q 'cannot create the lock'"
  chmod u+w .team
fi
printf '## F-9 · pasted heading\nnote\n' >"$tmp/fb9.txt"; "$squad" feedback --file "$tmp/fb9.txt" >/dev/null
"$squad" feedback 'after a pasted heading' >/dev/null
check "feedback ids follow the highest F-number, not a line count" sh -c "grep -q '^## F-3 · ' .team/FEEDBACK.md && grep -B3 'after a pasted heading' .team/FEEDBACK.md | grep -q '^## F-10 · '"
check "the report shows the open feedback" sh -c "'$squad' report >/dev/null && grep -q 'too tight in dark' '$html'"
cd "$tmp/old"; printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat tester claude tester -\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "update-conf gives an older team owner visual" grep -qx 'owner visual' .team/team.conf
cd "$tmp/proj4"

# ---- 010 · seats never block, verified starts, true stalls, hung runs ----------------------
cd "$tmp/proj4"
check "the shipped observer never waits on a prompt (dontAsk), the tester is unchanged" sh -c "grep -qE '^seat +observer .* --permission-mode dontAsk$' '$here/../presets/default.conf' && ! grep -qE '^seat +tester .*permission-mode' '$here/../presets/default.conf'"
reset_log; rm -f .team/.briefed/*; MOCK_WIDTH=160 "$squad" up >/dev/null 2>&1 || true
check "the reviewer starts with -a never" grep -qE '^herdr agent start rev-gpt --kind codex .* -a never ' "$MOCK_LOG"
check "the observer's settings allow only its own folder and read commands" sh -c "jq -e '.permissions.allow | (map(select(startswith(\"Edit(\"))) == [\"Edit(/$tmp/proj4/.team/observer/**)\"]) and (map(select(test(\"heavy --status\"))) | length == 2)' .team/seats/observer.settings.json"
check "the observer's rules match its commands as written (squad and the full path)" sh -c "jq -e '.permissions.allow | index(\"Bash(squad heavy --status)\") and index(\"Bash(squad herdr agent read *)\")' .team/seats/observer.settings.json && grep -qF '/bin/squad herdr agent read <seat>' .team/roles/observer.md"
check "a dev's settings carry no allow list" sh -c "jq -e 'has(\"permissions\") | not' .team/seats/dev-a.settings.json"
cd "$tmp/old"; printf '# preset: default\nseat lead claude lead -\nseat dev-a claude dev -\nseat rev claude reviewer dev-a\nseat rev-x codex reviewer dev-a -m gpt-6.1-sol\nseat obs claude observer - --model claude-sonnet-5-5\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "update-conf adds -a never to a Codex reviewer and dontAsk to an observer" sh -c "grep -qx 'seat rev-x codex reviewer dev-a -m gpt-6.1-sol -a never' .team/team.conf && grep -qx 'seat obs claude observer - --model claude-sonnet-5-5 --permission-mode dontAsk' .team/team.conf && grep -qx 'seat rev claude reviewer dev-a' .team/team.conf"
"$squad" update-conf >/dev/null
check "and only once" test "$(grep -c -- '^seat rev-x .*-a never' .team/team.conf)" = 1
printf '# preset: default\nseat lead claude lead -\nseat dev-a claude dev -\nseat rev-y codex reviewer dev-a --yolo\nseat obs claude observer - --permission-mode=plan\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "a reviewer that bypasses approvals, or an observer with its own mode, is left alone" sh -c "grep -qx 'seat rev-y codex reviewer dev-a --yolo' .team/team.conf && grep -qx 'seat obs claude observer - --permission-mode=plan' .team/team.conf"
gone0() { local k=0; printf '%s lead %s WITHDRAWN\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >>.team/events.log; while [ -n "$(ls .team/seats/dev-a.pending 2>/dev/null)" ] && [ "$k" -lt 40 ]; do k=$((k + 1)); sleep 0.5; done; rm -rf .team/seats/dev-a.pending; }   # <task>: the lead withdraws it, and its waiter ends
cd "$tmp/proj4"; printf 'x\n' >.team/reports/T-850-contract.md; reset_log; rm -f "$tmp/state"
# (the trial of 21 Nov 2026: such a seat got "/clear" typed into its dialog; now nothing is typed and the task waits in the queue)
check "dispatch to a seat that shows a menu instead of its prompt types nothing: the task waits" sh -c "MOCK_DYNAMIC=1 MOCK_PANE_TEXT='Allow the playwright MCP server to run tool?  enter to submit | esc to cancel' SQUAD_DISPATCH_QUEUE_WAIT=1 SQUAD_QUEUE_POLL=1 '$squad' dispatch dev-a T-850 >/dev/null 2>&1; sleep 4; grep -q ' dev-a T-850 DISPATCH_QUEUED' .team/events.log && ! grep -q 'agent prompt dev-a' '$MOCK_LOG'"
gone0 T-850
reset_log; rm -f "$tmp/state"
check "dispatch sends once the seat is at its prompt and sees the turn start" env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-850
printf '%s dev-a T-851 DONE-FOR-SWITCH\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log; reset_log; rm -f "$tmp/state"
check "a task stopped for a switch (DONE-FOR-SWITCH) goes on without a contract" env MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-851
rc=0; SQUAD_SILENT_SECONDS=3 SQUAD_WATCH_TICK=1 "$squad" heavy tester T-852 -- sleep 47.3 >/dev/null 2>&1 || rc=$?
cp .team/team.conf "$tmp/conf.keep2"; sed -i.bak 's/^idle_minutes .*/idle_minutes 010/' .team/team.conf && rm -f .team/team.conf.bak
check "a minute value with a leading zero is read as decimal" sh -c "'$squad' watch --once >/dev/null 2>&1"
cp "$tmp/conf.keep2" .team/team.conf
check "061: a hung run does not say that the time limit stopped it" sh -c "grep ' tester T-852 HEAVY_END rc=124' .team/events.log | grep -qv 'stopped=limit'"
check "a run with no output and no CPU is stopped as hung" sh -c "test $rc = 124 && grep -q ' tester T-852 HUNG ' .team/events.log && ! pgrep -f 'sleep 47[.]3' >/dev/null && test ! -L '$HV/lock'"
rc=0; out=$(SQUAD_SILENT_SECONDS=6 SQUAD_WATCH_TICK=1 "$squad" heavy tester T-853 -- sh -c 'for i in 1 2 3 4 5 6 7 8 9; do echo tick $i; sleep 1; done' 2>&1) || rc=$?
check "a run that keeps printing is not hung, and its output reaches the caller" sh -c "test $rc = 0 && printf '%s' \"\$1\" | grep -q 'tick 9' && ! printf '%s' \"\$1\" | grep -q 'Killed'" _ "$out"
case "$rc:$out" in 0:*Killed*|[!0]*) printf 'rc=%s, its output:\n%s\n' "$rc" "$out" ;; esac   # a CI machine that stood still shows here
printf '%s tester T-854 DISPATCH round=1\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
mkdir -p .team/observer/.seen && echo $(( $(date +%s) - 3600 )) >.team/observer/.seen/tester; date +%s >.team/seats/tester.heartbeat
reset_log; rm -rf .team/observer/.alerted
agents_t='{"result":{"agents":[{"name":"tester","agent_status":"idle"},{"name":"lead","agent_status":"working"}]}}'
check "a seat with a live heavy run (fresh heartbeat) is not stalled" sh -c "MOCK_AGENTS='$agents_t' '$squad' watch --once | grep -v 'stalled' | grep -q 'tester ○'"
rm -f .team/seats/tester.heartbeat; echo $(( $(date +%s) - 3600 )) >.team/observer/.seen/tester
check "without the heartbeat the same seat is stalled" sh -c "MOCK_AGENTS='$agents_t' '$squad' watch --once | grep -q 'tester ○ stalled'"
reset_log; rm -rf .team/observer/.idle
agents_d='{"result":{"agents":[{"name":"dev-b","agent_status":"idle"},{"name":"lead","agent_status":"working"}]}}'
mkdir -p .team/observer/.idle && echo $(( $(date +%s) - 600 )) >.team/observer/.idle/dev-b
MOCK_AGENTS="$agents_d" "$squad" watch --once >/dev/null; MOCK_AGENTS="$agents_d" "$squad" watch --once >/dev/null
check "an idle dev with no task is told to the lead once" sh -c "test \$(grep -c 'agent prompt lead \[squad\] dev-b has had no task' '$MOCK_LOG') = 1 && grep -q ' dev-b - IDLE ' .team/events.log"
reset_log; rm -f .team/observer/.idle/dev-b.told; cp .team/TASKS.md "$tmp/tasks.idle"
printf '| T-001 | a | dev-b | merged | |\n' >.team/TASKS.md; : >.team/READY.md
MOCK_AGENTS="$agents_d" "$squad" watch --once >/dev/null
check "048: the work is done (READY.md, no open row): the lead is not told of an idle dev" sh -c "! grep -q 'has had no task' '$MOCK_LOG'"
check "048: the idle time of a finished work does not count for the next one" test ! -e .team/observer/.idle/dev-b
printf '| T-002 | b | - | todo | |\n' >>.team/TASKS.md; echo $(( $(date +%s) - 600 )) >.team/observer/.idle/dev-b; MOCK_AGENTS="$agents_d" "$squad" watch --once >/dev/null
check "048: with an open row the lead is told" grep -q 'agent prompt lead \[squad\] dev-b has had no task' "$MOCK_LOG"
rm -f .team/READY.md; cp "$tmp/tasks.idle" .team/TASKS.md

# GPT review of 010
cd "$tmp/proj4"; printf 'x\n' >.team/reports/T-860-contract.md; reset_log
check "a numbered picker is a menu, not a ready prompt: nothing is typed and the task waits" sh -c "MOCK_PANE_TEXT='Select model
❯ 1. Default (recommended)
  2. Opus' SQUAD_DISPATCH_QUEUE_WAIT=1 SQUAD_QUEUE_POLL=1 '$squad' dispatch dev-a T-860 >/dev/null 2>&1; sleep 4; grep -q ' dev-a T-860 DISPATCH_QUEUED' .team/events.log && ! grep -q 'agent prompt dev-a' '$MOCK_LOG'"
gone0 T-860
reset_log
rm -f "$tmp/state"
reset_log
check "a stranded /clear in the input line is not a ready prompt" sh -c "! MOCK_PANE_TEXT='❯ /clear' SQUAD_DISPATCH_WAIT=2 '$squad' dispatch dev-a T-860 >/dev/null 2>&1 && ! grep -q 'agent prompt dev-a Task T-860' '$MOCK_LOG'"
check "a task that already ran and ended counts as started" env MOCK_DYNAMIC=1 MOCK_NEVER_WORK=1 MOCK_PANE_TEXT="> Task T-860 is yours. Read $tmp/proj4/.team/tasks/T-860.md and follow your role file.
Done.
❯ " SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-860
check "a seat with a menu after sending gets no Enter" sh -c "! grep -q 'agent send-keys' '$MOCK_LOG'"
printf '%s dev-c T-861 DISPATCH round=1\n%s dev-c T-861 DISPATCH_NOT_STARTED x\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
check "a dispatch that did not start leaves no open task" refuses grep -q '^dev-c T-861$' <<<"$(bash -c ". /dev/null"; awk '{ if ($1 ~ /^[0-9][0-9][0-9][0-9]-/) { s = $3; t = $4; e = $5 } else { s = $2; t = $3; e = $4 } if (e == "DISPATCH") open[s] = t; else if (e ~ /^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT|DISPATCH_FAILED|DISPATCH_NOT_STARTED)$/ && open[s] == t) delete open[s] } END { for (s in open) print s, open[s] }' .team/events.log)"
check "the shipped squad closes DISPATCH_NOT_STARTED in open_tasks" grep -q 'DISPATCH_FAILED|DISPATCH_NOT_STARTED)' "$here/../bin/squad"
ln -s "tester@proj4:999999:$(date +%s):1200" "$HV/lock" 2>/dev/null || true
printf '%s tester T-862 DISPATCH round=1\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
mkdir -p .team/observer/.seen && echo $(( $(date +%s) - 3600 )) >.team/observer/.seen/tester; rm -f .team/seats/tester.heartbeat; rm -rf .team/observer/.alerted
check "a stale lock with a dead owner does not make a seat busy" sh -c "MOCK_AGENTS='{\"result\":{\"agents\":[{\"name\":\"tester\",\"agent_status\":\"idle\"},{\"name\":\"lead\",\"agent_status\":\"working\"}]}}' '$squad' watch --once | grep -q 'tester ○ stalled'"
rm -f "$HV/lock"
cd "$tmp/old"; printf '# preset: default\nseat lead claude lead -\nseat dev-a claude dev -\nseat rev-x codex reviewer dev-a -m gpt-6.1-sol  # the GPT reviewer\n' >.team/team.conf
"$squad" update-conf >/dev/null
printf '# preset: default\nseat lead claude lead -\nseat dev-a claude dev -\n  seat obs2 claude observer - --model x\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "an indented observer seat gets dontAsk too" grep -qx 'seat obs2 claude observer - --model x --permission-mode dontAsk' .team/team.conf
printf '# preset: default\nseat lead claude lead -\nseat dev-a claude dev -\nseat rev-x codex reviewer dev-a -m gpt-6.1-sol  # the GPT reviewer\n' >.team/team.conf
"$squad" update-conf >/dev/null
check "a seat line with a comment gets its flag before the comment" sh -c "grep -qx 'seat rev-x codex reviewer dev-a -m gpt-6.1-sol -a never  # the GPT reviewer' .team/team.conf && '$squad' status | grep -q 'rev-x .*-a never'"
cd "$tmp/proj4"

# ---- 016 · herdr's own sidebar shows the squad ------------------------------------------
now() { date '+%Y-%m-%d %H:%M:%S'; }
seats='{"result":{"agents":[{"name":"dev-a","agent":"claude","pane_id":"w2:p3","agent_status":"idle"},{"name":"tester","agent":"claude","pane_id":"w2:p6","agent_status":"working"}]}}'
printf '| T-870 | Sidebar ünïcödé title that is much longer than sixty characters, so squad cuts it | open |\n' >>.team/TASKS.md
printf '%s dev-a T-870 DISPATCH round=2\n%s dev-a T-870 DONE\n%s tester T-870 PASS\n' "$(now)" "$(now)" "$(now)" >>.team/events.log
rm -rf .team/observer/.ui; reset_log; MOCK_AGENTS=$seats "$squad" watch --once >/dev/null 2>&1
check "016: a seat's sidebar entry has its name, role, ticket and round" grep -q 'pane report-metadata w2:p3 --source squad:seat --agent claude --display-agent dev-a --title T-870 · Sidebar .*--token role=dev --token ticket=T-870 .*--token when=r2 · 0m' "$MOCK_LOG"
check "016: a dev that is done follows its task's newer test result" grep -q 'w2:p3 .*--token phase=TEST PASSED' "$MOCK_LOG"
check "016: a blocked seat reads NEEDS YOU" grep -q 'w2:p3 .*--state-label blocked=NEEDS YOU' "$MOCK_LOG"
check "016: a long title is cut at 60 characters, never inside a letter" sh -c "t=\$(grep -o 'T-870 · Sidebar[^-]*' '$MOCK_LOG' | head -1 | sed 's/^T-870 · //; s/ *\$//'); printf '%s' \"\$t\" | iconv -f UTF-8 -t UTF-8 >/dev/null && [ \"\$(printf '%s' \"\$t\" | LC_ALL=en_US.UTF-8 wc -m | tr -d ' ')\" -le 60 ]"
printf '%s tester T-871 PASS\n%s dev-a T-871 DISPATCH round=2\n%s dev-a T-871 DONE\n' "$(now)" "$(now)" "$(now)" >>.team/events.log
reset_log; MOCK_AGENTS=$seats "$squad" watch --once >/dev/null 2>&1
check "016: an older test result does not count for a newer round" grep -q 'w2:p3 .*--token phase=WAITS FOR TEST' "$MOCK_LOG"
printf '%s dev-a T-872 DISPATCH round=1\n%s dev-a T-872 DONE\n%s rev-x T-872 CHANGES review=1\n' "$(now)" "$(now)" "$(now)" >>.team/events.log
reset_log; MOCK_AGENTS=$seats "$squad" watch --once >/dev/null 2>&1
check "016: a dev that is done follows the reviewer's verdict" grep -q 'w2:p3 .*--token ticket=T-872 .*--token phase=CHANGES ASKED' "$MOCK_LOG"
check "trial 6: one check (watch --once) does not send an unchanged seat again" refuses grep -q 'report-metadata w2:p6 --source squad:seat' "$MOCK_LOG"
reset_log; MOCK_AGENTS=$seats SQUAD_WATCH_POLL=2 "$squad" watch >/dev/null 2>&1 & wp=$!   # a long-running watch: the strip's start
wait_log 'report-metadata w2:p6 --source squad:seat' || true; kill "$wp" 2>/dev/null || true; wait "$wp" 2>/dev/null || true
check "016: a new strip (squad up, a herdr restart) sends every seat again" grep -q 'report-metadata w2:p6 --source squad:seat' "$MOCK_LOG"
reset_log; MOCK_WS='{"result":{"workspaces":[{"label":"proj4 team","workspace_id":"w2"}]}}' MOCK_AGENTS=$seats "$squad" watch --once >/dev/null 2>&1
check "016: the team's progress goes to its workspace entry" grep -q 'workspace report-metadata w2 --source squad:team --token team=[0-9]*/[0-9]* merged --token lock=lock free --token needs=nobody waits' "$MOCK_LOG"
check "016: the team is in the list for the tab bar line" grep -qx "$PWD/.team" "$HOME/.config/squad/teams/proj4"
printf '10:00:00 dev-b T-874 DISPATCH round=1\n10:05:00 dev-b T-874 DONE\n' >>.team/events.log
seats_b='{"result":{"agents":[{"name":"dev-b","agent":"claude","pane_id":"w2:p4","agent_status":"idle"},{"name":"mine","agent":"claude","pane_id":"w2:p9","agent_status":"blocked"}]}}'
rm -rf .team/observer/.ui; reset_log; MOCK_WS='{"result":{"workspaces":[{"label":"proj4 team","workspace_id":"w2"}]}}' MOCK_AGENTS=$seats_b "$squad" watch --once >/dev/null 2>&1
check "016: an older event without a date still gives the seat its task and phase" grep -q 'w2:p4 .*--token ticket=T-874 .*--token phase=WAITS FOR TEST' "$MOCK_LOG"
check "016: the owner's own blocked agent does not count as a seat that needs them" grep -q 'workspace report-metadata w2 .*--token needs=nobody waits' "$MOCK_LOG"
printf '%s dev-b T-875 DISPATCH round=1\n%s dev-b T-875 DISPATCH_NOT_STARTED x\n' "$(now)" "$(now)" >>.team/events.log
seats_c='{"result":{"agents":[{"name":"dev-b","agent":"claude","pane_id":"w2:p4","agent_status":"blocked"}]}}'
reset_log; MOCK_WS='{"result":{"workspaces":[{"label":"proj4 team","workspace_id":"w2"}]}}' MOCK_AGENTS=$seats_c "$squad" watch --once >/dev/null 2>&1
check "016: a dispatch that did not start shows NOT STARTED, not CODING" grep -q 'w2:p4 .*--token phase=NOT STARTED' "$MOCK_LOG"
check "016: a blocked squad seat counts as one that needs the owner" grep -q 'workspace report-metadata w2 .*--token needs=1 need you' "$MOCK_LOG"
printf '%s dev-b T-876 DISPATCH round=1\n%s dev-b T-877 DISPATCH_FAILED queue timeout\n' "$(now)" "$(now)" >>.team/events.log
reset_log; MOCK_AGENTS=$seats_c "$squad" watch --once >/dev/null 2>&1
check "016: a queued task that times out does not hide the task the seat runs" grep -q 'w2:p4 .*--token ticket=T-876 .*--token phase=CODING' "$MOCK_LOG"
# the tab bar line: only squad's seats count; a team that is gone leaves the list
rm -f "$HOME/.config/squad/teams"/*
echo "$PWD/.team" >"$HOME/.config/squad/teams/a"; echo "$tmp/gone/.team" >"$HOME/.config/squad/teams/b"; echo /x/sock >.team/herdr.sock
line=$(MOCK_AGENTS='{"result":{"agents":[{"name":"dev-a","agent_status":"blocked","tokens":{"role":"dev"}},{"name":"tester","agent_status":"working","tokens":{"role":"tester"}},{"name":"mine","agent_status":"blocked"}]}}' "$squad" herdr-line)
check "016: the tab bar line counts squad's seats only" test "$line" = "proj4: 1 need you · 1 working"
check "016: a team whose folder is gone leaves the list" test ! -e "$HOME/.config/squad/teams/b"
check "016: a team at rest stays out of the line" test "$(MOCK_AGENTS='{"result":{"agents":[]}}' "$squad" herdr-line)" = "squad: nobody needs you"
rm -f .team/herdr.sock "$HOME/.config/squad/teams/a"
check "016: a team without its own herdr socket is not counted" test "$(MOCK_AGENTS='{"result":{"agents":[{"name":"x","agent_status":"blocked","tokens":{"role":"dev"}}]}}' "$squad" herdr-line)" = "squad: nobody needs you"
# ui-setup writes squad's block into herdr's config once, with a backup from before squad
cfg="$XDG_CONFIG_HOME/herdr/config.toml"; mkdir -p "$(dirname "$cfg")"; printf '[ui.toast]\ndelivery = "herdr"\n' >"$cfg"
reset_log; "$squad" ui-setup >/dev/null 2>&1; "$squad" ui-setup >/dev/null 2>&1
check "016: ui-setup writes the sidebar block once" test "$(grep -c '^# squad sidebar (ticket 016)' "$cfg")" = 1
check "016: ui-setup keeps the owner's settings" grep -q '^delivery = "herdr"' "$cfg"
check "016: the first backup is the config from before squad" sh -c "! grep -q 'squad sidebar' '$cfg.before-squad' && grep -q delivery '$cfg.before-squad'"
check "016: ui-setup checks the config with herdr" grep -q "herdr config check" "$MOCK_LOG"
printf '[ui]\nstatus_indicators = "dots"\n' >"$cfg"
check "016: ui-setup refuses a config with the owner's own [ui] table" refuses "$squad" ui-setup
check "016: and leaves that config as it was" test "$(cat "$cfg")" = "$(printf '[ui]\nstatus_indicators = "dots"')"
printf '  [ ui ] # mine\nx = 1\n' >"$cfg"
check "016: a [ui] header with spaces is the owner's table too" refuses "$squad" ui-setup
# v_notify writes herdr's answer to events.log when the owner did not see the notification
for why in disabled rate_limited; do
  cp .team/events.log "$tmp/events.keep"; rm -rf .team/observer/.watchdog .team/observer/.alerted; rm -f "$HV/lock"
  printf '2026-01-01 10:00:00 rev-x T-873 CHANGES review=3\n' >>.team/events.log
  MOCK_NOTIFY="{\"result\":{\"reason\":\"$why\"}}" "$squad" watch --once >/dev/null 2>&1
  check "016: a '$why' answer from herdr is in events.log" grep -q " NOTIFY_NOT_SHOWN $why: squad: proj4 stalled" .team/events.log
  sed -i.bak "s/^[0-9-]* [0-9:]* \(lead - NOTIFY_NOT_SHOWN\)/2026-01-01 10:40:00 \1/" .team/events.log; rm -f .team/events.log.bak   # the record, one stall interval later
  MOCK_NOTIFY="{\"result\":{\"reason\":\"$why\"}}" "$squad" watch --once >/dev/null 2>&1
  check "016: that record does not count as a new stall ('$why')" sh -c "test \$(grep -c ' lead - STALLED .*T-873' .team/events.log) = 1"
  cp "$tmp/events.keep" .team/events.log
done
printf '[ui.toast]\ndelivery = "herdr"\n' >"$cfg"
check "016: ui-setup refuses a config herdr does not accept" refuses env MOCK_BAD_CONFIG=1 "$squad" ui-setup
check "016: and puts the owner's config back" test "$(cat "$cfg")" = "$(printf '[ui.toast]\ndelivery = "herdr"')"
# the sorted Agents list goes over herdr's socket: a small stand-in socket logs each call
sk=$(mktemp -u /tmp/sqXXXXXX); python3 - "$sk" "$MOCK_LOG" <<'PY2' &
import json, os, socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); s.bind(sys.argv[1]); s.listen(5); s.settimeout(60)
while True:
    try: c, _ = s.accept()
    except OSError: break
    q = json.loads(c.makefile().readline())
    open(sys.argv[2], "a").write("socket %s %s\n" % (q["method"], json.dumps(q["params"])))
    c.sendall((json.dumps({"id": q["id"], "result": {}}) + "\n").encode()); c.close()
PY2
skpid=$!; for _ in 1 2 3 4 5 6 7 8 9 10; do [ -S "$sk" ] && break; sleep 0.3; done
echo "$sk" >.team/herdr.sock; reset_log; MOCK_AGENTS=$seats "$squad" watch --once >/dev/null 2>&1
check "016: a new strip sets the Agents list: squad's seats, who needs the owner first" grep -q 'socket agent.view.set .*"exists".*"role".*"attention"' "$MOCK_LOG"
echo "$PWD/.team" >"$HOME/.config/squad/teams/proj4"
MOCK_WS='{"result":{"workspaces":[{"workspace_id":"w2","label":"proj4 team"}]}}' "$squad" down >/dev/null 2>&1
check "016: down takes the team out of the tab bar line" test ! -e "$HOME/.config/squad/teams/proj4"
check "016: down clears the Agents list" grep -q 'socket agent.view.clear' "$MOCK_LOG"
echo "$PWD/.team" >"$HOME/.config/squad/teams/proj4"; reset_log; "$squad" down >/dev/null 2>&1
check "016: down cleans up also when the workspace was closed in herdr" sh -c "test ! -e '$HOME/.config/squad/teams/proj4' && grep -q 'socket agent.view.clear' '$MOCK_LOG'"
kill "$skpid" 2>/dev/null || true; rm -f "$sk" .team/herdr.sock

# ---- 017 · the report tab: each seat's work first, in colour ---------------------------
printf '| T-880 | Report seat line title | merged |\n' >>.team/TASKS.md
printf '%s dev-a T-880 DISPATCH round=1\n%s dev-a T-880 DONE\n%s lead T-880 MERGE abc1234\n%s observer - OBSERVE pass=9 20 min\n' "$(now)" "$(now)" "$(now)" "$(now)" >>.team/events.log
mkdir -p .team/observer; printf '# Now — pass 3, 10:40\nLargest loss: none. Same state.\n\n# Pass 2, 10:20\nLargest loss: none. Same state.\n\n# Pass 1, 10:00\nLargest loss: none. Same state.\n' >.team/observer/NOW.md
rep=$(printf q | MOCK_AGENTS=$seats "$squad" report --live 2>/dev/null || true)
check "017: the report starts with each seat's line: name, role, phase, ticket, title" grep -qE '^  . dev-a +dev +MERGED +T-880 +Report seat line title' <<<"$rep"
check "017: repeated observer passes fold into one line" sh -c "printf '%s' \"\$1\" | grep -q 'the same for 3 passes' && test \$(printf '%s' \"\$1\" | grep -c 'Largest loss') = 1" _ "$rep"
check "017: the observer's routine passes are not in the events" refuses grep -q 'OBSERVE pass=9' <<<"$rep"
check "017: without a terminal the report has no colour codes" refuses grep -q $'\033' <<<"$rep"
err=$(printf q | COLUMNS=30 MOCK_AGENTS=$seats "$squad" report --live 2>&1 >/dev/null || true)
check "017: a narrow pane prints no error" test -z "$err"
printf '10:00:00 dev-a T-881 DONE\n' >>.team/events.log
check "017: an event without a date is still in the events" sh -c "printf q | MOCK_AGENTS='$seats' '$squad' report --live 2>/dev/null | grep -q 'dev-a .*T-881 .*DONE'"
off=$(printf q | MOCK_AGENTS='{"error":{"message":"offline"}}' "$squad" report --live 2>/dev/null || true)
check "017: herdr's error answer does not stop the report; the seats show off" sh -c "printf '%s' \"\$1\" | grep -q EVENTS && printf '%s' \"\$1\" | grep -qE 'dev-a +dev +off'" _ "$off"
mkdir -p "$tmp/fresh017" && cd "$tmp/fresh017" && git init -q && git commit -q --allow-empty -m init && "$squad" init >/dev/null 2>&1
check "017: a new team without events.log shows the whole report" sh -c "printf q | '$squad' report --live 2>/dev/null | grep -q EVENTS"
check "017: a new team does not show 'your feedback open: 0'" says_not 'feedback open: 0' sh -c "printf q | '$squad' report --live"
cd "$tmp/proj4"
tty_report() { if grep -q util-linux < <(script --version 2>/dev/null); then printf q | script -qec "$squad report --live" /dev/null; else printf q | script -q /dev/null "$squad" report --live; fi; }
col=$(tty_report 2>/dev/null || true); plain=$(NO_COLOR=1 tty_report 2>/dev/null || true)
check "017: in a terminal the report is in colour" grep -q $'\033\\[38;2' <<<"$col"
check "017: NO_COLOR turns the colour off" sh -c "printf '%s' \"\$1\" | grep -q EVENTS && ! printf '%s' \"\$1\" | grep -q \"\$(printf '\\033')\"" _ "$plain"
printf '%s planner F-1 PLAN_START First goal\n%s planner F-2 PLAN_START Second goal\n%s owner F-1 PLAN_APPROVED\n' "$(now)" "$(now)" "$(now)" >>.team/events.log
plan=$(printf q | MOCK_AGENTS='{"result":{"agents":[{"name":"planner","agent_status":"working"},{"name":"tester","agent_status":"working"}]}}' "$squad" report --live 2>/dev/null || true)
check "017: an approval of an older plan does not mark the newest plan approved" grep -qE 'planner +planner +PLANNING +F-2 +Second goal +0m' <<<"$plan"
printf '%s dev-b T-882 DISPATCH round=1\n%s dev-b T-882 DONE\n%s tester T-882 DISPATCH round=1\n%s rev-x T-882 APPROVE review=1\n' "$(now)" "$(now)" "$(now)" "$(now)" >>.team/events.log
check "017: a reviewer's approval does not hide a test that is still running" grep -qE 'tester +tester +TESTING +T-882' <<<"$(printf q | MOCK_AGENTS='{"result":{"agents":[{"name":"planner","agent_status":"working"},{"name":"tester","agent_status":"working"}]}}' "$squad" report --live 2>/dev/null || true)"

# ---- 019 · a queued dispatch whose team is gone stops ------------------------------------
printf 'x\n' >.team/reports/T-890-contract.md
echo working >"$tmp/state"; MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 "$squad" dispatch dev-a T-890 >/dev/null 2>&1 || true
qpid=""; for _ in 1 2 3 4 5 6 7 8 9 10; do   # the waiter writes its file a moment after dispatch returns
  for f in .team/seats/dev-a.pending/*-T-890; do [ -e "$f" ] && qpid=$(basename "$f" | cut -d- -f2); done
  [ -z "$qpid" ] || break; sleep 0.5; done
check "019: the dispatch waits in the queue" test -n "$qpid"
mv .team "$tmp/team.away"; sleep 4
check "019: a queued dispatch whose team folder is gone stops" refuses kill -0 "${qpid:-1}"
mv "$tmp/team.away" .team; rm -f "$tmp/state" .team/seats/dev-a.pending/*-T-890   # a deleted team does not come back

# ---- 020 · honest numbers ----------------------------------------------------------------
printf '2026-11-18 09:00:00 dev-b T-891 DISPATCH round=1 u=?/90 c=?/50\n2026-11-18 09:10:00 dev-b T-891 DONE u=44/90 c=22/50\n' >>.team/events.log
printf '2026-11-18 09:00:00 dev-b T-892 DISPATCH round=1 u=40/90 c=20/50\n2026-11-18 09:10:00 dev-b T-892 DONE u=44/90 c=22/50\n' >>.team/events.log
printf '2026-11-18 09:00:00 dev-b T-897 DISPATCH round=1 u=90/90 c=20/50\n2026-11-18 09:10:00 dev-b T-897 DONE u=5/90 c=22/50\n' >>.team/events.log
costs=$(printf q | "$squad" report --live 2>/dev/null || true)
check "020: a missing cost reading shows ?, not 0" grep -qE 'T-891 .*│ \? · \?$' <<<"$costs"
check "020: a quota reset shows ? for that quota" grep -qE 'T-897 .*│ \? · 2$' <<<"$costs"
check "020: a task with both readings keeps its number" grep -qE 'T-892 .*│ 4 · 2$' <<<"$costs"
check "020: the HTML Cost tab shows ? too" sh -c "'$squad' report >/dev/null 2>&1; grep -q '<td>T-891</td><td class=n>[0-9]*</td><td class=n>?</td>' .team/report.html"
printf '# T-893\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | a |\n| 2 | b |\n| 3 | c |\n' >.team/tasks/T-893.md
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | x |\n| 2 | pending | y |\n| 3 | unavailable | z |\n' >.team/reports/T-893-test.md
"$squad" "done" tester T-893 PASS >/dev/null 2>&1 || true
check "020: a PASS with untested rows says which rows in events.log" grep -qE ' tester T-893 PASS .* untested_rows=2,3( |$)' .team/events.log
sed 's/T-893/T-894/' .team/tasks/T-893.md >.team/tasks/T-894.md
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | x |\n| 2 | pass | y |\n| 3 | pass | z |\n' >.team/reports/T-894-test.md
"$squad" "done" tester T-894 PASS >/dev/null 2>&1 || true
check "020: a PASS with every row passing has no untested part" sh -c "grep -q ' tester T-894 PASS' .team/events.log && ! grep -q ' tester T-894 PASS .*untested' .team/events.log"
# a queued dispatch whose waiter died is sent again by the strip, with its arguments
printf 'x\n' >.team/reports/T-895-contract.md; mkdir -p .team/seats/dev-a.pending
printf 'squad-request\0dev-a\0T-895\0' >".team/seats/dev-a.pending/1000000000000000000-999999-T-895"
echo idle >"$tmp/state"; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=3 "$squad" watch --once >/dev/null 2>&1 || true
check "020: the lead hears of a queued task whose waiter died, with the command to send it" sh -c "grep -q ' dev-a T-895 DISPATCH_LOST' .team/events.log && grep -q 'agent prompt lead .*T-895 waited for dev-a.*squad dispatch dev-a T-895' '$MOCK_LOG'"
check "020: squad does not send it by itself, nor queue it again" sh -c "! grep -qE ' dev-a T-895 (DISPATCH round|DISPATCH_QUEUED)' .team/events.log"
printf 'squad-request\0dev-a\0T-904\0' >".team/seats/dev-a.pending/1000000000000000005-999999-T-904"
MOCK_FAIL_PROMPT=lead MOCK_DYNAMIC=1 "$squad" watch --once >/dev/null 2>&1 || true
check "020: when the lead cannot be told, the request stays for the next tick" sh -c "ls .team/seats/dev-a.pending/*-T-904 >/dev/null 2>&1 && ! grep -q ' dev-a T-904 DISPATCH_LOST' .team/events.log"
MOCK_DYNAMIC=1 "$squad" watch --once >/dev/null 2>&1 || true
check "020: the next tick tells the lead, once" test "$(grep -c ' dev-a T-904 DISPATCH_LOST' .team/events.log)" = 1
# a send that never started does not count as sent
printf 'x\n' >.team/reports/T-896-contract.md; echo working >"$tmp/state"
MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-896 >/dev/null 2>&1 || true
printf '%s dev-a T-896 DISPATCH round=1\n%s dev-a T-896 DISPATCH_NOT_STARTED x\n' "$(now)" "$(now)" >>.team/events.log; echo idle >"$tmp/state"
check "020: a queued task is not dropped after a send that never started" sh -c "for k in \$(seq 1 15); do [ \$(grep -c ' dev-a T-896 DISPATCH round' .team/events.log) -ge 2 ] && ! grep -q ' dev-a T-896 DISPATCH_DROPPED' .team/events.log && exit 0; sleep 1; done; exit 1"
rm -f "$tmp/state"
# a waiter stopped by a signal (a herdr restart) keeps its request; the strip sends it again
printf 'x\n' >.team/reports/T-898-contract.md; echo working >"$tmp/state"
MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-898 >/dev/null 2>&1 || true
qf=""; for _ in 1 2 3 4 5 6 7 8 9 10; do for f in .team/seats/dev-a.pending/*-T-898; do [ -e "$f" ] && qf=$f; done; [ -z "$qf" ] || break; sleep 0.5; done
qpid=""; [ -z "$qf" ] || qpid=$(basename "$qf" | cut -d- -f2)
check "020: the queue file names the live waiter" sh -c "[ -n '$qpid' ] && [ '$qpid' -gt 1 ] && kill -0 '$qpid'"
if [ -n "$qpid" ] && [ "$qpid" -gt 1 ]; then kill -TERM "$qpid" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$qpid" 2>/dev/null || break; sleep 0.5; done; fi   # the waiter has ended
check "020: a waiter stopped by a signal keeps its request" test -e "$qf"
echo idle >"$tmp/state"; MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=3 "$squad" watch --once >/dev/null 2>&1 || true
check "020: the lead hears of that request" grep -q ' dev-a T-898 DISPATCH_LOST' .team/events.log
# a request that was already delivered is not sent again
printf 'squad-request\0dev-a\0T-899\0' >".team/seats/dev-a.pending/1000000000000000001-999999-T-899"
printf '%s dev-a T-899 DISPATCH_QUEUED x\n%s dev-a T-899 DISPATCH round=1\n' "$(now)" "$(now)" >>.team/events.log
MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 "$squad" watch --once >/dev/null 2>&1 || true; sleep 2
check "020: a delivered request whose waiter died is not reported as lost" refuses grep -q ' dev-a T-899 DISPATCH_LOST' .team/events.log
check "020: and its file is gone, with no claim left and no new queue entry" sh -c "for f in .team/seats/dev-a.pending/*-T-899 .team/seats/claims/*-T-899; do [ -e \"\$f\" ] && exit 1; done; ! grep -q ' dev-a T-899 DISPATCH_QUEUED waits' .team/events.log"
# a request whose text has a line break is read back whole; a contract request is named as one
printf 'squad-request\0tester\0T-900\0--contract\0line one\nline two\0' >".team/seats/tester.pending/1000000000000000002-999999-T-900"
reset_log; MOCK_DYNAMIC=1 "$squad" watch --once >/dev/null 2>&1 || true
printf 'x\n' >.team/reports/T-905-contract.md; printf 'squad-request\0tester\0T-905\0--contract\0' >".team/seats/tester.pending/1000000000000000006-999999-T-905"
MOCK_DYNAMIC=1 "$squad" watch --once >/dev/null 2>&1 || true
check "020: a lost contract request whose contract is written is not reported" refuses grep -q ' tester T-905 DISPATCH_LOST' .team/events.log
check "020: a lost contract request is named with --contract" grep -q 'agent prompt lead .*squad dispatch tester T-900 --contract' "$MOCK_LOG"
# a failed contract send does not cancel a delivered test request (each purpose on its own)
printf '%s tester T-901 DISPATCH_QUEUED x\n%s tester T-901 DISPATCH round=1\n%s tester T-901 DISPATCH contract=1 round=1\n%s tester T-901 DISPATCH_NOT_STARTED x\n' "$(now)" "$(now)" "$(now)" "$(now)" >>.team/events.log
printf 'squad-request\0tester\0T-901\0' >".team/seats/tester.pending/1000000000000000003-999999-T-901"
MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 "$squad" watch --once >/dev/null 2>&1 || true; sleep 2
check "020: a failed contract send does not cancel a delivered test request" refuses grep -q ' tester T-901 DISPATCH_LOST' .team/events.log
# a reading at one end only is unknown too
printf '2026-11-18 09:00:00 dev-b T-902 DISPATCH round=1\n2026-11-18 09:10:00 dev-b T-902 DONE u=44/90 c=22/50\n' >>.team/events.log
printf '2026-11-18 09:00:00 dev-b T-903 DISPATCH round=1\n2026-11-18 09:10:00 dev-b T-903 DONE\n' >>.team/events.log
check "020: a task never measured shows ?, not 0" grep -qE 'T-903 .*│ \? · \?$' <<<"$(printf q | "$squad" report --live 2>/dev/null || true)"
printf 'squad-request\0dev-a\0T-1.claim\0' >".team/seats/dev-a.pending/1000000000000000004-999999-T-1.claim"
check "020: a task id ending in .claim is handled too" sh -c "MOCK_DYNAMIC=1 '$squad' watch --once >/dev/null 2>&1; grep -q ' dev-a T-1.claim DISPATCH_LOST' .team/events.log"
sed -n '/^request_kind()/,/^}/p' "$squad" >"$tmp/rk.sh"
check "020: text that contains --contract is a normal request" test "$(bash -c ". '$tmp/rk.sh'; request_kind tester T-1 'Read --contract notes'")" = 0
check "020: the --contract option is a contract request" test "$(bash -c ". '$tmp/rk.sh'; request_kind tester T-1 --escalate --contract")" = 1
check "020: a reading at one end only shows ?" grep -qE 'T-902 .*│ \? · \?$' <<<"$(printf q | "$squad" report --live 2>/dev/null || true)"

# ---- 018 · integration candidates: only the tested commit is promoted -------------------
I="$tmp/proj4-team/integration"; DB="$tmp/proj4-team/dev-b"; TW="$tmp/proj4-team/tester"
base0=$(git -C "$I" rev-parse HEAD)
git -C "$DB" switch -q -c task/T-910 team/integration && echo a >"$DB/t910.txt" && git -C "$DB" add t910.txt && git -C "$DB" commit -qm "T-910"
git -C "$DB" switch -q -c task/T-911 team/integration && echo b >"$DB/t911.txt" && git -C "$DB" add t911.txt && git -C "$DB" commit -qm "T-911"
# audit case 1: a task with no evidence never reaches integration
check "018: merge of a single task is refused" refuses "$squad" merge T-910
check "018: and integration did not move" test "$(git -C "$I" rev-parse HEAD)" = "$base0"
printf '# CANDIDATE-1\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | the suite passes |\n' >.team/tasks/CANDIDATE-1.md
printf '  # the commit the checks see\ngit rev-parse HEAD >%s/seen\n   \n' "$tmp" >.team/tasks/CANDIDATE-1.checks   # an indented comment and a blank line count as no check
check "018: a candidate is refused for a task the lead did not approve" refuses "$squad" candidate CANDIDATE-1 T-910 T-911
printf 'x\n' >.team/reports/T-910-review-1.md; printf 'x\n' >.team/reports/T-911-review-1.md
evid T-910; evid T-911; "$squad" "done" lead T-910 APPROVE >/dev/null 2>&1; "$squad" "done" lead T-911 APPROVE >/dev/null 2>&1
check "018: an approval records the exact task commit" grep -qE " lead T-910 APPROVE .*head=$(git -C "$DB" rev-parse task/T-910)" .team/events.log
git -C "$DB" switch -q task/T-911 && echo c >>"$DB/t911.txt" && git -C "$DB" commit -qam "T-911 after review"
check "018: a task changed after its approval stays out of a candidate" refuses "$squad" candidate CANDIDATE-1 T-910 T-911
evid T-911; "$squad" "done" lead T-911 APPROVE >/dev/null 2>&1
check "018: the lead builds the candidate from the approved commits" "$squad" candidate CANDIDATE-1 T-910 T-911
cand=$(git -C "$I" rev-parse candidate/CANDIDATE-1 2>/dev/null || echo none)
check "018: the candidate holds the base and both task commits" sh -c "for c in $base0 $(git -C "$DB" rev-parse task/T-910) $(git -C "$DB" rev-parse task/T-911); do git -C '$I' merge-base --is-ancestor \$c '$cand' || exit 1; done"
# audit case 3: the runner tests the candidate commit, wherever it is called from
echo dirty >"$TW/dirty.txt"
check "018: a dirty tester worktree is refused" refuses "$squad" heavy tester CANDIDATE-1 --batch .team/tasks/CANDIDATE-1.checks
rm -f "$TW/dirty.txt"
( cd "$DB" && "$squad" heavy tester CANDIDATE-1 --batch "$tmp/proj4/.team/tasks/CANDIDATE-1.checks" >/dev/null 2>&1 ) || true
check "018: the checks ran on the candidate commit, not the caller's" test "$(cat "$tmp/seen" 2>/dev/null)" = "$cand"
check "018: the run logs the full commit" grep -q " tester CANDIDATE-1 HEAVY_START sha=$cand " .team/events.log
check "018: the runner wrote a receipt with each check's result" sh -c "grep -qx 'sha=$cand' .team/receipts/CANDIDATE-1/receipt && grep -qx 'step1=0' .team/receipts/CANDIDATE-1/receipt"
# audit case 2: PASS needs the brief, a passing report and the runner's receipt
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pending | later |\n' >.team/reports/CANDIDATE-1-test.md
check "018: PASS with a pending row is refused" refuses "$squad" "done" tester CANDIDATE-1 PASS
printf 'RESULT: FAIL\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | ok |\n' >.team/reports/CANDIDATE-1-test.md
check "018: PASS with a report that says FAIL is refused" refuses "$squad" "done" tester CANDIDATE-1 PASS
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | ok |\n' >.team/reports/CANDIDATE-1-test.md
cp .team/receipts/CANDIDATE-1/receipt "$tmp/receipt.keep" 2>/dev/null || : >"$tmp/receipt.keep"; sed -i.bak 's/^step1=0$/step1=2/' .team/receipts/CANDIDATE-1/receipt 2>/dev/null || true; rm -f .team/receipts/CANDIDATE-1/receipt.bak
check "018: PASS with a failed check in the receipt is refused" refuses "$squad" "done" tester CANDIDATE-1 PASS
rm -f .team/receipts/CANDIDATE-1/receipt
check "018: PASS without the runner's receipt is refused" refuses "$squad" "done" tester CANDIDATE-1 PASS
cp "$tmp/receipt.keep" .team/receipts/CANDIDATE-1/receipt
mv .team/tasks/CANDIDATE-1.md "$tmp/brief.keep"
check "018: PASS without the brief is refused" refuses "$squad" "done" tester CANDIDATE-1 PASS
mv "$tmp/brief.keep" .team/tasks/CANDIDATE-1.md
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | ok |\n| 2 | pending | later |\n' >.team/reports/CANDIDATE-1-test.md
check "018: PASS with any row that is not pass is refused, also a row the brief does not have" refuses "$squad" "done" tester CANDIDATE-1 PASS
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | ok |\n' >.team/reports/CANDIDATE-1-test.md
check "018: only the tester reports a candidate's PASS" refuses "$squad" "done" lead CANDIDATE-1 PASS
check "018: a seat reports only as itself" refuses env TEAM_ROLE=dev-a "$squad" "done" tester CANDIDATE-1 PASS
check "018: PASS with the brief, a passing report and a matching receipt is accepted" "$squad" "done" tester CANDIDATE-1 PASS
check "018: the PASS names the build it is for" grep -qE ' tester CANDIDATE-1 PASS .*build=[0-9a-f]{64}' .team/events.log
# promotion: integration becomes exactly the tested commit, unless something moved
printf 'echo changed\n' >>.team/tasks/CANDIDATE-1.checks
check "018: a check list changed after the run stops the promotion" refuses "$squad" merge CANDIDATE-1
check "026: the refusal for a changed check list says to build a new candidate with the next free number" sh -c "'$squad' merge CANDIDATE-1 2>&1 | grep -q 'check list of CANDIDATE-1 changed.*build a new candidate with the next free number'"
sed -i.bak '$d' .team/tasks/CANDIDATE-1.checks; rm -f .team/tasks/CANDIDATE-1.checks.bak
cp .team/tasks/CANDIDATE-1.md "$tmp/brief.keep"; echo more >>.team/tasks/CANDIDATE-1.md
check "026: the refusal for a changed brief says the same" sh -c "'$squad' merge CANDIDATE-1 2>&1 | grep -q 'brief of CANDIDATE-1 changed.*build a new candidate with the next free number'"
cp "$tmp/brief.keep" .team/tasks/CANDIDATE-1.md
h910=$(git -C "$DB" rev-parse task/T-910)
git -C "$DB" switch -q task/T-910 && echo d >>"$DB/t910.txt" && git -C "$DB" commit -qam "T-910 late change" && git -C "$DB" switch -q --detach
check "018: a task changed after the candidate stops the promotion" refuses "$squad" merge CANDIDATE-1
git -C "$DB" update-ref refs/heads/task/T-910 "$h910"   # the task back at its approved commit
git -C "$I" switch -q --detach
check "018: an integration worktree that is not on the team branch stops the promotion" refuses "$squad" merge CANDIDATE-1
git -C "$I" switch -q team/integration
echo mine >"$I/t911.txt"
check "018: a file in the way in the integration worktree stops the promotion" refuses "$squad" merge CANDIDATE-1
check "018: and nothing moved" test "$(git -C "$I" rev-parse HEAD)" = "$base0"
rm -f "$I/t911.txt"
check "018: the tested candidate is promoted" "$squad" merge CANDIDATE-1
check "018: integration is exactly the tested commit" test "$(git -C "$I" rev-parse HEAD)" = "$cand"
check "018: each task of the candidate is logged as merged" sh -c "grep -q ' lead T-910 MERGE ' .team/events.log && grep -q ' lead T-911 MERGE ' .team/events.log"
check "018: the integration worktree shows the merged files" test -f "$I/t911.txt"
check "018: the report shows the promoted candidate as merged" grep -qE 'CANDIDATE-1 +merged' <<<"$(printf q | "$squad" report --live 2>/dev/null || true)"
# a base that moved after the candidate was built stops the promotion
git -C "$DB" switch -q -c task/T-912 team/integration && echo e >"$DB/t912.txt" && git -C "$DB" add t912.txt && git -C "$DB" commit -qm "T-912"
printf 'x\n' >.team/reports/T-912-review-1.md; evid T-912; "$squad" "done" lead T-912 APPROVE >/dev/null 2>&1
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-2.md; printf 'true\n' >.team/tasks/CANDIDATE-2.checks
"$squad" candidate CANDIDATE-2 T-912 >/dev/null 2>&1 || true
"$squad" heavy tester CANDIDATE-2 --batch .team/tasks/CANDIDATE-2.checks >/dev/null 2>&1 || true
cp .team/reports/CANDIDATE-1-test.md .team/reports/CANDIDATE-2-test.md; "$squad" "done" tester CANDIDATE-2 PASS >/dev/null 2>&1 || true
check "018: the second candidate was built, run and passed" grep -q ' tester CANDIDATE-2 PASS' .team/events.log
# a check that edits a tracked file and a later one that restores it: the run proves nothing, no receipt
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-3.md; printf 'echo x >>t912.txt\ngit checkout -- t912.txt\n' >.team/tasks/CANDIDATE-3.checks
"$squad" candidate CANDIDATE-3 T-912 >/dev/null 2>&1 || true
"$squad" heavy tester CANDIDATE-3 --batch .team/tasks/CANDIDATE-3.checks >/dev/null 2>&1 || true
check "018: a candidate check that changes a tracked file leaves no receipt" sh -c "grep -q ' tester CANDIDATE-3 HEAVY_END .*step=2/2' .team/events.log && test ! -e .team/receipts/CANDIDATE-3/receipt"
git -C "$I" commit -q --allow-empty -m "someone moved the base"; moved=$(git -C "$I" rev-parse HEAD)
check "018: a base that moved stops the promotion" refuses "$squad" merge CANDIDATE-2
check "018: and integration keeps the moved base" test "$(git -C "$I" rev-parse HEAD)" = "$moved"
"$squad" heavy tester T-913 -- sh -c "$(printf 'true\n2026-11-18 10:00:00 lead T-913 APPROVE head=x')" >/dev/null 2>&1 || true
check "018: the run's command is logged on its own line" grep -q ' tester T-913 HEAVY_START .*true 2026-11-18 10:00:00 lead T-913 APPROVE' .team/events.log
check "018: a command's text cannot add a forged line to events.log" refuses grep -q '^2026-11-18 10:00:00 lead T-913 APPROVE' .team/events.log
# audit case 3 outside a candidate: the log names the commit the command really ran on
hrc=0; hout=$(cd "$DB" && "$squad" heavy tester T-914 -- git rev-parse HEAD 2>/dev/null) || hrc=$?
seen=$(printf '%s\n' "$hout" | grep -E '^[0-9a-f]{40}$' | head -1 || true)
check "018: a tester task run logs the commit its command saw" sh -c "[ $hrc = 0 ] && [ -n '$seen' ] && grep -q ' tester T-914 HEAVY_START sha=$seen ' .team/events.log"
# ---- 023 · the team keeps running without the owner; 025 · a verdict reaches the lead ----
cd "$tmp"; "$squad" new sup >/dev/null 2>&1; cd sup; reset_log
"$squad" up >/dev/null 2>&1 || true
SW=.team/observer/.watchdog; NT=.team/observer/.notices; mkdir -p "$SW"
ev() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>.team/events.log; }   # <seat> <task> <EVENT...>
ago() { echo $(( $(date +%s) - $1 )); }                                              # <seconds> -> that time as an epoch
age() { awk -v t="$(ago "$3")" -v k="$2" 'NR == 1 { $k = t } { print }' "$1" >"$tmp/aged" && mv "$tmp/aged" "$1"; }   # <file> <field of line 1> <seconds>
watch1() { "$squad" watch --once >/dev/null 2>&1 || true; }
ws_s='{"result":{"workspaces":[{"workspace_id":"w2","label":"sup team"}]}}'
panes_s='{"result":{"panes":[{"pane_id":"w2:p1","label":"lead"},{"pane_id":"w2:p2","label":"dev-a"},{"pane_id":"w2:p3","label":"dev-b"},{"pane_id":"w2:p4","label":"dev-c"},{"pane_id":"w2:p5","label":"tester"}]}}'
export MOCK_WS=$ws_s MOCK_PANES=$panes_s
# 023: the seat hooks, in the --settings file and in the worktree's own settings
hk='(.hooks.PermissionRequest[0].hooks[0].command | contains("seat-hook PermissionRequest")) and .hooks.PreToolUse[0].matcher == "AskUserQuestion" and (.hooks.PreToolUse[0].hooks[0].command | contains("seat-hook AskUserQuestion")) and (.hooks.StopFailure[0].hooks[0].command | contains("seat-hook StopFailure")) and ([.hooks.SessionStart[].hooks[].command | select(contains("seat-hook SessionStart"))] | length == 1) and ([.hooks.Stop[].hooks[].command | select(endswith("seat-hook Stop"))] | length == 1)'
check "023: a Claude seat's settings carry the hooks for a permission request, a question, a failed stop, a stop and a start" jq -e "$hk" .team/seats/dev-a.settings.json
check "023: the settings still record the session id" jq -e '.hooks.SessionStart[0].hooks[0].command | contains("session-id")' .team/seats/dev-a.settings.json
check "023: the same hooks are in the worktree's .claude/settings.local.json" jq -e "$hk" "$tmp/sup-team/dev-a/.claude/settings.local.json"
check "023: that file is not a change for git" test -z "$(git -C "$tmp/sup-team/dev-a" status --porcelain)"
# a group that holds squad's command of an earlier write and the user's own command: only squad's entry is replaced
jq -n --arg c "$(jq -r '.hooks.SessionStart[].hooks[].command | select(contains("seat-hook SessionStart"))' .team/seats/dev-a.settings.json)" '{permissions: {allow: ["Bash(ls)"]}, hooks: {Stop: [{hooks: [{type: "command", command: "mine"}]}], SessionStart: [{matcher: "startup", hooks: [{type: "command", command: $c}, {type: "command", command: "mine2"}]}]}}' >"$tmp/sup-team/tester/.claude/settings.local.json"
"$squad" up >/dev/null 2>&1 || true
check "023: other content of the worktree's settings is kept, and the hooks are there once" jq -e "$hk"' and .permissions.allow == ["Bash(ls)"] and .hooks.Stop[0].hooks[0].command == "mine" and (.hooks.PermissionRequest | length == 1)' "$tmp/sup-team/tester/.claude/settings.local.json"
check "023: a hook group with squad's command and the user's own keeps the user's command and the group's other fields" jq -e '.hooks.SessionStart[0] == {matcher: "startup", hooks: [{type: "command", command: "mine2"}]}' "$tmp/sup-team/tester/.claude/settings.local.json"
# 023: a blocked seat is told to the owner after 5 min, once per wait, while other seats work
ev dev-a T-500 DISPATCH round=1
a_blk='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"blocked","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
ask=$(printf '│ Which database should the migration use?\n│ ❯ 1. Postgres\n│   2. SQLite')
reset_log; MOCK_AGENTS=$a_blk MOCK_PANE_TEXT=$ask watch1
check "023: a seat blocked for less than 5 min is not told to the owner yet" refuses log_has "notification show squad: dev-a waits for you"
ago 400 >"$SW/blocked-dev-a"
reset_log; MOCK_AGENTS=$a_blk MOCK_PANE_TEXT=$ask watch1
check "023: a seat blocked for 5 min: the owner's notification names the seat, its task and the first line of its question (other seats work)" log_has "notification show squad: dev-a waits for you (T-500) --body Which database should the migration use? --sound request"
reset_log; MOCK_AGENTS=$a_blk MOCK_PANE_TEXT=$ask watch1
check "023: one notification per wait" refuses log_has "notification show squad: dev-a waits for you"
# 025: a condition that still holds is repeated every 30 min, 3 times at most, and stops when it ends
echo "1 $(ago 1900)" >"$SW/held-wait-dev-a"
reset_log; MOCK_AGENTS=$a_blk MOCK_PANE_TEXT=$ask watch1
check "025: a notification for a condition that still holds is repeated after 30 min" log_has "notification show squad: dev-a waits for you (T-500) --body Which database should the migration use? (reminder 1 of 3)"
echo "4 $(ago 1900)" >"$SW/held-wait-dev-a"
reset_log; MOCK_AGENTS=$a_blk MOCK_PANE_TEXT=$ask watch1
check "025: it is repeated 3 times at most" refuses log_has "notification show squad: dev-a waits for you"
a_wrk='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
MOCK_AGENTS=$a_wrk watch1
check "025: the repeat stops when the condition ends" test ! -e "$SW/held-wait-dev-a" -a ! -e "$SW/blocked-dev-a"
# 023: one stalled seat is told to the owner while other seats work
ev dev-c T-501 DISPATCH round=1; mkdir -p .team/observer/.seen; ago 3600 >.team/observer/.seen/dev-c
a_st='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"},{"name":"dev-c","agent_status":"idle","pane_id":"w2:p4"}]}}'
reset_log; MOCK_AGENTS=$a_st watch1
check "023: one stalled seat is told to the owner while other seats work" log_has "notification show squad: dev-c stalled on T-501 --body it has an open task and has not worked for"
ev dev-c T-501 DONE
# K: the watch's own finding is not the seat's report: a seat that showed a dialog keeps its open task
ev dev-c T-503 DISPATCH round=1; rm -rf .team/observer/.seen .team/observer/.alerted .team/observer/.idle
a_cb='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"},{"name":"dev-c","agent_status":"blocked","pane_id":"w2:p4"}]}}'
MOCK_AGENTS=$a_cb watch1
check "K: a seat that shows a dialog is logged with the watch's own event name" grep -q ' dev-c T-503 SEAT_BLOCKED$' .team/events.log
mkdir -p .team/observer/.seen .team/observer/.idle; ago 3600 >.team/observer/.seen/dev-c; ago 600 >.team/observer/.idle/dev-c
reset_log; kout=$(MOCK_AGENTS=$a_st "$squad" watch --once 2>/dev/null || true)
check "K: after the dialog the seat still has its open task: it becomes stalled" grep -q 'dev-c ○ stalled' <<<"$kout"
check "K: the stall has the watch's own event name" grep -q ' dev-c T-503 SEAT_STALLED$' .team/events.log
check "K: and it gets no IDLE alarm" sh -c "! grep -q ' dev-c - IDLE' .team/events.log && ! grep -q 'dev-c has had no task' '$MOCK_LOG'"
ev dev-c T-503 DONE; rm -rf .team/observer/.seen .team/observer/.alerted .team/observer/.idle; rm -f "$SW"/held-*
a_dead='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
a_bare='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"idle","pane_id":"w2:p3"}]}}'
a_gone='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"}]}}'
rdy=$(printf 'Claude Code\n❯ ')   # the seat's pane: its empty prompt, no dialog
bare1() { MOCK_AGENTS=$a_bare MOCK_AGENTS_GONE=$a_gone MOCK_CMDLINE="claude --resume 1234" MOCK_PANE_TEXT=${1:-$rdy} SQUAD_EXIT_WAIT=3 watch1; }   # dev-b: idle, without options
untouched() { ! grep -qE "agent (prompt|start|send-keys) $1|pane run " "$MOCK_LOG"; }   # <seat>: squad typed nothing into its pane
# seat_restart off (the default; the owner, 21 Nov 2026): the watch ends and starts no seat: it logs the case and tells the owner
no_typing() { ! grep -qE 'agent (start|send-keys) |pane run ' "$MOCK_LOG" && ! grep -qv 'agent prompt lead \[squad\] ' < <(grep 'agent prompt ' "$MOCK_LOG"); }   # only squad's notices to the lead
reset_log; MOCK_AGENTS=$a_dead watch1; MOCK_AGENTS=$a_dead watch1
check "seat_restart off (the default): a seat that is gone with a task open is not started, and nothing is typed into any seat" no_typing
check "seat_restart off: the owner is told once what to do" test "$(grep -c 'notification show squad: dev-a is gone (T-500) --body dev-a is gone: run squad up. --sound request' "$MOCK_LOG")" = 1
check "seat_restart off: events.log has the case once" test "$(grep -c ' dev-a T-500 SEAT_GONE' .team/events.log)" = 1
reset_log; rm -f "$tmp/exited"; bare1; bare1
check "seat_restart off: a seat that runs without its squad options is not ended or started, and nothing is typed into any seat" no_typing
check "seat_restart off: the owner is told once what to do" test "$(grep -c 'notification show squad: dev-b runs without its squad options --body dev-b runs without its squad options: end its agent in its pane when its work is finished, then run squad up. --sound request' "$MOCK_LOG")" = 1
check "seat_restart off: events.log has the case once" test "$(grep -c ' dev-b - SEAT_NO_OPTIONS' .team/events.log)" = 1
a_back='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"idle","pane_id":"w2:p3"}]}}'
MOCK_AGENTS=$a_back MOCK_CMDLINE="claude --append-system-prompt-file $tmp/sup/.team/seats/dev-b.md" MOCK_PANE_TEXT=$rdy watch1
check "seat_restart off: the alert ends when the seat runs again" sh -c "! ls '$SW' | grep -qE '^held-(gone|options)-'"
cp .team/team.conf "$tmp/sup.conf0"; printf 'seat_restart maybe\n' >>.team/team.conf
check "seat_restart is on or off" refuses "$squad" status
cp "$tmp/sup.conf0" .team/team.conf; printf 'seat_restart on\n' >>.team/team.conf
rm -f "$SW"/held-*; rm -f "$tmp/exited"
# 023, with seat_restart on: a seat that is gone with a task open is started again, at most once per 10 min, 3 times an hour
reset_log; MOCK_AGENTS=$a_dead watch1
check "023: a seat that is gone with a task open is started again with its full options, while other seats work" grep -qE "^herdr agent start dev-a --kind claude --pane w2:p2 .* --append-system-prompt-file $tmp/sup/.team/seats/dev-a.md --settings $tmp/sup/.team/seats/dev-a.settings.json" "$MOCK_LOG"
check "023: the restart is an event line" grep -q ' dev-a T-500 SEAT_RESTART its agent was gone' .team/events.log
check "023: a dev with an open task gets its task again after the restart" grep -q "agent prompt dev-a \[squad\] squad started you again at .* Your open task: Task T-500 is yours" "$MOCK_LOG"
reset_log; MOCK_AGENTS=$a_dead watch1
check "023: a seat is restarted at most once in 10 min" refuses log_has "agent start dev-a"
printf '%s\n%s\n%s\n' "$(ago 3000)" "$(ago 2000)" "$(ago 700)" >"$SW/restart-dev-a"
reset_log; MOCK_AGENTS=$a_dead watch1
check "023: after 3 restarts of a seat in one hour squad stops and tells the owner" sh -c "! grep -q 'agent start dev-a' '$MOCK_LOG' && grep -q 'notification show squad: dev-a does not stay up' '$MOCK_LOG' && grep -q ' dev-a T-500 SEAT_RESTART_STOPPED 3 restarts in one hour' .team/events.log"
printf '%s\n%s\n%s\n' "$(ago 5000)" "$(ago 4500)" "$(ago 4000)" >"$SW/restart-dev-a"; echo "4 $(ago 1900)" >"$SW/held-restart-dev-a"
reset_log; MOCK_AGENTS=$a_dead watch1
check "023: an hour after the stop squad still starts nothing and sends no new series of notifications" sh -c "! grep -q 'agent start dev-a' '$MOCK_LOG' && ! grep -q 'notification show squad: dev-a' '$MOCK_LOG' && test -e '$SW/restart-dev-a.stopped'"
MOCK_AGENTS=$a_wrk watch1
check "023: a seat that is seen healthy ends the stop" test ! -e "$SW/restart-dev-a.stopped"
: >"$SW/restart-dev-a.stopped"; reset_log; MOCK_AGENTS=$(jq -n --arg s "$(awk '$1 == "seat" { print $2 }' .team/team.conf)" '{result: {agents: ($s | split("\n") | map({name: ., pane_id: "w2:p1", workspace_id: "w2", agent: "claude"}))}}') "$squad" up >/dev/null 2>&1 || true
check "023: squad up removes the stop and the restart record (and starts no seat that runs)" sh -c "! ls '$SW' | grep -q '^restart-' && ! grep -q '^herdr agent start' '$MOCK_LOG'"
ev dev-a T-500 DONE; rm -f "$SW"/restart-* "$SW"/held-*
a_nolead='{"result":{"agents":[{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
ln -s $$ .team/up.lock; reset_log; MOCK_AGENTS=$a_nolead watch1; rm -f .team/up.lock
check "023: while squad up runs, the watch starts no seat" refuses log_has "agent start lead"
reset_log; evn=$(wc -l <.team/events.log); MOCK_FAIL_RUN=1 MOCK_AGENTS=$a_nolead watch1
check "046: a restart whose pane command fails is SEAT_RESTART_FAILED, never a success" sh -c "tail -n +$((evn + 1)) .team/events.log >'$tmp/ev46'; grep -q ' lead - SEAT_RESTART_FAILED ' '$tmp/ev46' && ! grep -q ' lead - SEAT_RESTART ' '$tmp/ev46'"
rm -f "$SW"/restart-* "$SW"/held-*
reset_log; evn=$(wc -l <.team/events.log); MOCK_STOPPED=lead MOCK_AGENTS=$a_nolead watch1
check "046: a restart while herdr stops is HERDR_STOPPED, not a failed seat" sh -c "tail -n +$((evn + 1)) .team/events.log >'$tmp/ev46'; grep -q ' squad - HERDR_STOPPED ' '$tmp/ev46' && ! grep -q SEAT_RESTART_FAILED '$tmp/ev46'"
rm -f "$SW"/restart-* "$SW"/held-* "$tmp/stopped"
reset_log; MOCK_AGENTS=$a_nolead watch1
check "023: a lead that is gone is started again and told to go on from the files" sh -c "grep -q '^herdr agent start lead --kind claude --pane w2:p1 ' '$MOCK_LOG' && grep -q 'agent prompt lead squad restarted the team at' '$MOCK_LOG' && grep -q ' lead - SEAT_RESTART its agent was gone' .team/events.log"
rm -f "$SW"/restart-*; reset_log; MOCK_AGENTS=$a_nolead MOCK_PANES='{"result":{"panes":[]}}' watch1
check "023: a seat whose pane is closed is not started: the owner is told to run squad up" sh -c "! grep -q 'agent start' '$MOCK_LOG' && grep -q 'notification show squad: lead is gone' '$MOCK_LOG'"
rm -f "$SW"/restart-* "$SW"/held-*
# 023: a seat that runs without its squad options is started again with them, when it is idle
ev dev-b T-502 DISPATCH round=2; rm -rf .team/observer/.seen
reset_log; rm -f "$tmp/exited"; bare1
check "023: a seat that runs without its squad options is ended at its own prompt and started again with them" sh -c "grep -q 'agent prompt dev-b /exit' '$MOCK_LOG' && grep -qE '^herdr agent start dev-b --kind claude --pane w2:p3 .* --append-system-prompt-file $tmp/sup/.team/seats/dev-b.md' '$MOCK_LOG' && grep -q ' dev-b T-502 SEAT_RESTART it ran without its squad options' .team/events.log"
check "023: its open task is sent again, as the round it was" grep -q "agent prompt dev-b \[squad\] squad started you again at .* Your open task: T-502 needs changes" "$MOCK_LOG"
rm -f "$tmp/exited" "$SW"/restart-*
reset_log; bare1
check "023: when the options still do not show after squad's restart, it does not restart again: the owner is told" sh -c "! grep -q 'agent prompt dev-b /exit' '$MOCK_LOG' && grep -q \"notification show squad: check dev-b's options\" '$MOCK_LOG'"
rm -f "$SW"/bare-* "$SW"/held-*
reset_log; MOCK_AGENTS=$a_bare MOCK_AGENTS_GONE=$a_gone MOCK_CMDLINE="claude --resume 1234 --append-system-prompt-file $tmp/sup/.team/seats/dev-b.md" watch1
check "023: a seat that runs with its squad options is left alone" refuses log_has "agent prompt dev-b /exit"
a_bwork='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
reset_log; MOCK_AGENTS=$a_bwork MOCK_CMDLINE="claude --resume 1234" watch1
check "023: a seat at work is not restarted" refuses log_has "agent prompt dev-b /exit"
# 1: squad types only into a seat that is free now: the state is read again before the restart
rm -f "$tmp/exited" "$tmp/pinfo" "$SW"/restart-* "$SW"/bare-* "$SW"/held-* "$SW"/defer-*
reset_log; MOCK_AGENTS_LATER=$a_bwork bare1
check "1: a seat that turns working between the tick's reading and the restart gets nothing typed" untouched dev-b
check "1: the restart is put off, not counted" test -e "$SW/defer-dev-b" -a ! -e "$SW/restart-dev-b"
mkdir -p "$HV/queue"
fresh1() { rm -f "$tmp/exited" "$tmp/pinfo" "$SW"/restart-* "$SW"/bare-* "$SW"/defer-* "$SW"/held-*; reset_log; }   # no earlier restart: nothing but the seat's state holds squad back
for sig in run queue background delivery; do
  case "$sig" in run) date +%s >.team/seats/dev-b.heartbeat ;; queue) : >"$HV/queue/999999999980-$$-dev-b@sup" ;;
    background) printf '1 %s\n' "$(date +%s)" >.team/seats/dev-b.background ;; delivery) ln -s $$ .team/seats/dev-b.dispatching ;; esac
  fresh1; bare1
  check "1: a seat without options that is busy ($sig) gets nothing typed" untouched dev-b
  rm -f .team/seats/dev-b.heartbeat "$HV/queue/999999999980-$$-dev-b@sup" .team/seats/dev-b.background .team/seats/dev-b.dispatching
done
fresh1; bare1 "$ask"
check "1: a seat without options that shows a menu gets nothing typed" untouched dev-b
check "1: the owner is not told at once" refuses log_has "notification show squad: dev-b needs a restart"
ago 700 >"$SW/defer-dev-b"; reset_log; bare1 "$ask"
check "1: when it stays so for 10 min the owner is told, and still nothing is typed" sh -c "grep -q 'notification show squad: dev-b needs a restart' '$MOCK_LOG' && ! grep -qE 'agent (prompt|start) dev-b' '$MOCK_LOG'"
fresh1; MOCK_AGENTS=$a_nolead MOCK_BUSY_PANES=w2:p1 watch1
check "1: a seat that reads off is not started when its pane shows more than a bare shell" untouched lead
a_unnamed='{"result":{"agents":[{"name":null,"agent_status":"idle","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
fresh1; MOCK_AGENTS=$a_unnamed watch1
check "1: nor when an agent without a name runs in its pane" untouched lead
# 2: the exit works and the start fails: the owner is told
fresh1; MOCK_FAIL=dev-b bare1
check "2: when the seat ended and its start fails the owner is told" sh -c "grep -q 'agent prompt dev-b /exit' '$MOCK_LOG' && grep -q 'notification show squad: dev-b did not start again' '$MOCK_LOG' && grep -q ' dev-b T-502 SEAT_RESTART_FAILED it did not become ready' .team/events.log"
rm -f "$tmp/exited" "$SW"/restart-* "$SW"/held-*
# 023: the hooks are the first signal; they print nothing and answer nothing
perm='{"session_id":"s1","permission_mode":"default","tool_name":"Bash","tool_input":{"command":"rm -rf build"}}'
reset_log; hout=$(printf '%s' "$perm" | TEAM_ROLE=dev-b "$squad" seat-hook PermissionRequest 2>&1)
check "023: a permission request tells the owner at once, with the tool and its input" wait_log "notification show squad: dev-b waits for you (T-502) --body permission for Bash: rm -rf build --sound request"
check "023: the hook prints nothing (squad never answers for the seat)" test -z "$hout"
check "023: the wait is in the seat's state file" grep -q 'permission for Bash: rm -rf build' .team/seats/dev-b.owner-wait
a_bblk='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"blocked","pane_id":"w2:p3"}]}}'
reset_log; MOCK_AGENTS=$a_bblk watch1
check "023: the watch does not tell the owner a second time for the wait the hook reported" refuses log_has "notification show squad: dev-b waits for you"
rm -f .team/seats/dev-b.owner-wait
reset_log; printf '%s' '{"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Which plan do you want?"}]}}' | TEAM_ROLE=dev-b "$squad" seat-hook AskUserQuestion
check "023: a question to the owner (AskUserQuestion) tells the owner its text" wait_log "notification show squad: dev-b waits for you (T-502) --body Which plan do you want? --sound request"
# 10: the dialog does not wait for the notification commands
rm -f .team/seats/dev-b.owner-wait "$SW"/held-wait-dev-b; reset_log; t0=$(date +%s)
printf '%s' "$perm" | MOCK_NOTIFY_SLEEP=3 TEAM_ROLE=dev-b "$squad" seat-hook PermissionRequest
check "10: the hook returns before the notification command ends" test $(( $(date +%s) - t0 )) -lt 3
check "10: the state file is written before the hook returns" grep -q 'permission for Bash: rm -rf build' .team/seats/dev-b.owner-wait
check "10: and the notification still goes out" wait_log "notification show squad: dev-b waits for you (T-502)"
wait_log "osascript" || true   # the background notification ended
rm -f .team/seats/dev-b.owner-wait
reset_log; t0=$(date +%s); hout=$(printf '%s' '{"error":"authentication_failed"}' | MOCK_NOTIFY_SLEEP=3 TEAM_ROLE=dev-b "$squad" seat-hook StopFailure 2>&1)
check "3: the StopFailure hook returns before the notification command ends, and prints nothing" test $(( $(date +%s) - t0 )) -lt 3 -a -z "$hout"
check "023: a turn that ends on a sign-in error is told to the owner at once" sh -c "grep -q ' dev-b T-502 SEAT_STOPPED authentication_failed' .team/events.log"
check "3: and the notification still goes out" wait_log "notification show squad: dev-b stopped: authentication_failed"
wait_log "osascript" || true   # the background notification ended
printf '%s' '{"error":"authentication_failed"}' | TEAM_ROLE=dev-b "$squad" seat-hook StopFailure; sleep 2
check "023: the same failure reported twice is told once" test "$(grep -c 'notification show squad: dev-b stopped' "$MOCK_LOG")" = 1
reset_log; printf '%s' '{"error":"rate_limit"}' | TEAM_ROLE=dev-b "$squad" seat-hook StopFailure
check "023: a turn that ends on a usage limit is told to the owner at once" wait_log "notification show squad: dev-b at its usage limit"
wait_log "osascript" || true
printf '%s' '{"session_id":"s9","source":"resume"}' | TEAM_ROLE=tester "$squad" seat-hook SessionStart
check "023: a seat resumed without its squad options reports it at its start" sh -c "grep -q ' tester - SEAT_NO_OPTIONS source=resume' .team/events.log && test -f .team/seats/tester.no-options"
check "7: the owner is told there too (no watch may run)" wait_log "notification show squad: tester runs without its squad options --body tester runs without its squad options: end its agent in its pane when its work is finished, then run squad up."
printf '%s' '{"session_id":"s9","source":"resume"}' | TEAM_ROLE=tester "$squad" seat-hook SessionStart; sleep 1
check "7: once per seat" test "$(grep -c 'notification show squad: tester runs without its squad options' "$MOCK_LOG")" = 1
sh -c "printf '%s' '{\"session_id\":\"s9\",\"source\":\"resume\"}' | TEAM_ROLE=dev-a '$squad' seat-hook SessionStart; true" hook --append-system-prompt-file "$tmp/sup/.team/seats/dev-a.md"
check "023: a seat started with its squad options reports nothing" refuses grep -q ' dev-a - SEAT_NO_OPTIONS' .team/events.log
echo s77 >.team/seats/dev-c.session
shown='{"result":{"reason":"shown"}}'   # herdr showed the notification: no NOTIFY_NOT_SHOWN line comes later from the background
printf '%s' '{"session_id":"s77","source":"resume"}' | MOCK_NOTIFY=$shown "$squad" seat-hook SessionStart
check "023: without TEAM_ROLE the seat is known by its recorded conversation" grep -q ' dev-c - SEAT_NO_OPTIONS source=resume' .team/events.log
printf '%s' '{"session_id":"s77","background_tasks":[{"id":"b1"},{"id":"b2"}]}' | "$squad" seat-hook Stop
check "12: the shared Stop hook records the seat's background work without a seat argument" grep -qE '^2 [0-9]+$' .team/seats/dev-c.background
rm -f .team/seats/dev-c.background
cp .team/events.log "$tmp/ev.before"; printf '%s' '{"session_id":"nobody","source":"resume"}' | "$squad" seat-hook SessionStart
check "023: a Claude session that is no seat is ignored, and the hook never fails" sh -c "cmp -s .team/events.log '$tmp/ev.before' && echo 'not json' | '$squad' seat-hook PermissionRequest"
a_tst='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"tester","agent_status":"idle","pane_id":"w2:p5"}]}}'
reset_log; rm -f "$tmp/exited" .team/seats/dev-c.no-options "$SW"/held-*; MOCK_AGENTS=$a_tst MOCK_AGENTS_GONE=$a_gone MOCK_PANE_TEXT=$rdy SQUAD_EXIT_WAIT=3 watch1
check "14: the Stop hook prints nothing and exits 0 outside a git repository" sh -c "cd '$tmp/home' && out=\$(echo '{\"background_tasks\":[]}' | TEAM_ROLE=dev-a '$squad' seat-hook Stop 2>&1) && test -z \"\$out\""
check "4: squad seat-stop is no command (the Stop hook is squad seat-hook Stop)" sh -c "! echo '{}' | '$squad' seat-stop dev-a >/dev/null 2>&1 && ! grep -q 'seat-stop' '$squad'"
check "14: the session hook too" sh -c "cd '$tmp/home' && out=\$(echo '{\"session_id\":\"s1\"}' | '$squad' session-id dev-a 2>&1) && test -z \"\$out\""
check "023: the watch starts the seat that reported no options again" sh -c "grep -q '^herdr agent start tester --kind claude --pane w2:p5 ' '$MOCK_LOG' && test ! -e .team/seats/tester.no-options"
rm -f "$tmp/exited" "$SW"/restart-* "$SW"/bare-* "$SW"/held-*
# 023: a long-running watch runs the new bin/squad when the file changes
mkdir -p "$tmp/sq2"; cp -R "$here/../bin" "$here/../templates" "$here/../presets" "$tmp/sq2/"
SQUAD_WATCH_POLL=1 MOCK_WS='' MOCK_PANES='' "$tmp/sq2/bin/squad" watch >/dev/null 2>&1 & wpid=$!
sleep 3
printf '#!/bin/sh\necho "new squad $*" >"%s/reloaded"\n' "$tmp" >"$tmp/sq2/squad.new"; chmod +x "$tmp/sq2/squad.new"; mv "$tmp/sq2/squad.new" "$tmp/sq2/bin/squad"
k=0; while [ ! -f "$tmp/reloaded" ] && [ "$k" -lt 30 ]; do k=$((k + 1)); sleep 1; done
check "023: a long-running squad watch runs the new bin/squad when the file changes" grep -qx 'new squad watch' "$tmp/reloaded"
kill "$wpid" 2>/dev/null || true; wait "$wpid" 2>/dev/null || true

# 025: a notice to the lead stays pending until the lead acts on the task
rm -rf "$NT" "$SW"; mkdir -p "$SW"; unset MOCK_WS MOCK_PANES
reset_log; "$squad" "done" dev-a T-510 BLOCKED >/dev/null 2>&1
check "025: a notice to the lead is kept as a pending record" grep -q 'dev-a finished T-510: BLOCKED' "$NT/T-510.dev-a"
reset_log; watch1
check "025: a fresh notice is not sent again" refuses log_has "agent prompt lead [squad] dev-a finished T-510"
age "$NT/T-510.dev-a" 1 1000
reset_log; watch1
check "025: after notice_redeliver_minutes the notice line is sent to the lead again" grep -q 'agent prompt lead \[squad\] dev-a finished T-510: BLOCKED.*(Sent again: no event of yours for T-510 since ' "$MOCK_LOG"
check "025: the owner is not told before notice_owner_minutes" refuses log_has "notification show squad: T-510 BLOCKED waits for the lead"
reset_log; watch1
check "025: the notice is sent again only every notice_redeliver_minutes" refuses log_has "agent prompt lead [squad] dev-a finished T-510"
age "$NT/T-510.dev-a" 1 2000
reset_log; watch1; watch1
check "025: after notice_owner_minutes the owner is told, once" test "$(grep -c 'notification show squad: T-510 BLOCKED waits for the lead' "$MOCK_LOG")" = 1
ev lead T-510 CHANGES; watch1
check "025: an event of the lead for the task ends the pending notice" test ! -e "$NT/T-510.dev-a"
"$squad" "done" rev-gpt T-511 CHANGES >/dev/null 2>&1; age "$NT/T-511.rev-gpt" 1 2000
ev dev-a T-511 DISPATCH round=2
reset_log; watch1
check "025: a new dispatch of the task ends a reviewer's pending verdict, and nothing is sent" sh -c "test ! -e '$NT/T-511.rev-gpt' && ! grep -q 'T-511' '$MOCK_LOG'"
ev dev-a T-511 DONE
# 4: what ends a pending notice
notice() { mkdir -p "$NT"; printf '%s %s %s %s %s\n[squad] %s finished %s: %s\n' "$(ago "$4")" "$(wc -l <.team/events.log | tr -d ' ')" "$1" "$3" "$2" "$1" "$2" "$3" >"$NT/$2.$1"; }   # <seat> <task> <status> <age in s>
ev lead CANDIDATE-7 CANDIDATE sha=abc base=def tasks=T-550 T-551
notice tester CANDIDATE-7 PASS 60; notice dev-a T-552 DONE 60
ev dev-b T-559 DISPATCH round=1; ev dev-b T-559 DISPATCH_QUEUED waits; ev tester T-552 DISPATCH contract=1 round=1; watch1
check "4: a dispatch of another task does not end a candidate's PASS notice" test -e "$NT/CANDIDATE-7.tester"
check "4: a contract request to the tester does not end a dev's DONE notice for the task" test -e "$NT/T-552.dev-a"
ev lead CANDIDATE-7 CANDIDATE_MERGED abc; watch1
check "4: CANDIDATE_MERGED for it ends a candidate's PASS notice" test ! -e "$NT/CANDIDATE-7.tester"
ev lead CANDIDATE-8 CANDIDATE sha=abc base=def tasks=T-553 T-554
notice tester CANDIDATE-8 FAIL 60; ev dev-b T-559 DISPATCH round=2; watch1
check "4: a dispatch of another task does not end a candidate's FAIL notice" test -e "$NT/CANDIDATE-8.tester"
ev dev-a T-554 DISPATCH round=2; watch1
check "4: a dispatch of one of its tasks ends a candidate's FAIL notice" test ! -e "$NT/CANDIDATE-8.tester"
notice tester CANDIDATE-8 FAIL 60; ev lead CANDIDATE-9 CANDIDATE sha=abd base=def tasks=T-553 T-554; watch1
check "4: a newer candidate build ends a candidate's notice" test ! -e "$NT/CANDIDATE-8.tester"
ev dev-b T-559 DONE; ev tester T-552 CONTRACT; ev dev-a T-554 DONE
check "4: squad seen is for the lead" refuses env TEAM_ROLE=dev-a "$squad" seen T-552
check "4: squad seen <task> ends a notice that needs no event of the lead" sh -c "TEAM_ROLE=lead '$squad' seen T-552 >/dev/null && grep -q ' lead T-552 SEEN$' .team/events.log && { '$squad' watch --once >/dev/null 2>&1; test ! -e '$NT/T-552.dev-a'; }"
notice dev-a T-555 BLOCKED 4000; ago 1000 >"$NT/.sent-T-555.dev-a"; echo 2 >"$NT/.owner-T-555.dev-a"
reset_log; watch1
check "4: after the owner was told a notice is sent again a bounded number of times" sh -c "grep -q 'agent prompt lead \[squad\] dev-a finished T-555' '$MOCK_LOG' && grep -qx 3 '$NT/.owner-T-555.dev-a'"
ago 1000 >"$NT/.sent-T-555.dev-a"; reset_log; watch1
check "4: then it is not sent again" refuses log_has "agent prompt lead [squad] dev-a finished T-555"
rm -rf "$NT"
# 5: nothing is typed into a lead that shows a dialog
a_lblk='{"result":{"agents":[{"name":"lead","agent_status":"blocked","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
a_lidle='{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
notice dev-a T-556 BLOCKED 2000
reset_log; MOCK_AGENTS=$a_lblk watch1
check "5: a notice is not sent again to a lead that is blocked on a dialog" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && test ! -e '$NT/.sent-T-556.dev-a'"
check "5: the owner is still told" log_has "notification show squad: T-556 BLOCKED waits for the lead"
rm -f "$NT"/.sent-*; reset_log; MOCK_AGENTS=$a_lidle MOCK_PANE_TEXT=$ask watch1
check "5: nor to a lead whose pane shows a menu" refuses log_has "agent prompt lead"
reset_log; MOCK_AGENTS=$a_lidle MOCK_PANE_TEXT=$rdy watch1
check "5: it goes out when the dialog is gone" log_has "agent prompt lead [squad] dev-a finished T-556"
rm -rf "$NT" "$SW"; mkdir -p "$SW"
# 6: a state file that is empty (half-written) does not end the watch
: >"$SW/blocked-dev-a"; ev dev-a T-557 DISPATCH round=1
reset_log; MOCK_AGENTS=$a_blk MOCK_PANE_TEXT=$ask watch1
check "6: an empty state file does not end the watch: the tick goes on and the owner is told" log_has "notification show squad: dev-a waits for you (T-557)"
ev dev-a T-557 DONE; rm -rf "$SW" "$NT"; mkdir -p "$SW"
cp .team/team.conf "$tmp/sup.conf"; printf 'notice_redeliver_minutes 1\nnotice_owner_minutes 2\n' >>.team/team.conf
"$squad" "done" tester T-512 FAIL >/dev/null 2>&1; age "$NT/T-512.tester" 1 150
reset_log; watch1
check "025: notice_redeliver_minutes and notice_owner_minutes of team.conf are used" sh -c "grep -q 'agent prompt lead \[squad\] tester finished T-512: FAIL' '$MOCK_LOG' && grep -q 'notification show squad: T-512 FAIL waits for the lead' '$MOCK_LOG'"
cp "$tmp/sup.conf" .team/team.conf; rm -rf "$NT"
# 025: squad wait-owner: a chosen wait for the owner
reset_log
check "025: squad wait-owner writes the wait, logs it and tells the owner" sh -c "'$squad' wait-owner 'T-520: which payment provider?' >/dev/null && test -f .team/owner-wait && grep -q ' lead - WAIT_OWNER T-520: which payment provider?' .team/events.log && grep -q 'notification show squad: sup waits for you --body T-520: which payment provider? --sound request' '$MOCK_LOG'"
check "11: squad wait-owner is for the lead: another seat is refused and nothing changes" sh -c "! TEAM_ROLE=dev-a '$squad' wait-owner 'mine' >/dev/null 2>&1 && ! grep -q ' WAIT_OWNER mine' .team/events.log && grep -q 'which payment provider' .team/owner-wait"
check "025: with notify_os on (the default) the owner also gets an operating-system notification" grep -q '^osascript .*end run squad: sup waits for you T-520: which payment provider?' "$MOCK_LOG"
reset_log; watch1
check "025: no reminder before owner_reminder_hours" refuses log_has "still waits for you"
age .team/owner-wait 3 15000
reset_log; watch1; watch1
check "025: the owner is reminded every owner_reminder_hours, once each time" test "$(grep -c 'notification show squad: sup still waits for you --body T-520: which payment provider?' "$MOCK_LOG")" = 1
cp .team/events.log "$tmp/ev.keep"; printf '2026-01-01 10:00:00 rev-gpt T-530 CHANGES review=1\n' >.team/events.log
reset_log; watch1
check "025: while the wait is set the team-wide stall alarm is silent" refuses log_has "notification show squad: sup stalled"
rm -f .team/owner-wait
reset_log; watch1
check "025: without the wait the same stall is told to the owner" log_has "notification show squad: sup stalled"
MOCK_AGENTS=$a_wrk watch1; reset_log; watch1
check "3: a tick in which a seat works does not start the stall's notifications again" refuses log_has "notification show squad: sup stalled"
for f in "$SW"/held-stall-*; do echo "1 $(ago 1900)" >"$f"; done
reset_log; watch1
check "025: a stall that still holds is told again after 30 min" grep -q 'notification show squad: sup stalled .*(reminder 1 of 3)' "$MOCK_LOG"
cp "$tmp/ev.keep" .team/events.log; ev lead T-530 APPROVE; watch1
check "025: the stall's repeat stops when the team moves again" sh -c "! ls '$SW' | grep -q '^held-stall-'"
"$squad" wait-owner "T-521: the logo" >/dev/null 2>&1
check "025: squad wait-owner --done ends the wait" sh -c "'$squad' wait-owner --done >/dev/null && test ! -e .team/owner-wait && grep -q ' lead - WAIT_OWNER_DONE' .team/events.log"
"$squad" wait-owner "T-522: the price" >/dev/null 2>&1; ev dev-a T-540 DISPATCH round=1; watch1
check "025: a new dispatch ends the wait" sh -c "test ! -e .team/owner-wait && grep -q ' lead - WAIT_OWNER_DONE a new dispatch' .team/events.log"
"$squad" "done" dev-b T-541 BLOCKED >/dev/null 2>&1; age "$NT/T-541.dev-b" 1 2000; "$squad" wait-owner "T-541: dev-b's question" >/dev/null 2>&1
reset_log; watch1
check "025: a BLOCKED the lead answered with squad wait-owner is not sent again" sh -c "test ! -e '$NT/T-541.dev-b' && ! grep -q 'finished T-541' '$MOCK_LOG'"
"$squad" wait-owner --done >/dev/null 2>&1
# 025: notify_os off keeps herdr's notification only
printf 'notify_os off\n' >>.team/team.conf
reset_log; "$squad" wait-owner "os off" >/dev/null 2>&1; "$squad" wait-owner --done >/dev/null 2>&1
check "025: notify_os off keeps herdr's notification only" sh -c "grep -q 'notification show squad: sup waits for you --body os off' '$MOCK_LOG' && ! grep -q '^osascript' '$MOCK_LOG'"
printf 'notify_os maybe\n' >>.team/team.conf
check "025: notify_os is on or off" refuses "$squad" status
cp "$tmp/sup.conf" .team/team.conf
check "025: the lead's role file says when to run squad wait-owner" grep -qF "$squad_abs wait-owner" .team/roles/lead.md
check "4: the lead's role file says when to run squad seen" grep -qF "$squad_abs seen <ID>" .team/roles/lead.md
# ---- 024 · a dispatch never interrupts a busy seat; a dev is never idle for long ----------
cd "$tmp/proj4"; rm -f "$tmp/state" "$HV/lock" .team/seats/*.heartbeat .team/seats/*.background; rm -rf .team/observer/.seen .team/observer/.alerted .team/observer/.idle
# -h and --help print the help and change nothing (the lead's report: 'squad plan --help' wrote a draft plan)
snap24() { { find .team "$tmp/proj4-team" -maxdepth 1 | sort; find .team -type f ! -name '*.log' ! -name 'herdr.sock' -exec cksum {} + | sort; ls "$tmp"; git worktree list; } | cksum; }
cp .team/PLAN.md "$tmp/plan.keep24"; rm -f .team/PLAN.md   # a team from before the planner: no PLAN.md, dispatches go on
reset_log; s0=$(snap24); p0=$(grep -c ' PLAN_START ' .team/events.log || true)
hout=$("$squad" plan --help 2>&1) || true
check "024: squad plan --help prints the help" grep -q '^Usage:' <<<"$hout"
check "024: squad plan --help writes no plan and starts no planner" sh -c "test ! -e .team/PLAN.md && test \"\$(grep -c ' PLAN_START ' .team/events.log)\" = '$p0' && ! grep -qv '^herdr agent list' '$MOCK_LOG'"
hbad=0
for c in new init up brief status clean down config doctor presets "done" usage watch git heavy update-conf dispatch merge candidate notify consult plan ui-setup timed start-seat decisions feedback report permissions state metrics defect; do
  for h in -h --help; do o=$("$squad" "$c" "$h" 2>/dev/null </dev/null) || hbad=$((hbad + 1)); grep -q '^Usage:' <<<"$o" || hbad=$((hbad + 1)); done
done
check "024: -h and --help print the help on every command" test "$hbad" = 0
check "024: and they change no file and send herdr nothing" sh -c "test '$(snap24)' = '$s0' && ! grep -qv '^herdr agent list' '$MOCK_LOG' && test \"\$(grep -c ' PLAN_START ' .team/events.log)\" = '$p0'"
check "024: squad plan refuses an option it does not know, and writes no plan" sh -c "! '$squad' plan --aprove >/dev/null 2>&1 && ! '$squad' plan 'a goal' --help >/dev/null 2>&1 && test ! -e .team/PLAN.md"
cp "$tmp/plan.keep24" .team/PLAN.md

# the Stop hook: a Claude seat's settings call 'squad seat-hook Stop', which records its background tasks
check "024: a seat's settings carry the Stop hook beside the SessionStart hook" sh -c "jq -e '(.hooks.Stop[0].hooks[0].command | test(\"/squad. seat-hook Stop\$\")) and (.hooks.SessionStart[0].hooks[0].command | test(\"session-id\"))' .team/seats/dev-a.settings.json"
printf '{"session_id":"s1","background_tasks":[{"id":"b1","type":"shell"}],"session_crons":[]}' | TEAM_ROLE=dev-a "$squad" seat-hook Stop || true
check "024: the Stop hook records a seat that waits for its own background work" grep -qE '^1 [0-9]+$' .team/seats/dev-a.background
# a dispatch to a seat that herdr shows idle, while it waits for its own work: queued, nothing cleared
waits24() { # <task>: the task is queued for dev-a and, 4 s later, dev-a got no prompt at all
  local o; o=$(MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a "$1" 2>&1) || return 1
  grep -q "is busy: $1 waits" <<<"$o" || return 1
  sleep 4
  grep -q " dev-a $1 DISPATCH_QUEUED" .team/events.log && ! grep -q " dev-a $1 DISPATCH round" .team/events.log && ! grep -q 'agent prompt dev-a' "$MOCK_LOG"
}
sent24() { local _; for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do grep -q " dev-a $1 DISPATCH round" .team/events.log && return 0; sleep 1; done; return 1; }
for t in T-920 T-921 T-922; do printf 'x\n' >".team/reports/$t-contract.md"; done
reset_log; echo idle >"$tmp/state"
check "024: a dispatch to a seat that waits on background work stays queued; nothing is cleared" waits24 T-920
printf '{"session_id":"s1","background_tasks":[]}' | TEAM_ROLE=dev-a "$squad" seat-hook Stop || true
check "024: it is sent once the seat's turn ends with no background work" sent24 T-920
sleep 3; reset_log; echo idle >"$tmp/state"; mkdir -p "$HV/queue"; : >"$HV/queue/999999999990-$$-dev-a@proj4"
check "024: a dispatch to a seat that waits in the heavy lock queue stays queued; nothing is cleared" waits24 T-921
rm -f "$HV/queue/999999999990-$$-dev-a@proj4"
check "024: it is sent once the seat left the queue" sent24 T-921
sleep 3; reset_log; echo idle >"$tmp/state"
git -C "$tmp/proj4-team/dev-a" add -A; git -C "$tmp/proj4-team/dev-a" commit -qm "wip 024" || true   # a dev's run needs a clean worktree
"$squad" heavy dev-a T-922 -- sleep 12 >/dev/null 2>&1 & hv24=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -L "$HV/lock" ] && break; sleep 0.5; done
check "024: a dispatch to a seat whose heavy run is alive stays queued; nothing is cleared" waits24 T-922
check "024: the run was still alive then" kill -0 "$hv24"
wait "$hv24" || true
check "024: it is sent once the run ended" sent24 T-922
sleep 3; rm -f "$tmp/state"
# the same seat gets no STALLED and no IDLE alarm
agents_c='{"result":{"agents":[{"name":"dev-c","agent_status":"idle"},{"name":"lead","agent_status":"working"}]}}'
printf '%s dev-c T-923 DISPATCH round=1\n' "$(now)" >>.team/events.log
stall24() { rm -rf .team/observer/.alerted; mkdir -p .team/observer/.seen; echo $(( $(date +%s) - 3600 )) >.team/observer/.seen/dev-c; local o; o=$(MOCK_AGENTS="$agents_c" "$squad" watch --once 2>/dev/null) || return 1; grep -q 'dev-c ○ stalled' <<<"$o"; }   # the watch ends before the next check
: >"$HV/queue/999999999991-$$-dev-c@proj4"
check "024: a seat that waits in the heavy lock queue is not stalled" refuses stall24
: >"$HV/queue/999999999992-999999-dev-c@proj4"; rm -f "$HV/queue/999999999991-$$-dev-c@proj4"
check "024: a queue place whose process is gone does not count: the seat is stalled" stall24
rm -f "$HV/queue/999999999992-999999-dev-c@proj4"; : >"$HV/queue/999999999993-$$-dev-c@other"
check "024: nor does a seat of the same name in another team" stall24
rm -f "$HV/queue/999999999993-$$-dev-c@other"
printf '{"background_tasks":[{"id":"b1"}]}' | TEAM_ROLE=dev-c "$squad" seat-hook Stop || true
check "024: a seat that waits for its own background work is not stalled" refuses stall24
printf '2 %s\n' $(( $(date +%s) - 3660 )) >.team/seats/dev-c.background
check "024: a Stop hook reading older than an hour does not count" stall24
printf '{"background_tasks":[{"id":"b1"}]}' | TEAM_ROLE=dev-c "$squad" seat-hook Stop || true; printf '{"session_id":"s3","source":"compact"}' | "$squad" session-id dev-c
check "9: a compaction keeps the reading (the session id is still recorded)" sh -c "grep -qE '^1 [0-9]+$' .team/seats/dev-c.background && grep -qx s3 .team/seats/dev-c.session"
printf '{"session_id":"s2","source":"clear"}' | "$squad" session-id dev-c
check "024: a new or cleared session forgets the reading" sh -c "test ! -e .team/seats/dev-c.background && grep -qx s2 .team/seats/dev-c.session"
printf '%s dev-c T-923 DONE\n' "$(now)" >>.team/events.log
cp .team/TASKS.md "$tmp/tasks.keep24"
printf '# Tasks\n\n| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-001 | a | dev-a | merged | - |\n| T-002 | b | - | todo | - |\n| T-003 | c | - | todo | T-002 |\n' >.team/TASKS.md
idle24() { MOCK_AGENTS="$agents_c" "$squad" watch --once >/dev/null 2>&1 || true; }   # dev-c: idle, no open task
rm -rf .team/observer/.idle; mkdir -p .team/observer/.idle; echo $(( $(date +%s) - 1860 )) >.team/observer/.idle/dev-c
: >"$HV/queue/999999999994-$$-dev-c@proj4"; reset_log; i0=$(grep -c ' dev-c - IDLE ' .team/events.log || true); idle24
check "024: a dev with no task that waits in the heavy lock queue gets no IDLE alarm" sh -c "! grep -q 'dev-c has had no task' '$MOCK_LOG' && ! grep -q 'notification show squad: dev-c' '$MOCK_LOG' && test \"\$(grep -c ' dev-c - IDLE ' .team/events.log)\" = '$i0'"
rm -f "$HV/queue/999999999994-$$-dev-c@proj4"
# 8: the background reading counts only while the seat's task is open (a dev server it keeps alive after its report)
printf '1 %s\n' "$(date +%s)" >.team/seats/dev-c.background; echo $(( $(date +%s) - 600 )) >.team/observer/.idle/dev-c; reset_log; idle24
check "8: a seat with no open task is not busy by its background work: its IDLE alarm comes" log_has "agent prompt lead [squad] dev-c has had no task"
rm -f .team/seats/dev-c.background; rm -rf .team/observer/.idle; mkdir -p .team/observer/.idle
# no task for 30 min with open tasks: the owner gets one notification, after the lead was told
echo $(( $(date +%s) - 600 )) >.team/observer/.idle/dev-c; reset_log; idle24
check "024: at 5 min the lead is told, the owner is not" sh -c "grep -q 'agent prompt lead \[squad\] dev-c has had no task for 10 min' '$MOCK_LOG' && ! grep -q 'notification show squad: dev-c' '$MOCK_LOG'"
echo $(( $(date +%s) - 1860 )) >.team/observer/.idle/dev-c; reset_log; idle24; idle24
check "024: at 30 min the owner gets one notification: the seat, the minutes, the open tasks" sh -c "test \"\$(grep -c 'notification show squad: dev-c has no task --body dev-c has had no task for 31 min; 2 open task(s)' '$MOCK_LOG')\" = 1 && ! grep -q 'agent prompt lead \[squad\] dev-c has had no task' '$MOCK_LOG'"
check "024: and events.log has the line" grep -q ' dev-c - IDLE no task for 31 min, 2 open task(s): the owner is told' .team/events.log
printf '# Tasks\n\n| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-001 | a | dev-a | merged | - |\n' >.team/TASKS.md
rm -f .team/observer/.idle/dev-c.told.owner; reset_log; idle24
check "024: with no open task the owner is not told" refuses grep -q 'notification show squad: dev-c' "$MOCK_LOG"
# 035: the live team's status forms: merged, done, closed and not needed rows are not open; the rows that wait for the owner are named
printf '# Tasks\n\n| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-001 | a | dev-a | **merged** 21 Nov 23:15 (candidate 74) | - |\n| T-002 | b | dev-a | merged (CANDIDATE-117) | - |\n| T-003 | c | dev-b | **done** 22 Nov: report only | - |\n| T-004 | d | - | **closed** 14 Nov: split | - |\n| T-008 | h | - | **Not needed**: covered | - |\n| T-005 | e | - | todo; waits for D-100 | - |\n| T-006 | f | - | todo | - |\n| T-007 | g | dev-c | **stopped** at the round limit; open decision for the owner | - |\n| T-009 | i | - | reopened (was merged 21 Nov) | - |\n| T-010 | j | - | todo; waits for T-006 | - |\n' >.team/TASKS.md
echo $(( $(date +%s) - 1860 )) >.team/observer/.idle/dev-c; rm -f .team/observer/.idle/dev-c.told.owner; reset_log; idle24
check "035: the owner's notification counts only the open rows and names the ones that wait for the owner" grep -q 'notification show squad: dev-c has no task --body dev-c has had no task for 31 min; 5 open task(s) in TASKS.md; 2 wait for the owner: T-005 T-007' "$MOCK_LOG"
check "035: the IDLE line says the same" grep -q ' dev-c - IDLE no task for 31 min, 5 open task(s), 2 wait for the owner (T-005 T-007): the owner is told' .team/events.log
printf '# Tasks\n\n| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-001 | a | dev-a | **merged** 21 Nov | - |\n| T-003 | c | dev-b | **done** 22 Nov | - |\n' >.team/TASKS.md
rm -f .team/observer/.idle/dev-c.told.owner; reset_log; idle24
check "035: with only merged and done rows the owner is not told" refuses grep -q 'notification show squad: dev-c' "$MOCK_LOG"
cp "$tmp/tasks.keep24" .team/TASKS.md; rm -rf .team/observer/.idle
# ---- 2a · squad's own messages wait while the lead shows a dialog (herdr: blocked, or a menu in its pane) ----
agents_lb='{"result":{"agents":[{"name":"dev-c","agent_status":"idle"},{"name":"lead","agent_status":"blocked"}]}}'
agents_lf='{"result":{"agents":[{"name":"dev-c","agent_status":"idle"},{"name":"lead","agent_status":"idle"}]}}'
tick() { MOCK_AGENTS=$1 MOCK_PANE_TEXT=${2:-} "$squad" watch --once >/dev/null 2>&1 || true; }   # <agents> [<every pane's text>]
no_lead() { ! grep -q 'agent prompt lead' "$MOCK_LOG"; }
mkdir -p .team/observer/.idle; echo $(( $(date +%s) - 600 )) >.team/observer/.idle/dev-c; i0=$(grep -c ' dev-c - IDLE ' .team/events.log || true)
reset_log; tick "$agents_lb"; MOCK_PANE_ONLY=lead tick "$agents_lf" "$ask"
check "2a: an idle dev is not told to a lead that is blocked or shows a menu, and is not marked as told" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && test ! -e .team/observer/.idle/dev-c.told && test \"\$(grep -c ' dev-c - IDLE ' .team/events.log)\" = '$i0'"
reset_log; tick "$agents_lf" "$rdy"; tick "$agents_lf" "$rdy"
check "2a: the lead is told when the dialog is gone, once" test "$(grep -c 'agent prompt lead \[squad\] dev-c has had no task' "$MOCK_LOG")" = 1
printf '%s dev-c T-924 DISPATCH round=1\n' "$(now)" >>.team/events.log
rm -rf .team/observer/.alerted; mkdir -p .team/observer/.seen; echo $(( $(date +%s) - 3600 )) >.team/observer/.seen/dev-c
reset_log; tick "$agents_lb"; MOCK_PANE_ONLY=lead tick "$agents_lf" "$ask"
check "2a: a stalled seat is not told to a lead that shows a dialog" no_lead
check "2a: its event is logged once" test "$(grep -c ' dev-c T-924 SEAT_STALLED' .team/events.log)" = 1
reset_log; tick "$agents_lf" "$rdy"; tick "$agents_lf" "$rdy"
check "2a: the lead is told of the stalled seat when the dialog is gone, once" test "$(grep -c 'agent prompt lead \[squad\] dev-c is stalled on T-924' "$MOCK_LOG")" = 1
check "2a: the event is not logged again" test "$(grep -c ' dev-c T-924 SEAT_STALLED' .team/events.log)" = 1
printf '%s dev-c T-924 DONE\n' "$(now)" >>.team/events.log
mkdir -p .team/seats/dev-a.pending; printf 'squad-request\0dev-a\0T-931\0' >".team/seats/dev-a.pending/1000000000000000009-999999-T-931"
reset_log; tick "$agents_lb"
check "2a: a lost request is not told to a lead that shows a dialog: it stays for a later tick" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && ls .team/seats/dev-a.pending/*-T-931 >/dev/null 2>&1 && ! grep -q ' dev-a T-931 DISPATCH_LOST' .team/events.log"
reset_log; tick "$agents_lf" "$rdy"
check "2a: the lead hears of it when the dialog is gone" sh -c "grep -q 'agent prompt lead .*T-931 waited for dev-a' '$MOCK_LOG' && grep -q ' dev-a T-931 DISPATCH_LOST' .team/events.log"
# a queued dispatch that fails while the lead shows a dialog: its request is kept, and the watch tells the lead later
agents_q='{"result":{"agents":[{"name":"dev-a","agent_status":"working"},{"name":"lead","agent_status":"blocked"}]}}'
printf 'x\n' >.team/reports/T-932-contract.md
later_q='{"result":{"agents":[{"name":"lead","agent_status":"blocked"}]}}'   # then dev-a is gone (061)
reset_log; rm -f "$tmp/pinfo"; MOCK_AGENTS=$agents_q MOCK_AGENTS_LATER=$later_q SQUAD_DISPATCH_QUEUE_WAIT=2 SQUAD_QUEUE_POLL=1 "$squad" dispatch dev-a T-932 >/dev/null 2>&1 || true
: >"$tmp/pinfo"
k=0; until grep -q ' dev-a T-932 DISPATCH_LOST' .team/events.log || [ "$k" -ge 20 ]; do k=$((k + 1)); sleep 1; done; sleep 2; rm -f "$tmp/pinfo"
check "2a: a queued dispatch that fails while the lead shows a dialog types nothing into the lead and keeps its request" sh -c "grep -q ' dev-a T-932 DISPATCH_LOST' .team/events.log && ! grep -q 'agent prompt lead' '$MOCK_LOG' && ls .team/seats/dev-a.pending/*-T-932 >/dev/null 2>&1"
reset_log; tick "$agents_lf" "$rdy"
check "2a: the watch tells the lead when the dialog is gone" grep -q 'agent prompt lead .*T-932 waited for dev-a' "$MOCK_LOG"
# the team stall line (the newest event is an old verdict)
cp .team/events.log "$tmp/ev.keep2a"; printf '2026-01-01 10:00:00 rev-gpt T-930 CHANGES review=1\n' >.team/events.log
rm -f .team/observer/.watchdog/stall-* .team/observer/.watchdog/held-stall-*
reset_log; tick "$agents_lb"
check "2a: a team stall is told to the owner, and nothing is typed into a lead that shows a dialog" sh -c "grep -q 'notification show squad: proj4 stalled' '$MOCK_LOG' && ! grep -q 'agent prompt lead' '$MOCK_LOG'"
reset_log; tick "$agents_lf" "$rdy"; tick "$agents_lf" "$rdy"
check "2a: the lead gets the stall line when the dialog is gone, once" test "$(grep -c 'agent prompt lead \[squad\] No event for .*T-930 CHANGES' "$MOCK_LOG")" = 1
cp "$tmp/ev.keep2a" .team/events.log
# ---- 026 · candidate runs lose less time ---------------------------------------------
c2=$(git -C "$I" rev-parse candidate/CANDIDATE-2)
"$squad" candidate CANDIDATE-2 T-912 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "026: a candidate number that has a commit is refused, with the next free number" sh -c "[ $crc != 0 ] && grep -q 'CANDIDATE-4' '$tmp/cout' && [ \$(git -C '$I' rev-parse candidate/CANDIDATE-2) = $c2 ]"
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-8.md; printf 'true\n' >.team/tasks/CANDIDATE-8.checks; mkdir -p .team/receipts/CANDIDATE-8
"$squad" candidate CANDIDATE-8 T-912 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "026: a candidate number that has only a receipt is refused too" sh -c "[ $crc != 0 ] && grep -q 'CANDIDATE-9' '$tmp/cout' && ! git -C '$I' rev-parse -q --verify candidate/CANDIDATE-8"
rm -rf .team/receipts/CANDIDATE-8 .team/tasks/CANDIDATE-8.*
# a step that fails on its first run only (the case of a live team: "Failed to fetch dynamically imported module")
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-4.md
printf 'echo one\ntest -f %s/flaky || { : >%s/flaky; echo first-run failure; exit 7; }\necho three\n' "$tmp" "$tmp" >.team/tasks/CANDIDATE-4.checks
"$squad" candidate CANDIDATE-4 T-912 >/dev/null 2>&1 || true
echo old >.team/receipts/CANDIDATE-4   # a plain-file receipt from before ticket 026: a new run replaces it with the folder
frc=0; "$squad" heavy tester CANDIDATE-4 --batch .team/tasks/CANDIDATE-4.checks >/dev/null 2>&1 || frc=$?
R=.team/receipts/CANDIDATE-4
check "026: a new run replaces an old plain-file receipt with the folder" test -f $R/receipt
check "026: a batch step that fails once and passes alone does not fail the batch" sh -c "[ $frc = 0 ] && grep -qx 'step2=0' $R/receipt && grep -qx 'steps=3' $R/receipt"
check "026: the receipt names the flaky step" grep -qx 'flakes=2' $R/receipt
check "026: a FLAKE event is logged" grep -q ' tester CANDIDATE-4 FLAKE step=2/3 ' .team/events.log
check "026: the flake is one line in flakes.log" sh -c "[ \$(grep -c ' CANDIDATE-4 step=2/3 ' .team/flakes.log) = 1 ]"
check "026: a candidate batch keeps one log per step beside the receipt" sh -c "grep -qx one $R/step-1.log && test -f $R/step-2.log && grep -qx three $R/step-3.log && grep -qx 'first-run failure' $R/step-2.first.log"
# flake_rerun 0: any failure fails the batch, as before; the logs stay after the failure
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-5.md; rm -f "$tmp/flaky"
cp .team/tasks/CANDIDATE-4.checks .team/tasks/CANDIDATE-5.checks
"$squad" candidate CANDIDATE-5 T-912 >/dev/null 2>&1 || true
printf 'flake_rerun 0\n' >>.team/team.conf
frc=0; "$squad" heavy tester CANDIDATE-5 --batch .team/tasks/CANDIDATE-5.checks >/dev/null 2>&1 || frc=$?
sed -i.bak '/^flake_rerun /d' .team/team.conf; rm -f .team/team.conf.bak
R=.team/receipts/CANDIDATE-5
check "026: with flake_rerun 0 a failed step fails the batch" sh -c "[ $frc = 7 ] && grep -qx 'step2=7' $R/receipt && ! grep -q ' CANDIDATE-5 FLAKE' .team/events.log && [ \$(grep -c ' tester CANDIDATE-5 HEAVY_START ' .team/events.log) = 3 ]"
check "026: the step logs are kept after a failure" sh -c "grep -qx 'first-run failure' $R/step-2.log && grep -qx three $R/step-3.log"
check "026: a receipt with a failed step is no PASS" refuses "$squad" "done" tester CANDIDATE-5 PASS
check "026: flake_rerun takes only 0 or 1" sh -c "printf 'flake_rerun 2\n' >>.team/team.conf; '$squad' heavy --status >/dev/null 2>&1; rc=\$?; sed -i.bak '/^flake_rerun /d' .team/team.conf; rm -f .team/team.conf.bak; [ \$rc != 0 ]"
# a candidate that is run again starts clean: the PASS receipt of the first run does not stay
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-6.md; printf 'test ! -f %s/again || echo x >>t912.txt\n' "$tmp" >.team/tasks/CANDIDATE-6.checks
"$squad" candidate CANDIDATE-6 T-912 >/dev/null 2>&1 || true
"$squad" heavy tester CANDIDATE-6 --batch .team/tasks/CANDIDATE-6.checks >/dev/null 2>&1 || true
r6=$(grep -cx 'step1=0' .team/receipts/CANDIDATE-6/receipt 2>/dev/null || true); : >"$tmp/again"
"$squad" heavy tester CANDIDATE-6 --batch .team/tasks/CANDIDATE-6.checks >/dev/null 2>&1 || true   # this run changes a tracked file: it writes no receipt
git -C "$TW" checkout -q -- . 2>/dev/null || true
check "026: a stale PASS receipt is removed when the same candidate is run again" sh -c "[ '$r6' = 1 ] && test ! -e .team/receipts/CANDIDATE-6/receipt"
cp .team/reports/CANDIDATE-1-test.md .team/reports/CANDIDATE-4-test.md
check "026: the tester's PASS takes the receipt of a batch with a flake" "$squad" "done" tester CANDIDATE-4 PASS
# a plain-file receipt from before ticket 026 (.team/receipts/CANDIDATE-<N>) is no longer read (val3ntin-ch, 21 Nov 2026)
mv .team/receipts/CANDIDATE-4 "$tmp/r4"; cp "$tmp/r4/receipt" .team/receipts/CANDIDATE-4
"$squad" merge CANDIDATE-4 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "026: squad merge refuses a plain-file receipt from before the change" sh -c "[ $crc != 0 ] && grep -q 'run the checks of CANDIDATE-4 again' '$tmp/cout'"
rm -f .team/receipts/CANDIDATE-4; mv "$tmp/r4" .team/receipts/CANDIDATE-4
"$squad" merge CANDIDATE-4 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "026: and squad merge takes the folder receipt of a batch with a flake" sh -c "[ $crc = 0 ] && grep -q 'is now CANDIDATE-4' '$tmp/cout'"
# the wait for the lock is on record
"$squad" heavy tester T-926 -- sleep 3 >/dev/null 2>&1 &
for _ in $(seq 1 100); do grep -q ' tester T-926 HEAVY_START ' .team/events.log && break; sleep 0.1; done
"$squad" heavy tester T-927 -- true >/dev/null 2>&1 || true
wait
check "026: a seat that waits for the lock logs HEAVY_WAIT" grep -q ' tester T-927 HEAVY_WAIT ' .team/events.log
check "026: HEAVY_START carries the seconds waited" grep -qE ' tester T-927 HEAVY_START .* waited=[1-9][0-9]*s ' .team/events.log
check "026: a run that did not wait logs no wait" sh -c "! grep -q ' tester T-926 HEAVY_WAIT' .team/events.log && ! grep -q ' tester T-926 HEAVY_START .*waited=' .team/events.log"
# the observer gets no pass while the team has no open task
mv .team/events.log "$tmp/events.keep"; O=.team/observer
obs() { reset_log; MOCK_DYNAMIC=1 "$squad" watch --once --observe >/dev/null 2>&1 || true; grep -q 'agent prompt observer Observer pass' "$MOCK_LOG"; }
printf '2026-11-21 09:00:00 dev-a T-950 DISPATCH round=1\n2026-11-21 09:30:00 lead T-950 MERGE abc\n' >.team/events.log
echo 0 >$O/.last-pass
check "026: no observer pass while every dispatched task is merged" refuses obs
echo $(( $(date +%s) - 7200 )) >$O/.last-pass; rm -f $O/.last-marks   # the MERGE above is no "new event" for the next pass
check "026: no timed pass either while no task is open" refuses obs
printf '2026-11-21 10:00:00 dev-a T-951 DISPATCH round=1\n' >>.team/events.log
check "026: the first event after that starts the timer again, from that moment" refuses obs
echo $(( $(date +%s) - 7200 )) >$O/.last-pass
check "026: an open task gets its timed pass" obs
printf '2026-11-21 10:10:00 lead T-951 WITHDRAWN\n' >>.team/events.log; echo 0 >$O/.last-pass
check "026: a withdrawn task is not open" refuses obs
printf '2026-11-21 10:20:00 tester CANDIDATE-9 HEAVY_START sha=abc step=1/2 true\n' >>.team/events.log; echo 0 >$O/.last-pass
ln -s "tester@proj4:$$:$(date +%s):600" "$HV"/lock
check "026: a candidate run in progress counts as work" obs
rm -f "$HV"/lock
printf '2026-11-21 10:30:00 tester CANDIDATE-9 HEAVY_END rc=0 1m step=1/2\n' >>.team/events.log; echo 0 >$O/.last-pass
check "026: a candidate run that ended does not" refuses obs
# a dispatch that failed or did not start closes what that attempt opened, and nothing else
printf '2026-11-21 10:40:00 dev-a T-952 DISPATCH round=1\n2026-11-21 10:40:20 dev-a T-952 DISPATCH_NOT_STARTED no running turn in 20s\n' >>.team/events.log; echo 0 >$O/.last-pass
check "026: a dispatch that did not start is no open task for the observer" refuses obs
printf '2026-11-21 10:41:00 dev-a T-953 DISPATCH round=1\n2026-11-21 10:41:05 dev-a T-953 DISPATCH_FAILED could not send\n' >>.team/events.log; echo 0 >$O/.last-pass
check "026: a dispatch that failed is no open task for the observer" refuses obs
printf '2026-11-21 10:42:00 dev-b T-954 DISPATCH round=1\n2026-11-21 10:42:10 dev-a T-954 DISPATCH round=1\n2026-11-21 10:42:15 dev-a T-954 DISPATCH_FAILED could not send\n' >>.team/events.log; echo 0 >$O/.last-pass
check "026: a failed dispatch does not close another seat's dispatch of the same task" obs
cat .team/events.log >>"$tmp/events.keep"; mv "$tmp/events.keep" .team/events.log
# ---- the real trial of 21 Nov 2026 (herdr 0.9.5, Claude Code 2.1.323): squad never types into a seat that shows a dialog ----
cd "$tmp"; "$squad" new trial >/dev/null 2>&1; cd trial; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat tester claude tester -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
SW=.team/observer/.watchdog; NT=.team/observer/.notices; mkdir -p "$SW"
# the screen of a question in a 45-column pane, as the second trial captured it (herdr showed the seat idle): the selected
# row is 13 lines above the bottom, and "Esc to cancel" is wrapped onto two lines
longq="$here/fixtures/panes/long-question.txt"
t_up='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"idle","pane_id":"w2:p3"}]}}'
t_free='{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
t_gone='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
hook() { printf '%s' "$3" | TEAM_ROLE=$1 "$squad" seat-hook "$2"; }   # <seat> <event> <the hook's JSON>
asks() { hook "$1" AskUserQuestion '{"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Which storage?"}]}}'; }
perm() { hook "$1" PermissionRequest '{"tool_name":"Bash","tool_input":{"command":"rm x"}}'; }
answered() { hook "$1" PostToolUse '{"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Which storage?"}],"answers":{"Which storage?":"Disk"}}}'; }   # <seat>: the owner answered its question
W=.team/seats/dev-b.owner-wait
# 2: has_menu reads the whole visible screen and a wrapped footer (seen through squad notify, which skips a seat with a dialog)
ev dev-a T-960 DISPATCH round=1
told() { reset_log; MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$1 "$squad" notify PROTOCOL.md "a rule" >/dev/null 2>&1 || true; log_has "agent prompt dev-a [squad] Rule changed"; }   # <every pane's text>
check "trial 2: a long question is a dialog: its selected row is 13 lines above the bottom, outside the last 12" refuses told "$(cat "$longq")"
check "trial 2: a dialog footer wrapped onto two lines is a dialog (the selected row is off the screen)" refuses told "$(tail -8 "$longq")"
check "trial 2: a prompt with '/clear' stranded in its input line is no dialog" told "$(printf 'Claude Code\n❯ /clear')"
check "trial 2: a dialog's words far above an empty prompt are no dialog" told "$(printf 'I wrote the text: press esc to cancel.\n%s\n❯ ' "$(seq 1 14)")"
ev dev-a T-960 DONE
# 1: the hook's record of an open dialog, and what ends it
jq_hooks='(.hooks.PostToolUse[0].hooks[0].command | endswith("seat-hook PostToolUse")) and (.hooks.PostToolUse[0] | has("matcher") | not) and (.hooks.UserPromptSubmit[0].hooks[0].command | endswith("seat-hook UserPromptSubmit"))'
check "trial 1: a Claude seat's settings carry the PostToolUse and UserPromptSubmit hooks" jq -e "$jq_hooks" .team/seats/dev-a.settings.json
check "trial 1: the worktree's settings carry them too" jq -e "$jq_hooks" "$tmp/trial-team/dev-a/.claude/settings.local.json"
perm dev-b
check "trial 1: the record names when, the tool, the length of events.log and the checksum of the call's input" grep -qE '^[0-9]+ Bash [0-9]+ [0-9]+$' "$W"
hout=$(hook dev-b PostToolUse '{"tool_name":"Read"}' 2>&1)
check "trial 1: the end of another tool does not end the record, and the hook prints nothing" test -f "$W" -a -z "$hout"
hook dev-b PostToolUse '{"tool_name":"Bash","tool_input":{"command":"rm x"}}'
check "trial 1: the end of the tool the dialog asked for ends the record (PostToolUse)" test ! -e "$W"
asks dev-b; check "trial 1: a question is recorded with its tool" grep -qE '^[0-9]+ AskUserQuestion [0-9]+ [0-9]+$' "$W"
answered dev-b
check "trial 1: an answered question ends the record (PostToolUse)" test ! -e "$W"
asks dev-b; hook dev-b Stop '{"background_tasks":[]}'
check "trial 1: the end of the turn ends the record (Stop)" test ! -e "$W"
asks dev-b; hook dev-b UserPromptSubmit '{"prompt":"go on"}'
check "trial 1: a submitted prompt ends the record (UserPromptSubmit)" test ! -e "$W"
asks dev-b; hook dev-b SessionStart '{"source":"clear"}'
check "trial 1: a new start of the session ends the record (SessionStart)" test ! -e "$W"
rm -f .team/seats/dev-b.no-options .team/seats/dev-b.background; sleep 1   # the background notifications ended
# herdr shows a seat with a question in a narrow pane as idle for the whole dialog: the record counts for longer than 2 minutes
printf 'x\n' >.team/reports/T-961-contract.md
asks dev-b; age "$W" 1 300; ev dev-b T-961 SEAT_STALLED; ev dev-b T-961 DISPATCH_QUEUED waits
MOCK_AGENTS=$t_up watch1
check "trial 1: an old record stays while nothing the seat did says the dialog is over (squad's own events of the seat do not count)" test -f "$W"
reset_log; MOCK_AGENTS=$t_up "$squad" dispatch dev-b T-961 >/dev/null 2>&1 || true
check "trial 1: and it still holds the seat's dispatch" sh -c "grep -q ' dev-b T-961 DISPATCH_QUEUED waits for dev-b' .team/events.log && ! grep -q 'agent prompt dev-b' '$MOCK_LOG'"
pkill -f "squad dispatch dev-b T-961" 2>/dev/null || true; rm -rf .team/seats/dev-b.pending
printf '0 %s\n' "$(date +%s)" >.team/seats/dev-b.background; MOCK_AGENTS=$t_up watch1
check "trial 1: a stale record does not count: the seat ended a turn after it (a newer Stop)" test ! -e "$W"
rm -f .team/seats/dev-b.background
asks dev-b; age "$W" 1 300; ev dev-b T-961 DONE; MOCK_AGENTS=$t_up watch1
check "trial 1: a stale record does not count: the seat reported after it (a newer event in events.log)" test ! -e "$W"
sleep 1; asks dev-b; ev dev-b T-961 DONE; MOCK_AGENTS=$t_up watch1
check "trial 1: a record younger than 2 minutes counts whatever came after it" test -f "$W"
rm -f "$W" "$SW"/held-*
# 3: a dispatch types nothing into a seat that shows a dialog: it waits in the queue and goes out when the dialog is gone
printf 'x\n' >.team/reports/T-962-contract.md; printf 'x\n' >.team/reports/T-963-contract.md
typed() { grep -qE "agent (prompt|send-keys) $1" "$MOCK_LOG"; }   # <seat>: squad typed into its pane
sent_soon() { local k=0; until grep -q " dev-a $1 DISPATCH round=1" .team/events.log && log_has "agent prompt dev-a Task $1 is yours" && [ ! -L .team/seats/dev-a.dispatching ]; do k=$((k + 1)); [ "$k" -lt 30 ] || return 1; sleep 1; done; }   # <task>: sent, and its delivery ended (the mock writes the seat's state after it logs the prompt)
cp "$longq" "$tmp/pane"; echo idle >"$tmp/state"; reset_log
MOCK_DYNAMIC=1 MOCK_PANE_FILE="$tmp/pane" SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-962 >/dev/null 2>&1 || true
sleep 3
check "trial 3: a dispatch to a seat that herdr shows idle while its pane shows a long question is queued" grep -q ' dev-a T-962 DISPATCH_QUEUED' .team/events.log
check "trial 3: nothing is typed into that seat: no /clear, no task" refuses typed dev-a
rm -f "$tmp/pane"   # the owner answered the question
check "trial 3: the task goes out when the dialog is gone" sent_soon T-962
ev dev-a T-962 DONE; echo idle >"$tmp/state"; asks dev-a; reset_log
MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-963 >/dev/null 2>&1 || true
sleep 3
check "trial 3: a seat whose only sign of a dialog is the hook's record gets its dispatch queued, and nothing typed" sh -c "grep -q ' dev-a T-963 DISPATCH_QUEUED' .team/events.log && ! grep -qE 'agent (prompt|send-keys) dev-a' '$MOCK_LOG'"
answered dev-a
check "trial 3: it goes out when the hook says the question is answered" sent_soon T-963
ev dev-a T-963 DONE; rm -f "$tmp/state"
# 4: squad's own lines to the lead wait while the lead shows a dialog, and none is lost
reset_log; dout=$(MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$(cat "$longq") "$squad" "done" dev-a T-964 BLOCKED 2>&1) || true
check "trial 4: squad done types nothing into a lead that shows a dialog, and says that its notice is held" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && printf '%s\n' \"\$1\" | grep -q '^held: lead shows a dialog' && grep -q ' dev-a T-964 BLOCKED' .team/events.log" _ "$dout"
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$(cat "$longq") watch1
check "trial 4: the watch does not send it while the dialog is there" refuses log_has "agent prompt lead"
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 4: the first tick with the lead free sends the held notice, once, as a first send" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] dev-a finished T-964: BLOCKED' '$MOCK_LOG') = 1 ] && ! grep -q 'T-964.*Sent again' '$MOCK_LOG'"
ev lead T-964 SEEN; watch1
asks lead; reset_log; fout=$(MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy "$squad" feedback "The save button does nothing" 2>&1) || true
check "trial 4: squad feedback types nothing into a lead with an open question (the hook's record), saves it and says it is held" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && printf '%s\n' \"\$1\" | grep -q 'F-1 saved in .team/FEEDBACK.md and held' && grep -q 'The save button does nothing' .team/FEEDBACK.md" _ "$fout"
answered lead
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 4: the watch delivers the held feedback when the lead is free, once" test "$(grep -c 'agent prompt lead \[squad\] Feedback F-1 from' "$MOCK_LOG")" = 1
# 6: a seat that is gone: the lead's "is dead … run 'squad up'" line
export MOCK_WS='{"result":{"workspaces":[{"workspace_id":"w2","label":"trial team"}]}}'
export MOCK_PANES='{"result":{"panes":[{"pane_id":"w2:p1","label":"lead"},{"pane_id":"w2:p2","label":"dev-a"},{"pane_id":"w2:p3","label":"dev-b"}]}}'
ev dev-a T-965 DISPATCH round=1; rm -rf .team/observer/.alerted "$SW"; mkdir -p "$SW"
reset_log; MOCK_AGENTS=$t_gone watch1
check "trial 6: seat_restart off: the lead gets the line of a seat that is gone" sh -c "grep -q \"agent prompt lead \[squad\] dev-a is dead on T-965: its agent is gone (closed pane or crash): run 'squad up'\" '$MOCK_LOG' && ! grep -q 'agent start dev-a' '$MOCK_LOG'"
rm -rf .team/observer/.alerted "$SW"; mkdir -p "$SW"; d0=$(grep -c ' dev-a T-965 SEAT_DEAD' .team/events.log)
printf 'seat_restart on\n' >>.team/team.conf; reset_log; MOCK_AGENTS=$t_gone watch1
check "trial 6: seat_restart on: the watch starts the seat again in the same tick, and the event is logged" sh -c "grep -q '^herdr agent start dev-a ' '$MOCK_LOG' && [ \$(grep -c ' dev-a T-965 SEAT_DEAD' .team/events.log) = $((d0 + 1)) ]"
check "trial 6: seat_restart on: the lead does not get the 'is dead … run squad up' line" refuses log_has "agent prompt lead [squad] dev-a is dead"
# 5: a running watch reads team.conf again when it changes
sed -i.bak '/^seat_restart /d' .team/team.conf; rm -f .team/team.conf.bak; rm -rf .team/observer/.alerted "$SW"; mkdir -p "$SW"; reset_log
MOCK_AGENTS=$t_gone SQUAD_WATCH_POLL=1 "$squad" watch >/dev/null 2>&1 & wpid=$!
sleep 4
check "trial 5: with seat_restart off the running watch starts no seat" refuses log_has "agent start dev-a"
printf 'seat_restart on\n' >>.team/team.conf
check "trial 5: a running watch picks up seat_restart on from the changed team.conf" sh -c "for k in \$(seq 1 30); do grep -q '^herdr agent start dev-a ' '$MOCK_LOG' && exit 0; sleep 1; done; exit 1"
printf 'no_such_setting 1\n' >>.team/team.conf; sleep 3
check "trial 5: a team.conf that does not load does not end the running watch" kill -0 "$wpid"
kill "$wpid" 2>/dev/null || true; wait "$wpid" 2>/dev/null || true
unset MOCK_WS MOCK_PANES
# ---- the second trial of 21 Nov 2026: Escape closes a dialog and fires no hook; a seat that shows a dialog is not stalled ----
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat tester claude tester -\nupgrade off\n' >.team/team.conf
rm -rf .team/observer/.alerted .team/observer/.seen .team/observer/.idle "$SW"; mkdir -p "$SW" .team/observer/.seen .team/observer/.idle
esc=$(cat "$here/fixtures/panes/after-escape.txt")   # the real screen after Escape: the answer was declined, the prompt is empty
FR=$W.free; HW=$SW/held-wait-dev-b
seen() { printf '%s %s\n' "$(sed -n '1p' "$W" | cut -d' ' -f1)" "$(ago "$1")" >"$FR"; }   # <seconds>: the free prompt was first seen that long ago, for this record
# 8: the screen ends a hook record that Escape left behind
ev dev-b T-966 DISPATCH round=1
asks dev-b; sleep 1; age "$W" 1 60
MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$esc watch1
check "trial 8: one sighting of a free prompt does not end the hook's record, and the owner's alert stays" test -f "$W" -a -f "$FR" -a -f "$HW"
age "$FR" 2 15; MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$esc watch1
check "trial 8: after Escape the second sighting of the free prompt, 10 s later, ends the record" test ! -e "$W" -a ! -e "$FR"
check "trial 8: the owner's alert of that wait ends with it" test ! -e "$HW"
asks dev-b; sleep 1; age "$W" 1 300; seen 15
MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$(cat "$longq") watch1
check "trial 8: a pane that shows a long question keeps the record, and the earlier sighting does not count" test -f "$W" -a ! -e "$FR" -a -f "$HW"
seen 15; MOCK_AGENTS=$t_up watch1
check "trial 8: a pane that cannot be read keeps the record" test -f "$W" -a -f "$HW"
age "$W" 1 5; seen 15; MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$esc watch1
check "trial 8: a record younger than 20 s is kept whatever the screen shows" test -f "$W"
age "$W" 1 300; seen 15; MOCK_AGENTS=$(sed 's/"dev-b","agent_status":"idle"/"dev-b","agent_status":"blocked"/' <<<"$t_up") MOCK_PANE_TEXT=$esc watch1
check "trial 8: a seat that herdr shows blocked keeps the record" test -f "$W"
answered dev-b; ev dev-b T-966 DONE; rm -f "$FR" "$SW"/held-*
printf 'x\n' >.team/reports/T-967-contract.md; echo idle >"$tmp/state"; asks dev-a; sleep 1; age .team/seats/dev-a.owner-wait 1 60; reset_log
qout=$(MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-967 2>&1) || true
sleep 4
check "trial 8: a dispatch to a seat with a record that Escape left waits: one sighting is not enough" sh -c "grep -q ' dev-a T-967 DISPATCH_QUEUED' .team/events.log && ! grep -q ' dev-a T-967 DISPATCH round' .team/events.log && ! grep -qE 'agent (prompt|send-keys) dev-a' '$MOCK_LOG'"
check "trial 8: the queued task goes out after the second sighting" sent_soon T-967
sleep 3
check "trial 8: it goes out once, and the record is gone" sh -c "[ \$(grep -c ' dev-a T-967 DISPATCH round=1' .team/events.log) = 1 ] && [ \$(grep -c 'agent prompt dev-a Task T-967 is yours' '$MOCK_LOG') = 1 ] && test ! -e .team/seats/dev-a.owner-wait"
# 10: the message of a dispatch that is held because the seat shows a dialog
check "trial 10: a dispatch held by a dialog says that the seat shows a dialog or a question, not that it is busy" sh -c "printf '%s\n' \"\$1\" | grep -q 'dev-a shows a dialog or a question: T-967 waits and is sent when it is answered' && ! printf '%s\n' \"\$1\" | grep -q 'is busy'" _ "$qout"
ev dev-a T-967 DONE; rm -f "$tmp/state"
# 9: a seat that shows a dialog is blocked, never stalled and never idle (herdr shows a question in a narrow pane as idle)
ev dev-b T-968 DISPATCH round=1; rm -rf .team/observer/.alerted; ago 3600 >.team/observer/.seen/dev-b
asks dev-b; sleep 1; reset_log
bout=$(MOCK_AGENTS=$t_up MOCK_PANE_ONLY=dev-b MOCK_PANE_TEXT=$(cat "$longq") "$squad" watch --once 2>/dev/null || true); MOCK_AGENTS=$t_up MOCK_PANE_ONLY=dev-b MOCK_PANE_TEXT=$(cat "$longq") watch1
check "trial 9: a seat with an open question and an open task past stall_minutes is blocked, not stalled" sh -c "printf '%s\n' \"\$1\" | grep -q 'dev-b ○ blocked' && grep -q ' dev-b T-968 SEAT_BLOCKED\$' .team/events.log && ! grep -q ' dev-b T-968 SEAT_STALLED' .team/events.log" _ "$bout"
check "trial 9: the lead's line says that the seat waits for the owner's answer and that squad queues any dispatch to it" sh -c "[ \$(grep 'agent prompt lead \[squad\] dev-b is blocked on T-968: ' '$MOCK_LOG' | grep -c \"waits for .* answer.*squad queues any dispatch to it\") = 1 ]"
check "trial 9: the lead's line does not say 're-send or re-dispatch'" refuses grep -q 'dev-b.*re-send or re-dispatch' "$MOCK_LOG"
check "trial 9: the owner gets the 'waits for you' alert and no 'stalled' alert" sh -c "test -f '$HW' && test ! -e '$SW/held-stuck-dev-b' && ! grep -q 'notification show squad: dev-b stalled' '$MOCK_LOG'"
answered dev-b; rm -rf .team/observer/.alerted "$SW"; mkdir -p "$SW"; reset_log
MOCK_AGENTS=$t_up MOCK_PANE_ONLY=dev-b MOCK_PANE_TEXT=$(cat "$longq") watch1
check "trial 9: a seat whose only sign of a dialog is the menu on its screen is blocked, not stalled" sh -c "[ \"\$(cat .team/observer/.alerted/dev-b)\" = blocked ] && ! grep -q ' dev-b T-968 SEAT_STALLED' .team/events.log && ! grep -q 'notification show squad: dev-b stalled' '$MOCK_LOG'"
ago 400 >"$SW/blocked-dev-b"; MOCK_AGENTS=$t_up MOCK_PANE_ONLY=dev-b MOCK_PANE_TEXT=$(cat "$longq") watch1
check "trial 9: the owner is told of that seat after 5 minutes, as for a seat that herdr shows blocked" log_has "notification show squad: dev-b waits for you (T-968)"
ev dev-b T-968 DONE; rm -rf .team/observer/.alerted .team/observer/.seen "$SW"; mkdir -p "$SW"
ago 600 >.team/observer/.idle/dev-b; asks dev-b; sleep 1; i0=$(grep -c ' dev-b - IDLE ' .team/events.log || true); reset_log
MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$rdy watch1
check "trial 9: a dev with no task that shows a dialog gets no IDLE alarm" sh -c "! grep -q 'dev-b has had no task' '$MOCK_LOG' && [ \"\$(grep -c ' dev-b - IDLE ' .team/events.log)\" = '$i0' ] && test ! -e .team/observer/.idle/dev-b"
answered dev-b
# 11: the stall clock starts again when the seat showed a dialog or did something (real trial 3: SEAT_STALLED 31 s after Escape)
t_work='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"}]}}'
rm -rf .team/observer/.alerted .team/observer/.seen "$SW"; mkdir -p "$SW" .team/observer/.seen
ev dev-b T-970 DISPATCH round=1; ago 3600 >.team/observer/.seen/dev-b
asks dev-b; sleep 1
MOCK_AGENTS=$t_up MOCK_PANE_ONLY=dev-b MOCK_PANE_TEXT=$(cat "$longq") watch1
check "trial 11: a seat that shows a dialog loses its stall clock" test ! -e .team/observer/.seen/dev-b
answered dev-b
for e11 in Stop UserPromptSubmit SessionStart; do
  ago 3600 >.team/observer/.seen/dev-b; hook dev-b "$e11" '{"background_tasks":[],"source":"clear","session_id":"s11"}'
  check "trial 11: the seat's $e11 hook starts its stall clock again" test ! -e .team/observer/.seen/dev-b
done
rm -rf .team/observer/.alerted; reset_log; MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$rdy watch1
check "trial 11: a seat that was just active is not stalled at the next tick" sh -c "! grep -q ' dev-b T-970 SEAT_STALLED' .team/events.log && ! grep -q 'notification show squad: dev-b stalled' '$MOCK_LOG'"
# the free-prompt proof does not count while herdr shows the seat at work (a working screen keeps an empty prompt line)
asks dev-b; sleep 1; age "$W" 1 60; seen 30
MOCK_AGENTS=$t_work MOCK_PANE_TEXT=$esc watch1
check "trial 11: the screen does not end a hook record while herdr shows the seat at work" test -f "$W"
answered dev-b; ev dev-b T-970 DONE
# ---- the review of the trial fixes (21 Nov 2026): no false sign of a dialog, and no key into a dialog that a sign shows ----
idle="$here/fixtures/panes/idle.txt"   # the real screen of an idle seat (45 columns): its last message, the echoed prompts, the status line
permq="$here/fixtures/panes/permission.txt"   # the real screen of a permission dialog
t_idle='{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"idle","pane_id":"w2:p3"}]}}'
rm -rf .team/observer/.alerted .team/observer/.seen .team/observer/.idle "$SW" "$NT"; mkdir -p "$SW" .team/observer/.seen
# 12: the screen sign is the dialog's structure (a footer below the last rule, a selected numbered row with its next row), not its words
ev dev-a T-971 DISPATCH round=1
check "trial 12: the real idle screen is no dialog" told "$(cat "$idle")"
check "trial 12: an idle screen whose last message has the line 'and did not run squad done, to allow the' is no dialog" told "$(sed '23s/.*/  and did not run squad done, to allow the/' "$idle")"
check "trial 12: an idle screen whose last message has the line 'Do you want to keep the old test too?' is no dialog" told "$(sed '24s/.*/  Do you want to keep the old test too?/' "$idle")"
check "trial 12: an idle screen whose last message wraps '… press esc to' / 'cancel the run …' is no dialog" told "$(sed -e '23s/.*/  To stop the check, press esc to/' -e '24s/.*/  cancel the run. I stop here./' "$idle")"
check "trial 12: an idle screen with the echoed prompt '❯ 1. Rebase on integration 2. Fix the lint' 22 lines above the bottom is no dialog" told "$(sed '10s/.*/❯ 1. Rebase on integration 2. Fix the lint/' "$idle")"
check "trial 12: the real question screen is a dialog" refuses told "$(cat "$longq")"
check "trial 12: the real permission screen is a dialog" refuses told "$(cat "$permq")"
check "trial 12: a selected numbered row with its next row is a dialog without a footer" refuses told "$(sed -n '1,26p' "$permq")"
check "trial 12: the real screen after Escape is no dialog" told "$esc"
ev dev-a T-971 DONE
# 13: the Enter that re-submits a stranded task never goes into a dialog that herdr or the hook shows
stuck() { printf 'Claude Code\n❯ Task %s is yours. Read %s/trial/.team/tasks/%s.md and follow your role file.' "$1" "$tmp" "$1"; }   # <task>: its text stays in the input line
printf 'x\n' >.team/reports/T-972-contract.md; printf 'x\n' >.team/reports/T-973-contract.md; rm -f "$tmp/pinfo"; reset_log
MOCK_AGENTS=$t_idle MOCK_AGENTS_LATER=$(sed 's/"dev-a","agent_status":"idle"/"dev-a","agent_status":"blocked"/' <<<"$t_idle") MOCK_ON_PROMPT="case \$4 in Task*) : >'$tmp/pinfo' ;; esac" \
  MOCK_PANE_TEXT=$(stuck T-972) SQUAD_DISPATCH_WAIT=4 "$squad" dispatch dev-a T-972 >/dev/null 2>&1 || true
check "trial 13: a stranded task gets no Enter when herdr shows the seat blocked, and the dispatch is not started" sh -c "grep -q 'agent prompt dev-a Task T-972' '$MOCK_LOG' && ! grep -q 'agent send-keys dev-a' '$MOCK_LOG' && grep -q ' dev-a T-972 DISPATCH_NOT_STARTED' .team/events.log"
rm -f "$tmp/pinfo"; reset_log
MOCK_AGENTS=$t_idle MOCK_ON_PROMPT="case \$4 in Task*) printf '%s' '{\"tool_name\":\"AskUserQuestion\",\"tool_input\":{\"questions\":[{\"question\":\"Which storage?\"}]}}' | TEAM_ROLE=dev-a '$squad' seat-hook AskUserQuestion ;; esac" \
  MOCK_PANE_TEXT=$(stuck T-973) SQUAD_DISPATCH_WAIT=4 "$squad" dispatch dev-a T-973 >/dev/null 2>&1 || true
check "trial 13: a stranded task gets no Enter when the seat's hook recorded a dialog, and the dispatch is not started" sh -c "grep -q 'agent prompt dev-a Task T-973' '$MOCK_LOG' && ! grep -q 'agent send-keys dev-a' '$MOCK_LOG' && grep -q ' dev-a T-973 DISPATCH_NOT_STARTED' .team/events.log"
answered dev-a; reset_log
MOCK_AGENTS=$t_idle MOCK_PANE_TEXT=$(stuck T-973) SQUAD_DISPATCH_WAIT=4 "$squad" dispatch dev-a T-973 >/dev/null 2>&1 || true
check "trial 13: with no sign of a dialog the stranded task still gets its one Enter" test "$(grep -c 'agent send-keys dev-a enter' "$MOCK_LOG")" = 1
sleep 1; rm -f "$SW"/held-*
# 14: the watch ends only the record it decided on: the record of a new dialog, written in between, stays
rec_at() { head -1 "$W" 2>/dev/null | cut -d' ' -f1; }   # the time of dev-b's record
asks dev-b; sleep 1; age "$W" 1 60; seen 15; old14=$(rec_at)
( sleep 2; asks dev-b ) & hp=$!
SQUAD_TEST_CLAIM_PAUSE=4 MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$esc watch1; wait "$hp" || true
check "trial 14: a new dialog's record that replaces the old one while the watch ends it is kept" test -n "$(rec_at)" -a "$(rec_at)" != "$old14"
check "trial 14: no claimed record is left behind" sh -c "! ls .team/seats/ | grep -q 'owner-wait.claim'"
age "$W" 1 60; seen 15; MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$esc watch1
check "trial 14: a record that nothing replaced still ends at the second sighting" test ! -e "$W" -a ! -e "$FR"
asks dev-b; sleep 1; age "$W" 1 60; old14=$(rec_at)
( sleep 2; asks dev-b ) & hp=$!
printf '%s' '{"background_tasks":[]}' | SQUAD_TEST_CLAIM_PAUSE=4 TEAM_ROLE=dev-b "$squad" seat-hook Stop; wait "$hp" || true
check "trial 14: the seat's hook ends only the record it read: a new dialog's record stays" test -n "$(rec_at)" -a "$(rec_at)" != "$old14"
answered dev-b; sleep 1; rm -f "$SW"/held-* .team/seats/dev-b.background
# 15: each held line asks the lead's state again: the first line can make the lead open a dialog
notice dev-a T-974 BLOCKED 10; notice dev-b T-975 BLOCKED 10; : >"$NT/.unsent-T-974.dev-a"; : >"$NT/.unsent-T-975.dev-b"
rm -f "$tmp/pane"; reset_log
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy MOCK_PANE_FILE="$tmp/pane" MOCK_ON_PROMPT="cp '$longq' '$tmp/pane'" watch1
check "trial 15: two held notices: the second is not typed into the dialog that the lead opened after the first" sh -c "[ \$(grep -c 'agent prompt lead' '$MOCK_LOG') = 1 ] && [ \$(ls -A '$NT' | grep -c '^\.unsent-') = 1 ]"
rm -f "$tmp/pane"; reset_log; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 15: the second notice goes out when the lead is free again" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] dev-. finished T-97[45]: BLOCKED' '$MOCK_LOG') = 1 ] && [ \$(ls -A '$NT' | grep -c '^\.unsent-') = 0 ]"
rm -rf "$NT"
# 16: two watches at once send a kept line once
LL=.team/observer/.lead-lines; mkdir -p "$LL"; printf '[squad] a kept line\n' >"$LL/1-1-1"; reset_log
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy MOCK_PROMPT_SLEEP=3 watch1 & w1=$!
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy MOCK_PROMPT_SLEEP=3 watch1 & w2=$!
wait "$w1" "$w2" || true
check "trial 16: two watches that run at once send a kept line to the lead once" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] a kept line' '$MOCK_LOG') = 1 ] && [ -z \"\$(ls -A '$LL')\" ]"
printf '[squad] a claimed line\n' >"$LL/.claim.999999.2-2-2"; reset_log; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 16: a line whose claimer is gone is sent by the next tick" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] a claimed line' '$MOCK_LOG') = 1 ] && [ -z \"\$(ls -A '$LL')\" ]"
printf '[squad] a held line\n' >"$LL/3-3-3"; reset_log; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$(cat "$longq") watch1
check "trial 16: a line that is not sent (the lead shows a dialog) keeps its name" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && test -f '$LL/3-3-3'"
rm -rf "$LL"
# 17: the record ends with the call it was written for, not with any call of the same tool
perm dev-b
hook dev-b PostToolUse '{"tool_name":"Bash","tool_input":{"command":"ls"}}'
check "trial 17: the end of another call of the same tool (in parallel, or in a subagent) does not end the record" test -f "$W"
hook dev-b PostToolUse '{"tool_name":"Bash","tool_input":{"command":"rm x"},"tool_response":{"stdout":""}}'
check "trial 17: the end of the call the dialog asked for ends the record" test ! -e "$W"
asks dev-b; hook dev-b PostToolUse '{"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Another question?"}],"answers":{"Another question?":"Yes"}}}'
check "trial 17: the answer to another question does not end the record" test -f "$W"
answered dev-b
check "trial 17: the answer to its question ends the record: the answers in the input do not count" test ! -e "$W"
perm dev-b; hook dev-b PermissionRequest '{"tool_name":"Bash","tool_input":{"command":"rm y"}}'
check "trial 17: a second permission request for another call is recorded at once (only the same call, reported twice, is dropped)" sh -c "sed -n '2p' '$W' | grep -q 'rm y'"
hook dev-b PostToolUse '{"tool_name":"Bash","tool_input":{"command":"rm x"}}'
check "trial 17: the end of the first call does not end the second call's record" test -f "$W"
hook dev-b PostToolUse '{"tool_name":"Bash","tool_input":{"command":"rm y"}}'
printf '%s Bash 5\npermission for Bash: rm z\n' "$(date +%s)" >"$W"; hook dev-b PostToolUse '{"tool_name":"Bash","tool_input":{"command":"rm z"}}'
check "trial 17: a record of an older squad (no checksum) ends with the tool's name" test ! -e "$W"
sleep 1; rm -f "$SW"/held-*
# 18: a tool that failed has ended too (PostToolUseFailure: https://code.claude.com/docs/en/hooks)
jq_fail='(.hooks.PostToolUseFailure[0].hooks[0].command | endswith("seat-hook PostToolUseFailure")) and (.hooks.PostToolUseFailure[0] | has("matcher") | not) and (.hooks | keys | length == 8)'
check "trial 18: a Claude seat's settings carry the PostToolUseFailure hook, and the file is valid JSON" jq -e "$jq_fail" .team/seats/dev-a.settings.json
check "trial 18: the worktree's settings carry it too" jq -e '.hooks.PostToolUseFailure[0].hooks[0].command | endswith("seat-hook PostToolUseFailure")' "$tmp/trial-team/dev-a/.claude/settings.local.json"
perm dev-b; hook dev-b PostToolUseFailure '{"tool_name":"Bash","tool_input":{"command":"ls"},"error":"Exit code 1"}'
check "trial 18: the failure of another call does not end the record" test -f "$W"
hout=$(hook dev-b PostToolUseFailure '{"tool_name":"Bash","tool_input":{"command":"rm x"},"error":"Exit code 1","is_interrupt":false}' 2>&1)
check "trial 18: the failure of the call the dialog asked for ends the record, and the hook prints nothing" test ! -e "$W" -a -z "$hout"
sleep 1; rm -f "$SW"/held-*
# 19: an empty stall clock (the seat's hook removed the file while the watch read it) starts the clock now
ev dev-b T-976 DISPATCH round=1; rm -rf .team/observer/.alerted; : >.team/observer/.seen/dev-b; reset_log
sout=$(MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$rdy "$squad" watch --once 2>/dev/null || true)
check "trial 19: a seat with an empty stall clock is not stalled, and its clock starts now" sh -c "! printf '%s\n' \"\$1\" | grep -q 'dev-b ○ stalled' && ! grep -q ' dev-b T-976 SEAT_STALLED' .team/events.log && grep -qE '^[0-9]+\$' .team/observer/.seen/dev-b" _ "$sout"
ago 3600 >.team/observer/.seen/dev-b; sout=$(MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$rdy "$squad" watch --once 2>/dev/null || true)
check "trial 19: a seat whose clock is older than stall_minutes is still stalled" sh -c "printf '%s\n' \"\$1\" | grep -q 'dev-b ○ stalled'" _ "$sout"
ev dev-b T-976 DONE; rm -rf .team/observer/.alerted .team/observer/.seen "$SW"; mkdir -p "$SW"
# 20: the cost of a tick: a seat's dialog check asks herdr for no agent list of its own, and the watch's seat checks share one read of its screen
asks dev-b; sleep 1; age "$W" 1 60
MOCK_AGENTS=$t_idle MOCK_PANE_ONLY=dev-b MOCK_PANE_TEXT=$(cat "$longq") watch1   # the lead is told of the seat here
reset_log; MOCK_AGENTS=$t_idle MOCK_PANE_ONLY=dev-b MOCK_PANE_TEXT=$(cat "$longq") watch1
lists=$(grep -c '^herdr agent list' "$MOCK_LOG"); reads=$(grep -c '^herdr agent read dev-b ' "$MOCK_LOG")
echo "     trial 20: one tick, three idle seats, one with a question: $lists 'agent list' calls, $reads reads of that seat's screen"
check "trial 20: one watch tick with three idle seats makes at most 3 'agent list' calls: none for a seat" test "$lists" -le 3
check "trial 20: and reads the screen of the idle seat with a question at most 3 times" test "$reads" -le 3
answered dev-b; sleep 1
# 21: two watches at once send a held notice once (real trial 4: the notice of squad done arrived twice)
reset_log; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$(cat "$longq") "$squad" "done" dev-a T-971 BLOCKED >/dev/null 2>&1 || true
( sleep 30 ) & tick21=$!; ln -s "$tick21" "$NT/.tick"   # the lock: a symbolic link to its owner's pid, made in one step
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 21: a watch sends no notice while another watch's tick holds the notices" refuses log_has "agent prompt lead [squad] dev-a finished T-971"
kill "$tick21" 2>/dev/null || true; wait "$tick21" 2>/dev/null || true
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 21: a tick whose holder is gone takes the notices, and the held notice goes out once" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] dev-a finished T-971: BLOCKED' '$MOCK_LOG') = 1 ] && test ! -e '$NT/.tick'"
"$squad" seen T-971 >/dev/null 2>&1 || TEAM_ROLE=lead "$squad" seen T-971 >/dev/null 2>&1 || true
# ---- the findings of the bot review of PR #27 ----
# 22: the lock of the notices from an older squad (a folder with a pid file) does not hold the notices for ever
"$squad" "done" dev-a T-977 BLOCKED >/dev/null 2>&1 || true; mkdir -p "$NT/.tick"; : >"$NT/.unsent-T-977.dev-a"; reset_log
MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 22: a lock folder that an older squad left is cleared, and the held notice goes out once" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] dev-a finished T-977: BLOCKED' '$MOCK_LOG') = 1 ] && test ! -e '$NT/.tick' -a ! -L '$NT/.tick'"
ev lead T-977 SEEN; watch1
# 23: 'squad seen' between the report's event and the kept notice counts: the boundary is the report's own line
reset_log; ( sleep 1; ev lead T-978 SEEN ) & hp=$!
SQUAD_TEST_NOTICE_PAUSE=3 MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy "$squad" "done" dev-a T-978 BLOCKED >/dev/null 2>&1 || true; wait "$hp" || true
age "$NT/T-978.dev-a" 1 2000; reset_log; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 23: a 'squad seen' that came right after the report is not skipped: the notice is not sent again" sh -c "test ! -e '$NT/T-978.dev-a' && ! grep -q 'finished T-978' '$MOCK_LOG'"
ev lead T-979 SEEN; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy "$squad" "done" dev-a T-979 BLOCKED >/dev/null 2>&1 || true
age "$NT/T-979.dev-a" 1 2000; reset_log; MOCK_AGENTS=$t_free MOCK_PANE_TEXT=$rdy watch1
check "trial 23: a 'squad seen' before the report leaves the new notice pending" sh -c "test -f '$NT/T-979.dev-a' && grep -q 'finished T-979: BLOCKED.*Sent again' '$MOCK_LOG'"
ev lead T-979 SEEN; watch1
# 24: a new dialog of the same second as the record that ends is another record: it stays
perm dev-b; sleep 1; old24=$(rec_at)
( sleep 2; printf '%s Bash 0 999\npermission for Bash: rm q\n' "$old24" >"$W" ) & hp=$!
printf '%s' '{"background_tasks":[]}' | SQUAD_TEST_CLAIM_PAUSE=4 TEAM_ROLE=dev-b "$squad" seat-hook Stop; wait "$hp" || true
check "trial 24: the record of a new dialog with the time of the old one is kept" grep -q 'rm q' "$W"
rm -f "$W" .team/seats/dev-b.background; sleep 1; rm -f "$SW"/held-*
# 25: a dialog that opens after the clear of a queued dispatch holds the task: it has not failed
printf 'x\n' >.team/reports/T-980-contract.md; rm -f "$tmp/pinfo"; reset_log; rc25=0
SQUAD_DISPATCH_QUEUED=1 MOCK_AGENTS=$t_idle MOCK_AGENTS_LATER=$(sed 's/"dev-a","agent_status":"idle"/"dev-a","agent_status":"blocked"/' <<<"$t_idle") MOCK_ON_PROMPT="case \$4 in /clear) : >'$tmp/pinfo' ;; esac" \
  MOCK_PANE_TEXT=$rdy SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-980 >/dev/null 2>&1 || rc25=$?
check "trial 25: a queued dispatch whose seat shows a dialog after the clear goes back to its waiter (exit 75), and the task is not typed" sh -c "[ $rc25 = 75 ] && grep -q 'agent prompt dev-a /clear' '$MOCK_LOG' && ! grep -q 'agent prompt dev-a Task' '$MOCK_LOG' && ! grep -qE ' dev-a T-980 DISPATCH_(FAILED|LOST)' .team/events.log"
rm -f "$tmp/pinfo"
# 26: the owner hears of a dev with no task after 30 min, also when the lead could not be told (it shows a dialog)
cp .team/TASKS.md "$tmp/tasks.keep26"; printf '# Tasks\n\n| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-002 | b | - | todo | - |\n' >.team/TASKS.md
rm -rf .team/observer/.idle; mkdir -p .team/observer/.idle; ago 1860 >.team/observer/.idle/dev-b; reset_log
MOCK_AGENTS=$(sed 's/"lead","agent_status":"idle"/"lead","agent_status":"blocked"/; s/"dev-a","agent_status":"idle"/"dev-a","agent_status":"working"/' <<<"$t_idle") MOCK_PANE_TEXT=$rdy watch1
check "trial 26: a lead that shows a dialog is not told of the idle dev, and the owner is told at 30 min all the same" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && grep -q 'notification show squad: dev-b has no task --body dev-b has had no task for 31 min; 1 open task(s)' '$MOCK_LOG'"
cp "$tmp/tasks.keep26" .team/TASKS.md; rm -rf .team/observer/.idle .team/observer/.alerted "$SW"; mkdir -p "$SW"
# 27: the restart of a seat that runs without its options waits while its input line holds text ("/exit" would go in after the draft)
printf 'seat_restart on\n' >>.team/team.conf; rm -f "$tmp/exited"; reset_log
bare27() { MOCK_WS='{"result":{"workspaces":[{"workspace_id":"w2","label":"trial team"}]}}' MOCK_PANES='{"result":{"panes":[{"pane_id":"w2:p1","label":"lead"},{"pane_id":"w2:p3","label":"dev-b"}]}}' \
  MOCK_AGENTS='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"},{"name":"dev-b","agent_status":"idle","pane_id":"w2:p3"}]}}' MOCK_CMDLINE="claude --resume 1234" MOCK_PANE_TEXT=$1 SQUAD_EXIT_WAIT=1 watch1; }   # <every pane's text>
bare27 "$(printf 'Claude Code\n❯ a note that is not sent yet')"
check "trial 27: a seat with a draft in its input line is not ended: nothing is typed, the restart is put off" sh -c "! grep -qE 'agent (prompt|start|send-keys) dev-b' '$MOCK_LOG' && test -e '$SW/defer-dev-b'"
bare27 "$rdy"
check "trial 27: with an empty input line the seat is ended at its prompt" log_has "agent prompt dev-b /exit"
sed -i.bak '/^seat_restart /d' .team/team.conf; rm -f .team/team.conf.bak "$tmp/exited" .team/seats/dev-b.no-options; rm -rf .team/observer/.alerted "$SW"; mkdir -p "$SW"
# 28: a reminder of the wait for the owner never brings back a wait that 'squad wait-owner --done' ended meanwhile
"$squad" wait-owner "T-981: the colour" >/dev/null 2>&1; age .team/owner-wait 3 18000; reset_log
( sleep 1; "$squad" wait-owner --done >/dev/null 2>&1 ) & hp=$!
SQUAD_TEST_REMIND_PAUSE=3 MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$rdy watch1; wait "$hp" || true
check "trial 28: a wait that ended while its reminder was written stays ended" test ! -e .team/owner-wait
"$squad" wait-owner "T-982: the font" >/dev/null 2>&1; age .team/owner-wait 3 18000; reset_log
MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$rdy watch1; MOCK_AGENTS=$t_up MOCK_PANE_TEXT=$rdy watch1
check "trial 28: a wait that still holds gets its reminder, once" test "$(grep -c 'notification show squad: trial still waits for you --body T-982: the font' "$MOCK_LOG")" = 1
"$squad" wait-owner --done >/dev/null 2>&1
check "trial 28: the end of the wait removes the reminder's time too" test ! -e .team/owner-wait.reminded
# 29: squad up keeps a team's round_limit: the preset's 'rounds' is the same setting and is not added
cd "$tmp"; "$squad" new rl >/dev/null 2>&1; cd rl
sed -i.bak 's/^rounds .*/round_limit 3/' .team/team.conf; rm -f .team/team.conf.bak; "$squad" update-conf >/dev/null 2>&1 || true
check "trial 29: update-conf adds no 'rounds' line to a team.conf that has round_limit" sh -c "grep -qx 'round_limit 3' .team/team.conf && ! grep -qE '^rounds( |\$)' .team/team.conf"
printf 'x\n' >.team/reports/T-983-review-1.md; printf 'x\n' >.team/reports/T-983-review-2.md; printf 'x\n' >.team/reports/T-983-review-3.md
for r in 1 2 3; do printf '2026-11-21 09:00:00 lead T-983 CHANGES x\n2026-11-21 09:00:00 dev-a T-983 DONE\n' >>.team/events.log; done   # a task under way: the plan gate does not hold it
check "trial 29: and the limit of 3 still holds a dispatch of round 4" sh -c "'$squad' dispatch dev-a T-983 2>&1 | grep -q 'the round limit is 3'"
# 30: a queued task of a seat that fails does not close the token window of the task the seat works on
cd "$tmp/proj27"; export CLAUDE_CONFIG_DIR="$tmp/home/.claude"
sed -i.bak 's/^2026-11-20 10:05:00 dev-a T-701 DONE$/2026-11-20 10:02:00 dev-a T-799 DISPATCH_FAILED still busy after 120 min in the queue\
&/' .team/events.log; rm -f .team/events.log.bak
tok=$(TZ=UTC "$squad" tokens 2>&1 || true)
check "trial 30: the failed dispatch of another task leaves the running task's tokens with the task" grep -qE '^T-701 +dev-a +2 +105 +3000 +200 +70$' <<<"$tok"
unset CLAUDE_CONFIG_DIR
# 31: the watch's own finding about a seat (SEAT_BLOCKED) between a dispatch and its failure does not keep the task open
cd "$tmp/proj4"; mv .team/events.log "$tmp/events.keep"
printf '2026-11-21 11:00:00 dev-a T-955 DISPATCH round=1\n2026-11-21 11:00:10 dev-a T-955 SEAT_BLOCKED\n2026-11-21 11:00:20 dev-a T-955 DISPATCH_NOT_STARTED no running turn in 20s\n' >.team/events.log; echo 0 >$O/.last-pass
check "trial 31: a dispatch that did not start after the seat was seen blocked is no open task for the observer" refuses obs
printf '2026-11-21 11:01:00 dev-a T-956 DISPATCH round=1\n2026-11-21 11:02:00 dev-a T-956 DONE\n2026-11-21 11:03:00 dev-a T-956 DISPATCH_FAILED not at its prompt\n' >.team/events.log; echo 0 >$O/.last-pass
check "trial 31: a failed second send of a task the seat reported on does not close the task" obs
mv "$tmp/events.keep" .team/events.log
# 32: the README says what to do with a seat that runs without its options: squad up alone leaves it as it is
check "trial 32: the README tells the owner to end a running seat's agent before squad up" grep -qE '^\| "squad: <seat> runs without its squad options" \| .*end its agent in its pane.*then run `squad up`' "$here/../README.md"
# ---- 028 · one task that fails leaves the candidate; the other tasks still merge ----------
cd "$tmp"; "$squad" new b28 >/dev/null 2>&1; cd b28; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat tester claude tester -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
I="$tmp/b28-team/integration"; DA="$tmp/b28-team/dev-a"
for k in 1 2 3; do
  git -C "$DA" switch -q -c "task/T-$k" team/integration && echo "$k" >"$DA/t$k.txt" && git -C "$DA" add "t$k.txt" && git -C "$DA" commit -qm "T-$k"
  printf '%s dev-a T-%s DISPATCH round=1\n%s dev-a T-%s DONE\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$k" "$(date '+%Y-%m-%d %H:%M:%S')" "$k" >>.team/events.log
  printf 'x\n' >".team/reports/T-$k-review-1.md"; evid "T-$k"; "$squad" "done" lead "T-$k" APPROVE >/dev/null 2>&1 || true
done
printf '# CANDIDATE-1\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | the suite passes |\n' >.team/tasks/CANDIDATE-1.md
printf 'echo one\ntest ! -f t2.txt || { echo t2 breaks the suite; exit 3; }\necho three\n' >.team/tasks/CANDIDATE-1.checks
check "028: a candidate with its tasks named is built as before" "$squad" candidate CANDIDATE-1 T-1 T-2 T-3
frc=0; "$squad" heavy tester CANDIDATE-1 --batch .team/tasks/CANDIDATE-1.checks >/dev/null 2>&1 || frc=$?
R=.team/receipts/CANDIDATE-1
check "028: the receipt of a failed candidate names the failed step, its exit code and its log file" sh -c "[ $frc = 3 ] && grep -qx 'failed=step2 rc=3 log=step-2.log' $R/receipt && grep -qx 't2 breaks the suite' $R/step-2.log"
check "028: a step that passed has no failed line" sh -c "[ \$(grep -c '^failed=' $R/receipt) = 1 ]"
printf 'RESULT: FAIL\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | fail | step 2 |\n' >.team/reports/CANDIDATE-1-test.md
ag28='{"result":{"agents":[{"name":"lead","agent_status":"idle"},{"name":"dev-a","agent_status":"idle"},{"name":"tester","agent_status":"idle"}]}}'
check "028: --task takes only a task of the candidate" refuses env MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" "done" tester CANDIDATE-1 FAIL --task T-9
check "028: --task goes with a candidate's FAIL only" refuses env MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" "done" tester CANDIDATE-1 PASS --task T-2
check "028: and nothing was logged by the refused reports" refuses grep -qE ' tester CANDIDATE-1 (FAIL|PASS|CANDIDATE_FAIL)' .team/events.log
reset_log; MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" "done" tester CANDIDATE-1 FAIL --task T-2 >/dev/null 2>&1 || true
check "028: the tester's FAIL records the task it holds responsible (CANDIDATE_FAIL task=<ID>)" sh -c "grep -q ' tester CANDIDATE-1 FAIL ' .team/events.log && grep -q ' tester CANDIDATE-1 CANDIDATE_FAIL task=T-2\$' .team/events.log"
check "028: the lead gets one line that names the task, the step log and the command that rebuilds without it" sh -c "[ \$(grep -c 'agent prompt lead ' '$MOCK_LOG') = 1 ] && grep -q 'agent prompt lead .*tester finished CANDIDATE-1: FAIL.*T-2.*$tmp/b28/$R/step-2.log.*squad candidate CANDIDATE-2 --from CANDIDATE-1 --without T-2' '$MOCK_LOG'"
check "028: --from needs --without" refuses "$squad" candidate CANDIDATE-2 --from CANDIDATE-1
check "028: --without takes only a task of the earlier candidate" refuses "$squad" candidate CANDIDATE-2 --from CANDIDATE-1 --without T-9
check "028: a refused rebuild uses no number" sh -c "! test -e .team/candidates/CANDIDATE-2 && ! git -C '$I' rev-parse -q --verify candidate/CANDIDATE-2"
approvals=$(grep -c ' lead T-[123] APPROVE' .team/events.log)
"$squad" candidate CANDIDATE-2 --from CANDIDATE-1 --without T-2 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
c28=$(git -C "$I" rev-parse -q --verify candidate/CANDIDATE-2 || echo none)
check "028: one command builds the next candidate from the same approved commits without the task" sh -c "[ $crc = 0 ] && git -C '$I' merge-base --is-ancestor task/T-1 $c28 && git -C '$I' merge-base --is-ancestor task/T-3 $c28 && ! git -C '$I' merge-base --is-ancestor task/T-2 $c28"
check "028: the new candidate logs which tasks it carries" grep -q ' lead CANDIDATE-2 CANDIDATE .*from=CANDIDATE-1 without=T-2 tasks=T-1 T-3$' .team/events.log
check "028: the brief and the check list come from the earlier candidate" sh -c "grep -qx '# CANDIDATE-2' .team/tasks/CANDIDATE-2.md && cmp -s .team/tasks/CANDIDATE-1.checks .team/tasks/CANDIDATE-2.checks"
check "028: the task that was left out is sent back, with the step log" grep -q " lead T-2 SENT_BACK from=CANDIDATE-1 log=$tmp/b28/$R/step-2.log\$" .team/events.log
check "028: the command's answer names the task that goes back to its dev and the step log, in one line" sh -c "[ \$(grep -c 'T-2' '$tmp/cout') = 1 ] && grep -q 'T-2 .*sent back.*$tmp/b28/$R/step-2.log' '$tmp/cout'"
check "028: the other tasks need no new review" test "$(grep -c ' lead T-[123] APPROVE' .team/events.log)" = "$approvals"
frc=0; "$squad" heavy tester CANDIDATE-2 --batch .team/tasks/CANDIDATE-2.checks >/dev/null 2>&1 || frc=$?
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | pass | ok |\n' >.team/reports/CANDIDATE-2-test.md
MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" "done" tester CANDIDATE-2 PASS >/dev/null 2>&1 || true
"$squad" merge CANDIDATE-2 >/dev/null 2>&1 || true
check "028: the other tasks merge with the new candidate; the task left out does not" sh -c "[ $frc = 0 ] && grep -q ' lead T-1 MERGE ' .team/events.log && grep -q ' lead T-3 MERGE ' .team/events.log && ! grep -q ' lead T-2 MERGE' .team/events.log && test ! -e '$I/t2.txt'"
printf '# Plan: tests\n\nStatus: approved by the owner 2026-11-16 10:00\n' >.team/PLAN.md
mkdir -p "$HOME/.config/squad/approvals"; { shasum -a 256 .team/PLAN.md 2>/dev/null || sha256sum .team/PLAN.md; } | cut -d' ' -f1 >"$HOME/.config/squad/approvals/b28-PLAN.md.sha256"
rm -f "$tmp/state"; reset_log
check "028: the task that was left out is open for its dev again" sh -c "MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 '$squad' dispatch dev-a T-2 >/dev/null 2>&1 && grep -q ' dev-a T-2 DISPATCH ' .team/events.log"
check "trial 6: a sent-back task dispatched with no text names the failed candidate and its step log, not the newest review" sh -c "grep -q 'agent prompt dev-a .*T-2 .*CANDIDATE-1 failed.*$tmp/b28/$R/step-2.log' '$MOCK_LOG' && ! grep -q 'agent prompt dev-a .*newest review' '$MOCK_LOG'"
# a task that was sent back waits for the lead, also while the next candidate runs
cp .team/events.log "$tmp/events.keep"; rm -rf .team/observer/.watchdog
printf '2026-01-01 09:00:00 lead T-171 APPROVE\n2026-01-01 09:10:00 lead T-171 SENT_BACK from=CANDIDATE-71\n2026-01-01 09:11:00 tester CANDIDATE-72 DISPATCH round=1\n' >.team/events.log
mkdir -p .team/observer/.ui; echo kept >.team/observer/.ui/trial6
reset_log; MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" watch --once >/dev/null 2>&1 || true
check "trial 6: watch --once leaves the UI folder of the running watch and its files in place" grep -qx kept .team/observer/.ui/trial6
check "028: a task that was sent back and has no dispatch waits for the lead (the stall alert names it)" grep -q ' lead - STALLED .*T-171 SENT_BACK' .team/events.log
cp "$tmp/events.keep" .team/events.log; rm -rf .team/observer/.watchdog
# a candidate with no receipt (its run wrote none): the tester still names the task, and the rebuild names no log
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-3.md; printf 'true\n' >.team/tasks/CANDIDATE-3.checks
for k in 1 3; do evid "T-$k"; "$squad" "done" lead "T-$k" APPROVE >/dev/null 2>&1 || true; done   # both were merged above: a new approval
"$squad" candidate CANDIDATE-3 T-1 T-3 >/dev/null 2>&1 || true
printf 'RESULT: FAIL\n' >.team/reports/CANDIDATE-3-test.md
check "028: FAIL --task works for a candidate that has no receipt" sh -c "MOCK_AGENTS='$ag28' '$squad' 'done' tester CANDIDATE-3 FAIL --task T-3 >/dev/null 2>&1 && grep -q ' tester CANDIDATE-3 CANDIDATE_FAIL task=T-3\$' .team/events.log"
check "trial 6: a rebuild from a candidate with no failed step on record says so and names no log path" sh -c "'$squad' candidate CANDIDATE-4 --from CANDIDATE-3 --without T-3 >'$tmp/cout' 2>&1 && grep -q ' lead T-3 SENT_BACK from=CANDIDATE-3\$' .team/events.log && grep -q 'T-3 .*sent back.*no failed step is on record' '$tmp/cout' && ! grep -q 'receipts/CANDIDATE-3' '$tmp/cout'"
# review findings: the rebuild carries the commits of the earlier candidate; a dependent task; a refused rebuild leaves nothing
task28() { # <n> <start point>: task/T-<n> with one commit, done by dev-a and approved by the lead
  git -C "$DA" switch -q -c "task/T-$1" "$2" && echo "$1" >"$DA/t$1.txt" && git -C "$DA" add "t$1.txt" && git -C "$DA" commit -qm "T-$1"
  printf '%s dev-a T-%s DISPATCH round=1\n%s dev-a T-%s DONE\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >>.team/events.log
  printf 'x\n' >".team/reports/T-$1-review-1.md"; evid "T-$1"; "$squad" "done" lead "T-$1" APPROVE >/dev/null 2>&1 || true
}
task28 5 team/integration; task28 6 team/integration; task28 7 task/T-5; task28 8 team/integration   # T-7 is branched from T-5
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-5.md; printf 'true\n' >.team/tasks/CANDIDATE-5.checks
"$squad" candidate CANDIDATE-5 T-5 T-6 T-7 T-8 >/dev/null 2>&1 || true
free28() { ! test -e ".team/candidates/$1" && ! git -C "$I" rev-parse -q --verify "candidate/$1" >/dev/null; }   # <CANDIDATE-n>: the number is not used
"$squad" candidate CANDIDATE-6 --from CANDIDATE-5 --without T-5 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "028: a rebuild is refused when a kept task was branched from the task left out; the message names both tasks and the second --without" sh -c "[ $crc != 0 ] && grep -q 'T-7 was branched from T-5.*--without T-7' '$tmp/cout'"
check "028: and that refusal uses no number and logs nothing" sh -c "! test -e .team/candidates/CANDIDATE-6 && ! git -C '$I' rev-parse -q --verify candidate/CANDIDATE-6 && ! grep -q ' SENT_BACK from=CANDIDATE-5' .team/events.log"
t8=$(git -C "$I" rev-parse task/T-8)
printf '%s lead T-8 CHANGES head=%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$t8" >>.team/events.log
check "028: a rebuild with a kept task that is not approved is refused" refuses "$squad" candidate CANDIDATE-6 --from CANDIDATE-5 --without T-6
check "028: a refused rebuild leaves no copied brief and no copied check list" sh -c "! test -e .team/tasks/CANDIDATE-6.md && ! test -e .team/tasks/CANDIDATE-6.checks"
"$squad" candidate CANDIDATE-6 T-6 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "028: so a plain candidate of that number still asks for its brief" sh -c "[ $crc != 0 ] && grep -q 'brief first' '$tmp/cout'"
printf '# CANDIDATE-6\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | the lead wrote this |\n' >.team/tasks/CANDIDATE-6.md
"$squad" candidate CANDIDATE-6 --from CANDIDATE-5 --without T-6 >/dev/null 2>&1 || true
check "028: a refused rebuild keeps a brief that the lead wrote" sh -c "grep -q 'the lead wrote this' .team/tasks/CANDIDATE-6.md && ! test -e .team/tasks/CANDIDATE-6.checks"
rm -f .team/tasks/CANDIDATE-6.md
printf '%s lead T-8 APPROVE head=%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$t8" >>.team/events.log
"$squad" candidate CANDIDATE-6 --from CANDIDATE-5 --without T-5 --without T-7 >/dev/null 2>&1 && crc=0 || crc=$?
c28=$(git -C "$I" rev-parse -q --verify candidate/CANDIDATE-6 || echo none)
check "028: with the dependent task left out too, the candidate is built and holds no commit of either" sh -c "[ $crc = 0 ] && grep -q ' lead CANDIDATE-6 CANDIDATE .*tasks=T-6 T-8\$' .team/events.log && git -C '$I' merge-base --is-ancestor task/T-6 $c28 && ! git -C '$I' merge-base --is-ancestor task/T-5 $c28 && ! git -C '$I' merge-base --is-ancestor task/T-7 $c28"
check "028: a built rebuild keeps its copied brief and check list" test -f .team/tasks/CANDIDATE-6.md -a -f .team/tasks/CANDIDATE-6.checks
check "028: the dependent task may be left out alone (the task it was branched from stays)" sh -c "'$squad' candidate CANDIDATE-7 --from CANDIDATE-5 --without T-7 >/dev/null 2>&1 && grep -q ' lead CANDIDATE-7 CANDIDATE .*tasks=T-5 T-6 T-8\$' .team/events.log"
old6=$(git -C "$I" rev-parse task/T-6)
git -C "$DA" switch -q task/T-6 && echo more >>"$DA/t6.txt" && git -C "$DA" commit -qam "T-6 again"; evid T-6; "$squad" "done" lead T-6 APPROVE >/dev/null 2>&1 || true
new6=$(git -C "$I" rev-parse task/T-6)
"$squad" candidate CANDIDATE-8 --from CANDIDATE-5 --without T-8 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "028: a kept task with a newer approved commit than the earlier candidate carried is refused; the message names the task and both commits" sh -c "[ $crc != 0 ] && [ $old6 != $new6 ] && grep -q 'T-6 .*$old6.*$new6' '$tmp/cout'"
check "028: and that refusal uses no number and leaves no copy" sh -c "! test -e .team/candidates/CANDIDATE-8 && ! git -C '$I' rev-parse -q --verify candidate/CANDIDATE-8 && ! test -e .team/tasks/CANDIDATE-8.md && ! test -e .team/tasks/CANDIDATE-8.checks"
grep -v '^task=' .team/candidates/CANDIDATE-5 >"$tmp/rec5"; cp "$tmp/rec5" .team/candidates/CANDIDATE-5   # a record from before squad kept each task's commit
"$squad" candidate CANDIDATE-8 --from CANDIDATE-5 --without T-8 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "028: an earlier candidate with no record of its commits: today's approved commits are used, and squad says so" sh -c "[ $crc = 0 ] && grep -q 'no record of its tasks. commits' '$tmp/cout' && git -C '$I' merge-base --is-ancestor $new6 \$(git -C '$I' rev-parse candidate/CANDIDATE-8)"
# the dev's seat shows that its task was sent back
cp .team/events.log "$tmp/events.keep"
printf '2026-01-01 09:00:00 dev-b T-173 DISPATCH round=1\n2026-01-01 09:05:00 dev-b T-173 DONE\n2026-01-01 09:06:00 lead T-173 APPROVE\n2026-01-01 09:10:00 lead T-173 SENT_BACK from=CANDIDATE-71\n' >.team/events.log
rep28=$(printf q | MOCK_AGENTS='{"result":{"agents":[{"name":"lead","agent_status":"idle"},{"name":"dev-b","agent_status":"idle"}]}}' "$squad" report --live 2>/dev/null || true)
check "028: the seat of a task that was sent back shows SENT BACK, not APPROVED" grep -qE '^  . dev-b +dev +SENT BACK +T-173' <<<"$rep28"
cp "$tmp/events.keep" .team/events.log
# CodeRabbit (PR #28): a candidate with two failed steps: the lead's lines, the SENT_BACK event and the dev's dispatch text name both logs
task28 11 team/integration; task28 12 team/integration
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-9.md
printf 'test ! -f t11.txt || { echo t11 breaks; exit 4; }\ntest ! -f t12.txt || { echo t12 breaks; exit 5; }\ntrue\n' >.team/tasks/CANDIDATE-9.checks
"$squad" candidate CANDIDATE-9 T-11 T-12 >/dev/null 2>&1 || true
"$squad" heavy tester CANDIDATE-9 --batch .team/tasks/CANDIDATE-9.checks >/dev/null 2>&1 || true
R9="$tmp/b28/.team/receipts/CANDIDATE-9"
printf 'RESULT: FAIL\n' >.team/reports/CANDIDATE-9-test.md
reset_log; MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" "done" tester CANDIDATE-9 FAIL --task T-12 >/dev/null 2>&1 || true
check "PR 28: two failed steps: the receipt has two failed lines, and the lead's line after FAIL --task names both step logs" sh -c "[ \$(grep -c '^failed=' $R9/receipt) = 2 ] && grep -q 'agent prompt lead .*tester finished CANDIDATE-9: FAIL.*T-12.*$R9/step-1.log, $R9/step-2.log.*--from CANDIDATE-9 --without T-12' '$MOCK_LOG'"
"$squad" candidate CANDIDATE-10 --from CANDIDATE-9 --without T-12 >"$tmp/cout" 2>&1 || true
check "PR 28: two failed steps: the SENT_BACK event names both step logs in one log= field" grep -q " lead T-12 SENT_BACK from=CANDIDATE-9 log=$R9/step-1.log,$R9/step-2.log\$" .team/events.log
check "PR 28: two failed steps: the command's answer names both step logs in one line" sh -c "[ \$(grep -c 'T-12' '$tmp/cout') = 1 ] && grep -q 'T-12 .*sent back.*$R9/step-1.log, $R9/step-2.log' '$tmp/cout'"
printf '%s dev-a T-2 DONE\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
rm -f "$tmp/state"; reset_log; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-12 >/dev/null 2>&1 || true
check "PR 28: two failed steps: the task dispatched with no text names both step logs" grep -q "agent prompt dev-a .*T-12 .*CANDIDATE-9 failed.*$R9/step-1.log, $R9/step-2.log" "$MOCK_LOG"
# CodeRabbit (PR #28): every task of the failed candidate is left out: nothing is built, each task is sent back with the log
printf '%s dev-a T-12 DONE\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
task28 13 team/integration
cp .team/tasks/CANDIDATE-1.md .team/tasks/CANDIDATE-11.md; printf 'test ! -f t13.txt || { echo t13 breaks; exit 6; }\n' >.team/tasks/CANDIDATE-11.checks
"$squad" candidate CANDIDATE-11 T-13 >/dev/null 2>&1 || true
"$squad" heavy tester CANDIDATE-11 --batch .team/tasks/CANDIDATE-11.checks >/dev/null 2>&1 || true
R11="$tmp/b28/.team/receipts/CANDIDATE-11"
check "PR 28: a wrong ID beside the only task is refused, and nothing is logged" sh -c "! '$squad' candidate CANDIDATE-12 --from CANDIDATE-11 --without T-13 --without T-99 >/dev/null 2>&1 && ! grep -q ' SENT_BACK from=CANDIDATE-11' .team/events.log"
"$squad" candidate CANDIDATE-12 --from CANDIDATE-11 --without T-13 >"$tmp/cout" 2>&1 && crc=0 || crc=$?
check "PR 28: a one-task candidate without its task: no candidate is built, no number is used, exit 0" sh -c "[ $crc = 0 ] && ! test -e .team/candidates/CANDIDATE-12 && ! git -C '$I' rev-parse -q --verify candidate/CANDIDATE-12 && ! test -e .team/tasks/CANDIDATE-12.md && ! test -e .team/tasks/CANDIDATE-12.checks && ! grep -q ' CANDIDATE-12 ' .team/events.log"
check "PR 28: the only task is logged SENT_BACK once, with the step log" sh -c "[ \$(grep -c ' lead T-13 SENT_BACK from=CANDIDATE-11 log=$R11/step-1.log\$' .team/events.log) = 1 ] && [ \$(grep -c ' T-13 SENT_BACK' .team/events.log) = 1 ]"
check "PR 28: the answer names the task and the step log in one line, and says that a plain new candidate comes after the new approval" sh -c "[ \$(grep -c 'T-13' '$tmp/cout') = 1 ] && grep -q 'T-13 .*sent back.*$R11/step-1.log' '$tmp/cout' && grep -q 'plain new candidate' '$tmp/cout'"
"$squad" candidate CANDIDATE-12 --from CANDIDATE-11 --without T-13 >/dev/null 2>&1 && crc=0 || crc=$?
check "PR 28: a second identical call logs no second SENT_BACK" sh -c "[ $crc = 0 ] && [ \$(grep -c ' T-13 SENT_BACK' .team/events.log) = 1 ]"
rm -f "$tmp/state"; reset_log; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-13 >/dev/null 2>&1 || true
check "PR 28: the dispatch of that task carries the failed-candidate text and the step log" grep -q "agent prompt dev-a .*T-13 .*CANDIDATE-11 failed.*$R11/step-1.log" "$MOCK_LOG"
check "PR 28: the lead's role file says what to do when the failed candidate has no task left" grep -qF 'no task left' .team/roles/lead.md
check "028: the lead's and the tester's role files name the two commands" sh -c "grep -qF -- '--from CANDIDATE-<n> --without <ID>' .team/roles/lead.md && grep -qF -- 'FAIL --task <ID>' .team/roles/tester.md"
check "028: the lead's role file says to write the check list first when a check belongs only to the task left out" grep -q 'write the brief and the check list of .CANDIDATE-<m>. first' .team/roles/lead.md

# ---- 029 · the full suite once a night: squad reads the night's result -----------------
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
echo "gh $*" >>"$MOCK_LOG"
# GH_SLEEP: every call takes this many seconds (a gh that hangs); GH_VIEW_SLEEP: "run view" takes this many seconds
# GH_MODE: fail (exit 1), garbage (an answer that is not JSON), ratelimit (GitHub's rate-limit error),
# notfound (no such workflow), noremote (no GitHub remote), badtoken (a token that GitHub refuses)
[ -z "${GH_SLEEP:-}" ] || sleep "$GH_SLEEP"
case "${GH_MODE:-}" in
  fail) exit 1 ;;
  garbage) echo '<html>502 Bad Gateway</html>'; exit 0 ;;
  ratelimit) echo 'HTTP 403: API rate limit exceeded for user ID 1.' >&2; exit 1 ;;
  notfound) echo 'HTTP 404: workflow nightly.yml not found on the default branch' >&2; exit 1 ;;
  noremote) echo 'failed to determine base repo: no git remotes found' >&2; exit 1 ;;
  badtoken) echo 'HTTP 401: Bad credentials' >&2; exit 1 ;;
esac
# like GitHub: a scheduled run belongs to the default branch (main), whatever ref the workflow checks out
branch=""; prev=""; for a in "$@"; do [ "$prev" != --branch ] || branch=$a; prev=$a; done
case "$1 $2" in
  "run list") if [ -f "${GH_RUNS:-}" ] && { [ -z "$branch" ] || [ "$branch" = main ]; }; then cat "$GH_RUNS"; else echo '[]'; fi ;;
  "run view") [ -z "${GH_VIEW_SLEEP:-}" ] || sleep "$GH_VIEW_SLEEP"; cat "$GH_JOBS" ;;
esac
EOF
chmod +x "$tmp/bin/gh"
export GH_RUNS="$tmp/gh-runs.json" GH_JOBS="$tmp/gh-jobs.json"; rm -f "$GH_RUNS"
gh_run() { printf '[{"databaseId":%s,"headSha":"abc123def4567890","conclusion":"%s","status":"%s","createdAt":"%s","url":"https://github.test/o/r/actions/runs/%s"}]\n' "$1" "$2" "${3:-completed}" "${4:-2026-11-22T02:00:00Z}" "$1" >"$GH_RUNS"; }   # <id> <conclusion> [<status> [<date>]]
printf '{"jobs":[{"name":"unit","conclusion":"success","url":"https://github.test/job/1"},{"name":"storybook","conclusion":"failure","url":"https://github.test/job/2"}]}\n' >"$GH_JOBS"
night() { nrc=0; MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" nightly >"$tmp/nout" 2>&1 || nrc=$?; }
nwatch() { SQUAD_NIGHTLY_POLL=0 MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" watch --once >/dev/null 2>&1 || true; }
told() { [ "$(grep -c 'agent prompt lead \[squad\] The nightly run' "$MOCK_LOG")" = "$1" ] && [ "$(grep -c 'notification show squad: the nightly run failed' "$MOCK_LOG")" = "$1" ]; }   # <times the lead and the owner were told>
nightly_events() { [ "$(grep -c " lead - NIGHTLY $1" .team/events.log)" = "$2" ]; }   # <the event's text> <times it is logged>
silent() { told 0 && nightly_events "" 0; }
gh_run 70 failure; reset_log; night
check "029: with no nightly_workflow setting, squad nightly says so and exits 0" sh -c "[ $nrc = 0 ] && grep -q 'nightly_workflow' '$tmp/nout'"
nwatch
check "029: and the watch asks GitHub nothing" refuses grep -q '^gh ' "$MOCK_LOG"
check "029: and stays silent" silent
printf 'nightly_workflow nightly.yml\n' >>.team/team.conf
reset_log; nrc=0; SQUAD_GH=gh-is-not-installed "$squad" nightly >"$tmp/nout" 2>&1 || nrc=$?
check "029: with no gh, squad nightly says so and exits 0" sh -c "[ $nrc = 0 ] && grep -q 'gh (the GitHub CLI) is not installed' '$tmp/nout'"
SQUAD_GH=gh-is-not-installed nwatch
check "029: and the watch stays silent" silent
rm -f "$GH_RUNS"; reset_log; night
check "029: with no scheduled run, squad nightly says so and exits 0" sh -c "[ $nrc = 0 ] && grep -q 'no scheduled run of nightly.yml yet' '$tmp/nout'"
check "029: it asks for the newest scheduled run of the workflow" log_has "gh run list --workflow nightly.yml --event schedule --limit 1 --json databaseId,headSha,conclusion,status,createdAt,url"
nwatch
check "029: and the watch stays silent" silent
gh_run 76 "" in_progress; reset_log; night; nwatch
check "029: a run that has not ended is shown" sh -c "[ $nrc = 0 ] && grep -q 'in_progress' '$tmp/nout'"
check "029: and it is not logged, and nobody is told" silent
gh_run 77 failure; reset_log; night
check "029: squad nightly prints the date, the result and the failed jobs with their URLs" sh -c "[ $nrc = 0 ] && grep -q '2026-11-22T02:00:00Z.*FAIL.*https://github.test/o/r/actions/runs/77' '$tmp/nout' && grep -q 'storybook.*https://github.test/job/2' '$tmp/nout' && ! grep -q 'unit' '$tmp/nout'"
check "029: the run is found with the integration branch not the default branch: no gh call names a branch" refuses grep -q -- '^gh .*--branch' "$MOCK_LOG"
check "029: the run's commit is shown as the workflow's commit, and the lead and the owner are not given it as the tested commit" sh -c "grep -q 'workflow commit abc123def456' '$tmp/nout' && ! grep -E 'agent prompt lead|notification show' '$MOCK_LOG' | grep -q abc123"
check "029: a failed run tells the lead and the owner once" told 1
check "029: the lead's line names the failed job and its URL" grep -q 'agent prompt lead \[squad\] The nightly run.*storybook https://github.test/job/2' "$MOCK_LOG"
night; nwatch
check "029: one NIGHTLY event per run, also when the command and the watch read it again" sh -c "[ \$(grep -c ' lead - NIGHTLY FAIL run=77 workflow_commit=abc123def4567890 ' .team/events.log) = 1 ] && [ \$(grep -c ' NIGHTLY ' .team/events.log) = 1 ] && grep -q 'FAIL' '$tmp/nout'"
check "029: and the lead and the owner are not told again" told 1
gh_run 78 failure; reset_log; nwatch; nwatch
check "029: the watch checks a new scheduled run once" nightly_events "FAIL run=78 " 1
check "029: on FAIL the lead gets one line and the owner one notification" told 1
gh_run 79 success; reset_log; nwatch; nwatch
check "029: on PASS the watch logs the event" nightly_events "PASS run=79 " 1
check "029: and tells nobody" told 0
gh_run 80 failure; reset_log; SQUAD_NIGHTLY_POLL=600 MOCK_AGENTS="$ag28" MOCK_PANE_TEXT="$rdy" "$squad" watch --once >/dev/null 2>&1 || true
check "029: the watch asks GitHub again only after its poll time" sh -c "! grep -q '^gh ' '$MOCK_LOG' && ! grep -q ' NIGHTLY FAIL run=80 ' .team/events.log"
cp .team/events.log "$tmp/events.keep"; rm -rf .team/observer/.watchdog .team/observer/.nightly-*
printf '2026-01-01 10:00:00 lead T-172 CHANGES head=x\n%s lead - NIGHTLY PASS run=81\n' "$(date '+%Y-%m-%d %H:%M:%S')" >.team/events.log; rm -f "$GH_RUNS"; reset_log; nwatch
check "029: a nightly result is no team event: a stall is still told" grep -q ' lead - STALLED .*T-172 CHANGES' .team/events.log
cp "$tmp/events.keep" .team/events.log; rm -rf .team/observer/.watchdog
check "029: the role files and PROTOCOL describe the fast gate and the nightly full run" sh -c "grep -qi 'fast gate' .team/roles/lead.md && grep -q 'squad nightly' .team/roles/lead.md && grep -qi 'fast gate' .team/roles/tester.md && grep -qi 'nightly' .team/roles/tester.md && grep -q 'The fast gate and the nightly full run' .team/PROTOCOL.md"
# review findings: two callers at once, a gh that hangs, a gh that fails, a lead that shows a dialog
# the mkdir of uutils 0.2.2 to 0.10.0 (the Rust coreutils of newer Ubuntu releases) looks first and creates after, and it answers "made" for a
# folder that another caller made in between. This stand-in does the same, with a second between the two steps: a run
# that is claimed with mkdir is logged twice here on every system.
mk=$(command -v mkdir)
printf '#!/bin/sh\nif [ $# = 1 ]; then [ ! -e "$1" ] || exit 1; sleep 1; "%s" "$1" 2>/dev/null || [ -d "$1" ]; exit; fi\nexec "%s" "$@"\n' "$mk" "$mk" >"$tmp/bin/mkdir"; chmod +x "$tmp/bin/mkdir"
gh_run 82 failure; reset_log
( export GH_VIEW_SLEEP=2; night ) & ( export GH_VIEW_SLEEP=2; night ) & ( export GH_VIEW_SLEEP=2; nwatch ) & wait   # all three read the run before one of them records it
rm -f "$tmp/bin/mkdir"
check "029: two callers that read the same new run at once log it once" nightly_events "FAIL run=82 " 1
check "029: and the lead and the owner are told once" told 1
quiet() { told 0 && [ "$(grep -c ' lead - NIGHTLY ' .team/events.log)" = "$nev" ]; }   # nobody was told, and no new NIGHTLY event since $nev was read
gh_run 83 failure; reset_log; t0=$(date +%s); nev=$(grep -c ' lead - NIGHTLY ' .team/events.log)
export GH_SLEEP=30 SQUAD_GH_LIMIT=1; night; nwatch; unset GH_SLEEP SQUAD_GH_LIMIT
check "029: a gh that hangs is stopped at the limit: squad nightly says so and exits 0, and the watch goes on" sh -c "[ $nrc = 0 ] && [ $(( $(date +%s) - t0 )) -lt 25 ] && grep -q 'no answer in 1 s' '$tmp/nout'"
check "029: and nothing is logged, and nobody is told" quiet
check "029: and no gh is left running" refuses pgrep -f "$tmp/bin/gh"
for m in fail garbage ratelimit; do
  reset_log; export GH_MODE=$m; night; nwatch; unset GH_MODE
  case "$m" in fail) want='gh could not list the runs of nightly.yml' ;; garbage) want='not a list of runs' ;; *) want='API rate limit exceeded' ;; esac
  check "029: gh answers with '$m': squad nightly says so and exits 0" sh -c "[ $nrc = 0 ] && grep -q '$want' '$tmp/nout'"
  check "029: gh answers with '$m': the watch stays silent" quiet
done
reset_log; nwatch
check "029: after those failures the watch still reads the run when gh answers again" nightly_events "FAIL run=83 " 1
gh_run 84 failure; reset_log
SQUAD_NIGHTLY_POLL=0 MOCK_AGENTS="$ag28" MOCK_PANE_TEXT=$(cat "$longq") "$squad" watch --once >/dev/null 2>&1 || true
check "029: a failed night while the lead shows a dialog: nothing is typed into the lead; the event and the owner's notification are there" sh -c "! grep -q 'agent prompt lead' '$MOCK_LOG' && grep -q ' lead - NIGHTLY FAIL run=84 ' .team/events.log && [ \$(grep -c 'notification show squad: the nightly run failed' '$MOCK_LOG') = 1 ]"
nwatch; nwatch
check "029: the lead gets the line once when the dialog is gone" told 1
# trial 6: gh errors that are not about authentication; a night with many failed jobs; an old run
for m in notfound noremote badtoken; do
  reset_log; export GH_MODE=$m; night; unset GH_MODE
  case "$m" in notfound) want='HTTP 404: workflow nightly.yml not found' ;; noremote) want='no git remotes found' ;; *) want='HTTP 401: Bad credentials' ;; esac
  if [ "$m" = badtoken ]; then check "trial 6: a gh error about authentication gets the hint (see: gh auth status)" sh -c "grep -q '$want' '$tmp/nout' && grep -q 'gh auth status' '$tmp/nout'"
  else check "trial 6: gh answers with '$m': the error is shown with no hint about authentication" sh -c "[ $nrc = 0 ] && grep -q '$want' '$tmp/nout' && ! grep -q 'gh auth status' '$tmp/nout'"; fi
done
{ printf '{"jobs":['; for k in 1 2 3 4 5 6 7 8; do printf '{"name":"job%s","conclusion":"failure","url":"https://github.test/job/%s"},' "$k" "$k"; done; printf '{"name":"unit","conclusion":"success","url":"https://github.test/job/9"}]}\n'; } >"$GH_JOBS"
first5='8 failed jobs: job1 https://github.test/job/1; job2 https://github.test/job/2; job3 https://github.test/job/3; job4 https://github.test/job/4; job5 https://github.test/job/5; and 3 more: https://github.test/o/r/actions/runs/85'
gh_run 85 failure completed "$(jq -nr 'now | todate')"; reset_log; night
check "trial 6: squad nightly still prints every failed job" test "$(grep -c '^  failed: job' "$tmp/nout")" = 8
check "trial 6: the NIGHTLY event carries the number of failed jobs, the first 5 and the run for the others" sh -c "grep -q ' lead - NIGHTLY FAIL run=85 .* failed: $first5\$' .team/events.log && ! grep ' NIGHTLY FAIL run=85 ' .team/events.log | grep -q job6"
check "trial 6: the lead's line carries the same short list" sh -c "grep -q 'agent prompt lead \[squad\] The nightly run.*$first5\. ' '$MOCK_LOG' && ! grep 'agent prompt lead' '$MOCK_LOG' | grep -q job6"
check "trial 6: a run of today gets no remark on its age" sh -c "! grep -q 'days old' '$tmp/nout' && ! grep -q 'days old' '$MOCK_LOG'"
gh_run 86 failure completed "$(jq -nr 'now - 259200 | todate')"; reset_log; night
check "trial 6: a run that is 3 days old is printed with its age" grep -q '(3 days old: the schedule may not be running)  FAIL' "$tmp/nout"
check "trial 6: and the lead's line names that age; the event has no new field" sh -c "grep -q 'agent prompt lead \[squad\] The nightly run of .*(3 days old: the schedule may not be running)' '$MOCK_LOG' && ! grep -q 'NIGHTLY .*days old' .team/events.log"
check "029: the README says that GitHub starts a scheduled workflow only from the default branch, and that the workflow prints the tested commit" sh -c "grep -q 'only from the default branch' '$here/../README.md' && grep -q 'tested commit' '$here/../README.md' && ! grep -q -- '--branch' '$here/../README.md'"
check "029: the README lists the command, the setting and a workflow example" sh -c "grep -q 'squad nightly' '$here/../README.md' && grep -q 'nightly_workflow' '$here/../README.md' && grep -q 'schedule:' '$here/../README.md'"
check "029: the usage text lists squad nightly" sh -c "'$squad' help 2>&1 | grep -q 'squad nightly'"
# ---- 030 · a notice from a sandbox reaches the lead; DONE needs the cheap checks; a seat with no MCP servers; the mutex ----
export SQUAD_HEAVY_POLL=1 SQUAD_HEAVY_DIR="$tmp/heavy"
unset MOCK_WS MOCK_PANES
cd "$tmp"; "$squad" new t30 >/dev/null 2>&1; cd t30; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat rev codex reviewer dev-a\nseat tester claude tester -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
check "030: with no seat_mcp line a Claude seat starts as before (no MCP option)" sh -c "grep -q '^herdr agent start dev-a ' '$MOCK_LOG' && ! grep -q -- '--strict-mcp-config\|--mcp-config' '$MOCK_LOG'"
N30=.team/observer/.notices
ag30='{"result":{"agents":[{"name":"lead","agent_status":"idle"},{"name":"dev-a","agent_status":"working"},{"name":"dev-b","agent_status":"working"},{"name":"rev","agent_status":"working"},{"name":"tester","agent_status":"working"}]}}'
tick30() { MOCK_AGENTS=$ag30 MOCK_PANE_TEXT=$'Claude Code\n❯ ' "$squad" watch --once >/dev/null 2>&1 || true; }
sent30() { [ "$(grep -c "agent prompt lead \[squad\] $1 finished $2: $3" "$MOCK_LOG")" = "$4" ]; }   # <seat> <task> <status> <times the lead got the notice>
# the real case: a Codex reviewer ran "cat > report && squad done" as one command, so it ran in Codex's sandbox, where every herdr call fails
printf 'x\n' >.team/reports/T-1-review-1.md; : >.team/seats/lead.owner-wait   # a record of a dialog of the lead: with no herdr it proves nothing
reset_log; drc=0; MOCK_DOWN=1 "$squad" "done" rev T-1 CHANGES >"$tmp/dout" 2>&1 || drc=$?
rm -f .team/seats/lead.owner-wait
check "030: squad done with no herdr in reach exits 0 and says that the lead was not reached and that squad watch sends the notice" sh -c "[ $drc = 0 ] && grep -q '^not sent: lead could not be reached from here' '$tmp/dout' && grep -q 'squad watch sends your notice to lead: \[squad\] rev finished T-1: CHANGES' '$tmp/dout'"
check "030: it does not say that the lead shows a dialog, and it does not say 'told'" sh -c "! grep -q 'shows a dialog\|^told ' '$tmp/dout'"
check "030: the event is logged once, and the notice is kept as not sent" sh -c "[ \$(grep -c ' rev T-1 CHANGES ' .team/events.log) = 1 ] && test -f $N30/T-1.rev -a -e $N30/.unsent-T-1.rev"
reset_log; tick30; tick30
check "030: squad watch sends that notice to the lead at its next tick, once" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] rev finished T-1: CHANGES' '$MOCK_LOG') = 1 ] && test ! -e $N30/.unsent-T-1.rev -a -f $N30/T-1.rev"
check "030: and it is the plain notice, not a second sending" refuses grep -q 'Sent again' "$MOCK_LOG"
printf 'x\n' >.team/reports/T-1b-review-1.md
reset_log; drc=0; MOCK_AGENTS=$ag30 MOCK_PANE_TEXT=$'Claude Code\n❯ ' MOCK_FAIL_PROMPT=lead "$squad" "done" rev T-1b APPROVE >"$tmp/dout" 2>&1 || drc=$?
check "030: a send that herdr refuses (no dialog) is kept as not sent too, and squad done exits 0" sh -c "[ $drc = 0 ] && grep -q '^not sent: lead could not be reached from here' '$tmp/dout' && test -e $N30/.unsent-T-1b.rev && grep -q ' rev T-1b APPROVE ' .team/events.log"
reset_log; tick30; tick30
check "030: and the watch sends it once" sent30 rev T-1b APPROVE 1
reset_log; drc=0; MOCK_AGENTS=$ag30 MOCK_PANE_TEXT=$'Claude Code\n❯ ' "$squad" "done" rev T-1 CHANGES >"$tmp/dout" 2>&1 || drc=$?
check "030: with herdr in reach squad done tells the lead at once, as before" sh -c "[ $drc = 0 ] && grep -q '^told lead: ' '$tmp/dout' && test ! -e $N30/.unsent-T-1.rev"
check "030: and the lead got it once" sent30 rev T-1 CHANGES 1
# done_check: a dev's DONE needs a passed squad heavy run of each check on the task's commit
DA30="$tmp/t30-team/dev-a"
commit30() { echo "$1" >>"$DA30/f.txt" && git -C "$DA30" add f.txt && git -C "$DA30" commit -qm "T-2 $1"; }
done30() { drc=0; MOCK_AGENTS=$ag30 MOCK_PANE_TEXT=$'Claude Code\n❯ ' "$squad" "done" "$@" >"$tmp/dout" 2>&1 || drc=$?; }
dones30() { grep -c " dev-a T-2 DONE" .team/events.log || true; }
git -C "$DA30" switch -q -c task/T-2 team/integration; commit30 one
done30 dev-a T-2 DONE
check "030: with no done_check line a dev's DONE is taken as before" sh -c "[ $drc = 0 ] && [ $(dones30) = 1 ]"
K30="$tmp/knip30"   # the second check passes only while this file is there
printf 'done_check echo    unit   # the unit tests\ndone_check test -f %s\n' "$K30" >>.team/team.conf
h30=$(git -C "$DA30" rev-parse --short=7 HEAD)
hv30() { "$squad" heavy "$@" >/dev/null 2>&1 || true; }
done30 dev-a T-2 DONE
check "030: with done_check lines a DONE with no run is refused, and no event is logged" sh -c "[ $drc != 0 ] && grep -q 'DONE refused' '$tmp/dout' && [ $(dones30) = 1 ]"
check "030: the refusal names each missing check as the command to run (runs of spaces as one), and the commit" sh -c "grep -qx '  squad heavy dev-a T-2 -- echo unit' '$tmp/dout' && grep -qx '  squad heavy dev-a T-2 -- test -f $K30' '$tmp/dout' && grep -q 'on its commit $h30\.' '$tmp/dout'"
hv30 dev-a T-2 -- echo unit
hv30 dev-a T-2 -- test -f "$K30"   # a failed run: the file is not there yet
: >"$K30"
hv30 dev-a T-9 -- test -f "$K30"   # a passed run for another task
hv30 dev-b T-2 -- test -f "$K30"   # a passed run of another seat
done30 dev-a T-2 DONE
check "030: a passed run counts for its check; a failed run, a run for another task and a run of another seat do not" sh -c "[ $drc != 0 ] && grep -qx '  squad heavy dev-a T-2 -- test -f $K30' '$tmp/dout' && ! grep -q -- '-- echo unit' '$tmp/dout' && grep -q '1 check(s)' '$tmp/dout'"
done30 dev-a T-2 BLOCKED
check "030: BLOCKED is not held by done_check" sh -c "[ $drc = 0 ] && grep -q ' dev-a T-2 BLOCKED' .team/events.log"
done30 tester T-2 PASS
check "030: the tester's PASS is not held by done_check" sh -c "[ $drc = 0 ] && grep -q ' tester T-2 PASS' .team/events.log"
hv30 dev-a T-2 -- test -f "$K30"
commit30 two
done30 dev-a T-2 DONE
check "030: after a new commit the runs on the older commit do not count: both checks are named again" sh -c "[ $drc != 0 ] && grep -q '2 check(s)' '$tmp/dout' && [ $(dones30) = 1 ]"
# a part of a check is not the check: only the whole command counts, and never a --sample run
unit30() { grep -qx '  squad heavy dev-a T-2 -- echo unit' "$tmp/dout"; }   # the refusal still names the unit check
hv30 dev-a T-2 -- echo unit extra; done30 dev-a T-2 DONE
check "030: a narrowed run (the check's command with one more argument) does not count" unit30
hv30 dev-a T-2 -- sh -c 'true # echo unit'; done30 dev-a T-2 DONE
check "030: a command that only contains the check's text does not count" unit30
hv30 dev-a T-2 -- echo a HEAVY_START sha=x limit=1m echo unit; done30 dev-a T-2 DONE
check "030: a command that carries the words of a start event before the check's text does not count" unit30
hv30 dev-a T-2 -- bash -c echo unit; done30 dev-a T-2 DONE
check "030: one run of bash -c with the check's words is not a batch step and does not count" unit30
hv30 dev-a T-2 --sample -- echo part '{shard}'
s30=$(sed -n 's/.* dev-a T-2 HEAVY_START .* sample=[^ ]* in=[^ ]* //p' .team/events.log | tail -1)   # that run's command, as logged: echo part <k>/<n>
echo "done_check $s30" >>.team/team.conf
printf 'echo unit\ntest -f %s\n' "$K30" >"$tmp/checks30"
hv30 dev-a T-2 --batch "$tmp/checks30"
done30 dev-a T-2 DONE
check "030: a --sample run does not count, also when its command is the check's text; the steps of a batch count" sh -c "[ -n '$s30' ] && [ $drc != 0 ] && grep -q '1 check(s)' '$tmp/dout' && grep -qx '  squad heavy dev-a T-2 -- $s30' '$tmp/dout' && [ $(dones30) = 1 ]"
# shellcheck disable=SC2086  # the logged command, split into its words
hv30 dev-a T-2 -- $s30
done30 dev-a T-2 DONE
check "030: with a passed whole run of each check on the task's commit DONE is taken" sh -c "[ $drc = 0 ] && [ $(dones30) = 2 ]"
check "030: a done_check line with no text is refused" sh -c "cp .team/team.conf '$tmp/conf30' && echo 'done_check' >>.team/team.conf && ! '$squad' status >/dev/null 2>&1; rc=\$?; cp '$tmp/conf30' .team/team.conf; exit \$rc"
bad30() { local rc=0; printf 'done_check %s\n' "$1" >>.team/team.conf; "$squad" status >"$tmp/dout" 2>&1 || rc=$?; cp "$tmp/conf30" .team/team.conf; [ "$rc" != 0 ] && grep -q "done_check.*script" "$tmp/dout"; }   # <text>: team.conf with it is refused, with the advice
for t30 in "echo 'a b'" 'echo "a b"' 'yarn lint && yarn knip' 'yarn lint; yarn knip' 'yarn knip | tail -5'; do
  check "030: a done_check text that a logged command can never equal is refused at load: $t30" bad30 "$t30"
done
# a notice that squad done replaces while the watch sends its older text: the newer one is still not sent, so its marker stays
printf '%s %s rev CHANGES T-4\n[squad] rev finished T-4: CHANGES (the older report)\n' "$(date +%s)" "$(wc -l <.team/events.log | tr -d ' ')" >"$N30/T-4.rev"; : >"$N30/.unsent-T-4.rev"
printf '%s %s rev CHANGES T-4\n[squad] rev finished T-4: CHANGES (the newer report)\n' "$(date +%s)" "$(wc -l <.team/events.log | tr -d ' ')" >"$tmp/newer30"
reset_log; rm -f "$tmp/once30"
MOCK_ON_PROMPT="[ -e '$tmp/once30' ] || { : >'$tmp/once30'; cp '$tmp/newer30' '$tmp/t30/$N30/T-4.rev'; : >'$tmp/t30/$N30/.unsent-T-4.rev'; }" tick30
check "030: a notice replaced during the watch's send keeps its not-sent marker" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] rev finished T-4: CHANGES (the older report)' '$MOCK_LOG') = 1 ] && test -e $N30/.unsent-T-4.rev"
tick30; tick30
check "030: and the next tick sends the newer text, once" sh -c "[ \$(grep -c 'agent prompt lead \[squad\] rev finished T-4: CHANGES (the newer report)' '$MOCK_LOG') = 1 ] && test ! -e $N30/.unsent-T-4.rev"
rm -f "$N30"/T-4.rev "$N30"/.*-T-4.rev
# seat_mcp: a Claude seat that starts with no MCP server (the options are checked on the real CLI by hand: ticket 030)
mcp30() { grep -qF -- " --strict-mcp-config --mcp-config $tmp/t30/.team/seats/no-mcp.json --settings " < <(grep "^herdr agent start $1 " "$MOCK_LOG"); }   # <seat>: it starts with squad's empty MCP list
up30() { cp "$tmp/conf30" .team/team.conf; printf '%s\n' "$1" >>.team/team.conf; reset_log; "$squad" up >/dev/null 2>&1; }       # <a seat_mcp line>
up30 'seat_mcp none' || true
check "030: seat_mcp none: every Claude seat starts with --strict-mcp-config and squad's --mcp-config file" bash -c "$(declare -f mcp30); MOCK_LOG='$MOCK_LOG' tmp='$tmp'; mcp30 lead && mcp30 dev-a && mcp30 dev-b && mcp30 tester"
check "030: the file that --mcp-config names holds an empty server list" jq -e '.mcpServers == {}' .team/seats/no-mcp.json
check "030: a Codex seat is not changed by seat_mcp" sh -c "grep -q '^herdr agent start rev ' '$MOCK_LOG' && ! grep '^herdr agent start rev ' '$MOCK_LOG' | grep -q -- 'mcp-config'"
up30 'seat_mcp none tester dev-b' || true
check "030: seat_mcp none <seats>: only the named seats start with no MCP server" bash -c "$(declare -f mcp30); MOCK_LOG='$MOCK_LOG' tmp='$tmp'; mcp30 tester && mcp30 dev-b && ! mcp30 lead && ! mcp30 dev-a && [ \$(grep -c -- '--strict-mcp-config' '$MOCK_LOG') = 2 ]"
up30 'seat_mcp inherit' || true
check "030: seat_mcp inherit starts every seat as before" sh -c "grep -q '^herdr agent start dev-a ' '$MOCK_LOG' && ! grep -q -- 'mcp-config' '$MOCK_LOG'"
check "030: seat_mcp with another word is refused" refuses up30 'seat_mcp off'
check "030: seat_mcp none with a name that is no seat is refused" refuses up30 'seat_mcp none nobody'
cp "$tmp/conf30" .team/team.conf
# the role files
own30='Run `squad done` as its own command: joined to another command'
check "030: the role files and PROTOCOL say: run squad done as its own command" sh -c "for f in roles/reviewer.md roles/dev.md roles/tester.md PROTOCOL.md; do grep -qF '$own30' .team/\$f || exit 1; done"
check "030: the dev role says: run the team's done_check commands on your last commit before DONE" grep -qF "Before DONE, run the team's \`done_check\` commands on your last commit" .team/roles/dev.md
check "030: the README lists done_check and seat_mcp, and says that Codex seats are not affected" sh -c "grep -q '^- \*\*done_check\*\*' '$here/../README.md' && grep -q '^- \*\*seat_mcp\*\*' '$here/../README.md' && grep -q 'Codex seats are not affected' '$here/../README.md'"
# the mutex: with the mkdir of uutils 0.2.2 to 0.10.0 (the stand-in of ticket 029: it looks, waits a second, creates, and answers "made" for a
# folder that another caller made in between) a mutex that is claimed with mkdir is held by every caller at once
mk=$(command -v mkdir)
printf '#!/bin/sh\nif [ $# = 1 ]; then [ ! -e "$1" ] || exit 1; sleep 1; "%s" "$1" 2>/dev/null || [ -d "$1" ]; exit; fi\nexec "%s" "$@"\n' "$mk" "$mk" >"$tmp/bin/mkdir"; chmod +x "$tmp/bin/mkdir"
rm -f "$tmp"/frc30.*
for k in 1 2 3; do ( rc=0; MOCK_AGENTS=$ag30 "$squad" feedback "note $k" >/dev/null 2>&1 || rc=$?; echo "$rc" >"$tmp/frc30.$k" ) & done; wait
rm -f "$tmp/bin/mkdir"
check "030: three callers of one mutex at once: each one ends well" test "$(cat "$tmp"/frc30.* | tr -d '\n')" = 000
check "030: and each one held it alone: three feedback entries with three numbers" test "$(sed -n 's/^## \(F-[0-9]*\) · .*/\1/p' .team/FEEDBACK.md | sort -u | tr '\n' ' ')" = "F-1 F-2 F-3 "
check "030: the mutex is free after them" test ! -e .team/.feedback.lock
mkdir .team/.feedback.lock
check "030: a lock folder of an older squad at the same path is a held mutex" sh -c "SQUAD_MUTEX_TRIES=3 '$squad' feedback 'x' 2>&1 | grep -q 'cannot create the lock'"
touch -t 202601010000 .team/.feedback.lock
check "030: and when it is older than a minute it is left over from a crash: the next caller takes it" sh -c "'$squad' feedback 'after a stale lock' >/dev/null 2>&1 && grep -q 'after a stale lock' .team/FEEDBACK.md && test ! -e .team/.feedback.lock"
rm -rf .team/.feedback.lock; : >.team/.feedback.lock; touch -t 202601010000 .team/.feedback.lock
check "030: a stale lock file is taken the same way" sh -c "'$squad' feedback 'after a stale file' >/dev/null 2>&1 && grep -q 'after a stale file' .team/FEEDBACK.md && test ! -e .team/.feedback.lock"

# ---- 033 · one dev per task; a sent-back task is reviewed again; the observer rests when nothing happened ----------
cd "$tmp"; "$squad" new p33 >/dev/null 2>&1; cd p33; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat rev claude reviewer dev-a,dev-b\nseat tester claude tester -\nseat observer claude observer -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
e33() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>.team/events.log; }   # <seat> <task> <EVENT...>
d33() { MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch "$@" 2>&1 || true; }   # its messages
# one dev per task (the live team, 22 Nov 2026: T-180 went to dev-c and 80 s later to dev-a)
e33 dev-a T-331 DISPATCH round=1; reset_log; rm -f "$tmp/state"
check "033: a task that one dev holds is refused for another dev, and the message names the holder" sh -c "MOCK_DYNAMIC=1 '$squad' dispatch dev-b T-331 2>&1 | grep -q 'T-331 is with dev-a'"
check "033: the refused dispatch exits with an error and types nothing" sh -c "! MOCK_DYNAMIC=1 '$squad' dispatch dev-b T-331 >/dev/null 2>&1 && ! grep -q 'agent prompt dev-b' '$MOCK_LOG'"
check "033: the holder itself gets its task again" refuses grep -q 'is with' <<<"$(d33 dev-a T-331)"
check "033: the tester gets a task that a dev holds" refuses grep -q 'is with' <<<"$(d33 tester T-331)"
e33 dev-a T-331 DONE report=T-331-dev.md
check "033: after the holder's DONE another dev takes the next round" refuses grep -q 'is with' <<<"$(d33 dev-b T-331)"
e33 dev-a T-332 DISPATCH_QUEUED waits for dev-a to be free
check "033: a task that waits in one dev's queue is refused for another dev" grep -q 'T-332 is with dev-a' <<<"$(d33 dev-b T-332)"
e33 dev-a T-332 DISPATCH_FAILED not at its prompt
check "033: a queued dispatch that failed holds nothing" refuses grep -q 'is with' <<<"$(d33 dev-b T-332)"
e33 dev-a T-333 DISPATCH round=1; e33 dev-a T-333 DISPATCH_NOT_STARTED no running turn in 20s
check "033: a dispatch that did not start holds nothing" refuses grep -q 'is with' <<<"$(d33 dev-b T-333)"
e33 dev-a T-334 DISPATCH round=1; e33 lead T-334 WITHDRAWN
check "033: a withdrawn task is held by nobody" refuses grep -q 'is with' <<<"$(d33 dev-b T-334)"
e33 dev-a T-335 DISPATCH round=1; e33 dev-a T-335 DISPATCH_QUEUED waits for dev-a to be free; e33 dev-a T-335 DISPATCH_DROPPED "already sent or done"
check "033: a dropped second copy does not free the task (the dev still works on the first)" grep -q 'T-335 is with dev-a' <<<"$(d33 dev-b T-335)"
# review of 033: a direct send that failed holds nothing; a line of an older squad (no date) counts; a refused --reassign moves nothing
e33 dev-a T-336 DISPATCH round=1; e33 dev-a T-336 DISPATCH_FAILED could not send
check "033: a direct send that failed holds nothing" refuses grep -q 'is with' <<<"$(d33 dev-b T-336)"
e33 dev-a T-337 DISPATCH round=1; e33 dev-a T-337 DISPATCH_QUEUED waits for dev-a to be free; e33 dev-a T-337 DISPATCH_FAILED not at its prompt
check "033: a failed queued second copy does not free the first" grep -q 'T-337 is with dev-a' <<<"$(d33 dev-b T-337)"
printf '10:00:00 dev-a T-338 DISPATCH\n' >>.team/events.log
check "033: a dispatch line of an older squad (no date) holds the task" grep -q 'T-338 is with dev-a' <<<"$(d33 dev-b T-338)"
e33 dev-a T-339 DISPATCH round=1; printf 'x\n' >.team/reports/T-339-contract.md
for r in 1 2 3 4 5; do printf 'VERDICT: CHANGES\n' >".team/reports/T-339-review-$r.md"; printf '%s rev T-339 CHANGES x\n%s dev-a T-339 DONE x\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log; done
d33 dev-b T-339 --reassign >/dev/null
check "033: a --reassign that is refused for another reason moves nothing" sh -c "! grep -q ' T-339 REASSIGNED' .team/events.log"
e33 dev-b T-346 DISPATCH round=1; rm -f "$tmp/state"
out33=$(d33 dev-a T-346 --reassign)
check "033: --reassign is accepted" refuses grep -q 'is with' <<<"$out33"
check "033: --reassign logs REASSIGNED with both seats" grep -q ' lead T-346 REASSIGNED dev-b -> dev-a$' .team/events.log
check "033: after --reassign the old holder is refused without --reassign" grep -q 'T-346 is with dev-a' <<<"$(d33 dev-b T-346)"
e33 dev-b T-350 DISPATCH round=1; printf 'x\n' >.team/reports/T-350-contract.md; echo working >"$tmp/state"
MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=60 "$squad" dispatch dev-a T-350 --reassign >/dev/null 2>&1 || true
check "033: a --reassign to a busy dev logs REASSIGNED, then DISPATCH_QUEUED" sh -c "grep -E ' T-350 (REASSIGNED|DISPATCH_QUEUED)' .team/events.log | awk '{print \$5}' | tr '\n' ' ' | grep -qx 'REASSIGNED DISPATCH_QUEUED '"
check "033: the queued request does not carry --reassign" sh -c "! grep -qa -- '--reassign' .team/seats/dev-a.pending/*T-350"
pkill -f 'dispatch dev-a T-350' 2>/dev/null || true; rm -f .team/seats/dev-a.pending/*T-350 .team/seats/dev-a.dispatching; echo idle >"$tmp/state"
# review 2 of 033: a reassignment whose send failed gives the task back to the old holder; a queued delivery that squad refuses ends
# with DISPATCH_LOST, so it holds nothing
e33 dev-b T-348 DISPATCH round=1; e33 lead T-348 REASSIGNED "dev-b -> dev-a"; e33 dev-a T-348 DISPATCH round=1; e33 dev-a T-348 DISPATCH_FAILED could not send
check "033: a reassignment whose send failed leaves the task with the old holder" grep -q 'T-348 is with dev-b' <<<"$(d33 dev-c T-348 2>&1; d33 dev-a T-348)"
e33 dev-b T-349 DISPATCH round=1; e33 lead T-349 REASSIGNED "dev-b -> dev-a"; e33 dev-a T-349 DISPATCH round=1; e33 dev-a T-349 DONE report=T-349-dev.md
check "033: once the new dev reports, the old holder holds nothing" refuses grep -q 'is with' <<<"$(d33 dev-b T-349)"
printf 'x\n' >.team/reports/T-347-contract.md; e33 dev-a T-347 DONE; echo working >"$tmp/state"
MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-347 >/dev/null 2>&1 || true
for r in 1 2 3 4 5; do printf 'VERDICT: CHANGES\n' >".team/reports/T-347-review-$r.md"; printf '%s rev T-347 CHANGES x\n%s dev-a T-347 DONE x\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log; done
echo idle >"$tmp/state"
k=0; until grep -q ' dev-a T-347 DISPATCH_LOST' .team/events.log || [ $k -ge 100 ]; do sleep 0.1; k=$((k + 1)); done
check "033: a queued delivery that squad refuses ends with DISPATCH_LOST and holds nothing" sh -c "grep -q ' dev-a T-347 DISPATCH_LOST queued dispatch refused' .team/events.log && ! grep -q ' dev-a T-347 DISPATCH round' .team/events.log"

# a task sent back from a failed candidate needs the reviewer's APPROVE of its current commit (the live team: T-182, batches 119 and 121)
I33="$tmp/p33-team/integration"; DA33="$tmp/p33-team/dev-a"
t33() { # <task> <file text>: one more commit on the task's branch, DONE, and the lead's APPROVE of that commit
  git -C "$DA33" switch -q "task/$1" 2>/dev/null || git -C "$DA33" switch -q -c "task/$1" team/integration
  echo "$2" >"$DA33/$1.txt" && git -C "$DA33" add "$1.txt" && git -C "$DA33" commit -qm "$1 $2"
  e33 dev-a "$1" DISPATCH round=1; e33 dev-a "$1" DONE
  printf 'x\n' >".team/reports/$1-review-1.md"; evid "$1"; "$squad" "done" lead "$1" APPROVE >/dev/null 2>&1 || true
}
c33() { # <n> <task...>: build CANDIDATE-<n>; its messages
  printf '# CANDIDATE-%s\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | the suite passes |\n' "$1" >".team/tasks/CANDIDATE-$1.md"; printf 'true\n' >".team/tasks/CANDIDATE-$1.checks"
  local n=$1; shift; "$squad" candidate "CANDIDATE-$n" "$@" 2>&1
}
t33 T-341 one; t33 T-342 one
check "033: a task that was never sent back needs no reviewer verdict (as before)" c33 1 T-342
e33 lead T-341 SENT_BACK from=CANDIDATE-0
t33 T-341 fix
out33=$(c33 2 T-341 || true)
check "033: a sent-back task with no reviewer APPROVE of its commit is refused for a candidate" grep -q 'T-341 was sent back from CANDIDATE-0' <<<"$out33"
check "033: the refusal names the reviewer seat to dispatch" grep -q 'squad dispatch rev T-341' <<<"$out33"
check "033: the refused candidate used no number" test ! -e .team/candidates/CANDIDATE-2
e33 rev T-341 APPROVE report=T-341-review-2.md head=0000000000000000000000000000000000000000
check "033: a reviewer APPROVE of another commit does not count" refuses c33 2 T-341
e33 rev T-341 APPROVE report=T-341-review-2.md "head=$(git -C "$I33" rev-parse task/T-341)"
e33 rev T-341 CHANGES report=T-341-review-3.md "head=$(git -C "$I33" rev-parse task/T-341)"
check "033: a later reviewer CHANGES of the same commit cancels its APPROVE" refuses c33 2 T-341
e33 rev T-341 APPROVE report=T-341-review-2.md "head=$(git -C "$I33" rev-parse task/T-341)"
check "033: with the reviewer's APPROVE of the current commit the candidate is built" c33 2 T-341
# review of 033: the tester's FAIL that names a task is a send-back mark too (no --from rebuild needed); a second send-back needs a new
# review; a merge clears the mark
t33 T-344 one; e33 tester CANDIDATE-7 FAIL report=CANDIDATE-7-test.md; e33 tester CANDIDATE-7 CANDIDATE_FAIL task=T-344; t33 T-344 fix
check "033: after the tester names a task in a failed candidate, a plain candidate refuses it without a review" grep -q 'T-344 was sent back from CANDIDATE-7' <<<"$(c33 3 T-344 || true)"
e33 rev T-344 APPROVE report=T-344-review-2.md "head=$(git -C "$I33" rev-parse task/T-344)"
e33 lead T-344 SENT_BACK from=CANDIDATE-8
check "033: an APPROVE from before the newest send-back does not count" grep -q 'T-344 was sent back from CANDIDATE-8' <<<"$(c33 3 T-344 || true)"
e33 lead T-344 MERGE abc
evid T-344; "$squad" "done" lead T-344 APPROVE >/dev/null 2>&1 || true   # the merge ended the approval too
check "033: a merge clears the send-back mark" c33 3 T-344
e33 dev-a T-345 DISPATCH round=1; e33 dev-a T-345 BLOCKED report=T-345-dev.md
check "033: a BLOCKED dev holds nothing" refuses grep -q 'is with' <<<"$(d33 dev-b T-345)"
# the dev's DONE on a sent-back task tells the lead to dispatch the reviewer
reset_log; e33 dev-a T-341 DISPATCH round=3
MOCK_AGENTS='{"result":{"agents":[{"name":"lead","agent_status":"idle"}]}}' MOCK_PANE_TEXT='❯ ' "$squad" "done" dev-a T-341 DONE >/dev/null 2>&1 || true
check "033: the DONE notice of a sent-back task tells the lead to dispatch the reviewer" grep -q 'agent prompt lead .*finished T-341: DONE.*sent back from CANDIDATE-0: dispatch tester, then rev on it' "$MOCK_LOG"
# a team with no reviewer seat: the lead's review stays enough
cd "$tmp"; "$squad" new p33b >/dev/null 2>&1; cd p33b; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat tester claude tester -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
I33="$tmp/p33b-team/integration"; DA33="$tmp/p33b-team/dev-a"
t33 T-343 one; e33 lead T-343 SENT_BACK from=CANDIDATE-0; t33 T-343 fix
check "033: with no reviewer seat a sent-back task goes into a candidate on the lead's APPROVE" c33 1 T-343
cd "$tmp/p33"

# the observer makes no timed pass when nothing happened since its last pass (the live team: 43 passes in 14 h with no work event)
O33=.team/observer; mkdir -p $O33
obs33() { reset_log; MOCK_DYNAMIC=1 "$squad" watch --once --observe >/dev/null 2>&1 || true; grep -q 'agent prompt observer Observer pass' "$MOCK_LOG"; }
printf '2026-11-21 09:00:00 dev-a T-351 DISPATCH round=1\n' >.team/events.log; rm -f $O33/.last-pass $O33/.last-marks $O33/.last-work $O33/.pass
check "033: an open task gets the observer's first pass" obs33
echo $(( $(date +%s) - 7200 )) >$O33/.last-pass
check "033: no timed pass when no work event came since the last pass" refuses obs33
printf '2026-11-21 09:30:00 observer - OBSERVE pass=2 20 min\n2026-11-21 09:31:00 dev-a - IDLE no task for 5 min\n2026-11-21 09:32:00 dev-a - SEAT_NO_OPTIONS\n2026-11-21 09:33:00 dev-a T-960 ILLEGAL_TRANSITION unknown from=open event=dev:SEAT_DEAD\n' >>.team/events.log
check "033: the observer's own line and an idle line are no work events" refuses obs33
printf '2026-11-21 09:40:00 dev-a T-351 HEAVY_START sha=abc true\n' >>.team/events.log
check "033: the next work event brings the timed pass back" obs33
echo $(( $(date +%s) - 7200 )) >$O33/.last-pass; rm -f $O33/.last-work
check "033: a team from an older squad (no count on record) keeps its timed pass" obs33

# 039a: squad state, the one reader of events.log (dated and undated lines, one fold per task)
st39() { "$squad" state "$1" 2>&1 | sed -n "s/^$2 //p"; }
e33 dev-a T-390 DISPATCH round=1
check "039a: squad state names the dev that holds a dispatched task" test "$(st39 T-390 holders)" = "dev-a"
e33 dev-a T-390 DONE report=T-390-dev.md
check "039a: a DONE frees the task" test -z "$(st39 T-390 holders)"
printf '10:00:00 dev-b T-391 DISPATCH round=1\n' >>.team/events.log
check "039a: a line from before dates were logged is read in the same place" test "$(st39 T-391 holders)" = "dev-b"
e33 lead T-392 APPROVE head=abc1234
check "039a: squad state gives the lead's newest verdict with its commit" test "$(st39 T-392 lead)" = "APPROVE abc1234"
e33 tester CANDIDATE-7 CANDIDATE_FAIL task=T-393
check "039a: a failed candidate that names the task marks it sent back" sh -c "'$squad' state T-393 | grep -qE '^sent_back CANDIDATE-7 [0-9]+$'"
e33 lead T-393 MERGE def5678
check "039a: a merge clears the send-back and records the commit" sh -c "'$squad' state T-393 | grep -qx 'sent_back ' && '$squad' state T-393 | grep -qx 'merged def5678'"
check "039a: squad state refuses a task id that is not one" refuses "$squad" state 'T-1;x'
# 039b: the transition table; a synthetic log (the live team's own log stays out of this public repo) with the real flows and one of each defect
fx39="$here/fixtures/ledger.log"
check "039b: the replay reports exactly the planted defects, the unknown event and the history" sh -c "test \"\$('$squad' state --check '$fx39' | grep -v '^COUNT' | awk '{print \$1, \$3, \$4, \$5}' | tr '\n' ';')\" = 'HISTORY T-916 new dev:DONE;ILLEGAL T-912 merged dev:DISPATCH;ILLEGAL T-913 new dev:DONE;ILLEGAL T-914 built lead:MERGE;UNKNOWN T-915 open dev:DONE_SWITCH;ILLEGAL T-923 blocked lead:MERGE;ILLEGAL T-924 blocked tester:FAIL;ILLEGAL T-925 changes lead:MERGE;ILLEGAL T-926 merged dev:DONE;ILLEGAL T-927 merged tester:FAIL;'"
cp .team/events.log "$tmp/ev39"; cp "$fx39" .team/events.log
check "039b: squad state gives the state from the table" sh -c "test \"\$(st39() { '$squad' state \$1 | sed -n 's/^state //p'; }; echo \$(st39 T-901) \$(st39 T-902) \$(st39 T-903))\" = 'merged merged changes'"
cp "$tmp/ev39" .team/events.log
mkdir -p .team/reports; printf 'x\n' >.team/reports/T-931-test.md
TEAM_ROLE=tester "$squad" "done" tester T-931 FAIL >/dev/null 2>&1 || true
check "039b: warn mode: a FAIL the table does not allow is written and gets an ILLEGAL_TRANSITION line" sh -c "grep -q ' tester T-931 FAIL' .team/events.log && grep -q ' tester T-931 ILLEGAL_TRANSITION illegal from=new event=tester:FAIL' .team/events.log"
e33 dev-a T-932 DISPATCH round=1
check "039b: an allowed event gets no warning" refuses grep -q ' T-932 ILLEGAL_TRANSITION' .team/events.log
# 039b: a warning is not the seat's next event: the failure that follows it still closes the dispatch
d39() { printf '2026-11-29 10:00:0%s dev-b T-933 %s\n' "$1" "$2" >>.team/events.log; }
d39 1 'DISPATCH round=1'; d39 2 'ILLEGAL_TRANSITION illegal from=merged event=dev:DISPATCH'; d39 3 'DISPATCH_FAILED not at its prompt'
check "039b: a dispatch that failed after a warning is closed" sh -c "'$squad' state T-933 | grep -qx 'open 0'"
raw39() {   # <file>: the line of each awk program that gets events.log (its last file, its input, or a pipe from it) and does not start with the ledger
  awk '/events\.log/ && /\|[ ]*(DONE_CHECK=[^ ]* )?awk / && !/LEDGER_AWK/ && !/awk [^|]*events\.log.*\|/ { print NR; next }
    /awk / { start = NR; led = /LEDGER_AWK/ }
    /[^ ]'\'' ?(\\$|<?"\$(TEAM_DIR|\{1:-\$TEAM_DIR)\/events\.log)/ && /events\.log/ && !led { print start }' "$1"; }
# 039b (review): the flows squad and its roles make are in the table; squad state agrees with them
cp .team/events.log "$tmp/ev39c"
fl39() { : >.team/events.log; local l n=10; for l in "$@"; do n=$((n + 1)); printf '2026-11-29 10:00:%s %s\n' "$n" "$l" >>.team/events.log; done; }   # <line...>: a log of its own
bad39() { "$squad" state --check | grep -v '^COUNT' | awk '{ print $1, $4, $5 }' | tr '\n' ';'; }
of39() { "$squad" state "$1" | sed -n "s/^$2 //p"; }
miss39=""; for n in $(grep -oE 'log_event "[^"]*" "[^"]*" [A-Z_]+' "$here/../bin/squad" | awk '{ print $NF }' | grep -vE '^(CANDIDATE|PLAN_)' | sort -u) SEAT_DEAD SEAT_LOGIN SEAT_STALLED SEAT_BLOCKED; do grep -qE "^[^ ]+ +[a-z*]+:$n +[^ ]+( [a-z_]+)?\$" "$here/../bin/squad" || miss39="$miss39 $n"; done
check "039b (review): each event squad logs for a task is in the table" test -z "$miss39"
fl39 'dev-a T-1 DISPATCH round=1' 'dev-a T-1 DONE x' 'rev T-1 CHANGES head=a' 'lead T-1 APPROVE head=a' 'lead T-1 MERGE a'
check "039b (review): the lead may overrule a reviewer's CHANGES (roles/lead.md)" test -z "$(bad39)"
fl39 'dev-a T-1 DISPATCH round=1' 'dev-a T-1 DONE x' 'tester T-1 FAIL x' 'lead T-1 APPROVE head=a'
check "039b (review): an APPROVE over a tester's FAIL is illegal" test "$(bad39)" = 'ILLEGAL changes lead:APPROVE;'
fl39 'dev-a T-1 DISPATCH_QUEUED waits' 'lead T-1 REASSIGNED dev-a -> dev-b' 'dev-b T-1 DISPATCH round=1'
check "039b (review): a queued dispatch may be reassigned" test -z "$(bad39)"
fl39 'dev-a T-1 DISPATCH round=1' 'dev-a T-1 DONE x' 'lead T-1 APPROVE head=a' 'dev-a T-1 DISPATCH round=2' 'dev-a T-1 DISPATCH_NOT_STARTED x' 'lead T-1 MERGE a'
check "039b (review): a dispatch that never ran leaves the task as it was" test -z "$(bad39)"
fl39 'dev-a T-1 DISPATCH round=1' 'dev-a T-1 DISPATCH_FAILED x'
check "039b (review): a first dispatch that failed leaves the task new" test "$(of39 T-1 state)" = new
fl39 'dev-a T-1 DISPATCH round=1' 'dev-a T-1 DISPATCH_QUEUED waits' 'dev-a T-1 DISPATCH_FAILED still busy'
check "039b (review): a queued copy that failed leaves the running dispatch" test "$(of39 T-1 state)" = open
fl39 'dev-a T-1 DISPATCH round=1' 'dev-a T-1 DONE x' 'lead T-1 APPROVE head=a' 'dev-a T-1 DISPATCH round=2' 'lead T-1 SENT_BACK from=CANDIDATE-3' 'tester T-1 BLOCKED x'
check "039b (review): a send-back after the dispatch, and a tester's BLOCKED, keep the state" sh -c "test -z '$(bad39)' && test '$(of39 T-1 state)' = open"
fl39 'dev-a T-1 DISPATCH round=2' 'lead CANDIDATE-4 CANDIDATE sha=x tasks=T-9 T-1' 'lead CANDIDATE-5 CANDIDATE sha=x tasks=T-12' 'dev-a T-1 DONE_SWITCH x' 'dev-a T-1 ILLEGAL_TRANSITION unknown'
check "039b (review): squad state prints the round, the batch and the last real event" test "$(of39 T-1 round) $(of39 T-1 batch) $(of39 T-1 last)" = '2 CANDIDATE-4 DONE_SWITCH'
fl39 'dev-a T-1 DISPATCH round=1' 'dev-a T-1 DONE x' 'lead T-1 APPROVE head=a' 'lead T-1 MERGE a' 'dev-a T-1 DISPATCH round=2' 'dev-a T-1 DONE_SWITCH x'; sed -i.bak '1,2s/^2026-11-29 //' .team/events.log
check "039b (review): history ends at the first known move; an unknown event stays unknown" test "$(bad39)" = 'ILLEGAL merged dev:DISPATCH;UNKNOWN open dev:DONE_SWITCH;'
fl39 'dev-a T-1 DISPATCH round=1' 'tester T-1 BLOCKED x' 'dev-a T-1 DISPATCH_NOT_STARTED x'
check "039b (review): a fact between a dispatch and its failure does not hide the failure" test "$(of39 T-1 state)" = new
fl39 'dev-a T-1 DONE x' 'lead T-1 MERGE a'; sed -i.bak '1s/^2026-11-29 //' .team/events.log
check "039b (review): history covers only the event that had no start on record" test "$(bad39)" = 'HISTORY new dev:DONE;ILLEGAL built lead:MERGE;'
cp "$tmp/ev39c" .team/events.log; rm -f .team/events.log.bak
printf '%s\n' "tail -3 \"\$TEAM_DIR/events.log\" | awk '\$3 == s { n++ } END { print n }'" >"$tmp/raw39"
check "039b (review): the parser check finds a raw reader behind a pipe" test "$(raw39 "$tmp/raw39")" = 1
# 039b (verifier): the verdict of a warning is about its own event, also when another seat writes at the same moment
: >"$tmp/late39"; cat >"$tmp/awk39" <<'AWK'
#!/bin/sh
case "$*" in *t=T-939*roles=*) ;; *) exec /usr/bin/awk "$@" ;; esac
if [ -e "$LATE39" ]; then rm -f "$LATE39"; printf '2026-11-29 11:00:00 tester T-939 BLOCKED x\n' >>.team/events.log; fi
exec /usr/bin/awk "$@"
AWK
mkdir -p "$tmp/b39"; mv "$tmp/awk39" "$tmp/b39/awk"; chmod +x "$tmp/b39/awk"
fl39 'dev-a T-938 DISPATCH round=1'; : >.team/reports/T-939-test.md
( export LATE39="$tmp/late39" TEAM_ROLE=tester; PATH="$tmp/b39:$PATH" "$squad" "done" tester T-939 FAIL >/dev/null 2>&1 || true )
check "039b (verifier): an event that arrives meanwhile does not hide the warning" grep -q ' tester T-939 ILLEGAL_TRANSITION illegal from=new event=tester:FAIL' .team/events.log
# the other order: an event that lands after the check and before the write; the warning and the log must agree
: >"$tmp/late39"; cat >"$tmp/b39/awk" <<'AWK'
#!/bin/sh
case "$*" in *t=T-937*roles=*) ;; *) exec /usr/bin/awk "$@" ;; esac
/usr/bin/awk "$@"; rc=$?
if [ -e "$LATE39" ]; then rm -f "$LATE39"; printf '2026-11-29 11:00:00 dev-a T-937 DISPATCH round=2\n' >>.team/events.log; fi
exit $rc
AWK
fl39 'dev-a T-937 DISPATCH round=1' 'dev-a T-937 DONE x'; : >.team/reports/T-937-test.md
( export LATE39="$tmp/late39" TEAM_ROLE=tester; PATH="$tmp/b39:$PATH" "$squad" "done" tester T-937 FAIL >/dev/null 2>&1 || true )
check "039b (CodeRabbit): the race happened: a dispatch came while the event was checked" test ! -e "$tmp/late39" -a "$(grep -c ' T-937 ' .team/events.log)" = 4
check "039b (CodeRabbit): an event is judged at its own place in the log: the warnings and state --check agree" test -z "$(bad39)"
mv .team/events.log "$tmp/ev39n"
check "039b (CodeRabbit): without a log a task is new" test "$(of39 T-1 state)" = new
mkdir .team/events.log
check "039b (CodeRabbit): a log that cannot be read is an error, not an empty answer" refuses "$squad" state T-1
rmdir .team/events.log; mv "$tmp/ev39n" .team/events.log
fl39 'dev-a 1 DISPATCH round=1'
check "039b (CodeRabbit): task 01 is not task 1" test "$(of39 01 open)$(of39 1 open)" = 01
cp .team/team.conf "$tmp/conf39s"; printf 'seat squad claude dev -\n' >>.team/team.conf; fl39 'squad T-1 DISPATCH round=1'
check "039b (CodeRabbit): a dev seat named squad keeps its role" test -z "$(bad39)"
TEAM_ROLE='' "$squad" "done" squad T-1 DONE >/dev/null 2>&1 || true
check "039b (CodeRabbit): and gets no warning" refuses grep -q ILLEGAL_TRANSITION .team/events.log
cp "$tmp/conf39s" .team/team.conf
# 039b (verifier): the synthetic log makes every move of the table; no program behind the ledger reads a field by its number
tbl39() { sed -n "/^LEDGER_AWK='/,/next }'/p; /^TASK_TABLE='/,/^'/p; /^LEDGER_FOLD='/,/return \"illegal\" }'/p" "$here/../bin/squad"; }
unused39=$( eval "$(tbl39)"; { cat "$fx39"; printf '2026-11-23 09:00:00 %s T-929 DISPATCH round=1\n' lead planner critic observer; } | TASK_TABLE=$TASK_TABLE awk -v roles="lead=lead dev-a=dev dev-b=dev rev=reviewer tester=tester planner=planner critic=critic observer=observer" "$LEDGER_AWK$LEDGER_FOLD"'
    { b = (K in st) ? st[K] : "new"; r = (S in role) ? role[S] : "?"; if (step(K, r) == "") { done[b " " r ":" E] = 1; done[b " *:" E] = 1; any[r ":" E] = 1; any["*:" E] = 1 } }
    END { for (k in rows) { n = split(rows[k], q, " ")
      for (i = 1; i <= n; i++) { m = split(q[i], f, "|"); for (j = 1; j < m; j++) if (f[j] == "*" ? !(k in any) : !((f[j] " " k) in done)) print f[j], k } } }' | sort | tr '\n' ';' )
check "039b (verifier): the synthetic log uses every row of the table ($unused39)" test -z "$unused39"
# what it finds: $1 to $9 (also "$(3)", "$ 3") in a program behind the ledger; on a line that names events.log: cut, a pipe to read, a
# read from it, a raw awk; a "} | awk" that closes a block with events.log. It is a help, not a proof: other shapes (a program in
# double quotes or a variable, "< file" with a space, a loop closed on its own line, split with a separator) are for the review.
num39() { awk 'BEGIN { RS = "\001" } { x = $0; while (i = index(x, "\"$LEDGER_AWK")) { x = substr(x, i + 12); j = index(x, "\047"); x = substr(x, j + 1); j = index(x, "\047"); p = substr(x, 1, j - 1); x = substr(x, j + 1)
    gsub(/\$1 == "E"/, "", p); if (match(p, /\$[ (]*[1-9]|split\(\$0, *[a-z]+\)/)) print substr(p, RSTART, 40) } }' "$1"
  grep -nE 'events\.log' "$1" | grep -E '(^|[^a-z])cut -|\| *(while [^|]*read|read) |read [^|]*< ?["<]' | grep -v LEDGER_AWK || true
  awk '/events\.log/ { near = NR } /^ *\} \| awk / && near && NR - near < 15 && !/LEDGER_AWK/ { print NR }' "$1"; }
check "039b (verifier): no field is read by its number behind the ledger, by cut or by read" test -z "$(num39 "$here/../bin/squad")"
sed 's/S == l \&\& K == t \&\& (E == "APPROVE"/$3 == l \&\& $4 == t \&\& (E == "APPROVE"/' "$here/../bin/squad" >"$tmp/num39"; printf '%s\n' 'cut -f5 "$TEAM_DIR/events.log"' 'x=$(awk "$LEDGER_AWK"'"'"'{ print $(3) }'"'"' "$TEAM_DIR/events.log")' 'while read -r a b; do :; done <"$TEAM_DIR/events.log"' >>"$tmp/num39"
sed 's/  } | awk "\$LEDGER_AWK"/  } | awk /' "$here/../bin/squad" >"$tmp/num39b"
check "039b (verifier): and that check finds each of these" test "$(num39 "$tmp/num39" | wc -l | tr -d ' ')/$(num39 "$tmp/num39b" | wc -l | tr -d ' ')" = 4/1
# 039b: one parser: no code outside the ledger reads a field of events.log by its position, or tests its date
check "039b: the date of a log line is tested in one place" test "$(grep -c '\[0-9\]\[0-9\]\[0-9\]\[0-9\]-/' "$here/../bin/squad")" = 1
check "039b: every awk that reads events.log runs the ledger first" test -z "$(raw39 "$here/../bin/squad")"
printf '%s\n' "x=\$(awk '\$3 == s { n++ }" "  END { print n }' \"\$TEAM_DIR/events.log\")" >"$tmp/raw39"
check "039b: and that check finds a raw reader" test "$(raw39 "$tmp/raw39")" = 1
# 039b: the README diagram is the table
check "039b: squad state --diagram prints the table's moves" sh -c "'$squad' state --diagram | grep -qxF '  built --> approved: lead APPROVE [evidence_gate]'"
# 039b (verifier 3): a hand-made line with odd spaces shows its detail once; a move is read by the ledger's own fields
fl39 'dev-a T-1 DISPATCH round=1'; printf '2026-11-29  10:05:00 dev-a T-4 DONE  hdr double\n' >>.team/events.log
r39=$(printf q | "$squad" report --live 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g' | grep 'hdr double' || true)
check "039b (verifier 3): the report shows the detail of a line with odd spaces once" test "$(printf '%s' "$r39" | grep -o 'DONE' | wc -l | tr -d ' ')" = 1
fl39 'dev-a T-1 DISPATCH round=1' 'lead T-1 REASSIGNED dev-a -> dev-b because of the plan' 'dev-b T-1 DISPATCH round=1' 'dev-b T-1 DISPATCH_FAILED x'
check "039b (verifier 3): a move with a reason after it is read right" test "$(of39 T-1 holders)" = dev-a
check "039b (verifier 5): also by the dispatch that asks who has the task" sh -c "'$squad' dispatch dev-b T-1 2>&1 | grep -q 'dev-a'"
# 039b (verifier 4): a warning that lands after a notice is no action of the lead
fl39 'lead T-1 APPROVE head=a' 'dev-a T-1 DONE x' 'lead T-1 ILLEGAL_TRANSITION illegal from=open event=lead:APPROVE'
NT39=.team/observer/.notices; mkdir -p $NT39; printf '%s 2 dev-a DONE T-1\n[squad] dev-a finished T-1: DONE\n' "$(date +%s)" >$NT39/T-1.dev-a; : >$NT39/.unsent-T-1.dev-a
blk39='{"result":{"agents":[{"name":"lead","agent_status":"blocked","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w2:p2"}]}}'
MOCK_AGENTS=$blk39 "$squad" watch --once >/dev/null 2>&1 || true
check "039b (verifier 4): a late warning does not end a notice that the lead did not get" test -f $NT39/T-1.dev-a -a -e $NT39/.unsent-T-1.dev-a
printf '2026-11-29 10:09:00 lead T-1 SEEN\n' >>.team/events.log; MOCK_AGENTS=$blk39 "$squad" watch --once >/dev/null 2>&1 || true
check "039b (verifier 4): the lead's own event does" test ! -e $NT39/T-1.dev-a
# 042 (verifier): every way to a new team
check "042: every shipped preset gives plan required" test "$(for k in default small large; do grep -cx 'plan required' "$here/../presets/$k.conf"; done | tr -d '\n')" = 111
mkdir -p "$XDG_CONFIG_HOME/squad"; mv "$XDG_CONFIG_HOME/squad/team.conf" "$tmp/uconf42" 2>/dev/null || true
n42() { printf '%s\nseat lead claude lead -\nseat dev-a claude dev -\n' "$1" >"$XDG_CONFIG_HOME/squad/team.conf"; rm -rf "$tmp/nn42"; "$squad" new "$tmp/nn42" >/dev/null 2>&1; grep -E '^plan' "$tmp/nn42/.team/team.conf"; }   # <line of the user's default>
check "042: a new team from a default of the user with no plan line has plan required" test "$(n42 '# preset: default')" = "plan required"
check "042: also with upgrade off" test "$(n42 'upgrade off')" = "plan required"
check "042 (CodeRabbit): also when the last line of the default has no newline" test "$(printf 'seat lead claude lead -\nseat dev-a claude dev -\nupgrade off\nsetup' >"$XDG_CONFIG_HOME/squad/team.conf"; rm -rf "$tmp/nn42"; "$squad" new "$tmp/nn42" >/dev/null 2>&1; grep -cxE 'plan required|setup' "$tmp/nn42/.team/team.conf")" = 2
check "042: also with a preset squad does not have" test "$(n42 '# preset: mine')" = "plan required"
check "042: a plan line of the user's default stays" test "$(n42 'plan optional')" = "plan optional"
n42 'upgrade off' >/dev/null; ( cd "$tmp/nn42" && git commit -q --allow-empty -m i 2>/dev/null; mkdir -p .team/reports; printf 'x\n' >.team/reports/T-1-contract.md; "$squad" dispatch dev-a T-1 >"$tmp/o42n" 2>&1 || true )
check "042 (verifier): a team with no planner is told the two ways out, not a command that refuses" sh -c "grep -q 'no planner seat' '$tmp/o42n' && grep -q 'plan optional' '$tmp/o42n' && ! grep -q 'squad plan \"' '$tmp/o42n'"
rm -f "$XDG_CONFIG_HOME/squad/team.conf"; mv "$tmp/uconf42" "$XDG_CONFIG_HOME/squad/team.conf" 2>/dev/null || true
# 042: a guard is a column of the table, and dispatch runs what the table names
check "042: the first dispatch of every role is guarded by the plan in the table" sh -c "test \"\$(awk '/^TASK_TABLE=/ { p = 1 } p && \$2 ~ /:DISPATCH\$/ { n++; if (\$4 == \"plan_gate\") g++ } p && /^.\$/ { exit } END { print (n > 0 && n == g) }' '$here/../bin/squad')\" = 1"
check "042: the diagram shows the guard" sh -c "'$squad' state --diagram | grep -qxF '  new --> open: dev DISPATCH [plan_gate]'"
sed 's/ plan_gate$//' "$here/../bin/squad" >"$tmp/nogate"; chmod +x "$tmp/nogate"; mkdir -p "$tmp/ng/bin"; cp "$tmp/nogate" "$tmp/ng/bin/squad"; cp -R "$here/../presets" "$here/../templates" "$tmp/ng/"
cp .team/team.conf "$tmp/conf42"; printf 'plan required\n' >>.team/team.conf; mv .team/PLAN.md "$tmp/plan42b" 2>/dev/null || true
g42=$("$squad" dispatch dev-a T-942 2>&1 || true); n42=$("$tmp/ng/bin/squad" dispatch dev-a T-942 2>&1 || true)
check "042: dispatch refuses because the table names the guard, and only then" sh -c "printf '%s' \"\$1\" | grep -q 'plan required' && ! printf '%s' \"\$2\" | grep -q 'plan required'" _ "$g42" "$n42"
cp "$tmp/conf42" .team/team.conf; mv "$tmp/plan42b" .team/PLAN.md 2>/dev/null || true; rm -f .team/seats/*.pending/* 2>/dev/null || true
check "039b: the README has exactly that diagram" sh -c "'$squad' state --diagram >'$tmp/dia39'; test -s '$tmp/dia39' && awk '/^stateDiagram-v2/ { p = 1 } p && /^\`\`\`/ { exit } p' '$here/../README.md' | cmp - '$tmp/dia39'"
# ---- 037 · squad metrics: numbers counted by hand on a synthetic log ----------
cd "$tmp"; "$squad" new m37 >/dev/null 2>&1; cd m37; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat tester claude tester -\nseat observer claude observer -\nseat rev codex reviewer dev-a\nseat integration claude critic -\nupgrade off\n' >.team/team.conf
cp "$here/fixtures/metrics.log" .team/events.log
printf 'day1|2026-11-01 00:00:00|2026-11-02 00:00:00\nday2|2026-11-02 00:00:00|2026-11-03 00:00:00\n' >"$tmp/per37"
"$squad" metrics --periods "$tmp/per37" --no-tokens --csv "$tmp/m37.csv" >"$tmp/m37.out" 2>&1 || true
m37() { awk -F, -v m="$1" '$1 == m { print $2 "/" $3 }' "$tmp/m37.csv"; }   # <metric>: day1/day2
check "037: active hours leave out a pause of 30 min or more, and the observer" test "$(m37 active_hours)" = 2.00/0.83
check "037: a task counts as merged once" test "$(m37 tasks_merged)" = 2/1
check "037: merged per active hour" test "$(m37 merged_per_active_hour)" = 1.00/1.20
check "037: dispatch to merge, median and p90, with n" sh -c "test '$(m37 dispatch_to_merge_median_h)|$(m37 dispatch_to_merge_p90_h)|$(m37 dispatch_to_merge_n)' = '1.62/0.67|1.79/0.67|2/1'"
check "037: review rounds and the share sent back" sh -c "test '$(m37 review_rounds_median)|$(m37 sent_back)' = '1.50/1.00|1 of 2/0 of 1'"
check "037: batches that failed, and the median to PASS" sh -c "test '$(m37 failed_batches)|$(m37 batch_pass_median_min)|$(m37 batch_pass_n)' = '0 of 1/1 of 1|10.00/-|1/0'"
check "037: the tester's FAILs per merged task and the alarms per 10" sh -c "test '$(m37 tester_fails_per_merged)|$(m37 alarms_per_10_merged)' = '0.50/0.00|0.00/20.00'"
check "037: a defect counts in the period of its line" test "$(m37 defects_per_merged)" = 0.00/1.00
check "037: the printed table has every number of the CSV" sh -c "cut -d, -f1 '$tmp/m37.csv' | while read -r k; do grep -q \"^\$k \" '$tmp/m37.out' || exit 1; done"
check "037 (review): the CSV names its periods" test "$(head -1 "$tmp/m37.csv")" = metric,day1,day2
check "037 (review): a squad alarm that was renamed still counts, and is no work event" sh -c "sed 's/ STALLED x/ SEAT_STALLED x/' .team/events.log >'$tmp/e37' && cp .team/events.log '$tmp/k37' && cp '$tmp/e37' .team/events.log && '$squad' metrics --periods '$tmp/per37' --no-tokens --csv '$tmp/m37b.csv' >/dev/null && cmp '$tmp/m37.csv' '$tmp/m37b.csv'; r=\$?; cp '$tmp/k37' .team/events.log; exit \$r"
# a log with the odd cases: each line of the expected table would be wrong without its rule
cat >.team/events.log <<'O37'
2026-12-01 09:00:00 dev-a T-R27 DISPATCH round=1
2026-12-01 09:05:00 tester CANDIDATE-7 DISPATCH round=1
2026-12-01 09:06:00 tester CANDIDATE-7 HUNG x
2026-12-01 09:07:00 tester CANDIDATE-7 HEAVY_STALE x
2026-12-01 09:08:00 dev-a T-R27 SEAT_BLOCKED x
2026-12-01 09:10:00 dev-b T-2 DISPATCH round=1
2026-12-01 09:11:00 lead T-2 WITHDRAWN x
2026-12-01 09:12:00 lead CANDIDATE-8 CANDIDATE sha=x tasks=T-R27
2026-12-01 09:13:00 lead CANDIDATE-8 WITHDRAWN x
2026-12-01 09:14:00 tester CANDIDATE-8 FAIL x
2026-12-01 09:15:00 tester CANDIDATE-7 PASS x
2026-12-01 09:20:00 lead T-R27 APPROVE head=a
2026-12-01 09:30:00 lead T-R27 MERGE
2026-12-01 09:31:00 dev-a T-2 DEFECT not merged
O37
printf '2026-12-01 09:32:00 dev-a T-R27 DONE evil\xe2\x80\xa82026-12-01 09:33:00 lead T-2 MERGE z\n2026-12-01 09:50:00 observer T-2 SEEN x\n' >>.team/events.log
git commit -q --allow-empty -m base; printf '1\n2\n3\n' >r27.txt; git add r27.txt; git commit -qm 'T-R27: three lines'; printf '4\n' >>r27.txt; git stash -q
printf 'odd|2026-12-01 00:00:00|2026-12-02 00:00:00\n' >"$tmp/per37"
export CLAUDE_CONFIG_DIR="$tmp/cl37" CODEX_HOME="$tmp/cx37"; mkdir -p "$CLAUDE_CONFIG_DIR/projects/p" "$CODEX_HOME/sessions/2026/12/01" .team/seats
u37() { printf '{"type":"assistant","timestamp":"%s","message":{"id":"%s","model":"m","usage":{"input_tokens":%s,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":%s}}}\n' "$@"; }
t37=$(TZ=UTC date -r "$(date -j -f '%Y-%m-%d %H:%M:%S' '2026-12-01 09:10:00' +%s 2>/dev/null || date -d '2026-12-01 09:10:00' +%s)" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || TZ=UTC date -d "@$(date -d '2026-12-01 09:10:00' +%s)" +%Y-%m-%dT%H:%M:%SZ)
{ u37 "$t37" m1 1000000 1; u37 "$t37" m1 1000000 2000000; printf '{"type":"assistant","timestamp":null,"message":{"id":"m2","model":"m","usage":{"input_tokens":1}}}\n{"type":"assistant","timestamp":"%s","message":{"id":"m3","model":"m","usage":null}}\n' "$t37"; } >"$CLAUDE_CONFIG_DIR/projects/p/aaa.jsonl"
c37() { printf '{"type":"event_msg","timestamp":"%s","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":%s},"last_token_usage":%s}}}\n' "$t37" "$1" "$2"; }
{ c37 5 '{"input_tokens":900000,"cached_input_tokens":800000,"output_tokens":100000}'; c37 5 '{"input_tokens":900000,"cached_input_tokens":800000,"output_tokens":100000}'; c37 6 null; } >"$CODEX_HOME/sessions/2026/12/01/rollout-x-bbb.jsonl"
# a session of the seat's own worktree that squad did not record, one older than the period, and one of another folder
wt37=$(printf '%s' "$(git worktree list --porcelain | sed -n '1s/^worktree //p')-team/tester" | tr -c 'A-Za-z0-9\n' '-'); int37=${wt37%tester}integration; mkdir -p "$CLAUDE_CONFIG_DIR/projects/$int37"; u37 "$t37" m11 9000000 0 >"$CLAUDE_CONFIG_DIR/projects/$int37/fff.jsonl"   # the shared folder: not a seat of its own
mkdir -p "$CLAUDE_CONFIG_DIR/projects/$wt37/ddd/subagents" "$CLAUDE_CONFIG_DIR/projects/other"
u37 "$t37" m7 500000 0 >"$CLAUDE_CONFIG_DIR/projects/$wt37/ccc.jsonl"; u37 "$t37" m8 250000 0 >"$CLAUDE_CONFIG_DIR/projects/$wt37/ddd/subagents/agent.jsonl"; u37 "$t37" m9 9000000 0 >"$CLAUDE_CONFIG_DIR/projects/other/eee.jsonl"
find "$CLAUDE_CONFIG_DIR" "$CODEX_HOME" -name '*.jsonl' -exec touch -t 202612020000 {} +   # the period of this log is in the future
u37 "$t37" m10 9000000 0 >"$CLAUDE_CONFIG_DIR/projects/$wt37/old.jsonl"; touch -t 202611010000 "$CLAUDE_CONFIG_DIR/projects/$wt37/old.jsonl"
echo aaa >.team/seats/dev-a.sessions; echo bbb >.team/seats/rev.sessions; echo gone >.team/seats/dev-b.sessions
"$squad" metrics --periods "$tmp/per37" --csv "$tmp/o37.csv" >/dev/null 2>"$tmp/o37.err" || true
o37() { awk -F, -v m="$1" '$1 == m { print $2 }' "$tmp/o37.csv"; }
check "037 (review): a forged event in a text is no event; a defect counts only for a merged task" sh -c "test '$(o37 tasks_merged)|$(o37 defects_per_merged)' = '1|0.00'"
check "037 (review): changed lines of a task id with letters, and no stash" test "$(o37 changed_lines_per_active_hour)" = 6
check "037 (review): a batch starts at the tester's dispatch; a withdrawn one is left out" sh -c "test '$(o37 failed_batches)|$(o37 batch_pass_median_min)' = '0 of 1|10.00'"
check "037 (review): every alarm kind counts; a withdrawn task is not open; approve to merge" sh -c "test '$(o37 alarms_per_10_merged)|$(o37 dispatch_to_merge_still_open)|$(o37 approve_to_merge_median_min)' = '30.00|0|10.00'"
check "037 (review): the observer's other lines are no work either" test "$(o37 active_hours)" = 0.53
check "037 (review): tokens: the last record of a call, each Codex total once, odd records skipped, with the seats measured" sh -c "test '$(o37 tokens_per_merged_million)|$(o37 tokens_seats_measured)' = '4.8|3 of 7'"
check "037 (verifier): tokens per active hour" test "$(o37 tokens_per_active_hour_million)" = 9
rm -rf "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"; "$squad" metrics --periods "$tmp/per37" --csv "$tmp/o37.csv" >/dev/null 2>&1 || true
check "037 (review): tokens that were not measured are never 0" sh -c "test '$(o37 tokens_per_merged_million)|$(o37 tokens_seats_measured)' = '-|0 of 7'"
unset CLAUDE_CONFIG_DIR CODEX_HOME; git stash drop -q
: >"$tmp/empty37"; check "037 (CodeRabbit): a periods file with no period is a message" sh -c "'$squad' metrics --periods '$tmp/empty37' 2>&1 | grep -q 'squad metrics: no period in'"
printf 'a|2026-12-01|2026-12-02\na|2026-12-02|2026-12-03\n' >"$tmp/dup37"; check "037 (CodeRabbit): two periods with one name are refused" sh -c "'$squad' metrics --periods '$tmp/dup37' 2>&1 | grep -q \"squad metrics: two periods are named 'a'\""
check "037 (review): a missing periods file is a message" sh -c "'$squad' metrics --periods '$tmp/none37' 2>&1 | grep -q 'squad metrics: cannot read'"
# periods by release: a checkout of squad with its own reflog
mkdir -p "$tmp/sq37/bin"; cp "$here/../bin/squad" "$here/../bin/squad-metrics.py" "$tmp/sq37/bin/"; cp -R "$here/../presets" "$here/../templates" "$tmp/sq37/"; ( cd "$tmp/sq37" && git init -q && git add -A && git commit -qm a && git commit -q --allow-empty -m b && GIT_COMMITTER_DATE='2026-12-01 09:09:00' git reset -q --soft HEAD~1 && GIT_COMMITTER_DATE='2026-12-01 09:10:00' git reset -q --soft HEAD )
printf '<!--\n## D-009 · no\n- Time: 2026-12-01 09:20\n- Period: hidden\n-->\n## D-010 · Yes\n- Time: 2026-12-01, 09:25\n- Period: gate\n' >.team/DECISIONS.md
check "037 (review): --by release: one cut per install that moved, none from a comment, a decision's free-form time" sh -c "test \"\$('$tmp/sq37/bin/squad' metrics --by release --no-tokens | head -1 | tr -s ' ')\" = \"metric start squad \$(git -C '$tmp/sq37' rev-parse --short HEAD) gate\""
cp "$here/fixtures/metrics.log" .team/events.log; printf 'day1|2026-11-01 00:00:00|2026-11-02 00:00:00\nday2|2026-11-02 00:00:00|2026-11-03 00:00:00\n' >"$tmp/per37"
check "037: a comparison with fewer than 5 values says so" sh -c "'$squad' metrics --periods '$tmp/per37' --no-tokens --compare day1 day2 2>/dev/null | grep -E '^dispatch to merge' | grep -q 'too few (n=2, n=1)'"
for k in 1 2 3 4 5 6; do printf '2026-11-03 0%s:00:00 dev-a T-3%s DISPATCH round=1\n2026-11-03 0%s:1%s:00 lead T-3%s MERGE a\n2026-11-04 0%s:00:00 dev-a T-4%s DISPATCH round=1\n2026-11-04 0%s:5%s:00 lead T-4%s MERGE a\n' $k $k $k $k $k $k $k $k $k $k >>.team/events.log; done
printf 'a|2026-11-03 00:00:00|2026-11-04 00:00:00\nb|2026-11-04 00:00:00|2026-11-05 00:00:00\n' >"$tmp/per37"
check "037: a comparison with enough values prints a p-value, the same each time" sh -c "x=\$('$squad' metrics --periods '$tmp/per37' --no-tokens --compare a b | grep '^dispatch to merge'); printf '%s' \"\$x\" | grep -qE 'p=0\.01[0-6]' && test \"\$x\" = \"\$('$squad' metrics --periods '$tmp/per37' --no-tokens --compare a b | grep '^dispatch to merge')\""
printf 'a|2026-11-03 00:00:00|2026-11-04 00:00:00\nsame|2026-11-03 00:00:00|2026-11-04 00:00:00\nday1|2026-11-01 00:00:00|2026-11-02 00:00:00\n' >"$tmp/per37s"
cmp37() { "$squad" metrics --periods "$tmp/per37s" --no-tokens --compare "$1" "$2" | grep '^dispatch to merge'; }
check "037 (verifier): equal values give p=1" sh -c "printf '%s' \"\$1\" | grep -q 'p=1.000'" _ "$(cmp37 a same)"
check "037 (verifier): one side with fewer than 5 values is too few, on either side" sh -c "printf '%s' \"\$1\" | grep -q 'too few (n=6, n=2)' && printf '%s' \"\$2\" | grep -q 'too few (n=2, n=6)'" _ "$(cmp37 a day1)" "$(cmp37 day1 a)"
printf 'four|2026-11-03 00:00:00|2026-11-03 04:30:00\na|2026-11-03 00:00:00|2026-11-04 00:00:00\n' >"$tmp/per37s"
check "037 (verifier): 4 values are too few" sh -c "printf '%s' \"\$1\" | grep -q 'too few (n=4, n=6)'" _ "$(cmp37 four a)"
# the lead's answer to a review: 10 min and 4 min; a wait that the dev's DONE ended, and a review after the merge, do not count (two lines are not in the order of their time)
cp .team/events.log "$tmp/k37b"; cat >.team/events.log <<'O37'
2026-12-05 09:00:00 dev-a T-1 DISPATCH round=1
2026-12-05 09:10:00 rev T-1 CHANGES x
2026-12-05 09:12:00 rev T-1 APPROVE x
2026-12-05 09:20:00 lead T-1 CHANGES x
2026-12-05 09:30:00 rev T-1 APPROVE x
2026-12-05 09:31:00 dev-a T-1 DONE x
2026-12-05 09:40:00 lead T-1 APPROVE x
2026-12-05 09:54:00 lead T-2 APPROVE x
2026-12-05 09:50:00 rev T-2 APPROVE x
2026-12-05 09:55:00 lead T-1 MERGE a
2026-12-05 09:56:00 rev T-1 CHANGES x
2026-12-05 10:00:00 lead T-1 CHANGES x
O37
printf 'ans|2026-12-05 00:00:00|2026-12-06 00:00:00\n' >"$tmp/per37a"; "$squad" metrics --periods "$tmp/per37a" --no-tokens --csv "$tmp/a37.csv" >/dev/null 2>&1 || true
check "037 (verifier): the lead's answer after a reviewer verdict, with n" test "$(grep -E '^lead_answer' "$tmp/a37.csv" | tr '\n' ' ')" = "lead_answer_median_min,7.00 lead_answer_n,2 "
check "037 (verifier): and it is compared" sh -c "'$squad' metrics --periods '$tmp/per37a' --no-tokens --compare ans ans | grep -q '^lead answer: too few (n=2, n=2)'"
cp "$tmp/k37b" .team/events.log
printf '## D-002 · Start\n- Time: 2026-11-04 00:00\n- Period: start\n' >.team/DECISIONS.md
check "037 (CodeRabbit): a decision's period named start does not take the place of the first one" sh -c "'$squad' metrics --by release --no-tokens | head -1 | grep -qE ' start .* start \\(2\\)'"
check "037: --since leaves out what came before" sh -c "'$squad' metrics --since 2026-11-04 --no-tokens | grep -E '^tasks_merged ' | grep -qE ' 6\$'"
printf '## D-001 · Fast gate\n- Time: 2026-11-04 00:00\n- Question: x\n- Period: fast gate\n- Status: final\n' >.team/DECISIONS.md
check "037: --by release cuts at a decision marked with Period" sh -c "'$squad' metrics --by release --no-tokens | head -1 | grep -q 'fast gate'"
"$squad" defect T-31 "wrong colour" >/dev/null 2>&1 || true
check "037: squad defect logs DEFECT with the text" grep -qE ' T-31 DEFECT wrong colour$' .team/events.log
check "037: a DEFECT is in the task table" refuses grep -q ' T-31 ILLEGAL_TRANSITION' .team/events.log
check "037: squad defect wants a merged task and a text" sh -c "! '$squad' defect T-31 >/dev/null 2>&1 && ! '$squad' defect T-999 x >/dev/null 2>&1"
check "037 (review): an empty text and an id that metrics does not count are refused" sh -c "! '$squad' defect T-31 '' >/dev/null 2>&1 && ! '$squad' defect AUTH-1 x 2>&1 | grep -q logged && ! '$squad' defect AUTH-1 x >/dev/null 2>&1"
printf '2026-11-05 09:00:00 lead T-77 MERGE\n' >>.team/events.log; "$squad" defect T-77 "x y" >/dev/null 2>&1 || true
check "037 (review): a MERGE line with no more words is a merge" grep -q ' T-77 DEFECT x y$' .team/events.log
# ---- 038 · every gate in code: a guard on the transition ----------
cd "$tmp"; "$squad" new p38 >/dev/null 2>&1; cd p38; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat rev claude reviewer dev-a\nseat tester claude tester -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
DA38="$tmp/p38-team/dev-a"; e38() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>.team/events.log; }
git -C "$DA38" switch -q -c task/T-381 team/integration && echo 1 >"$DA38/a.txt" && git -C "$DA38" add a.txt && git -C "$DA38" commit -qm one
h38=$(git rev-parse task/T-381); printf 'x\n' >.team/reports/T-381-review-1.md
a38() { "$squad" "done" lead T-381 APPROVE 2>&1; }
check "038: an APPROVE with no test and no review of the commit is refused and names both" sh -c "printf '%s' \"\$1\" | grep -q 'tester.*PASS' && printf '%s' \"\$1\" | grep -q 'reviewer'" _ "$(a38)"
e38 tester T-381 PASS "head=$h38"
check "038: with the tester's PASS only the review is missing" sh -c "printf '%s' \"\$1\" | grep -q 'reviewer' && ! printf '%s' \"\$1\" | grep -q 'PASS of'" _ "$(a38)"
e38 rev T-381 CHANGES "head=$h38"; e38 tester T-381 FAIL x
check "038: a FAIL after the PASS is no PASS" sh -c "printf '%s' \"\$1\" | grep -q 'PASS of'" _ "$(a38)"
check "038: nothing was approved so far" refuses grep -q ' lead T-381 APPROVE' .team/events.log
e38 tester T-381 PASS "head=$h38"; a38 >/dev/null
check "038: with a PASS and a reviewer's verdict on the same commit the APPROVE is logged" grep -q " lead T-381 APPROVE .*head=$h38" .team/events.log
echo 2 >>"$DA38/a.txt"; git -C "$DA38" commit -qam two
n38=$(git rev-parse task/T-381)
check "038: a new commit needs new evidence, both" sh -c "printf '%s' \"\$1\" | grep -q 'PASS and a reviewer.s verdict of'" _ "$(a38)"
e38 rev T-381 APPROVE "head=$n38"
check "038 (verifier): a fresh review with the old commit's PASS is not enough" sh -c "printf '%s' \"\$1\" | grep -q \"refused: the tester's PASS of ${n38:0:7}\"" _ "$(a38)"
e38 tester T-380 PASS "head=$n38"
check "038 (verifier): another task's PASS does not count" sh -c "printf '%s' \"\$1\" | grep -q \"refused: the tester's PASS of\"" _ "$(a38)"
echo 2b >>"$DA38/a.txt"; git -C "$DA38" commit -qam two-b; n38=$(git rev-parse task/T-381); e38 tester T-381 PASS "head=$n38"
check "038 (verifier): a fresh PASS with the old commit's review is not enough" sh -c "printf '%s' \"\$1\" | grep -q \"refused: a reviewer's verdict of ${n38:0:7}\"" _ "$(a38)"
e38 rev T-380 APPROVE "head=$n38"
check "038 (verifier): another task's review does not count" sh -c "printf '%s' \"\$1\" | grep -q \"refused: a reviewer's verdict of\"" _ "$(a38)"
check "038 (verifier): no refused APPROVE was logged" test "$(grep -c ' lead T-381 APPROVE' .team/events.log)" = 1
sed -i.bak '/ reviewer /d' .team/team.conf; e38 tester T-381 PASS "head=$(git rev-parse task/T-381)"; a38 >/dev/null
check "038: a team with no reviewer seat asks for no review" grep -q " lead T-381 APPROVE .*head=$(git rev-parse task/T-381)" .team/events.log
sed -i.bak2 '/ tester /d' .team/team.conf; echo 3 >>"$DA38/a.txt"; git -C "$DA38" commit -qam three; a38 >/dev/null
check "038: a team with neither keeps the rule of before" grep -q " lead T-381 APPROVE .*head=$(git rev-parse task/T-381)" .team/events.log
mv .team/team.conf.bak .team/team.conf; rm -f .team/team.conf.bak2
printf '# T-382\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | x |\n' >.team/tasks/T-382.md; printf '## Acceptance\n| # | Result |\n|---|---|\n| 1 | pass |\n' >.team/reports/T-382-test.md
git branch -q task/T-382 team/integration; old38=$(git rev-parse task/T-382)
printf 'Task: T-382  Tested: task/T-382 @ %s\n' "$(git rev-parse --short "$old38")" | cat - .team/reports/T-382-test.md >"$tmp/r382"; cp "$tmp/r382" .team/reports/T-382-test.md
git -C "$DA38" switch -q task/T-382 && echo late >"$DA38/late.txt" && git -C "$DA38" add late.txt && git -C "$DA38" commit -qm late
"$squad" "done" tester T-382 PASS >/dev/null 2>&1 || true
check "038 (review): a PASS records the commit its report names, not a later one of the branch" grep -q " tester T-382 PASS .*head=$old38" .team/events.log
printf 'Task: T-382  Round: 1  Reviewed: task/T-382 @ %s\n' "$(git rev-parse --short "$old38")" >.team/reports/T-382-review-1.md; "$squad" "done" rev T-382 APPROVE >/dev/null 2>&1 || true
check "038 (review): a review records the commit its report names" grep -q " rev T-382 APPROVE .*head=$old38" .team/events.log
grep -v 'Tested:' "$tmp/r382" >.team/reports/T-382-test.md; "$squad" "done" tester T-382 PASS >"$tmp/o38" 2>&1 || true
check "038 (review): a PASS whose report names no commit records none" sh -c "tail -1 .team/events.log | grep ' tester T-382 PASS' | grep -qv 'head='"
check "038 (review): the refusal says what to do with an old PASS" sh -c "'$squad' done lead T-382 APPROVE 2>&1 | grep -q 'dispatch the tester on it again'"
e38 rev T-385 CHANGES head=a; e38 rev T-385 CHANGES head=a; e38 dev-a T-385 DONE x; printf 'x\n' >.team/reports/T-385-contract.md
MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-385 >/dev/null 2>&1 || true
check "038 (verifier): a PASS with no commit in its report says so to the tester" grep -q 'names no commit of T-382.*Tested: task/T-382 @' "$tmp/o38"
form38() { printf '%s\n' "$1" | cat - "$tmp/r382b" >.team/reports/T-382-test.md; "$squad" "done" tester T-382 PASS >"$tmp/o38" 2>&1 || true; grep -q " tester T-382 PASS .*head=$2" < <(tail -1 .team/events.log); }   # <the Tested line> <commit>
grep -v 'Tested:' "$tmp/r382" >"$tmp/r382b"; s38=$(git rev-parse --short "$old38"); new38=$(git rev-parse task/T-382)
for k in "**Tested:** task/T-382 @ $s38" "Tested: \`task/T-382\` @ \`$s38\`" "Tested: task/T-382 at $s38 (clean)" "Tested: task/T-382@$s38" "Tested: T-382 @ $s38"; do check "038 (verifier): the commit is read from: $k" form38 "$k" "$old38"; done
check "038 (verifier): an old commit is named back to the tester" grep -q "(T-382-test.md) names commit ${old38:0:7}, and ${new38:0:7} is the newest" "$tmp/o38"
printf 'Tested: task/T-382 @ %s\n' "$(git rev-parse --short "$new38")" >>"$tmp/r382b"
check "038 (verifier): a retest written below is the one that counts" form38 "Tested: task/T-382 @ $s38" "$new38"
check "038 (verifier): and gets no note" refuses grep -q 'names commit' "$tmp/o38"
e38 rev T-387 CHANGES x; e38 dev-a T-387 DONE x; e38 lead T-387 CHANGES x; e38 lead T-387 APPROVE x; e38 lead T-387 APPROVE x; printf 'x\n' >.team/reports/T-387-contract.md
rm -f "$tmp/state"; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-387 >/dev/null 2>&1 || true
check "038 (verifier): a verdict after the dev's DONE is a new round, the lead's APPROVE logged again is not" grep -q ' dev-a T-387 DISPATCH round=3' .team/events.log
for c in '' head=a; do e38 rev T-389 CHANGES $c; done; e38 rev T-389 CHANGES head=b; e38 dev-a T-389 DONE x; printf 'x\n' >.team/reports/T-389-contract.md
rm -f "$tmp/state"; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-389 >/dev/null 2>&1 || true
check "038 (verifier): a verdict corrected with the commit it names is the same round" grep -q ' dev-a T-389 DISPATCH round=2' .team/events.log
for c in 'no commit line' 'Reviewed: task/T-382 @ 0000000'; do printf '%s\n' "$c" >.team/reports/T-382-review-1.md; "$squad" "done" rev T-382 APPROVE >"$tmp/o38" 2>&1 || true
  check "038 (verifier): a review is evidence for no commit, with: $c" sh -c "tail -1 .team/events.log | grep ' rev T-382 APPROVE' | grep -qv 'head=' && grep -q 'names no commit of T-382' '$tmp/o38'"; done
e38 rev T-388 CHANGES x; e38 dev-a T-388 DONE x; : >.team/reports/T-388-review-1.md; : >.team/reports/T-388-review-2.md; reset_log; rm -f "$tmp/state"
MOCK_AGENTS='{"result":{"agents":[{"name":"rev","agent_status":"idle","pane_id":"w2:p3"},{"name":"lead","agent_status":"idle","pane_id":"w2:p1"}]}}' MOCK_PANE_TEXT=$'Claude Code\n❯ ' SQUAD_DISPATCH_WAIT=2 "$squad" dispatch rev T-388 >"$tmp/o38r" 2>&1 || true
check "038 (CodeRabbit): squad keeps the file it named" grep -q '^T-388 .*/T-388-review-3\.md$' .team/seats/rev.review
reset_log; rm -f "$tmp/state"; MOCK_AGENTS='{"result":{"agents":[{"name":"rev","agent_status":"idle","pane_id":"w2:p3"},{"name":"lead","agent_status":"idle","pane_id":"w2:p1"}]}}' MOCK_PANE_TEXT=$'Claude Code\n❯ ' SQUAD_DISPATCH_WAIT=2 "$squad" dispatch rev T-388 "Look at the new test only." >/dev/null 2>&1 || true
check "038 (CodeRabbit): a dispatch with its own text names the file too" grep -qE "agent prompt rev Look at the new test only\\. .*write your review to .*/reports/T-388-review-3\\.md" "$MOCK_LOG"
reset_log; MOCK_AGENTS='{"result":{"agents":[{"name":"rev","agent_status":"idle","pane_id":"w2:p3"},{"name":"lead","agent_status":"idle","pane_id":"w2:p1"}]}}' MOCK_PANE_TEXT=$'Claude Code\n❯ ' SQUAD_DISPATCH_WAIT=2 "$squad" dispatch rev T-388 >/dev/null 2>&1 || true
check "038 (verifier): the reviewer gets a file name that no review has" grep -qE "agent prompt rev Review task T-388, round 2\. .*write your review to .*/reports/T-388-review-3\.md" "$MOCK_LOG"
# two reviewers at once: each verdict reads the file that its own dispatch named, also when the other's is newer
cp .team/team.conf "$tmp/conf38"; printf 'seat rev2 claude reviewer dev-a\n' >>.team/team.conf; printf 'T-382 %s\n' "$PWD/.team/reports/T-382-review-5.md" >.team/seats/rev.review; printf 'T-382 %s\n' "$PWD/.team/reports/T-382-review-6.md" >.team/seats/rev2.review
printf 'Reviewed: task/T-382 @ %s\n' "$(git rev-parse --short "$old38")" >.team/reports/T-382-review-5.md; printf 'Reviewed: task/T-382 @ %s\n' "$(git rev-parse --short "$new38")" >.team/reports/T-382-review-6.md; touch -t 202601010000 .team/reports/T-382-review-5.md
"$squad" "done" rev T-382 CHANGES >/dev/null 2>&1 || true; "$squad" "done" rev2 T-382 CHANGES >/dev/null 2>&1 || true
check "038 (CodeRabbit): a reviewer's verdict reads its own report" sh -c "grep -q ' rev T-382 CHANGES report=T-382-review-5.md .*head=$old38' .team/events.log && grep -q ' rev2 T-382 CHANGES report=T-382-review-6.md .*head=$new38' .team/events.log"
cp "$tmp/conf38" .team/team.conf; rm -f .team/seats/rev.review .team/seats/rev2.review .team/reports/T-382-review-[56].md
# two real dispatches before either review is written
cp .team/team.conf "$tmp/conf38"; printf 'seat rev2 claude reviewer dev-a\n' >>.team/team.conf; e38 dev-a T-391 DONE x
d38() { rm -f "$tmp/state"; MOCK_AGENTS="{\"result\":{\"agents\":[{\"name\":\"$1\",\"agent_status\":\"idle\",\"pane_id\":\"w2:p3\"},{\"name\":\"lead\",\"agent_status\":\"idle\",\"pane_id\":\"w2:p1\"}]}}" MOCK_PANE_TEXT=$'Claude Code\n❯ ' SQUAD_DISPATCH_WAIT=2 "$squad" dispatch "$1" T-391 >/dev/null 2>&1 || true; }
reset_log; d38 rev; d38 rev2; d38 rev
check "038 (verifier): two reviewers dispatched at once get two files, and a repeated dispatch keeps its file" sh -c "grep -q '^T-391 .*/T-391-review-1\.md$' .team/seats/rev.review && grep -q '^T-391 .*/T-391-review-2\.md$' .team/seats/rev2.review && [ \$(grep -c 'prompt rev Review task T-391.*T-391-review-1' '$MOCK_LOG') = 2 ] && grep -q 'prompt rev2 Review task T-391.*T-391-review-2' '$MOCK_LOG'"
cp "$tmp/conf38" .team/team.conf; rm -f .team/seats/rev.review .team/seats/rev2.review
# a commit that lands while the guards run is not approved
git branch -q task/T-390 team/integration; h90=$(git rev-parse task/T-390); e38 tester T-390 PASS "head=$h90"; e38 rev T-390 APPROVE "head=$h90"; printf 'x\n' >.team/reports/T-390-review-1.md
c90=$(git commit-tree "$(git rev-parse "$h90^{tree}")" -p "$h90" -m late); mkdir -p "$tmp/b38"
printf '#!/bin/sh\ncase "$*" in *"t=T-390"*"h="*) git update-ref refs/heads/task/T-390 %s ;; esac\nexec %s "$@"\n' "$c90" "$(command -v awk)" >"$tmp/b38/awk"; chmod +x "$tmp/b38/awk"
PATH="$tmp/b38:$PATH" "$squad" "done" lead T-390 APPROVE >/dev/null 2>&1 || true
check "038 (CodeRabbit): the commit that the guard checked is the one approved" sh -c "test \"\$(git rev-parse task/T-390)\" = $c90 && grep -q ' lead T-390 APPROVE .*head=$h90' .team/events.log"
check "038 (review): a second verdict of the same seat is a new round" grep -q ' dev-a T-385 DISPATCH round=3' .team/events.log
e38 lead T-386 SENT_BACK from=CANDIDATE-1; : >.team/reports/T-386-dev.md; h86=$("$squad" "done" dev-a T-386 DONE 2>&1 || true)
check "038 (review): the hint after a sent-back task's DONE names the tester, then the reviewer" sh -c "printf '%s' \"\$1\" | grep -q 'dispatch tester, then rev'" _ "$h86"
rm -f "$tmp/state"; for r in 1 2 3; do e38 rev T-383 CHANGES x; e38 lead T-383 CHANGES x; e38 dev-a T-383 DONE x; done; printf 'x\n' >.team/reports/T-383-review-1.md; printf 'x\n' >.team/reports/T-383-contract.md
MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=3 "$squad" dispatch dev-a T-383 >/dev/null 2>&1 || true
check "038: the round counts review rounds in the log, not report files" grep -q ' dev-a T-383 DISPATCH round=4' .team/events.log
printf '# T-384\n## Acceptance\n\nnone yet\n' >.team/tasks/T-384.md; printf 'x\n' >.team/reports/T-384-dev.md
check "038: a dev's DONE on a brief with no acceptance rows is refused" sh -c "! '$squad' done dev-a T-384 DONE >'$tmp/o38' 2>&1 && grep -q 'acceptance row' '$tmp/o38'"

# ---- 045: the seat states: one answer to "may squad type into this seat now?" ----------
cd "$tmp"; "$squad" new p45 >/dev/null 2>&1; cd p45; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat observer claude observer -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
# a herdr in front of the stand-in: while $DOWN45 exists, 'agent list' fails (herdr does not answer). LIST45=<n>: only its n-th
# call fails (<n>-: that one and every later one). READ45=<n> <m> <text>: the n-th to m-th read of dev-a's screen shows the text
export DOWN45="$tmp/down45" REAL45="$tmp/bin/herdr"; mkdir -p "$tmp/b45"
cat >"$tmp/b45/herdr" <<'EOF'
#!/bin/sh
c() { n=$(( $(cat "$DOWN45.$1" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$DOWN45.$1"; }
case "$1 $2 $3" in
  "agent list "*) [ ! -e "$DOWN45" ] || exit 1
    if [ -n "$LIST45" ]; then c list; case "$LIST45" in *-) [ "$n" -lt "${LIST45%-}" ] || exit 1 ;; *) [ "$n" != "$LIST45" ] || exit 1 ;; esac; fi ;;
  "agent read dev-a") if [ -n "$READ45" ]; then c read; set -f; x=$READ45; a=${x%% *}; x=${x#* }; b=${x%% *}; x=${x#* }
    if [ "$n" -ge "$a" ] && [ "$n" -le "$b" ]; then printf '%b\n' "$x"; exit 0; fi; fi ;;
esac
exec "$REAL45" "$@"
EOF
chmod +x "$tmp/b45/herdr"; n45() { rm -f "$DOWN45".list "$DOWN45".read; }   # the counts start again
PATH45=$PATH; PATH="$tmp/b45:$PATH"; export SQUAD_MODEL_WAIT=0 SQUAD_QUEUE_POLL=0.2 SQUAD_DISPATCH_WAIT=1 SQUAD_EXIT_WAIT=1   # no fixed waits
ag45() { printf '{"result":{"agents":[{"name":"lead","agent_status":"%s","pane_id":"w2:p1"},{"name":"dev-a","agent_status":"%s","pane_id":"w2:p2"},{"name":"dev-b","agent_status":"working","pane_id":"w2:p3"},{"name":"planner","agent_status":"idle"},{"name":"critic","agent_status":"idle"},{"name":"observer","agent_status":"idle"}]}}' "$1" "$2"; }   # <lead's status> <dev-a's status>
free45=$(printf 'Claude Code\n❯ '); lim45=$(printf "You've hit your limit · resets Nov 20 at 9am\n❯ "); menu45=$(printf 'Do you want to proceed?\n❯ 1. Yes\n  2. No')
e45() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>.team/events.log; }
on45() { local s=$1; shift; MOCK_PANE_ONLY=dev-a MOCK_PANE_TEXT=$s "$@"; }   # <dev-a's screen> <command...>
lead45() { local s=$1; shift; MOCK_PANE_ONLY=lead MOCK_PANE_TEXT=$s "$@"; }
w45() { "$squad" watch --once >/dev/null 2>&1 || true; }
end45() { local k=0 f p   # <task>: its queued dispatch ended, when there was one: its line, then its waiter (which keeps its file when the lead could not be told)
  grep -q " dev-a $1 DISPATCH_QUEUED" .team/events.log || return 0
  until grep -qE " dev-a $1 DISPATCH(_FAILED|_DROPPED|_LOST)? " .team/events.log; do   # one that cannot go out waits with no limit (061): the lead withdraws it
    k=$((k + 1)); [ "$k" != 50 ] || e45 lead "$1" WITHDRAWN; [ "$k" -lt 200 ] || return 1; sleep 0.2; done
  for f in .team/seats/dev-a.pending/*-"$1"; do [ -e "$f" ] || continue
    p=${f##*/}; p=${p#*-}; p=${p%%-*}; while kill -0 "$p" 2>/dev/null; do k=$((k + 1)); [ "$k" -lt 200 ] || return 1; sleep 0.2; done; rm -f "$f"; done
  rm -f .team/seats/dev-a.dispatching; }
typed45() { grep -qE "agent (prompt|send-keys) $1" "$MOCK_LOG"; }   # <seat>: squad typed into its pane
# one shell with squad's own functions answers every question about a state; squad's commands follow below
sed '/^cmd=\${1:-help}/,$d' "$here/../bin/squad" >"$tmp/lib45"
L45=.team/seats/dev-a.limit; now45() { date +%s; }
at45() { printf '%s -\n' "$(now45)" >".team/seats/$1.limit"; }   # <seat>: its hook reported a usage limit just now
t45() { local d=$1; shift; if "$@" >/dev/null 2>&1; then echo "0|$d"; else echo "1|$d"; fi; }   # <description> <command...> -> a line for check
is45() { test "$(seat_now dev-a "$(ag45 idle "$1")" "$2")" = "$3"; }   # <herdr's status> <screen> <state>
set45() { printf '%s %s\n' "$(( $(now45) - $1 ))" "$2" >"$L45"; }   # <age> <resets text>
end_is45() { test "$(limit_end "$1" "$2")" = "$3"; }
no45() { ! "$@"; }
looks45() {
  set +eu; find_repo; load_conf
  local s p m="" x h
  ( seat_now() { echo "$s"; }; for s in ready busy starting dialog limit stopped unknown; do
      for p in message task command enter escape; do if seat_may_type "$p" dev-a && [ "$SEAT_NOW" = "$s" ]; then m="$m+"; else m="$m-"; fi; done; m="$m "
    done; t45 "the table: which state takes a message, a task, a command, the Enter and the Escape ($m)" test "$m" = '+++++ +--+- +-+++ ----- ----+ +---- ----- ' )
  t45 "ready: idle at its prompt" is45 idle "$free45" ready
  t45 "busy: herdr shows it working" is45 working "$free45" busy
  t45 "starting: idle with no prompt on its screen" is45 idle 'Loading the workspace' starting
  t45 "starting: a stranded command in its input line" is45 "done" '❯ /clear' starting
  t45 "dialog: herdr shows it blocked" is45 blocked "$free45" dialog
  t45 "dialog: its screen shows a menu, whatever herdr says" is45 idle "$menu45" dialog
  t45 "dialog: also while herdr shows it working" is45 working "$menu45" dialog
  t45 "limit: no words on a screen make a limit" is45 idle "$lim45" ready
  t45 "limit: nor keep a file" test ! -e "$L45"
  printf '%s AskUserQuestion 0 0\nWhich?\n' "$(now45)" >.team/seats/dev-a.owner-wait
  t45 "dialog: its hook recorded one, whatever the screen shows" is45 idle "$free45" dialog
  rm -f .team/seats/dev-a.owner-wait
  t45 "stopped: herdr does not list it" test "$(seat_now dev-a '{"result":{"agents":[{"name":"lead","agent_status":"idle"}]}}' '')" = stopped
  t45 "unknown: herdr did not answer (not stopped)" test "$(seat_now dev-a unreadable '')" = unknown
  agents_read "$(ag45 idle idle)"
  t45 "a list that was read once gives the same answers" test "$(seat_state "$SEAT_JSON" dev-b)/$(seat_state "$SEAT_JSON" nobody)/$(seat_state "$(ag45 idle blocked)" dev-a)" = working/off/blocked
  # the limit: the seat's own hook says so, and it ends by itself
  set45 0 -
  t45 "limit: its hook reported one, whatever its screen shows" is45 idle "$free45" limit
  t45 "limit: also a screen that cannot be read" is45 idle '' limit
  t45 "limit: a dialog comes first" is45 idle "$menu45" dialog
  t45 "(limit) the report of 10 s ago stays while herdr still shows the seat at work, and holds" is45 working "$free45" limit
  t45 "(limit) (it stays)" test -e "$L45"
  set45 -99999 -; t45 "(limit) nor does a report from a clock that was ahead hold a seat at work" is45 working "$free45" busy
  set45 30 -; is45 working "$free45" busy
  t45 "(limit) later, a seat at work is not at its limit: the report ends" test ! -e "$L45"
  set45 3000 -; t45 "(limit) with no resets text it holds the seat for 60 min" is45 idle "$free45" limit
  set45 3700 -; t45 "(limit) then the seat is free" is45 idle "$free45" ready
  set45 90000 'resets 3pm'; t45 "(limit) a report of another day is over" is45 idle "$free45" ready
  h=$(( (10#$(date +%H) + 2) % 24 )); set45 0 "resets $h:00"; t45 "(limit) a clock time that is still to come holds the seat" is45 idle "$free45" limit
  printf 'x' >"$L45"; t45 "(limit) a damaged file holds nothing" is45 idle "$free45" ready
  rm -f "$L45"
  t45 "(limit) the resets text of a line" test "$(limit_text "⏺ it hit your limit · resets 1am
  ⎿  You've hit your session limit · resets 3pm (Europe/Bucharest)
❯ ")" = 'resets 3pm'
  t45 "(limit) of a wrapped line" test "$(limit_text "│ You've hit your
│ limit · resets
│ 3:30am (Europe/
│ Bucharest)")" = 'resets 3:30am'
  t45 "(limit) and none" test "$(limit_text "it resets 3pm")/$(limit_text "You've hit your limit")/$(limit_text '')" = -/-/-
  # when a limit ends: the report is of 14 Nov 2023, 22:13:20 UTC
  export TZ=UTC
  for x in 'resets 3am=1700017200' 'resets 3 am (Europe/Bucharest)=1700017200' 'resets 10:30pm=1700001000' 'resets 22:30=1700001000' 'resets 3:10am=1700017800' 'resets 3:30am=1700003600' 'resets 3pm=1700003600' 'resets 12am=1700006400' 'resets 12:15am=1700007300' 'resets 02:09=1700014140' 'resets 22:13=1700003600' \
    'resets nov 20 at 9am=1700003600' 'resets monday 9am=1700003600' 'resets tomorrow at 9am=1700003600' 'resets in 2:30=1700003600' 'resets soon=1700003600' 'resets 25:99=1700003600' 'resets 13pm=1700003600' 'resets=1700003600'; do
    t45 "(limit) the end of '${x%=*}'" end_is45 1700000000 "${x%=*}" "${x#*=}"; done
  export TZ=Europe/Bucharest
  t45 "(limit) a time on the night the clock changes" end_is45 1698530400 'resets 5am' 1698548400
  t45 "(limit) every function is safe under set -e" bash -c 'set -euo pipefail; . "$1"; TEAM_DIR=$2; ! limit_now nobody; limit_text "" >/dev/null; limit_end 1700000000 "resets 3pm" >/dev/null; limit_end 1700000000 "resets 25:99" >/dev/null' _ "$tmp/lib45" "$PWD/.team"
}
mkdir -p .team/observer/.watchdog
n45b=0; while IFS='|' read -r rc45 x45; do n45b=$((n45b + 1)); check "045: $x45" test "$rc45" = 0; done < <( . "$tmp/lib45"; looks45 )
check "045: every one of these checks ran ($n45b)" test "$n45b" = 50
rm -f "$L45"
# the state file of the watch, and 'squad state --seats'
st45() { "$squad" state --seats 2>/dev/null | awk -v s="${1:-dev-a}" '$1 == s { print $2 }'; }
printf 'ready %s\n' "$(( $(date +%s) - 720 ))" >.team/seats/dev-a.state; printf 'ready 5\n' >.team/seats/dev-b.state
MOCK_AGENTS=$(ag45 idle idle) on45 "$free45" w45; o45=$("$squad" state --seats 2>/dev/null || true)
check "045: the watch writes a state only when it changes; state --seats says for how long" grep -qE '^dev-a +ready +12 min$' <<<"$o45"
check "045: and lists every seat with its state now" test "$(awk '{ print $1 ":" $2 }' <<<"$o45" | tr '\n' ' ')" = 'lead:ready dev-a:ready dev-b:busy observer:ready '
check "045: the watch does not read the screen of a seat at work" refuses log_has "agent read dev-b"
: >"$DOWN45"; w45; rm -f "$DOWN45"
check "045: a failed 'agent list' is unknown in the state file, not stopped" grep -qE '^unknown [0-9]+$' .team/seats/dev-a.state
# the hook that reports it, and the hooks that end it
hook45() { printf '%s' "$2" | TEAM_ROLE=dev-a "$squad" seat-hook "$1" >/dev/null 2>&1 || true; }   # <event> <its JSON>
l45() { cut -d' ' -f2- "$L45" 2>/dev/null; }
hook45 StopFailure '{"error":"authentication_failed"}'; check "045 (limit): another error is no limit" test ! -e "$L45"
hook45 StopFailure "{\"error\":\"rate_limit\",\"last_assistant_message\":\"You've hit your limit · resets 3am (Europe/Bucharest)\"}"
check "045 (limit): the hook of a turn that ended on rate_limit keeps the limit, with the resets text of its JSON" test "$(l45)" = 'resets 3am'
hook45 UserPromptSubmit '{"prompt":"go on"}'; check "045 (limit): a submitted prompt ends it" test ! -e "$L45"
hook45 StopFailure "{\"error\":\"rate_limit\",\"error_details\":\"You've hit your session limit · resets 4:15am (UTC)\"}"; check "045 (limit): also from the error's details" test "$(l45)" = 'resets 4:15am'
hook45 Stop '{"background_tasks":[]}'; check "045 (limit): the end of a turn ends it" test ! -e "$L45"
hook45 StopFailure "{\"error\":\"rate_limit\",\"last_assistant_message\":\"You've hit your limit · resets 3am\"}"
hook45 SessionStart '{"source":"clear"}'; check "045 (limit): a new start of the session ends it" test ! -e "$L45"
# rate_limit is also the error of a busy service: a seat is held only by an event that names its usage limit and its reset
for e45t in 'Server is temporarily limiting requests (not your usage limit)' 'Request rejected (429) · this may be a temporary capacity issue' 'API Error: Rate limit reached' "You've hit your fast limit · resets in 5m" "You've hit your monthly spend limit. Run /usage-credits" ''; do
  on45 "$(printf "⏺ dev-b's pane:\n  ⎿  You've hit your limit · resets 8:00\n❯ ")" hook45 StopFailure "{\"error\":\"rate_limit\",\"last_assistant_message\":\"$e45t\"}"
  check "045 (verifier): no hold for: ${e45t:-no text}" test ! -e "$L45"
done
printf '%s -\n' $(( $(now45) + 99999 )) >"$L45"; rm -f .team/seats/dev-a.state; MOCK_AGENTS=$(ag45 idle idle) on45 "$free45" w45
check "045 (verifier): a report from a clock that was ahead holds nothing" grep -q '^ready ' .team/seats/dev-a.state; rm -f "$L45"
rm -f .team/seats/dev-a.no-options
# the review: a limit line in the lead's own screen (another seat's output) holds nothing
reset_log; MOCK_AGENTS=$(ag45 idle idle) lead45 "$(printf "⏺ dev-a's pane:\n  ⎿  You've hit your limit · resets 3pm\n❯ ")" "$squad" "done" dev-a T-478 BLOCKED >/dev/null 2>&1 || true
check "045 (limit): a limit line in the lead's screen holds no notice" log_has "agent prompt lead [squad] dev-a finished T-478: BLOCKED"
e45 lead T-478 SEEN
# a state that cannot be written does not end the tick
t45o=$(bash -c 'set -euo pipefail; . "$1"; export TEAM_DIR=/dev/null/no; seat_mark dev-a ready; echo went on' _ "$tmp/lib45" 2>/dev/null || true)
check "045: a state file that cannot be written does not end the tick" test "$t45o" = 'went on'
rm -f .team/observer/.watchdog/*-dev-a
printf 'seat lead claude lead -\nseat dev-a claude dev -\nupgrade off\n' >.team/team.conf   # two seats from here: a tick costs less
# a dispatch: a seat that may not be typed into gets no key; the task is queued, with the state in its line
printf 'x\n' >.team/reports/T-451-contract.md
disp45() { MOCK_AGENTS=$(ag45 idle "$1") on45 "$2" env SQUAD_DISPATCH_QUEUE_WAIT=1 "$squad" dispatch dev-a "$3" 2>&1 || true; end45 "$3" || true; }
held45() { grep -q " dev-a $1 DISPATCH_QUEUED waits for dev-a to be free ($2)\$" .team/events.log && ! typed45 dev-a; }   # <task> <state>
reset_log; disp45 idle "$menu45" T-451 >/dev/null; check "045: dialog: a dispatch is queued with the state, and no key is typed" held45 T-451 dialog
reset_log; at45 dev-a
o45=$(MOCK_AGENTS=$(ag45 idle idle) MOCK_PANE_TEXT=$free45 SQUAD_DISPATCH_QUEUE_WAIT=3 "$squad" dispatch dev-a T-452 2>&1 || true); sleep 5
check "045: limit: a dispatch is queued with the state, and no key is typed" held45 T-452 limit
check "045: limit: and the command says why" grep -q 'dev-a is at its usage limit: T-452 waits' <<<"$o45"
check "045 (limit): a task whose seat is at its limit stays in the queue" refuses grep -qE ' dev-a T-452 DISPATCH_(FAILED|LOST)' .team/events.log
rm -f "$L45"; printf 'x\n' >.team/seats/dev-a.note; end45 T-452 || true
check "045 (limit): and the task goes out when the limit is gone" log_has "agent prompt dev-a Task T-452 is yours"
check "045: a dispatch removes the note of an older restart" test ! -e .team/seats/dev-a.note
reset_log; disp45 working "$free45" T-453 >/dev/null; check "045: busy: a dispatch is queued with the state" held45 T-453 busy
reset_log; : >"$DOWN45"; o45=$(disp45 idle "$free45" T-454); rm -f "$DOWN45"
check "045: unknown: no command and no task is typed, and the command says the state" sh -c "printf '%s' \"\$1\" | grep -q 'could not reach dev-a (unknown)' && ! grep -qE 'agent (prompt|send-keys) dev-a' '$MOCK_LOG'" _ "$o45"
reset_log; rc45=0; : >"$DOWN45"; SQUAD_DISPATCH_QUEUED=1 "$squad" dispatch dev-a T-454 >/dev/null 2>&1 || rc45=$?; rm -f "$DOWN45"
check "045: unknown: a queued delivery goes back to its waiter (exit 75)" test "$rc45" = 75
reset_log; o45=$(disp45 idle 'Loading the workspace' T-455)
check "045: starting: the clear goes out, the task does not" sh -c "grep -q 'agent prompt dev-a /clear' '$MOCK_LOG' && ! grep -q 'agent prompt dev-a Task' '$MOCK_LOG' && grep -q ' dev-a T-455 DISPATCH_FAILED not at its prompt (starting)' .team/events.log"
reset_log; o45=$(MOCK_AGENTS='{"result":{"agents":[]}}' MOCK_FAIL_PROMPT=dev-a "$squad" dispatch dev-a T-456 2>&1 || true)
check "045: stopped: a dispatch does not wait in the queue, and the command says the state" grep -q 'could not reach dev-a (stopped)' <<<"$o45"
# a menu that opens after the clear: queued, not failed
reset_log; rm -f "$tmp/pane45"
MOCK_AGENTS=$(ag45 idle idle) MOCK_PANE_FILE="$tmp/pane45" MOCK_PANE_TEXT=$free45 MOCK_ON_PROMPT="printf '%s\n' 'Where?' '❯ 1. Here' '  2. There' >'$tmp/pane45'" SQUAD_DISPATCH_QUEUE_WAIT=1 "$squad" dispatch dev-a T-457 >/dev/null 2>&1 || true
end45 T-457 || true; rm -f "$tmp/pane45"
check "045: dialog: a menu that opens after the clear queues the task: it has not failed, and the task is not typed" sh -c "grep -q ' dev-a T-457 DISPATCH_QUEUED waits for dev-a to be free (dialog)' .team/events.log && ! grep -qE ' dev-a T-457 DISPATCH_(FAILED|LOST) not at' .team/events.log && ! grep -q 'agent prompt dev-a Task' '$MOCK_LOG'"
# one look decides and sends: what changes during the dispatch is no failure
d45() { n45; MOCK_AGENTS=$(ag45 idle idle) on45 "$free45" env SQUAD_DISPATCH_QUEUE_WAIT=1 "$squad" dispatch dev-a "$1" >/dev/null 2>&1 || rc45=$?; end45 "$1" || true; }
reset_log; READ45='4 99 Where?\n❯ 1. Here\n  2. There' d45 T-471
check "045: a dialog that opens after the last look leaves no DISPATCH that failed" sh -c "grep -q ' dev-a T-471 DISPATCH round' .team/events.log && grep -q 'agent prompt dev-a Task T-471' '$MOCK_LOG' && ! grep -q ' dev-a T-471 DISPATCH_FAILED' .team/events.log"
reset_log; READ45='3 99 Where?\n❯ 1. Here\n  2. There' d45 T-472
check "045: a dialog that opens before it queues the task, with no DISPATCH" sh -c "grep -q ' dev-a T-472 DISPATCH_QUEUED .*(dialog)' .team/events.log && ! grep -q ' dev-a T-472 DISPATCH round' .team/events.log && ! grep -q 'agent prompt dev-a Task' '$MOCK_LOG'"
rc45=0; n45; MOCK_AGENTS=$(ag45 idle idle) SQUAD_DISPATCH_QUEUED=1 READ45='3 99 Where?\n❯ 1. Here\n  2. There' on45 "$free45" "$squad" dispatch dev-a T-474 >/dev/null 2>&1 || rc45=$?
check "045: a queued delivery goes back to its waiter (exit 75), with no DISPATCH and no failure" sh -c "[ $rc45 = 75 ] && ! grep -qE ' dev-a T-474 DISPATCH' .team/events.log"
reset_log; READ45='3 3 Loading' d45 T-475
check "045: starting: one look at a screen that is being drawn does not fail the dispatch" log_has "agent prompt dev-a Task T-475"
reset_log; LIST45=5 d45 T-476
check "045: unknown: nor does one 'agent list' that fails" log_has "agent prompt dev-a Task T-476"
# messages: the lead, a rule, the planner, the critic, the observer, the stranded Enter
at45 lead; reset_log; o45=$(MOCK_AGENTS=$(ag45 idle idle) lead45 "$free45" "$squad" "done" dev-a T-458 BLOCKED 2>&1 || true)
check "045: limit: squad done types nothing into a lead at its limit, and says that the notice is held" sh -c "printf '%s' \"\$1\" | grep -q '^held: lead is at its usage limit' && ! grep -q 'agent prompt lead' '$MOCK_LOG'" _ "$o45"
MOCK_AGENTS=$(ag45 idle idle) lead45 "$free45" w45; check "045: limit: nor does the watch" refuses typed45 lead
rm -f .team/seats/lead.limit; MOCK_AGENTS=$(ag45 working idle) w45
check "045: busy: the kept notice goes to a lead at work" log_has "agent prompt lead [squad] dev-a finished T-458: BLOCKED"
e45 lead T-458 SEEN; e45 dev-a T-459 DISPATCH round=1; reset_log
at45 dev-a; o45=$(MOCK_AGENTS=$(ag45 idle idle) on45 "$free45" "$squad" notify PROTOCOL.md "a rule" 2>&1 || true); rm -f "$L45"
check "045: limit: a rule is not typed into a seat at its limit, and the seat is named with its state" sh -c "printf '%s' \"\$1\" | grep -q 'not told.* dev-a (limit)' && ! grep -q 'agent prompt dev-a' '$MOCK_LOG'" _ "$o45"
reset_log; : >"$DOWN45"; o45=$("$squad" notify PROTOCOL.md "a rule" 2>&1 || true); rm -f "$DOWN45"
check "045: unknown: nor into a seat that herdr does not answer for" sh -c "printf '%s' \"\$1\" | grep -q 'not told.* dev-a (unknown)' && ! grep -q 'agent prompt dev-a' '$MOCK_LOG'" _ "$o45"
cp .team/team.conf "$tmp/conf45p"; printf 'seat planner claude planner -\nseat critic claude critic -\n' >>.team/team.conf   # (a team with a planner has the plan gate: only here)
at45 planner; reset_log; o45=$(MOCK_AGENTS=$(ag45 idle idle) MOCK_PANE_TEXT=$free45 "$squad" plan "A goal" 2>&1 || true)
check "045: limit: squad plan types nothing into a planner at its limit, and says so" sh -c "printf '%s' \"\$1\" | grep -q 'planner) is at its usage limit: nothing was sent' && ! grep -q 'agent prompt planner' '$MOCK_LOG'" _ "$o45"
[ -f .team/PLAN.md ] || { : >.team/PLAN.md; np45=1; }   # the critique wants a plan, whatever preset made this team
at45 critic; reset_log; o45=$(MOCK_AGENTS=$(ag45 idle idle) MOCK_PANE_TEXT=$free45 "$squad" plan --critique 2>&1 || true)
check "045: limit: nor squad plan --critique into the critic" sh -c "printf '%s' \"\$1\" | grep -q 'critic) is at its usage limit: nothing was sent' && ! grep -q 'agent prompt critic' '$MOCK_LOG'" _ "$o45"
[ -z "${np45:-}" ] || rm -f .team/PLAN.md
cp "$tmp/conf45p" .team/team.conf; rm -rf .team/plan
printf 'seat observer claude observer -\n' >>.team/team.conf
at45 observer; reset_log; MOCK_AGENTS=$(ag45 idle idle) MOCK_PANE_TEXT=$free45 "$squad" watch --once --observe >/dev/null 2>&1 || true
check "045: limit: no observer pass" refuses typed45 observer
rm -f .team/seats/observer.limit; MOCK_AGENTS=$(ag45 idle idle) MOCK_PANE_ONLY=none MOCK_PANE_TEXT=x "$squad" watch --once --observe >/dev/null 2>&1 || true
check "045: ready: the observer pass goes out" log_has "agent prompt observer Observer pass"
cp "$tmp/conf45p" .team/team.conf
at45 lead; reset_log; o45=$(MOCK_AGENTS=$(ag45 idle idle) lead45 "$free45" "$squad" brief 2>&1 || true); rm -f .team/seats/lead.limit
check "045: limit: squad brief types nothing into a lead at its limit, and names the state" sh -c "printf '%s' \"\$1\" | grep -q 'could not brief lead (limit' && ! grep -q 'agent prompt lead' '$MOCK_LOG'" _ "$o45"
# the stranded Enter: not into a seat that went to its limit screen after the send
reset_log; rm -f "$tmp/pane45"
MOCK_AGENTS=$(ag45 idle idle) MOCK_PANE_FILE="$tmp/pane45" MOCK_PANE_TEXT=$free45 MOCK_ON_PROMPT="case \$4 in Task*) echo $(now45) - >'$PWD/$L45'; printf '%s\n' '❯ Task T-460 is yours. Read $tmp/p45/.team/tasks/T-460.md' >'$tmp/pane45' ;; esac" SQUAD_DISPATCH_WAIT=2 "$squad" dispatch dev-a T-460 >/dev/null 2>"$tmp/err45" || true
rm -f "$tmp/pane45" "$L45"
check "045: limit: a stranded task gets no Enter, and the message has the state" sh -c "grep -q 'agent prompt dev-a Task T-460' '$MOCK_LOG' && ! grep -q 'agent send-keys' '$MOCK_LOG' && grep -q 'did not start on T-460 within 2s (limit)' '$tmp/err45'"
# limit_fallback: Escape at the limit, then /model; the words that stay on the screen do not hold the seat any more
cp .team/team.conf "$tmp/conf45"; printf 'limit_fallback claude-test-tier\n' >>.team/team.conf; reset_log; at45 dev-a
MOCK_AGENTS=$(ag45 idle idle) on45 "$lim45" w45
check "045: limit: a switch to another model ends the limit" test ! -e "$L45"
check "045: limit: the fallback presses Escape, then types /model" sh -c "grep -q 'agent send-keys dev-a Escape' '$MOCK_LOG' && grep -q 'agent prompt dev-a /model claude-test-tier' '$MOCK_LOG'"
reset_log; at45 dev-a; rm -f .team/observer/.watchdog/fallback-dev-a; MOCK_AGENTS=$(ag45 idle idle) MOCK_FAIL_PROMPT=dev-a on45 "$lim45" w45
check "045: a switch that did not go through is tried again" test ! -e .team/observer/.watchdog/fallback-dev-a
check "045 (verifier): and the seat is still held at its limit meanwhile" test -e "$L45"
# the hook's report is a sign for the watch too, whatever the screen shows
rm -f .team/observer/.watchdog/*-dev-a; at45 dev-a; reset_log; MOCK_AGENTS=$(ag45 idle idle) on45 "$(printf "  ⎿  You've hit\n     your limit\n❯ ")" w45
check "045 (verifier): a limit that only the hook reported is switched too (a wrapped or other text)" sh -c "grep -q 'agent send-keys dev-a Escape' '$MOCK_LOG' && grep -q 'agent prompt dev-a /model claude-test-tier' '$MOCK_LOG'"
at45 dev-a; rm -f .team/observer/.watchdog/held-limit-dev-a; reset_log; MOCK_AGENTS=$(ag45 idle idle) on45 "$free45" w45
check "045 (verifier): a second limit, on the fallback model, tells the owner and presses no key" sh -c "grep -q 'notification show squad: dev-a at its usage limit' '$MOCK_LOG' && ! grep -q 'agent send-keys' '$MOCK_LOG'"
rm -f .team/observer/.watchdog/*-dev-a "$L45"; reset_log; MOCK_AGENTS=$(ag45 idle idle) on45 "$(printf 'Weekly limit reached\n❯ ')" w45
check "045: the fallback also switches a seat with the words and no report of its hook" sh -c "grep -q 'agent send-keys dev-a Escape' '$MOCK_LOG' && grep -q 'agent prompt dev-a /model claude-test-tier' '$MOCK_LOG'"
rm -f .team/observer/.watchdog/*-dev-a; reset_log; n45; LIST45=3- MOCK_AGENTS=$(ag45 idle idle) on45 "$lim45" w45
check "045: a switch that the table refuses tells the owner the state, and no key is pressed" sh -c "grep -q 'notification show squad: dev-a at its usage limit .*(unknown)' '$MOCK_LOG' && ! grep -q 'agent send-keys' '$MOCK_LOG'"
cp "$tmp/conf45" .team/team.conf; rm -f .team/observer/.watchdog/*-dev-a "$L45"
# a restart waits for a real end: a failed 'agent list' is not "off"
printf 'seat_restart on\n' >>.team/team.conf; e45 dev-a T-461 DISPATCH round=1; reset_log; : >.team/seats/dev-a.no-options
MOCK_WS='{"result":{"workspaces":[{"workspace_id":"w2","label":"p45 team"}]}}' MOCK_PANES='{"result":{"panes":[{"pane_id":"w2:p2","label":"dev-a"}]}}' MOCK_AGENTS=$(ag45 working idle) MOCK_CMDLINE="claude --resume 1" \
  MOCK_ON_PROMPT="case \$4 in /exit) : >'$DOWN45' ;; esac" on45 "$free45" w45
rm -f "$DOWN45"
check "045: unknown: a restart types /exit and does not start a seat whose end herdr did not confirm" sh -c "grep -q 'agent prompt dev-a /exit' '$MOCK_LOG' && ! grep -q 'agent start dev-a' '$MOCK_LOG' && grep -q ' dev-a T-461 SEAT_RESTART_FAILED it did not exit' .team/events.log"
cp "$tmp/conf45" .team/team.conf; rm -f .team/seats/dev-a.no-options .team/observer/.watchdog/*-dev-a; e45 dev-a T-461 DONE
# the note after a restart that opens into a dialog is kept, and goes out when the dialog is gone
ws45='{"result":{"workspaces":[{"workspace_id":"w2","label":"p45 team"}]}}'; gone45='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"}]}}'
up45() { : >.team/seats/dev-a.no-options; rm -f "$tmp/exited" "$tmp/pane45" .team/observer/.watchdog/*-dev-a
  MOCK_WS=$ws45 MOCK_PANES='{"result":{"panes":[{"pane_id":"w2:p2","label":"dev-a"}]}}' MOCK_AGENTS=$(ag45 working idle) MOCK_AGENTS_GONE=$gone45 MOCK_CMDLINE="claude --resume 1" MOCK_PANE_FILE="$tmp/pane45" MOCK_PANE_TEXT=$free45 \
    MOCK_ON_PROMPT="case \$4 in /exit) printf '%s\n' 'Trust?' '❯ 1. Yes' '  2. No' >'$tmp/pane45' ;; esac" w45; rm -f "$tmp/exited" "$tmp/pane45" .team/seats/dev-a.no-options; }
again45() { MOCK_AGENTS=$(ag45 working idle) MOCK_CMDLINE="claude --append-system-prompt-file $PWD/.team/seats/dev-a.md" MOCK_PANE_TEXT=$free45 w45; }
printf 'seat_restart on\n' >>.team/team.conf; e45 dev-a T-477 DISPATCH round=1; reset_log; up45
check "045: the note is not typed into the dialog of a seat that was started again" sh -c "grep -q 'agent start dev-a' '$MOCK_LOG' && ! grep -q 'agent prompt dev-a .squad. squad started you again' '$MOCK_LOG'"
printf '%s\n%s\n' T-477 '[squad] squad started you again (older) T-477' >.team/seats/dev-a.note.claim.999999   # a watch that stopped with the claimed note
rm -f "$tmp/seen45"; MOCK_ON_PROMPT="[ ! -e '$PWD/.team/seats/dev-a.note' ] || : >'$tmp/seen45'" again45; again45
check "045 (verifier): a note is claimed (moved) before it is typed" test ! -e "$tmp/seen45"
check "045: a note that a stopped watch had claimed does not replace a newer one" refuses log_has "(older)"
check "045: it goes out when the dialog is gone, once" test "$(grep -c 'agent prompt dev-a \[squad\] squad started you again .*T-477' "$MOCK_LOG")" = 1
reset_log; printf 'T-477\n[squad] squad started you again\n' >.team/seats/dev-a.note; e45 dev-a T-477 DONE; again45
check "045: and not at all when the task was finished meanwhile" sh -c "! grep -q 'squad started you again' '$MOCK_LOG' && test ! -e .team/seats/dev-a.note"
# the review: a seat that was gone and is started again with an old report of a limit gets its note, and the note of an older restart goes
e45 dev-a T-479 DISPATCH round=1; at45 dev-a; printf 'T-479\n[squad] older note\n' >.team/seats/dev-a.note; rm -f "$tmp/pinfo" .team/observer/.watchdog/*-dev-a; reset_log
gone45b='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"}]}}'
MOCK_WS=$ws45 MOCK_PANES='{"result":{"panes":[{"pane_id":"w2:p2","label":"dev-a"}]}}' MOCK_AGENTS=$gone45b MOCK_AGENTS_LATER=$(ag45 working idle) MOCK_PANE_TEXT=$free45 w45
check "045 (limit): a seat that is started again with an old report of a limit gets its note" sh -c "grep -q 'agent start dev-a' '$MOCK_LOG' && grep -q 'agent prompt dev-a .squad. squad started you again .*T-479' '$MOCK_LOG' && test ! -e '$L45'"
check "045: and the note of an older restart goes" sh -c "! grep -q 'older note' '$MOCK_LOG' && test ! -e .team/seats/dev-a.note"
e45 dev-a T-479 DONE
# the lead's note after a restart that opens into a dialog is kept too
ag45l() { printf '{"result":{"agents":[%s{"name":"dev-a","agent_status":"working","pane_id":"w2:p2"}]}}' "$1"; }; rm -f "$tmp/pinfo" .team/observer/.watchdog/*-lead; reset_log
MOCK_WS=$ws45 MOCK_PANES='{"result":{"panes":[{"pane_id":"w2:p1","label":"lead"}]}}' MOCK_AGENTS=$(ag45l '') MOCK_AGENTS_LATER=$(ag45l '{"name":"lead","agent_status":"blocked","pane_id":"w2:p1"},') MOCK_PANE_TEXT=$free45 w45
check "045: the lead's note is not typed into a dialog, and is kept" sh -c "grep -q 'agent start lead' '$MOCK_LOG' && ! grep -q 'agent prompt lead' '$MOCK_LOG' && grep -q 'restart' .team/observer/.lead-lines/*"
rm -f "$tmp/pinfo"; MOCK_AGENTS=$(ag45l '{"name":"lead","agent_status":"idle","pane_id":"w2:p1"},') MOCK_CMDLINE="claude --append-system-prompt-file $PWD/.team/seats/lead.md" MOCK_PANE_TEXT=$free45 w45
check "045: and goes out when the dialog is gone" grep -qE 'agent prompt lead .*restart' "$MOCK_LOG"
cp "$tmp/conf45" .team/team.conf; rm -f .team/observer/.watchdog/*-dev-a .team/observer/.watchdog/*-lead
# the SEAT_* events go through one function, with the state of the event from a table
ev45() { sed -n "/^SEAT_EVENTS='/,/^'/p" "$here/../bin/squad" | awk 'NF == 2 { print $1 }' | sort | tr '\n' ' '; }
check "045: every SEAT_ event of the task table is in SEAT_EVENTS, and the reverse" test -n "$(ev45)" -a "$(ev45)" = "$(sed -n "/^TASK_TABLE='/,/^'/p" "$here/../bin/squad" | grep -oE 'SEAT_[A-Z_]+' | sort | tr '\n' ' ')"
rawev45() { grep -cE '(^|[^_])log_event +"[^"]*" +[^ ]+ +"?SEAT_' "$1" || true; }
check "045: no SEAT_ event is logged past that function" test "$(rawev45 "$here/../bin/squad")" = 0
printf '%s\n' 'log_event "$n" "${t:--}" SEAT_GONE "x"' 'log_event "$n" - "SEAT_$k"' 'seat_log_event "$n" - SEAT_GONE' >"$tmp/raw45"
check "045: and that check finds each raw one" test "$(rawev45 "$tmp/raw45")" = 2
e45 dev-a T-462 DISPATCH round=1; rm -rf .team/observer/.alerted .team/seats/dev-a.state; MOCK_AGENTS='{"result":{"agents":[{"name":"lead","agent_status":"idle"}]}}' w45
check "045: an event's text stays as it was, and its state is kept" sh -c "grep -q ' dev-a T-462 SEAT_DEAD\$' .team/events.log && grep -q '^stopped ' .team/seats/dev-a.state"
# the one sender: the only 'agent prompt' and 'agent send-keys' of bin/squad are in seat_send and seat_press, and these ask first
raw45() { awk '/^[a-z_0-9]+\(\) *\{/ { fn = $1; sub(/\(.*/, "", fn) } /^}/ { fn = "" } /agent +["\047]?(prompt|send-keys|send)([^a-z-]|$)/ && fn != "seat_send" && fn != "seat_press" { print NR }' "$1"; }
asks45() { local f; for f in seat_send seat_press; do sed -n "/^$f() {/,/^}/p" "$1" | awk '/seat_may_type/ { a = 1 } /agent (prompt|send-keys)/ { exit !a }' || return 1; grep -q 'agent ' < <(sed -n "/^$f() {/,/^}/p" "$1") || return 1; done; }
check "045: squad types into a seat only in seat_send and seat_press" test -z "$(raw45 "$here/../bin/squad")"
check "045: and both ask seat_may_type first" asks45 "$here/../bin/squad"
{ cat "$here/../bin/squad"; printf '%s\n' 'x() {' '  herdr_team agent prompt "$1" hi' '}' 'herdr agent send-keys dev-a Enter'; } >"$tmp/raw45"
check "045: and that check finds a planted raw call (both)" test "$(raw45 "$tmp/raw45" | wc -l | tr -d ' ')" = 2
sed '/seat_may_type "\$1" "\$2" || return 2/d' "$here/../bin/squad" >"$tmp/raw45"
check "045: and a sender that does not ask" refuses asks45 "$tmp/raw45"
PATH=$PATH45; unset SQUAD_MODEL_WAIT SQUAD_QUEUE_POLL SQUAD_DISPATCH_WAIT SQUAD_EXIT_WAIT
# ---- 031: a withdrawn task is not dispatched; a short lock has an owner ----
cd "$tmp"; "$squad" new p31 >/dev/null 2>&1; cd p31; reset_log; rm -f "$tmp/state"
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat tester claude tester -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
ev31() { local k=0; until grep -q "$1" .team/events.log; do k=$((k + 1)); [ "$k" -lt 20 ] || return 1; sleep 1; done; }   # <pattern>: within 20 s
q31() { echo working >"$tmp/state"; MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a "$1" >/dev/null 2>&1 || true; }
printf 'x\n' >.team/reports/T-311-contract.md; printf 'x\n' >.team/reports/T-312-contract.md; printf 'x\n' >.team/reports/T-313-contract.md
q31 T-311; q31 T-312
MOCK_TESTER=working MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch tester CANDIDATE-31 >/dev/null 2>&1 || true
check "031 (verifier): a candidate waits in the tester's queue" grep -q ' tester CANDIDATE-31 DISPATCH_QUEUED' .team/events.log
"$squad" "done" lead CANDIDATE-31 WITHDRAWN >/dev/null 2>&1 || true
check "031 (verifier): the queued dispatch of a withdrawn candidate is removed, and an event says so" ev31 ' tester CANDIDATE-31 DISPATCH_DROPPED withdrawn'
check "031: the first event of a team can be a queued dispatch" grep -q ' dev-a T-311 DISPATCH_QUEUED' .team/events.log
"$squad" "done" dev-a T-312 WITHDRAWN >/dev/null 2>&1 || true
"$squad" "done" lead T-311 WITHDRAWN >/dev/null 2>&1 || true
check "031: the queued dispatch of a withdrawn task is removed, and an event says so" ev31 ' dev-a T-311 DISPATCH_DROPPED withdrawn'
check "031: no request of it stays" sh -c "for k in 1 2 3 4 5 6 7 8 9 10; do ls .team/seats/dev-a.pending 2>/dev/null | grep -q T-311 || exit 0; sleep 1; done; exit 1"
reset_log; echo idle >"$tmp/state"
check "031: only the lead withdraws: the other queued task goes out" ev31 ' dev-a T-312 DISPATCH round=1'
check "031: the withdrawn task is not sent to the seat" sh -c "! grep -q ' dev-a T-311 DISPATCH round' .team/events.log && ! grep -q 'Task T-311 is yours' '$MOCK_LOG'"
check "031 (verifier): the withdrawn candidate is not sent" sh -c "! grep -q ' tester CANDIDATE-31 DISPATCH round' .team/events.log"
for k in 1 2 3 4 5 6 7 8 9 10; do [ ! -L .team/seats/dev-a.dispatching ] && break; sleep 1; done
"$squad" "done" dev-a T-312 DONE >/dev/null 2>&1 || true
q31 T-311; echo idle >"$tmp/state"
check "031: a task dispatched again after its withdrawal is sent" ev31 ' dev-a T-311 DISPATCH round='
for k in 1 2 3 4 5 6 7 8 9 10; do [ ! -L .team/seats/dev-a.dispatching ] && break; sleep 1; done
# withdrawn while the delivery is between the clear and the send, queued or direct
printf 'x\n' >.team/reports/T-314-contract.md; printf 'x\n' >.team/reports/T-315-contract.md
"$squad" "done" dev-a T-311 DONE >/dev/null 2>&1 || true; reset_log
on31() { printf '%s' "case \"\$3:\$4\" in dev-a:/clear) '$squad' done lead $1 WITHDRAWN ;; esac"; }   # recorded while the clear is typed, before it returns
MOCK_ON_PROMPT=$(on31 T-314) q31 T-314; echo idle >"$tmp/state"
check "031 (review): the withdrawal came during the delivery" ev31 ' lead T-314 WITHDRAWN'
check "031 (review): a withdrawal during the delivery stops it" ev31 ' dev-a T-314 DISPATCH_DROPPED withdrawn'
sleep 1; check "031 (review): nothing was sent, and the lead gets no failure" sh -c "! grep -q 'Task T-314 is yours' '$MOCK_LOG' && ! grep -q ' dev-a T-314 DISPATCH round' .team/events.log && ! grep -q 'T-314 to dev-a failed' '$MOCK_LOG'"
echo idle >"$tmp/state"; reset_log
MOCK_ON_PROMPT=$(on31 T-315) MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-315 >"$tmp/o31" 2>&1 || true
check "031 (review): a direct dispatch is stopped too, with the reason" sh -c "grep -q ' lead T-315 WITHDRAWN' .team/events.log && grep -q 'withdrawn' '$tmp/o31' && ! grep -q ' dev-a T-315 DISPATCH round' .team/events.log"
echo idle >"$tmp/state"
# withdrawn between the look at the seat and the DISPATCH line
printf 'x\n' >.team/reports/T-317-contract.md; mkdir -p "$tmp/sd31/bin"; cp -R "$here/../templates" "$here/../presets" "$tmp/sd31/"
sed "s/^  \${SEAT_SENDING:-:} || return 3/  [ \"\$1\" != task ] || '$(printf '%s' "$squad" | sed 's/[&|\/]/\\&/g')' done lead T-317 WITHDRAWN >\/dev\/null 2>\&1\n&/" "$here/../bin/squad" >"$tmp/sd31/bin/squad"; chmod +x "$tmp/sd31/bin/squad"
reset_log; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$tmp/sd31/bin/squad" dispatch dev-a T-317 >"$tmp/o31" 2>&1 || true
check "031 (CodeRabbit): a withdrawal after the look at the seat stops the send" sh -c "grep -q ' lead T-317 WITHDRAWN' .team/events.log && grep -q 'withdrawn' '$tmp/o31' && ! grep -q ' dev-a T-317 DISPATCH round' .team/events.log && ! grep -q 'Task T-317 is yours' '$MOCK_LOG'"
check "031 (CodeRabbit): and its lock is free" test ! -e .team/.withdraw.lock
# withdrawn during the waits, and the last look finds a dialog: nothing is queued again, the task has no holder
printf 'x\n' >.team/reports/T-318-contract.md
sed "s/^  seat_may_type \"\$1\" \"\$2\" || return 2/  [ \"\$1\" != task ] || { '$(printf '%s' "$squad" | sed 's/[&|\/]/\\&/g')' done lead T-318 WITHDRAWN >\/dev\/null 2>\&1; SEAT_NOW=dialog; return 2; }\n&/" "$here/../bin/squad" >"$tmp/sd31/bin/squad"
reset_log; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 "$tmp/sd31/bin/squad" dispatch dev-a T-318 >"$tmp/o31" 2>&1 || true
check "031 (review): a withdrawal before a refused last look queues nothing" sh -c "grep -q ' lead T-318 WITHDRAWN' .team/events.log && grep -q 'withdrawn' '$tmp/o31' && ! grep -qE ' dev-a T-318 DISPATCH( round|_QUEUED waits)' .team/events.log && '$squad' state T-318 | grep -qx holders"
# withdrawn between the look at a busy seat and the QUEUED line
printf 'x\n' >.team/reports/T-320-contract.md
sed "s/^  contract=\$(request_kind \"\$@\")/  '$(printf '%s' "$squad" | sed 's/[&|\/]/\\&/g')' done lead T-320 WITHDRAWN >\/dev\/null 2>\&1\n&/" "$here/../bin/squad" >"$tmp/sd31/bin/squad.2"; cp "$tmp/sd31/bin/squad" "$tmp/sd31/bin/squad.3"; cat "$tmp/sd31/bin/squad.2" >"$tmp/sd31/bin/squad"
echo working >"$tmp/state"; MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 "$tmp/sd31/bin/squad" dispatch dev-a T-320 >"$tmp/o31" 2>&1 || true; echo idle >"$tmp/state"
check "031 (CodeRabbit): a withdrawal before the QUEUED line queues nothing, and the lock is free" sh -c "grep -q ' lead T-320 WITHDRAWN' .team/events.log && grep -q 'withdrawn' '$tmp/o31' && ! grep -q ' dev-a T-320 DISPATCH_QUEUED' .team/events.log && test ! -e .team/.withdraw.lock"
cat "$tmp/sd31/bin/squad.3" >"$tmp/sd31/bin/squad"
# the same for a queued delivery: dropped, not failed
printf 'x\n' >.team/reports/T-319-contract.md; sed 's/ T-318 WITHDRAWN/ T-319 WITHDRAWN/; s/SEAT_NOW=dialog; return 2/SEAT_NOW=starting; return 2/' "$tmp/sd31/bin/squad" >"$tmp/sd31/bin/squad.2"; cat "$tmp/sd31/bin/squad.2" >"$tmp/sd31/bin/squad"
reset_log; MOCK_DYNAMIC=1 SQUAD_DISPATCH_WAIT=5 SQUAD_DISPATCH_QUEUED=1 "$tmp/sd31/bin/squad" dispatch dev-a T-319 >"$tmp/o31" 2>&1 || true
check "031 (review): a queued delivery of it is dropped, not failed" sh -c "grep -q ' dev-a T-319 DISPATCH_DROPPED withdrawn' .team/events.log && ! grep -q ' dev-a T-319 DISPATCH_FAILED' .team/events.log"
echo idle >"$tmp/state"
# a request whose waiter is gone (a restart), for a task withdrawn meanwhile: the lead is not asked to send it again
mkdir -p .team/seats/dev-a.pending; printf 'squad-request\0dev-a\0T-313\0' >".team/seats/dev-a.pending/1795000000000000000-999999-T-313"
printf '%s dev-a T-313 DISPATCH_QUEUED waits for dev-a to be free\n%s lead T-313 WITHDRAWN\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(date '+%Y-%m-%d %H:%M:%S')" >>.team/events.log
reset_log; "$squad" watch --once >/dev/null 2>&1 || true
check "031: a lost request of a withdrawn task is dropped, with its event, and the lead gets no line" sh -c "! ls .team/seats/dev-a.pending .team/seats/claims 2>/dev/null | grep -q T-313 && grep -q ' dev-a T-313 DISPATCH_DROPPED withdrawn' .team/events.log && ! grep -q 'T-313 waited' '$MOCK_LOG'"
# queued, withdrawn, queued again, and both waiters stopped: one request is left to ask about
printf 'squad-request 0\0dev-a\0T-316\0' >".team/seats/dev-a.pending/1795000000000000001-999998-T-316"; e31() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>.team/events.log; }
e31 dev-a T-316 DISPATCH_QUEUED waits; e31 lead T-316 WITHDRAWN; n31=$(wc -l <.team/events.log | tr -d ' '); e31 dev-a T-316 DISPATCH_QUEUED waits
printf "squad-request $n31\\0dev-a\\0T-316\\0" >".team/seats/dev-a.pending/1795000000000000002-999997-T-316"; reset_log
"$squad" watch --once >/dev/null 2>&1 || true
check "031 (review): each lost request is judged by its own place in the log" sh -c "[ \$(grep -c 'T-316 waited' '$MOCK_LOG') = 1 ] && [ \$(grep -c ' dev-a T-316 DISPATCH_DROPPED withdrawn' .team/events.log) = 1 ]"
# the contract that a dispatch asks for itself: a withdrawal after the task was sent stops it, and one before this dispatch frees the way
sed "s/^    log_event \"\$seat\" \"\$task\" CONTRACT_DEFERRED/  '$(printf '%s' "$squad" | sed 's/[&|\/]/\\&/g')' done lead T-322 WITHDRAWN >\/dev\/null 2>\&1\n&/" "$here/../bin/squad" >"$tmp/sd31/bin/squad"
echo idle >"$tmp/state"; reset_log; MOCK_TESTER=working MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$tmp/sd31/bin/squad" dispatch dev-a T-322 >"$tmp/o31" 2>&1 || true
check "031 (verifier): no contract is asked for a task withdrawn after its dispatch, and the lead is not told to send it" sh -c "grep -q ' lead T-322 WITHDRAWN' .team/events.log && grep -q ' dev-a T-322 CONTRACT_DEFERRED' .team/events.log && ! grep -q ' tester T-322 DISPATCH_QUEUED' .team/events.log && ! grep -q 'contract for T-322 was not sent' '$MOCK_LOG'"
e31 tester T-323 DISPATCH_QUEUED contract=1 waits; e31 lead T-323 WITHDRAWN; echo idle >"$tmp/state"
MOCK_TESTER=working MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch dev-a T-323 >"$tmp/o31" 2>&1 || true
check "031 (verifier): a withdrawn contract request is not taken for a waiting one: the new dispatch asks for its own" sh -c "[ \$(grep -c ' tester T-323 DISPATCH_QUEUED contract=1' .team/events.log) = 2 ]"
"$squad" "done" lead T-323 WITHDRAWN >/dev/null 2>&1 || true; check "031: and it is dropped with its task" ev31 ' tester T-323 DISPATCH_DROPPED withdrawn'; echo idle >"$tmp/state"
# the same with the files of an older squad, which have no place in the log: the time in the file's name decides
q31f() { date -r "$1" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || date -d "@$1" '+%Y-%m-%d %H:%M:%S'; }; n31=$(date +%s)
printf 'squad-request\0dev-a\0T-321\0' >".team/seats/dev-a.pending/$((n31 - 300))000000000-999996-T-321"; printf 'squad-request\0dev-a\0T-321\0' >".team/seats/dev-a.pending/$((n31 - 100))000000000-999995-T-321"
printf '%s dev-a T-321 DISPATCH_QUEUED waits\n%s lead T-321 WITHDRAWN\n%s dev-a T-321 DISPATCH_QUEUED waits\n' "$(q31f $((n31 - 301)))" "$(q31f $((n31 - 200)))" "$(q31f $((n31 - 100)))" >>.team/events.log
reset_log; "$squad" watch --once >/dev/null 2>&1 || true
check "031 (CodeRabbit): two lost requests of an older squad around a withdrawal: one is dropped, one is asked about" sh -c "[ \$(grep -c 'T-321 waited' '$MOCK_LOG') = 1 ] && [ \$(grep -c ' dev-a T-321 DISPATCH_DROPPED withdrawn' .team/events.log) = 1 ]"
# a short lock: its owner decides, not its age
{ sed -n '/^machine_id() {/,/^}/p;/^mutex_dead() {/,/^}/p;/^mutex() {/,/^}/p' "$here/../bin/squad"; printf '%s\n' 'MACHINE_ID=""; die() { exit 1; }; mutex "$1"; test "$(cut -d" " -f1-3 "$1")" = "$$ $(machine_id)"'; } >"$tmp/claim31"
check "031 (verifier): a held lock names its process, machine and boot" bash "$tmp/claim31" "$tmp/m31"
L31=.team/.feedback.lock
id31=$("$squad" _machine); host31=${id31% *}; boot31=${id31#* }; old31() { touch -t 202601010000 "$L31"; }
sleep 300 & alive31=$!
printf '%s %s %s 1\n' "$alive31" "$host31" "$boot31" >"$L31"; old31
check "031: a lock whose owner is alive is never removed, however old it is" sh -c "SQUAD_MUTEX_TRIES=3 '$squad' feedback 'x' 2>&1 | grep -q 'cannot create the lock' && grep -q '^$alive31 ' $L31"
check "031: and the message names the owner" sh -c "SQUAD_MUTEX_TRIES=3 '$squad' feedback 'x' 2>&1 | grep -q 'process $alive31'"
kill "$alive31"; wait "$alive31" 2>/dev/null || true
printf '%s %s %s 1\n' "$alive31" "$host31" "$boot31" >"$L31"
check "031: a lock whose owner is gone is taken at once, also a new one" env SQUAD_MUTEX_TRIES=3 "$squad" feedback "y31"
printf '%s other-machine %s 1\n' "$alive31" "$boot31" >"$L31"; old31
check "031: a lock of another machine is not removed, and the message says what to do" sh -c "SQUAD_MUTEX_TRIES=3 '$squad' feedback z 2>&1 | grep -q 'if that process is gone, delete .*feedback.lock'"
printf '%s %s an-older-boot 1\n' $$ "$host31" >"$L31"
check "031 (review): a lock from before a restart of this machine is left over, also when its number runs again" env SQUAD_MUTEX_TRIES=3 "$squad" feedback "y34"
check "031 (review): the machine's identity is not its network name" sh -c "mkdir -p '$tmp/h31'; printf '#!/bin/sh\necho other-name\n' >'$tmp/h31/uname'; chmod +x '$tmp/h31/uname'; test \"\$(PATH='$tmp/h31':\$PATH '$squad' _machine)\" = '$id31'"
# a sandbox refuses the look at a process: that is no proof that it is gone
sed 's/^mutex_dead() {/kill() { case "$*" in "-0 $SBX31") : >"$SBX31M"; echo "kill: ($2) - Operation not permitted" >\&2; return 1 ;; *) builtin kill "$@" ;; esac; }\nps() { return 126; }\n&/' "$here/../bin/squad" >"$tmp/sq31"; mkdir -p "$tmp/sb31/bin"; cp "$tmp/sq31" "$tmp/sb31/bin/squad"; chmod +x "$tmp/sb31/bin/squad"; cp -R "$here/../templates" "$here/../presets" "$tmp/sb31/"
sleep 300 & alive31=$!; printf '%s %s %s 1\n' "$alive31" "$host31" "$boot31" >"$L31"
check "031 (review): a process that cannot be looked at is alive" sh -c "! SBX31M='$tmp/sbx31' SBX31=$alive31 SQUAD_MUTEX_TRIES=3 '$tmp/sb31/bin/squad' feedback z >/dev/null 2>&1 && grep -q '^$alive31 ' $L31 && test -e '$tmp/sbx31'"
# a sandbox that cannot read the boot writes "-": unknown is not "another boot"
printf '%s %s - 1\n' "$alive31" "$host31" >"$L31"
check "031 (verifier): a live owner whose boot is unknown keeps its lock" sh -c "! SQUAD_MUTEX_TRIES=3 '$squad' feedback z >/dev/null 2>&1 && grep -q '^$alive31 ' $L31"
mkdir -p "$tmp/sc31/bin"; sed 's/^    MACHINE_ID="${m:-$(uname -n)} ${b:--}"/    b=""\n&/' "$here/../bin/squad" >"$tmp/sc31/bin/squad"; chmod +x "$tmp/sc31/bin/squad"; cp -R "$here/../templates" "$here/../presets" "$tmp/sc31/"
check "031 (verifier): the stand-in cannot read its boot" test "$("$tmp/sc31/bin/squad" _machine)" = "$host31 -"
printf '%s %s %s 1\n' "$alive31" "$host31" "$boot31" >"$L31"
check "031 (verifier): a waiter that cannot read its boot leaves a live owner's lock" sh -c "! SQUAD_MUTEX_TRIES=3 '$tmp/sc31/bin/squad' feedback z >/dev/null 2>&1 && grep -q '^$alive31 ' $L31"
kill "$alive31"; wait "$alive31" 2>/dev/null || true; rm -f "$L31"
: >"$L31"
check "031: a lock with no owner (an older squad) younger than a minute is held" refuses env SQUAD_MUTEX_TRIES=3 "$squad" feedback "z"
old31
check "031: and older than a minute it is taken" env SQUAD_MUTEX_TRIES=3 "$squad" feedback "y32"
rm -f "$L31"; mkdir "$L31"; old31
check "031: so is the lock folder of an older squad" env SQUAD_MUTEX_TRIES=3 "$squad" feedback "y33"
# two waiters at one abandoned lock: a waiter that saw the dead owner, slept, and removes the lock would remove the next owner's
mkdir -p "$tmp/b31"; cat >"$tmp/b31/rm" <<'SH'
#!/bin/sh
case "$*" in *.feedback.lock) if mkdir "$B31/first" 2>/dev/null; then sleep 2; fi ;; esac
exec /bin/rm "$@"
SH
printf '#!/bin/sh\n%s "$@"; rc=$?; case "$*" in -n) sleep 0.6 ;; esac; exit $rc\n' "$(command -v sort)" >"$tmp/b31/sort"   # the section takes time between its number and its entry
chmod +x "$tmp/b31/rm" "$tmp/b31/sort"; printf '%s %s %s 1\n' "$alive31" "$host31" "$boot31" >"$L31"
for k in 1 2 3 4 5 6; do ( export B31="$tmp/b31"; PATH="$tmp/b31:$PATH" "$squad" feedback "w31-$k" >"$tmp/f31.$k" 2>&1 ) & done; wait
check "031: waiters that find the same abandoned lock at the same moment take it one at a time: no number is used twice" sh -c "grep -oE ' owner - FEEDBACK F-[0-9]+' .team/events.log | sort | uniq -d | wc -l | grep -q '^ *0$' && [ \$(grep -c ' FEEDBACK .* w31-' .team/events.log) = 6 ]"
check "031: and the lock is free after them" test ! -e "$L31" -a ! -e "$L31.break"
# ---- 047a: the test queues keep their rules ----
# the stand-in's one seat whose state a test can change is dev-a: here it is the tester
cd "$tmp"; "$squad" new p47 >/dev/null 2>&1; cd p47; reset_log; echo idle >"$tmp/state"
printf 'seat lead claude lead -\nseat dev-a claude tester -\nseat dev-b claude dev -\nseat dev-c claude dev -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
keep47=${SQUAD_HEAVY_DIR:-}; export SQUAD_HEAVY_POLL=1 SQUAD_HEAVY_DIR="$tmp/heavy47"
e47() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>.team/events.log; }
ev47() { local k=0; until grep -qE "$1" .team/events.log; do k=$((k + 1)); [ "$k" -lt 60 ] || return 1; sleep 0.5; done; }   # <pattern>: within 30 s
sent47() { awk '$3 == "dev-a" && $5 == "DISPATCH" { printf "%s ", $4 }' .team/events.log; }
free47() { local k=0; while [ -L .team/seats/dev-a.dispatching ] && [ "$k" -lt 40 ]; do k=$((k + 1)); sleep 0.5; done; }
d47() { MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=5 "$squad" dispatch "$@" >/dev/null 2>&1 || true; }
# the heavy lock: the tester's run starts before a waiting dev's, whichever came first; the running command is not stopped
heavy47() { # <task prefix> <first waiter> <second waiter>: dev-b holds the lock until both others wait, or one does not come
  local rc=0; rm -f "$tmp/rel47"
  "$squad" heavy dev-b "$1-hold" -- sh -c 'while [ ! -e "$1" ]; do sleep 0.2; done' sh "$tmp/rel47" >/dev/null 2>&1 & ev47 " dev-b $1-hold HEAVY_START" || rc=1
  [ "$rc" = 1 ] || { "$squad" heavy "$2" "$1-wait" -- true >/dev/null 2>&1 & ev47 " $2 $1-wait HEAVY_WAIT" || rc=1; }
  [ "$rc" = 1 ] || { "$squad" heavy "$3" "$1-wait" -- true >/dev/null 2>&1 & ev47 " $3 $1-wait HEAVY_WAIT" || rc=1; }
  : >"$tmp/rel47"; wait; return "$rc"
}
heavy47 T-4701 dev-c dev-a || true; heavy47 T-4702 dev-a dev-c || true
order47() { awk -v p="$1" 'index($4, p) == 1 && $5 == "HEAVY_START" { printf "%s ", $3 }' .team/events.log; }
check "047a: the tester's run goes before a dev that waited longer" test "$(order47 T-4701)" = "dev-b dev-a dev-c "
check "047a: and before a dev that came later" test "$(order47 T-4702)" = "dev-b dev-a dev-c "
check "047a: the run that held the lock was not stopped" test "$(grep -cE ' dev-b T-470[12]-hold HEAVY_END rc=0 ' .team/events.log)" = 2
# a nearly new counter: the dev that waits has number 2, the tester gets 21 (as text, 0 and 21 sort after 2)
rm -f "$SQUAD_HEAVY_DIR/seq"
rm -f "$tmp/rel47"
"$squad" heavy dev-b T-4703-hold -- sh -c 'while [ ! -e "$1" ]; do sleep 0.2; done' sh "$tmp/rel47" >/dev/null 2>&1 & ev47 ' dev-b T-4703-hold HEAVY_START' || true
"$squad" heavy dev-c T-4703-wait -- true >/dev/null 2>&1 & ev47 ' dev-c T-4703-wait HEAVY_WAIT' || true
echo 20 >"$SQUAD_HEAVY_DIR/seq"; "$squad" heavy dev-a T-4703-wait -- true >/dev/null 2>&1 & ev47 ' dev-a T-4703-wait HEAVY_WAIT' || true
: >"$tmp/rel47"; wait
check "047a (Copilot): the tester goes first also when the dev's number is much lower" test "$(order47 T-4703)" = "dev-b dev-a dev-c "
# 060: a tester that asks again and again no longer keeps a dev waiting without end: after 15 minutes the dev is next
aged60() { local s=$1 f; shift; for f in "$@"; do echo "060 $(($(date +%s) - s))" >"$f"; done; }   # <seconds> <queue files>: they arrived that long ago
hold60() { # <task prefix>: dev-b holds the lock until $tmp/rel60 exists, so the order does not depend on a sleep
  rm -f "$tmp/rel60"
  "$squad" heavy dev-b "$1-hold" -- sh -c 'while [ ! -e "$1" ]; do sleep 0.2; done' sh "$tmp/rel60" >/dev/null 2>&1 & ev47 " dev-b $1-hold HEAVY_START" || return 1
}
late60() { # <task prefix> <seconds>: dev-b holds the lock, dev-c has waited that long, then the tester asks
  local rc=0; hold60 "$1" || rc=1
  [ "$rc" = 1 ] || { "$squad" heavy dev-c "$1-wait" -- true >/dev/null 2>&1 & ev47 " dev-c $1-wait HEAVY_WAIT" || rc=1; }
  [ "$rc" = 1 ] || { aged60 "$2" "$SQUAD_HEAVY_DIR"/queue/*-dev-c@*; "$squad" heavy dev-a "$1-wait" -- true >/dev/null 2>&1 & ev47 " dev-a $1-wait HEAVY_WAIT" || rc=1; }
  : >"$tmp/rel60"; wait; return "$rc"
}
late60 T-6001 901 || true; late60 T-6002 600 || true
hold60 T-6003 || true
"$squad" heavy dev-a T-6003-wait -- true >/dev/null 2>&1 & ev47 ' dev-a T-6003-wait HEAVY_WAIT' || true
"$squad" heavy dev-c T-6003-wait -- true >/dev/null 2>&1 & ev47 ' dev-c T-6003-wait HEAVY_WAIT' || true
aged60 901 "$SQUAD_HEAVY_DIR"/queue/*; : >"$tmp/rel60"; wait
hold60 T-6004 || true
"$squad" heavy dev-c T-6004-wait -- true >/dev/null 2>&1 & ev47 ' dev-c T-6004-wait HEAVY_WAIT' || true
"$squad" heavy dev-a T-6004-wait -- true >/dev/null 2>&1 & ev47 ' dev-a T-6004-wait HEAVY_WAIT' || true
aged60 901 "$SQUAD_HEAVY_DIR"/queue/*; : >"$tmp/rel60"; wait
check "060: a dev that came before the tester keeps its place when both have waited 15 minutes" test "$(order47 T-6004)" = "dev-b dev-c dev-a "
run60() { # <task>: the tester's run, stopped after 90 s: a run that is held back fails its check and does not hang the test
  local p k=0; rc60=0; "$squad" heavy dev-a "$1" -- true >/dev/null 2>&1 & p=$!
  while kill -0 "$p" 2>/dev/null && [ "$k" -lt 180 ]; do k=$((k + 1)); sleep 0.5; done
  kill "$p" 2>/dev/null || true; wait "$p" || rc60=$?
}
# a waiter of an older squad has an empty queue file and still lets the tester go first: the tester must not wait for it
sleep 600 & old60=$!
: >"$SQUAD_HEAVY_DIR/queue/000000000000-$old60-dev-c@x"; perl -e '$t = time - 901; utime $t, $t, @ARGV' "$SQUAD_HEAVY_DIR/queue/000000000000-$old60-dev-c@x"
run60 T-6005
alive60=0; kill -0 "$old60" 2>/dev/null && alive60=1   # the run ended while that waiter still lived: it did not wait for it
check "060: a waiter of an older squad does not hold the tester back: the run starts and ends with rc=0 while it lives" sh -c 'test "$1" = 0 && test "$2" = 1 && grep -qE " dev-a T-6005 HEAVY_START " .team/events.log && grep -qE " dev-a T-6005 HEAVY_END rc=0 " .team/events.log && ! grep -qE " dev-a T-6005 HEAVY_WAIT " .team/events.log' _ "$rc60" "$alive60"
kill "$old60" 2>/dev/null || true; wait "$old60" 2>/dev/null || true; rm -f "$SQUAD_HEAVY_DIR/queue/000000000000-$old60-dev-c@x"
# a killed waiter leaves its file, and its pid can be used again; a suspended one lives and never takes its turn: neither polls
sleep 600 & reuse60=$!; f60="$SQUAD_HEAVY_DIR/queue/000000000000-$reuse60-dev-c@x"
aged60 1000 "$f60"; perl -e '$t = time - 300; utime $t, $t, @ARGV' "$f60"
run60 T-6006
alive60=0; kill -0 "$reuse60" 2>/dev/null && alive60=1
check "060: a waiter that no longer polls does not hold the lane, although a process with its pid lives" sh -c 'test "$1" = 0 && test "$2" = 1 && grep -qE " dev-a T-6006 HEAVY_END rc=0 " .team/events.log && ! grep -qE " dev-a T-6006 HEAVY_WAIT " .team/events.log' _ "$rc60" "$alive60"
kill "$reuse60" 2>/dev/null || true; wait "$reuse60" 2>/dev/null || true; rm -f "$f60"
check "060: a tester that has waited 15 minutes too keeps its place before a dev that came later" test "$(order47 T-6003)" = "dev-b dev-a dev-c "
check "060: a dev that has waited 15 minutes runs before the tester" test "$(order47 T-6001)" = "dev-b dev-c dev-a "
check "060: one that has waited less does not" test "$(order47 T-6002)" = "dev-b dev-a dev-c "
# the dispatch queue of the tester: a candidate goes before task tests; the lead can move one to the front
q47() { echo working >"$tmp/state"; d47 dev-a "$@"; }
q47 T-4711; q47 T-4712; q47 T-4713 --contract; q47 CANDIDATE-47
sleep 2; "$squad" queue dev-a >"$tmp/o47" 2>&1 || true
check "047a: squad queue lists the waiting dispatches in their order, the candidate first" test "$(awk '{ printf "%s ", $2 }' "$tmp/o47")" = "CANDIDATE-47 T-4711 T-4712 T-4713 "
check "047a: and it names a contract request" grep -q 'T-4713 contract' "$tmp/o47"
check "047a: only the lead reorders a queue" sh -c "! TEAM_ROLE=dev-b '$squad' queue dev-a first T-4712 2>/dev/null"
check "047a: a task that does not wait cannot be moved" sh -c "! '$squad' queue dev-a first T-9999 2>/dev/null"
check "047a: a dispatch that is being delivered blocks the move, and says so" sh -c "ln -s $$ .team/seats/dev-a.dispatching; ! '$squad' queue dev-a first T-4712 >'$tmp/o47b' 2>&1; rc=\$?; rm -f .team/seats/dev-a.dispatching; [ \$rc = 0 ] && grep -q 'being sent' '$tmp/o47b'"
check "047a: the lead moves a dispatch to the front" "$squad" queue dev-a first T-4712
check "047a: the move is an event that the ledger knows" sh -c "grep -q ' lead T-4712 QUEUE_FIRST dev-a' .team/events.log && ! '$squad' state --check | grep -q QUEUE_FIRST"
"$squad" queue dev-a >"$tmp/o47" 2>&1 || true
check "047a: the new order" test "$(awk '{ printf "%s ", $2 }' "$tmp/o47")" = "T-4712 CANDIDATE-47 T-4711 T-4713 "
echo idle >"$tmp/state"; ev47 ' dev-a T-4712 DISPATCH round' || true
free47; "$squad" "done" dev-a T-4712 FAIL >/dev/null 2>&1 || true; echo idle >"$tmp/state"; ev47 ' dev-a CANDIDATE-47 DISPATCH round' || true
check "047a: the dispatches go out in that order" test "$(sent47)" = "T-4712 CANDIDATE-47 "
# a contract whose dev has reported DONE is not asked for any more
e47 dev-b T-4713 DONE report=T-4713-dev.md
check "047a: a waiting contract whose dev reported DONE is dropped" ev47 ' dev-a T-4713 DISPATCH_DROPPED .*DONE contract=1'
q47 T-4713 --contract
sleep 3; check "047a: a contract asked for after that DONE waits on" sh -c "'$squad' queue dev-a | grep -q 'T-4713 contract'"
"$squad" "done" lead T-4713 WITHDRAWN >/dev/null 2>&1 || true; "$squad" "done" lead T-4711 WITHDRAWN >/dev/null 2>&1 || true
ev47 ' dev-a T-4711 DISPATCH_DROPPED withdrawn' || true; free47
# a waiter whose file is gone, or no longer names it, ends; the one behind it is delivered
q47 T-4721; q47 T-4722; q47 T-4723; sleep 2; reset_log
rm -f .team/seats/dev-a.pending/*-T-4721
for f in .team/seats/dev-a.pending/*-T-4722; do mv "$f" "${f%-*-T-4722}-999999-T-4722"; done
check "047a: a waiter whose file is removed logs DISPATCH_LOST" ev47 ' dev-a T-4721 DISPATCH_LOST'
check "047a: so does one whose file was renamed away from it" ev47 ' dev-a T-4722 DISPATCH_LOST'
check "047a: the lead is told of each" sh -c "for k in 1 2 3 4 5 6 7 8 9 10; do grep -q 'agent prompt lead .*T-4721' '$MOCK_LOG' && grep -q 'agent prompt lead .*T-4722' '$MOCK_LOG' && exit 0; sleep 1; done; exit 1"
check "047a: none of the two was taken for delivered" sh -c "! grep -qE ' dev-a T-472[12] DISPATCH round' .team/events.log"
echo idle >"$tmp/state"; check "047a: the waiter behind them is delivered" ev47 ' dev-a T-4723 DISPATCH round'
free47; rm -f .team/seats/dev-a.pending/*
# a rename that keeps the waiter's number only changes its place (29 Nov 2026: it stopped a queue for 47 min)
q47 T-4731; q47 T-4732; sleep 2
for f in .team/seats/dev-a.pending/*-T-4732; do mv "$f" ".team/seats/dev-a.pending/1000000000000000000-${f#*pending/*-}"; done
echo idle >"$tmp/state"; check "047a: a waiter whose file was renamed by hand keeps its turn, at its new place" ev47 ' dev-a T-4732 DISPATCH round'
free47; echo idle >"$tmp/state"; check "047a: and the queue goes on" ev47 ' dev-a T-4731 DISPATCH round'
free47; "$squad" "done" dev-a T-4731 FAIL >/dev/null 2>&1 || true
# S-77: a refused PASS is on record, and the lead knows
printf '# T-4741\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | x |\n' >.team/tasks/T-4741.md; reset_log
printf 'RESULT: PASS\nAcceptance:\n| # | Result | Evidence |\n|---|---|---|\n| 1 | fail | no |\n' >.team/reports/T-4741-test.md
check "047a (S-77): the tester sees why its PASS is refused, and that the lead was told" sh -c "! MOCK_DYNAMIC=1 '$squad' done dev-a T-4741 PASS >'$tmp/o47' 2>&1 && grep -q 'row(s) 1 failed' '$tmp/o47' && grep -q 'lead' '$tmp/o47'"
check "047a (S-77): a refused PASS is an event that the ledger knows, with the reason" sh -c "grep -q ' dev-a T-4741 PASS_REFUSED .*row(s) 1 failed' .team/events.log && ! '$squad' state --check | grep -q PASS_REFUSED"
check "047a (S-77): it is no PASS" sh -c "! grep -q ' dev-a T-4741 PASS ' .team/events.log"
check "047a (S-77): the lead is told" grep -q 'agent prompt lead .*T-4741.*refused' "$MOCK_LOG"
reset_log; MOCK_FAIL_PROMPT=lead MOCK_DYNAMIC=1 "$squad" "done" dev-a T-4741 PASS >/dev/null 2>&1 || true
check "047a (S-77): a lead that cannot be reached gets the line later" sh -c "grep -rq 'T-4741' .team/observer/.lead-lines"
rm -rf .team/observer/.lead-lines
# S-70: the background work of a task that the lead withdrew does not keep the seat busy
echo idle >"$tmp/state"; e47 dev-a T-4751 DISPATCH round=1; echo "5 $(date +%s)" >.team/seats/dev-a.background
d47 dev-a T-4752; sleep 3
check "047a (S-70): background work of the open task keeps the seat busy" sh -c "grep -q ' dev-a T-4752 DISPATCH_QUEUED' .team/events.log && ! grep -q ' dev-a T-4752 DISPATCH round' .team/events.log"
e47 lead T-4751 WITHDRAWN
check "047a (S-70): after the lead's WITHDRAWN the next dispatch goes out" ev47 ' dev-a T-4752 DISPATCH round'
free47; echo idle >"$tmp/state"; echo "5 $(date +%s)" >.team/seats/dev-a.background
SQUAD_DISPATCH_QUEUE_WAIT=2 d47 dev-a T-4753
told47() { local k; for k in $(seq 1 60); do ! grep -qs -- "$1" "$MOCK_LOG" .team/observer/.lead-lines/* || return 0; sleep 0.5; done; return 1; }   # the lead's pane, or a line kept for it
check "061: a task stays at the end of its wait while background work of the open task holds the seat; the lead is told why" told47 'T-4753 still waits for dev-a .*background work of its open task'
check "061: and it is not dropped" sh -c "! grep -q ' dev-a T-4753 DISPATCH_LOST' .team/events.log"
e47 lead T-4753 WITHDRAWN; ev47 ' dev-a T-4753 DISPATCH_DROPPED' || true
rm -f .team/seats/dev-a.background; e47 dev-a T-4752 PASS
free47; echo working >"$tmp/state"; SQUAD_QUEUE_TELL=1 SQUAD_DISPATCH_QUEUE_WAIT=60 d47 dev-a T-4754
check "061: a task waits for a seat that has no open task and counts as busy: the lead is told" told47 'T-4754 waits for dev-a, which has no open task but counts as busy'
e47 lead T-4754 WITHDRAWN; ev47 ' dev-a T-4754 DISPATCH_DROPPED' || true; echo idle >"$tmp/state"
# Q18: while 'squad up' starts the seats, a seat that does not run yet is not gone
e47 dev-b T-4761 DISPATCH round=1; e47 dev-c T-4762 DISPATCH round=1
a47='{"result":{"agents":[{"name":"lead","agent_status":"working","pane_id":"w2:p1"}]}}'
ln -s $$ .team/up.lock; reset_log; MOCK_AGENTS=$a47 "$squad" watch --once >/dev/null 2>&1 || true; rm -f .team/up.lock
check "047a (Q18): while squad up runs, a seat that does not run yet is not logged as gone or dead" sh -c "! grep -qE ' dev-[bc] T-476[12] SEAT_(GONE|DEAD)' .team/events.log"
check "047a (Q18): and the owner and the lead hear nothing of it" sh -c "! grep -qE '(notification show|agent prompt lead) .*dev-[bc]' '$MOCK_LOG'"   # only of these seats: a line of an earlier check can arrive late
MOCK_AGENTS=$a47 "$squad" watch --once >/dev/null 2>&1 || true
check "047a (Q18): a seat that does not run after squad up is gone" grep -q ' dev-b T-4761 SEAT_GONE' .team/events.log
# the review: races, an older squad's waiters, and what the ledger makes of a lost or moved request
q47 T-4713 --contract; sleep 1
e47 dev-b T-4714 DISPATCH round=1
MOCK_ON_PROMPT="case \"\$3:\$4\" in dev-a:/clear) printf '%s dev-b T-4714 DONE x\n' \"\$(date '+%Y-%m-%d %H:%M:%S')\" >>'$tmp/p47/.team/events.log' ;; esac" q47 T-4714 --contract
"$squad" "done" lead T-4713 WITHDRAWN >/dev/null 2>&1 || true; echo idle >"$tmp/state"
check "047a (review): a contract whose dev reports DONE during its delivery is dropped" ev47 ' dev-a T-4714 DISPATCH_DROPPED .*DONE contract=1'
sleep 1; check "047a (review): and nothing was sent" sh -c "! grep -q ' dev-a T-4714 DISPATCH contract' .team/events.log"
free47; mkdir -p "$tmp/b47"; printf '#!/bin/sh\ncase "$*" in *dev-a.dispatching) if ls .team/seats/dev-a.pending/*-T-4782 >/dev/null 2>&1 && mkdir "%s/once" 2>/dev/null; then "%s" queue dev-a first T-4782 >/dev/null 2>&1; fi ;; esac\nexec /bin/ln "$@"\n' "$tmp/b47" "$squad" >"$tmp/b47/ln"; chmod +x "$tmp/b47/ln"
path47=$PATH; PATH="$tmp/b47:$PATH"; q47 T-4781; PATH=$path47; q47 T-4782; sleep 1; echo idle >"$tmp/state"
ev47 ' dev-a T-478[12] DISPATCH round' || true
check "047a (review): a waiter looks at its place again when it has the delivery lock" sh -c "test -d '$tmp/b47/once' && grep -E ' dev-a T-478[12] DISPATCH round' .team/events.log | head -1 | grep -q T-4782"
"$squad" "done" lead T-4781 WITHDRAWN >/dev/null 2>&1 || true; ev47 ' dev-a T-4781 DISPATCH_DROPPED' || true; free47
q47 T-4783; q47 T-4784; q47 T-4785; sleep 1
for t in T-4785 T-4784 T-4783 T-4783; do "$squad" queue dev-a first "$t" >/dev/null 2>&1 || echo "$t" >>"$tmp/bad47"; done
check "047a (review): the last one moved is the first, also within one second, and a second move of it is no error" sh -c "test ! -e '$tmp/bad47' && test \"\$('$squad' queue dev-a | awk '{ printf \"%s \", \$2 }')\" = 'T-4783 T-4784 T-4785 '"
sleep 300 & old47=$!; printf 'squad-request 0\0dev-a\0T-4786\0' >".team/seats/dev-a.pending/1795000000000000000-$old47-T-4786"
check "047a (review): a waiter of an older squad is not moved: it cannot follow, and the message says what to do" sh -c "! '$squad' queue dev-a first T-4786 >'$tmp/o47' 2>&1 && grep -q 'older squad' '$tmp/o47' && test -e .team/seats/dev-a.pending/1795000000000000000-$old47-T-4786"
kill "$old47"; wait "$old47" 2>/dev/null || true; rm -f ".team/seats/dev-a.pending/1795000000000000000-$old47-T-4786"
for t in T-4783 T-4784 T-4785; do "$squad" "done" lead $t WITHDRAWN >/dev/null 2>&1 || true; ev47 " dev-a $t DISPATCH_DROPPED" || true; done; free47
q47 T-4790; MOCK_DYNAMIC=1 SQUAD_QUEUE_POLL=8 "$squad" dispatch dev-a T-4787 >/dev/null 2>&1 || true; sleep 2; "$squad" queue dev-a first T-4787 >/dev/null 2>&1 || true; "$squad" queue dev-a >"$tmp/o47"
e47 lead T-4787 WITHDRAWN; ev47 ' dev-a T-4787 DISPATCH_DROPPED' || true; for k in 1 2 3 4 5 6 7 8 9 10; do compgen -G '.team/seats/dev-a.pending/*-T-4787' >/dev/null || break; sleep 1; done; MOCK_DYNAMIC=1 "$squad" watch --once >/dev/null 2>&1 || true
check "047a (review): a waiter that ends after a move takes its file along: no second message says it was lost" sh -c "head -1 '$tmp/o47' | grep -q T-4787 && test \$(grep -cE ' dev-a T-4787 DISPATCH_(LOST|DROPPED)' .team/events.log) = 1 && ! ls .team/seats/dev-a.pending | grep -q T-4787"
"$squad" "done" lead T-4790 WITHDRAWN >/dev/null 2>&1 || true; ev47 ' dev-a T-4790 DISPATCH_DROPPED' || true
sleep 300 & old47=$!; : >"$SQUAD_HEAVY_DIR/queue/000099999999-$old47-dev-z@other"
"$squad" heavy dev-b T-4788 -- true >/dev/null 2>&1 & hv47=$!
check "047a (review): a dev keeps its place before a later run of an older squad's team" ev47 ' dev-b T-4788 HEAVY_START'
kill "$old47"; wait "$old47" "$hv47" 2>/dev/null || true
check "047a (review): the lead's role file names the command by its full path" grep -qF "/bin/squad queue <seat>" .team/roles/lead.md
CODEX_HOME="$tmp/cx47" CLAUDE_CONFIG_DIR="$tmp/cl47" "$squad" permissions >/dev/null 2>&1 || true
check "047a (review): a Codex lead may run it" grep -qF '"queue"' "$tmp/cx47/rules/default.rules"
MOCK_DYNAMIC=1 "$squad" "done" dev-b T-4789 BLOCKED >/dev/null 2>&1 || true; sleep 1; e47 lead T-4789 QUEUE_FIRST dev-a; MOCK_DYNAMIC=1 "$squad" watch --once >/dev/null 2>&1 || true
check "047a (review): a move in a queue is no answer to a report" test -e .team/observer/.notices/T-4789.dev-b
# S-71: a task that moved to another dev is not sent to the first one from its queue
cd "$tmp"; "$squad" new p47b >/dev/null 2>&1; cd p47b; reset_log
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true; mkdir -p .team/seats
q47 T-4771; q47 T-4772; e47 lead T-4771 REASSIGNED "dev-a -> dev-b"; e47 dev-b T-4771 DISPATCH round=1
check "047a (S-71): the queued copy for the first dev is dropped, and says where the task went" ev47 ' dev-a T-4771 DISPATCH_DROPPED moved to dev-b'
echo idle >"$tmp/state"; check "047a (S-71): the next one in its queue goes out" ev47 ' dev-a T-4772 DISPATCH round'
check "047a (S-71): the moved task was not sent to it" sh -c "! grep -q ' dev-a T-4771 DISPATCH round' .team/events.log"
free47; e47 dev-a T-4772 DONE x; q47 T-4773; e47 lead T-4773 REASSIGNED "dev-b -> dev-a"; echo idle >"$tmp/state"
check "047a (S-71): a move to the seat drops nothing" ev47 ' dev-a T-4773 DISPATCH round'
free47
e47 dev-a T-4774 DISPATCH_QUEUED waits; e47 lead T-4774 REASSIGNED "dev-a -> dev-b"; e47 dev-a T-4774 DISPATCH_DROPPED moved to dev-b; e47 dev-b T-4774 DISPATCH round=1; e47 dev-b T-4774 DISPATCH_FAILED could not send
check "047a (review): a moved task whose send failed is free when the first dev had only a queued copy" sh -c "'$squad' state T-4774 | grep -qx 'holders' && ! '$squad' dispatch dev-b T-4774 2>&1 | grep -q 'is with'"
e47 dev-a T-4775 DISPATCH_QUEUED waits; e47 dev-a T-4775 DISPATCH_LOST x
e47 dev-a T-4776 DISPATCH round=1; e47 lead T-4776 REASSIGNED "dev-a -> dev-b"; e47 dev-b T-4776 DISPATCH_QUEUED waits; e47 dev-a T-4776 DONE x; e47 dev-b T-4776 DISPATCH_LOST x
check "047a (CodeRabbit): a first dev that reported DONE does not get the task back when the request of the second is lost" sh -c "'$squad' state T-4776 | grep -qx 'holders' && ! '$squad' dispatch dev-b T-4776 2>&1 | grep -q 'is with'"
check "047a (review): a lost request holds its task no longer" sh -c "'$squad' state T-4775 | grep -qx 'holders' && ! '$squad' dispatch dev-b T-4775 2>&1 | grep -q 'is with'"
printf 'seat tester claude tester -\n' >>.team/team.conf; e47 dev-b T-4777 DISPATCH_QUEUED waits; e47 dev-b T-4777 DISPATCH_LOST x
check "047a (CodeRabbit): a lost request is no start of the work: the contract still comes first" sh -c "MOCK_DYNAMIC=1 '$squad' dispatch dev-b T-4777 2>&1 | grep -q 'no contract for T-4777 yet'"
rm -f "$tmp/state"; unset SQUAD_HEAVY_DIR; [ -z "$keep47" ] || export SQUAD_HEAVY_DIR="$keep47"
# ---- 040: a live team runs a tagged squad; an upgrade and a rollback are one command ----
cd "$tmp"; git init -q --bare -b main rel.git; git clone -q rel.git rel 2>/dev/null; cd rel; git checkout -q -b main 2>/dev/null || true
cp -R "$here/../bin" "$here/../templates" "$here/../presets" "$here/../install.sh" .
git add -A; git commit -qm one; git push -q origin main
export XDG_DATA_HOME="$tmp/home/.local/share" SQUAD_BIN_DIR="$tmp/home/.local/bin"
q40="$SQUAD_BIN_DIR/squad"; sh40="$XDG_DATA_HOME/squad"; rel="$tmp/rel"
check "040: install.sh with no release tag installs nothing" sh -c "! ./install.sh && test ! -e '$q40'"
check "040: install.sh --link runs the checkout, as before" sh -c "./install.sh --link && test \"\$(readlink '$q40')\" = \"\$(pwd -P)/bin/squad\""
git tag v1.0.0; git push -q origin v1.0.0
check "040: install.sh installs the newest release tag" ./install.sh
check "040: squad version prints the tag" test "$("$q40" version 2>&1)" = "squad v1.0.0"
cd "$tmp"; "$q40" new r40 >/dev/null 2>&1; for k in p40 q40; do "$q40" new $k >/dev/null 2>&1; printf 'seat lead claude lead -\nseat dev-a claude dev -\nupgrade off\n' >$k/.team/team.conf; ( cd $k; HERDR_ENV=1 "$q40" up >/dev/null 2>&1 || true ); done; cd "$rel"
v40() { ( cd "$tmp/$1" && "$q40" version 2>&1 ); }   # <team>: the release it runs
echo 'echo merged; exit 9' >bin/squad; git commit -qam bad; git push -q origin main
check "040: a merge to main does not change what the team runs" test "$("$q40" version 2>&1)" = "squad v1.0.0"
git checkout -q v1.0.0 -- bin; awk '{ print } /^cmd_watch\(\) \{/ { print "  echo x >>\"$HOME/watch-new\"" }' bin/squad >sq.new; cat sq.new >bin/squad; rm sq.new
echo 'A rule of v1.10.0.' >>templates/roles/dev.md; git add -A; git commit -qm two; git tag v1.10.0; git push -q origin main v1.10.0
echo 'if then' >>bin/squad; git commit -qam three; git tag v1.9.0; git push -q origin main v1.9.0; git checkout -q v1.10.0
check "040: the newest tag is the highest version, not the last text (v1.10.0 after v1.9.0)" sh -c "'$rel/install.sh' && test \"\$(cat '$sh40/current/.tag')\" = v1.10.0"
check "040: a new install.sh does not change a team that runs" test "$(v40 p40)$(v40 q40)" = "squad v1.0.0squad v1.0.0"
check "040 (CodeRabbit): a team that was only created keeps the release that created it" test "$(v40 r40)" = "squad v1.0.0"
cd "$tmp/p40"; rm -f "$tmp/home/watch-new"
check "040: what a seat keeps for its whole life (its settings) names the current squad, not a version" sh -c "grep -rqF '$sh40/current/bin/squad' .team/seats && ! grep -rqF '$sh40/v1.0.0' .team/seats"
SQUAD_WATCH_POLL=1 "$q40" watch >/dev/null 2>&1 & wpid=$!
sleep 2
check "040: a tag that does not exist is refused" refuses "$q40" upgrade v7.7.7
check "040: a tag whose squad does not parse is refused" refuses "$q40" upgrade v1.9.0
check "040: something that is not a tag is refused" refuses "$q40" upgrade ../../evil
cp .team/team.conf "$tmp/conf40"; echo 'setting_of_a_newer_squad on' >>.team/team.conf
check "040: a release that cannot read the team's team.conf is refused" refuses "$q40" upgrade v1.10.0
cp "$tmp/conf40" .team/team.conf
check "040: a seat cannot upgrade the squad" refuses env TEAM_ROLE=dev-a "$q40" upgrade v1.10.0
check "040: after a refused upgrade the team runs what it ran, and no event is written" sh -c "test \"\$('$q40' version)\" = 'squad v1.0.0' && ! grep -q UPGRADE .team/events.log"
check "040: squad upgrade switches to the tag" "$q40" upgrade v1.10.0
check "040: only this team: another team of the machine keeps its release" test "$(v40 p40)$(v40 q40)" = "squad v1.10.0squad v1.0.0"
check "040: a seat's worktree runs its team's release" sh -c "cd '$tmp/p40-team/dev-a' && test \"\$('$q40' version)\" = 'squad v1.10.0'"
check "040: the seats' instruction files are written again" grep -q 'A rule of v1.10.0' .team/seats/dev-a.md
mkdir -p "$tmp/c40"; printf '#!/bin/sh\n' >"$tmp/c40/codex"; chmod +x "$tmp/c40/codex"; cp .team/team.conf "$tmp/conf40"; echo 'seat dev-c codex dev -' >>.team/team.conf
check "061: an upgrade names the commands that a Codex seat has no rule for" sh -c "PATH='$tmp/c40':\"\$PATH\" '$q40' upgrade v1.10.0 | grep -q 'Codex seats will ask before these squad commands: .*timed 90 -- squad git push; run: squad permissions'"
check "061: and says nothing of it when the rules are there" sh -c "export PATH='$tmp/c40':\"\$PATH\" CODEX_HOME='$tmp/cx40'; '$q40' permissions >/dev/null && o=\$('$q40' upgrade v1.10.0) && case \"\$o\" in *'Codex seats'*) exit 1 ;; *updated*) ;; *) exit 1 ;; esac"
cp "$tmp/conf40" .team/team.conf
( cd "$tmp/q40" && "$q40" upgrade v1.10.0 >/dev/null 2>&1 && "$q40" upgrade v1.0.0 >/dev/null 2>&1 )
check "040: the second team has its own events, and its rollback leaves the first team" sh -c "test \"\$(grep -c ' squad - UPGRADE ' '$tmp/q40/.team/events.log')\" = 2 && test \"\$('$q40' version)\" = 'squad v1.10.0'"
check "040: it logs the upgrade, once" test "$(grep -c ' squad - UPGRADE from=v1.0.0 to=v1.10.0$' .team/events.log)" = 1
check "040: it renders the role files of the new tag" grep -q 'A rule of v1.10.0' .team/roles/dev.md
check "040: the running watch starts again on the new tag" sh -c "for k in \$(seq 1 20); do [ ! -e '$tmp/home/watch-new' ] || exit 0; sleep 1; done; exit 1"
check "040: and it is the same process" kill -0 "$wpid"
kill "$wpid" 2>/dev/null || true
mv "$tmp/rel.git" "$tmp/rel.gone"
check "040: a rollback is one command, and needs no network" sh -c "'$q40' upgrade v1.0.0 && test \"\$('$q40' version)\" = 'squad v1.0.0' && grep -q ' squad - UPGRADE from=v1.10.0 to=v1.0.0$' .team/events.log && ! grep -q 'A rule of v1.10.0' .team/roles/dev.md"
mv "$tmp/rel.gone" "$tmp/rel.git"
check "040: squad upgrade alone takes the newest release" sh -c "'$q40' upgrade && test \"\$('$q40' version)\" = 'squad v1.10.0'"
n40=$(grep -c UPGRADE .team/events.log); "$q40" upgrade v1.10.0 >/dev/null 2>&1 || true
check "040: an upgrade to the tag that runs already writes no event" test "$(grep -c UPGRADE .team/events.log)" = "$n40"
c40=$(cksum <"$sh40/v1.0.0/templates/roles/dev.md"); git -C "$rel" tag -f v1.0.0 HEAD >/dev/null 2>&1; git -C "$rel" push -qf origin v1.0.0
"$q40" upgrade v1.0.0 >/dev/null 2>&1 || true
check "040: a tag moved later does not change an installed release" sh -c "bash -n '$sh40/v1.0.0/bin/squad' && test \"\$('$q40' version)\" = 'squad v1.0.0'"
check "040: and the next upgrade still reads the releases" sh -c "'$q40' upgrade && test \"\$('$q40' version)\" = 'squad v1.10.0'"
"$q40" upgrade v1.0.0 >/dev/null 2>&1 || true
check "040 (CodeRabbit): and its files stay, also when the moved tag is in the cache" sh -c "git -C '$sh40/repo.git' show v1.0.0:templates/roles/dev.md | grep -q 'A rule of v1.10.0' && test \"\$(cksum <'$sh40/v1.0.0/templates/roles/dev.md')\" = '$c40' && test \"\$('$q40' version)\" = 'squad v1.0.0' && '$q40' upgrade v1.10.0"
git -C "$rel" tag v1.11.0 v1.10.0 2>/dev/null; git -C "$rel" push -q origin v1.11.0; mkdir "$sh40/v1.11.0"
check "040: a folder that is not a whole release is named, not used" sh -c "! '$q40' upgrade v1.11.0 && '$q40' upgrade v1.11.0 2>&1 | grep -q 'not a whole release' && test -z \"\$(ls '$sh40/v1.11.0')\" && test \"\$('$q40' version)\" = 'squad v1.10.0'"
rmdir "$sh40/v1.11.0"; mkdir -p "$tmp/b40"; printf '#!/bin/sh\ncase "$*" in *.new.*) sleep 2 ;; esac\nexec /bin/mv "$@"\n' >"$tmp/b40/mv"; chmod +x "$tmp/b40/mv"   # every install looks before the first one has moved its folder
u40=""; for k in 1 2 3; do ( export PATH="$tmp/b40:$PATH"; "$q40" upgrade v1.11.0 >"$tmp/u40.$k" 2>&1 ) & u40="$u40 $!"; done
ok40=0; for k in $u40; do wait "$k" && ok40=$((ok40 + 1)) || true; done
check "040 (CodeRabbit): three installs of one release at once: each one succeeds" test "$ok40" = 3
[ "$ok40" = 3 ] || cat "$tmp"/u40.[123]   # its cause (macOS, 1 Dec 2026, once): what each one said
check "040: three installs of one release at once: one whole folder, no copy in it" sh -c "test \"\$(v=\$('$q40' version); echo \$v)\" = 'squad v1.11.0' && ! ls -A '$sh40/v1.11.0' '$sh40' | grep -q '^.new'"
printf '#!/bin/sh\ncase "$*" in *" fetch "*) mkdir "%s" 2>/dev/null || : >"%s"; sleep 1; "%s" "$@"; r=$?; rmdir "%s" 2>/dev/null; echo x >>"%s"; exit $r ;; esac\nexec "%s" "$@"\n' "$tmp/fetch40" "$tmp/fetch40.two" "$(command -v git)" "$tmp/fetch40" "$tmp/fetch40.n" "$(command -v git)" >"$tmp/b40/git"; chmod +x "$tmp/b40/git"; rm -f "$tmp/b40/mv"
u40=""; for k in 1 2 3; do ( export PATH="$tmp/b40:$PATH"; "$q40" upgrade >"$tmp/u40.$k" 2>&1 ) & u40="$u40 $!"; done
ok40=0; for k in $u40; do wait "$k" && ok40=$((ok40 + 1)) || true; done
check "050a (Q22): three upgrades at once read the releases one after the other, and each one succeeds" test "$ok40 $(grep -c x "$tmp/fetch40.n") $([ -e "$tmp/fetch40.two" ] && echo overlap || echo single)" = "3 3 single"
[ "$ok40" = 3 ] || cat "$tmp"/u40.[123]
check "050a (Q22): no install lock stays after them" test ! -e "$sh40/.install.lock"
mv "$tmp/rel.git" "$tmp/rel.gone"
check "050a (Q22): a fetch that fails says so, and leaves no install lock" sh -c "! '$q40' upgrade 2>'$tmp/o40' && grep -q 'could not read the releases' '$tmp/o40' && test ! -e '$sh40/.install.lock'"
mv "$tmp/rel.gone" "$tmp/rel.git"
git -C "$rel" tag v1.11.1 v1.11.0 2>/dev/null; git -C "$rel" push -q origin v1.11.1; git -C "$sh40/repo.git" fetch -q --no-tags origin '+refs/tags/v*:refs/tags/v*'
printf '%s %s 1\n' "$$" "$("$squad" _machine)" >"$sh40/.install.lock"
check "050a (review): an install that cannot get the lock says who holds it, and leaves no folder" sh -c "! SQUAD_MUTEX_TRIES=2 '$q40' upgrade v1.11.1 2>'$tmp/o40' && grep -q 'held by process $$' '$tmp/o40' && test -z \"\$(ls -A '$sh40' | grep '^.new')\" && test ! -e '$sh40/v1.11.1'"
mkdir -p "$tmp/b41"; printf '#!/bin/sh\n"%s" "$@"; r=$?\ncase "$r $*" in "0 "*"rev-parse"*"refs/tags/v1.11.1") echo x >>"%s" ;; esac\nexit $r\n' "$(command -v git)" "$tmp/tag41" >"$tmp/b41/git"; chmod +x "$tmp/b41/git"
cur40=$(cat "$sh40/current/.tag"); ( export PATH="$tmp/b41:$PATH"; "$q40" _install-release "$sh40" v1.11.1 >"$tmp/o40" 2>&1 ) & w40=$!
k=0; until [ "$(wc -l 2>/dev/null <"$tmp/tag41" || echo 0)" -ge 2 ] || [ "$k" -ge 120 ]; do k=$((k + 1)); sleep 0.25; done   # both looks at the tag are done: next it waits for the lock
check "050a (CodeRabbit): the installer made both looks at the tag before the next step" test "$(wc -l <"$tmp/tag41" | tr -d ' ')" -ge 2
# another install of the release ends meanwhile, and its tag goes away
cp -R "$sh40/v1.11.0" "$sh40/v1.11.1"; printf 'v1.11.1\n' >"$sh40/v1.11.1/.tag"; git -C "$sh40/repo.git" tag -d v1.11.1 >/dev/null; rm -f "$sh40/.install.lock"
r40=0; wait "$w40" || r40=$?
check "050a (CodeRabbit): an install that waited for the lock uses the release that another one installed meanwhile" test "$r40 $(cat "$sh40/current/.tag") $([ -e "$sh40/.install.lock" ] && echo held || echo free)" = "0 v1.11.1 free"
"$q40" _install-release "$sh40" "$cur40" >/dev/null 2>&1; rm -rf "$sh40/v1.11.1"
rm -f "$sh40/.install.lock"; git -C "$rel" tag -d v1.11.1 >/dev/null; git -C "$rel" push -q origin :v1.11.1
"$q40" upgrade v1.10.0 >/dev/null 2>&1; rm -f "$tmp/home/watch-new"; SQUAD_WATCH_POLL=1 "$q40" watch >/dev/null 2>&1 & wpid=$!
for k in $(seq 1 30); do [ ! -e "$tmp/home/watch-new" ] || break; sleep 1; done
check "040 (CodeRabbit): the watch started" test -e "$tmp/home/watch-new"
rm -f "$tmp/home/watch-new"; sleep 2
check "040 (CodeRabbit): a watch does not start again with no upgrade" test ! -e "$tmp/home/watch-new"
"$q40" upgrade v1.11.0 >/dev/null 2>&1
check "040 (CodeRabbit): the watch starts again on a release with the same bin/squad" sh -c "for k in \$(seq 1 20); do [ ! -e '$tmp/home/watch-new' ] || exit 0; sleep 1; done; exit 1"
kill "$wpid" 2>/dev/null || true
check "040 (verifier): the watch of a checkout runs" "$squad" watch --once
wait "$wpid" 2>/dev/null || true; rm -f "$tmp/home/watch-new"
pin40=$(ls -d "$sh40"/teams/p40-*); rm -f "$pin40"; v40b=$("$q40" version); SQUAD_WATCH_POLL=1 "$q40" watch >/dev/null 2>&1 & wpid=$!
for k in $(seq 1 30); do [ ! -e "$tmp/home/watch-new" ] || break; sleep 1; done; sleep 1
check "040 (verifier): the watch of a team with no pin started" test -e "$tmp/home/watch-new"
rm -f "$tmp/home/watch-new"
"$q40" upgrade v1.11.0 >/dev/null 2>&1
check "040 (verifier): the watch of a team with no pin yet starts again at its first upgrade ($v40b)" sh -c "for k in \$(seq 1 20); do [ ! -e '$tmp/home/watch-new' ] || exit 0; sleep 1; done; exit 1"
kill "$wpid" 2>/dev/null || true
wait "$wpid" 2>/dev/null || true
git init -q --bare -b main "$tmp/other.git"; git clone -q "$tmp/other.git" "$tmp/other" 2>/dev/null; cp "$rel/install.sh" "$tmp/other/"; mkdir -p "$tmp/other/bin"; cp "$rel/bin/squad" "$tmp/other/bin/"
check "040 (CodeRabbit): releases of another repository are not mixed in" sh -c "! '$tmp/other/install.sh' v1.0.0 >'$tmp/o40' 2>&1 && grep -q 'come from .*rel.git' '$tmp/o40' && test \"\$(cat '$sh40/current/.tag')\" = v1.10.0"
# an upgrade right after the hand-over to the release, before the watch took its baseline: this copy of v1.10.0 moves the pin itself, once, as its watch starts
"$q40" upgrade v1.10.0 >/dev/null 2>&1; rm -f "$tmp/home/watch-new"
p40=$(ls -d "$sh40"/teams/p40-*); ln -s "$sh40/v1.11.0" "$tmp/newpin40"
awk -v l="$p40" -v n="$tmp/newpin40" -v h="$tmp/home/moved40" '{ print } /^cmd_watch\(\) \{/ { print "  [ -e " h " ] || { : >" h "; rm -f " l "; cp -P " n " " l "; }" }' "$sh40/v1.10.0/bin/squad" >"$tmp/w40"; cat "$tmp/w40" >"$sh40/v1.10.0/bin/squad"
SQUAD_WATCH_POLL=1 "$q40" watch >/dev/null 2>&1 & wpid=$!
check "040 (CodeRabbit): an upgrade before the watch has its baseline starts it again" sh -c "for k in \$(seq 1 50); do [ \"\$(cat '$tmp/home/watch-new' 2>/dev/null | wc -l | tr -d ' ')\" -lt 2 ] || exit 0; sleep 1; done; exit 1"   # two starts
kill "$wpid" 2>/dev/null || true; wait "$wpid" 2>/dev/null || true
# squad metrics is the team's release too, and its periods are the team's upgrades
git -C "$tmp/home" init -q 2>/dev/null; git -C "$tmp/home" commit -q --allow-empty -m a; git -C "$tmp/home" commit -q --allow-empty -m b; GIT_COMMITTER_DATE='2026-11-01 09:05:00' git -C "$tmp/home" reset -q --soft HEAD~1   # a repository above the releases, with a reflog of its own
"$q40" upgrade v1.0.0 >/dev/null 2>&1; mv "$sh40/v1.10.0/bin/squad-metrics.py" "$tmp/py40"; cp .team/events.log "$tmp/ev40"
printf '2026-11-01 09:00:00 dev-a T-1 DISPATCH round=1\n2026-11-01 09:10:00 dev-a T-1 DONE x\n2026-11-01 09:15:00 squad - UPGRADE from=v1.0.0 to=v1.10.0\n2026-11-01 09:20:00 lead T-1 APPROVE x\n2026-11-01 09:25:00 lead T-1 MERGE a\n' >.team/events.log
check "040 (verifier): squad metrics runs the team's release, not the newest one" "$q40" metrics --no-tokens
check "040 (verifier): its periods are cut at the team's upgrades, and not by another repository" sh -c "test \"\$('$q40' metrics --by release --no-tokens | head -1 | tr -s ' ')\" = 'metric start squad v1.10.0'"
mv "$tmp/py40" "$sh40/v1.10.0/bin/squad-metrics.py"; mv "$tmp/ev40" .team/events.log; rm -rf "$tmp/home/.git"
mkdir -p "$tmp/xdg40/squad/.git"
check "040 (verifier): install.sh does not install into a clone of a repository" sh -c "! XDG_DATA_HOME='$tmp/xdg40' SQUAD_BIN_DIR='$tmp/xdg40/bin' '$rel/install.sh' >'$tmp/o40' 2>&1 && grep -q 'move it away' '$tmp/o40' && test ! -e '$tmp/xdg40/squad/current'"
check "040: a checkout has no release to leave: squad upgrade says what to run" sh -c "'$squad' upgrade v1.0.0 2>&1 | grep -q install.sh"
unset XDG_DATA_HOME SQUAD_BIN_DIR

# ---- 050b: one dispatch of a task at a time ----
cd "$tmp"; "$squad" new p50 >/dev/null 2>&1; cd p50; reset_log; rm -f "$tmp/state"
printf 'seat lead claude lead -\nseat dev-a claude dev -\nseat dev-b claude dev -\nseat dev-c claude dev -\nseat rev-a claude reviewer dev-a\nupgrade off\n' >.team/team.conf
"$squad" up >/dev/null 2>&1 || true
export H50="$tmp/h50"; mkdir -p "$H50" "$tmp/b50"
# a herdr in front of the stand-in: while $H50/list exists, an 'agent list' of a process with HOLD50 waits for $H50/go
printf '#!/bin/sh\nif [ "$1 $2" = "agent list" ] && [ -e "$H50/agents" ]; then cat "$H50/agents"; exit 0; fi\nif [ "$1 $2" = "agent list" ] && [ -n "$HOLD50" ] && [ -e "$H50/list" ]; then rm -f "$H50/list"; eval "$WAIT50"; fi\nexec "%s" "$@"\n' "$tmp/bin/herdr" >"$tmp/b50/herdr"; chmod +x "$tmp/b50/herdr"
export WAIT50=': >"$H50/in"; w=0; while [ ! -e "$H50/go" ] && [ "$w" -lt 600 ]; do sleep 0.1; w=$((w + 1)); done; rm -f "$H50/in" "$H50/go"'
ag50=$(printf '{"name":"%s","agent_status":"idle","pane_id":"w2:p1"},' lead dev-a dev-b dev-c rev-a); ag50="{\"result\":{\"agents\":[${ag50%,}]}}"
sq50() { PATH="$tmp/b50:$PATH" MOCK_AGENTS=$ag50 MOCK_PANE_TEXT=$(printf '✻ Working… (esc to interrupt)\n❯ ') SQUAD_MODEL_WAIT=0 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_WAIT=${WT50:-5} "$squad" "$@"; }
until50() { local k=0; until "$@"; do k=$((k + 1)); [ "$k" -lt 600 ] || return 1; sleep 0.1; done; }   # <command>: true within 60 s
in50() { until50 test -e "$H50/in"; }                                                                # the held call has begun
go50() { : >"$H50/go"; until50 test ! -e "$H50/go"; }                                                # it goes on
sent50() { until50 grep -qE " $1 DISPATCH round" .team/events.log && until50 sh -c "! ls .team/seats/*.pending/*-$1 >/dev/null 2>&1"; }   # <task>: sent, and no call waits in a queue (054: one that finds another delivery to its seat does)
n50() { grep -cE " $1" .team/events.log || true; }                                                   # <pattern> -> its lines
e50() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>.team/events.log; }
# the race: the winner's clear waits until the 7 others ended
race50() { # <task>: 8 processes dispatch it to 2 seats at once
  local k p=""; rm -rf "$tmp/r50"; mkdir "$tmp/r50"; reset_log
  for k in 1 2 3 4 5 6 7 8; do
    ( rc=0; s=dev-a; [ $((k % 2)) = 0 ] || s=dev-b
      MOCK_ON_PROMPT='case "$4" in /clear) w=0; while [ "$(ls "$H50/../r50" | grep -c "^rc")" -lt 7 ] && [ "$w" -lt 600 ]; do sleep 0.1; w=$((w + 1)); done ;; esac' sq50 dispatch "$s" "$1" >"$tmp/r50/out.$k" 2>&1 || rc=$?
      echo "$rc" >"$tmp/r50/rc.$k" ) & p="$p $!"
  done
  for k in $p; do wait "$k" || true; done; sent50 "$1" || true
  [ "$(grep -lE 'started on|\(queued; log|[Nn]ot sent' "$tmp"/r50/out.* | wc -l | tr -d ' ')" = 8 ] \
    && [ "$(n50 "$1 DISPATCH round")" = 1 ] && [ "$(grep -c "agent prompt dev-. Task $1 is yours" "$MOCK_LOG")" = 1 ]
}
good50=0; for k in $(seq 1 25); do race50 "T-51$((k + 10))" || break; good50=$k; done
check "050b: 8 processes dispatch one task to 2 seats at once, 25 times: one DISPATCH, one prompt, the others refused or dropped ($good50)" test "$good50" = 25
# a dispatch that looked before the other one was sent, and goes on after it
: >"$H50/list"; HOLD50=1 sq50 dispatch dev-a T-5001 >"$tmp/o50" 2>&1 & p50=$!
in50 || true; sq50 dispatch dev-a T-5001 >/dev/null 2>&1 || true; go50 || true; wait "$p50" || true; sent50 T-5001 || true
check "050b: a dispatch that was overtaken by another one of the same task and seat is refused or dropped" sh -c "grep -qiE 'not sent|queued; log' '$tmp/o50' && [ \$(grep -c ' dev-a T-5001 DISPATCH round' .team/events.log) = 1 ] && [ \$(grep -c 'agent prompt dev-a Task T-5001' '$MOCK_LOG') = 1 ]"
# two moves of one task at the same moment
MOCK_ON_PROMPT='case "$3:$4" in dev-b:/clear) eval "$WAIT50" ;; esac' sq50 dispatch dev-b T-5001 --reassign >/dev/null 2>&1 & p50=$!
in50 || true; sq50 dispatch dev-c T-5001 --reassign >"$tmp/o50" 2>&1 || true; go50 || true; wait "$p50" || true
check "050b: a second --reassign during the first one is refused, and the task moves once" sh -c "grep -q 'Not sent' '$tmp/o50' && grep ' T-5001 REASSIGNED' .team/events.log | cut -d' ' -f5- | tr '\n' ';' | grep -qx 'REASSIGNED dev-a -> dev-b;'"
# a slow herdr: its call holds no lock, and a live dispatch is not ended by the watch
MOCK_ON_PROMPT='case "$3" in dev-a) eval "$WAIT50" ;; esac' sq50 dispatch dev-a T-5002 >/dev/null 2>&1 & p50=$!
free50() { in50 && SQUAD_MUTEX_TRIES=1 sq50 "done" lead "$1" WITHDRAWN; }
check "050b: while the clear is typed, another task's move takes the lock at once" free50 T-5003
check "050b: squad state of the task is as before" test "$("$squad" state T-5002 | sed 's/ *$//' | tr '\n' ';')" = "task T-5002;state new;last;last_at;open 0;holders;lead;round;batch;sent_back;merged;"
sq50 watch --once >/dev/null 2>&1 || true
go50 || true; check "050b: while the task is typed, another task's move takes the lock at once" free50 T-5004
go50 || true; wait "$p50" || true
check "050b: the watch leaves the intent of a live dispatch" sh -c "grep -q ' dev-a T-5002 DISPATCH round' .team/events.log && ! grep -q ' T-5002 DISPATCH_FAILED' .team/events.log"
sq50 watch --once >/dev/null 2>&1 || true
check "050b (take-out): a dispatch that was sent has no open intent when its process is gone" sh -c "! grep -q ' T-5002 DISPATCH_FAILED' .team/events.log && ! grep -rq 'the dispatch of T-5002' .team/observer/.lead-lines '$MOCK_LOG'"
# killed between its intent and its send
kill50() { ( MOCK_ON_PROMPT='case "$4" in /clear) kill -9 $PPID ;; esac' sq50 dispatch "$@" ) >/dev/null 2>&1 || true; }
kill50 dev-a T-5005; reset_log
check "050b: a dispatch killed before its send left an open intent" sh -c "grep -q ' dev-a T-5005 .* intent=dispatch\$' .team/events.log && ! grep -q ' T-5005 DISPATCH round' .team/events.log"
MOCK_FAIL_PROMPT=lead sq50 watch --once >/dev/null 2>&1 || true
reset_log; check "050b: the watch ends it with DISPATCH_FAILED" test "$(n50 'dev-a T-5005 DISPATCH_FAILED')" = 1
sq50 watch --once >/dev/null 2>&1 || true; sq50 watch --once >/dev/null 2>&1 || true
check "050b: the lead is told once, also when it could not be reached at first, and squad sends nothing again" sh -c "[ \$(grep -c 'agent prompt lead .*the dispatch of T-5005 to dev-a stopped' '$MOCK_LOG') = 1 ] && ! grep -q 'agent prompt dev-a' '$MOCK_LOG' && [ \$(grep -c ' T-5005 DISPATCH_FAILED' .team/events.log) = 1 ]"
check "050b: then the task is free" sh -c "'$squad' state T-5005 | grep -qx 'holders' && ! '$squad' state --check | grep -q T-5005"
sq50 dispatch dev-b T-5005 >/dev/null 2>&1 || true
check "050b: for another dev too" test "$(n50 'dev-b T-5005 DISPATCH round')" = 1
sed '/^cmd=\${1:-help}/,$d' "$here/../bin/squad" >"$tmp/lib50"; sed 's/printf .%s.n. "\$v" >>"\$TEAM_DIR\/events.log"/{ false; }/' "$tmp/lib50" >"$tmp/lib50w"; id50=$(sed -n 's/.* dev-a T-5005 .* id=\([0-9-]*\) intent=dispatch$/\1/p' .team/events.log)
check "050b: an intent that another watch ended is not ended again" bash -c '. "$1"; find_repo; load_conf; ! transact intent_end "$2" dev-a T-5005 && [ "$(grep -c " T-5005 DISPATCH_FAILED" .team/events.log)" = 1 ]' _ "$tmp/lib50" "$id50"
kill50 dev-a T-5010; e50 lead T-5010 WITHDRAWN; reset_log; sq50 watch --once >/dev/null 2>&1 || true
check "050b: the intent of a killed dispatch ends with a withdrawal: the lead hears nothing of it" sh -c "! grep -q ' T-5010 DISPATCH_FAILED' .team/events.log && ! grep -q 'T-5010 to dev-a stopped' '$MOCK_LOG'"
check "050b: squad state of a withdrawn task is as before too" says_not $'\ngone' "$squad" state T-5010
kill50 dev-a T-5012
sq50 dispatch dev-a T-5012 >/dev/null 2>&1 || true
check "050b: the intent of a dead process does not hold its own seat: the lead sends the task again before the watch looks" test "$(n50 'dev-a T-5012 DISPATCH round')" = 1
# the same for a task that the seat has already: the copy ends, the dispatch that runs does not
e50 dev-c T-5006 DISPATCH round=1; kill50 dev-c T-5006; sq50 watch --once >/dev/null 2>&1 || true; reset_log
sq50 notify a b >/dev/null 2>&1 || true
check "050b: a killed copy leaves the dispatch that runs open" sh -c "grep -q ' dev-c T-5006 DISPATCH_FAILED' .team/events.log && grep -q 'agent prompt dev-c .*Rule changed' '$MOCK_LOG' && '$squad' state T-5006 | grep -qx 'holders dev-c'"
check "050b (review): and the sidebar still shows it" bash -c '. "$1"; find_repo; load_conf; seat_phase dev-c dev | grep -q "^T-5006|CODING|"' _ "$tmp/lib50"
check "050b (review): and its token window stays open" bash -c '. "$1"; find_repo; load_conf; token_stats_raw | grep -q "^T-5006"' _ "$tmp/lib50"
# the watch is killed while it tells the lead
printf '#!/bin/sh\necho $$ >"$H50/pid"; exec "%s" "$@"\n' "$squad" >"$tmp/pid50"; chmod +x "$tmp/pid50"
kill50 dev-a T-5017; ( squad=$tmp/pid50 MOCK_ON_PROMPT='case "$3:$4" in lead:*T-5017*) kill -9 $(cat "$H50/pid"); exit 1 ;; esac' sq50 watch --once ) >/dev/null 2>&1 || true
sleep 0.2; reset_log; sq50 watch --once >/dev/null 2>&1 || true
sed 's/^    && log_event "\$2" "\$3" DISPATCH_FAILED/    \&\& kill -9 $$ \&\& true/' "$here/../bin/squad" >"$tmp/sd50k"; chmod +x "$tmp/sd50k"
kill50 dev-a T-5022; ( mkdir -p "$tmp/sd50d/bin"; cp -R "$here/../templates" "$here/../presets" "$tmp/sd50d/"; cp "$tmp/sd50k" "$tmp/sd50d/bin/squad"; squad=$tmp/sd50d/bin/squad sq50 watch --once ) >/dev/null 2>&1 || true
check "050b (audit): a watch killed before it ends the intent has kept the line for the lead" sh -c "grep -rqF 'the dispatch of T-5022' .team/observer/.lead-lines && ! grep -q ' T-5022 DISPATCH_FAILED' .team/events.log"
check "050b (review): a watch killed while it tells the lead: the next one tells it" grep -q 'agent prompt lead .*T-5017 to dev-a stopped' "$MOCK_LOG"
# a dispatch that says itself that it failed leaves no intent, and answers no report
e50 dev-c T-5006 DONE x; e50 dev-a T-5007 DONE x; mkdir -p .team/observer/.notices; printf '%s %s dev-a DONE T-5007\nthe report\n' "$(date +%s)" "$(wc -l <.team/events.log | tr -d ' ')" >.team/observer/.notices/T-5007.dev-a
MOCK_FAIL_PROMPT=dev-c sq50 dispatch dev-c T-5007 >"$tmp/o50" 2>&1 || true
check "050b (take-out): a dispatch that fails ends its intent itself" grep -q ' dev-c T-5007 DISPATCH_FAILED id=.* intent=ended could not reach dev-c' .team/events.log
sq50 watch --once >/dev/null 2>&1 || true
check "050b: a dispatch that cannot reach its seat ends its own intent: the task is free, and the watch has nothing to end" sh -c "grep -q 'could not reach dev-c' '$tmp/o50' && grep -q ' dev-c T-5007 .* intent=dispatch\$' .team/events.log && [ \$(grep -c ' T-5007 DISPATCH_FAILED' .team/events.log) = 1 ] && '$squad' state T-5007 | grep -qx 'last DONE' && '$squad' state T-5007 | grep -qx 'holders'"
MOCK_ON_PROMPT='case "$4" in Task*) exit 1 ;; esac' sq50 dispatch dev-c T-5013 >/dev/null 2>&1 || true
PATH="$tmp/b50:$PATH" MOCK_AGENTS=$ag50 MOCK_PANE_TEXT=Loading SQUAD_MODEL_WAIT=0 SQUAD_DISPATCH_WAIT=1 "$squad" dispatch dev-c T-5014 >/dev/null 2>&1 || true
check "050b: a dispatch that logs its failure logs it once for its readers" test "$(grep -E ' dev-c T-501[34] DISPATCH_(FAILED|LOST)' .team/events.log | grep -vc intent=ended)" = 2
e50 dev-b T-5011 DISPATCH round=1; MOCK_FAIL_PROMPT=dev-c sq50 dispatch dev-c T-5011 --reassign >/dev/null 2>&1 || true
check "050b: a --reassign that cannot reach its seat moves nothing" sh -c "'$squad' state T-5011 | grep -qx 'holders dev-b' && ! grep -q ' T-5011 REASSIGNED' .team/events.log"
check "050b: and the report it followed still waits for the lead" test -e .team/observer/.notices/T-5007.dev-a
printf '2026-01-01 10:00:0%s\n' '0 dev-a T-5008 DONE x' '1 dev-c T-5008 DISPATCH_QUEUED sending id=999999-1 intent=dispatch' '2 dev-c T-5008 DISPATCH_FAILED id=999999-1 intent=ended x' >.team/events.log
reset_log; sq50 watch --once >/dev/null 2>&1 || true
check "050b: so does the stall alarm" grep -q ' lead - STALLED .*T-5008 DONE' .team/events.log
# ---- 050b (audit) ----
unqueue50() { # <seat> <task>: its waiter ends; it writes its file after the call that started it has returned
  local k; until50 sh -c "ls .team/seats/$1.pending/*-$2 >/dev/null 2>&1" || true
  for k in .team/seats/"$1".pending/*-"$2"; do kill -9 "$(basename "$k" | cut -d- -f2)" 2>/dev/null || true; rm -f "$k"; done; }
hold50() { printf 'case "$3:$4" in %s:/clear) w=0; while [ ! -e "$H50/%s" ] && [ "$w" -lt 300 ]; do sleep 0.1; w=$((w + 1)); done ;; esac' "$1" "$2"; }   # <seat> <file>: its clear waits for the file
line50() { until50 grep -q "$1" .team/events.log; }
# a withdrawn dispatch that ends does not end the intent of the next one
MOCK_ON_PROMPT=$(hold50 dev-a g1) sq50 dispatch dev-a T-5101 >/dev/null 2>&1 & p50=$!
line50 ' T-5101 .*intent=dispatch' || true; sq50 "done" lead T-5101 WITHDRAWN >/dev/null 2>&1 || true
MOCK_ON_PROMPT=$(hold50 dev-c g2) sq50 dispatch dev-c T-5101 >/dev/null 2>&1 & q50=$!
until50 sh -c '[ "$(grep -c " T-5101 .*intent=dispatch" .team/events.log)" = 2 ]' || true
: >"$H50/g1"; wait "$p50" || true; sq50 dispatch dev-b T-5101 >/dev/null 2>&1 || true; : >"$H50/g2"; wait "$q50" || true
check "050b (audit): a withdrawn dispatch that ends does not free the next one's task" test "$(n50 'dev-[a-c] T-5101 DISPATCH round' ) $(n50 'dev-b T-5101 DISPATCH')" = "1 0"
# a lost request of the same seat and task does not end it either (a restart), and the DISPATCH line decides again
rm -f "$H50"/g?; mkdir -p .team/seats/dev-a.pending; e50 dev-a T-5102 'DISPATCH_QUEUED waits for dev-a to be free (busy)'; printf '%s\0' 'squad-request 0' dev-a T-5102 >.team/seats/dev-a.pending/21764000000000000000-999998-T-5102
MOCK_ON_PROMPT=$(hold50 dev-a g1) sq50 dispatch dev-a T-5102 >/dev/null 2>&1 & p50=$!
line50 ' T-5102 .*intent=dispatch' || true; sq50 watch --once >/dev/null 2>&1 || true
sq50 dispatch dev-b T-5102 >/dev/null 2>&1 || true; : >"$H50/g1"; wait "$p50" || true
check "050b (audit): a lost request does not free the task of a dispatch that runs" test "$(n50 'dev-[ab] T-5102 DISPATCH round')" = 1
rm -f "$H50"/g? .team/seats/dev-a.pending/*
MOCK_ON_PROMPT=$(hold50 dev-a g1) sq50 dispatch dev-a T-5103 >"$tmp/o50" 2>&1 & p50=$!
line50 ' T-5103 .*intent=dispatch' || true; e50 dev-b T-5103 DISPATCH round=1; : >"$H50/g1"; wait "$p50" || true
check "050b (audit): the DISPATCH line is decided on the log as it is then" sh -c "grep -q 'T-5103 is with dev-b' '$tmp/o50' && ! grep -q ' dev-a T-5103 DISPATCH round' .team/events.log"
# a log that cannot be written
e50 lead - X; chmod 444 .team/events.log; r50=0; sq50 "done" lead T-5104 WITHDRAWN >/dev/null 2>&1 || r50=$?
reset_log; q50=0; sq50 dispatch dev-a T-5105 >"$tmp/o50" 2>&1 || q50=$?
check "050b (audit): a move that cannot be written fails" sh -c "[ '$(id -u)' = 0 ] || { [ $r50 != 0 ] && [ $q50 != 0 ] && grep -q 'cannot write' '$tmp/o50' && ! grep -q 'agent prompt dev-a' '$MOCK_LOG'; }"
chmod 644 .team/events.log; reset_log; rm -f "$H50/ro"; r50=0; MOCK_ON_PROMPT='case "$4" in /clear) chmod 444 .team/events.log && : >"$H50/ro" ;; esac' sq50 dispatch dev-a T-5111 >"$tmp/o50" 2>&1 || r50=$?; chmod 644 .team/events.log
check "050b (take-out): a DISPATCH line that cannot be written: the task is not typed" sh -c "[ '$(id -u)' = 0 ] || { [ -e '$H50/ro' ] && [ $r50 != 0 ] && grep -q 'cannot write' '$tmp/o50' && grep -q ' dev-a T-5111 .*intent=dispatch' .team/events.log && ! grep -q ' dev-a T-5111 DISPATCH round' .team/events.log && ! grep -q 'agent prompt dev-a Task T-5111' '$MOCK_LOG'; }"
kill50 dev-a T-5106; chmod 444 .team/events.log; reset_log
for k in 1 2; do sq50 watch --once >/dev/null 2>&1 || true; done; chmod 644 .team/events.log
check "050b (audit): nor is the lead told at each tick" sh -c "[ '$(id -u)' = 0 ] || ! grep -q 'the dispatch of T-5106' '$MOCK_LOG'"
# a second dispatch that meets a start screen: every reader says the same
e50 dev-c T-5107 DISPATCH round=1; PATH="$tmp/b50:$PATH" MOCK_AGENTS=$ag50 MOCK_PANE_TEXT=Loading SQUAD_MODEL_WAIT=0 SQUAD_DISPATCH_WAIT=1 "$squad" dispatch dev-c T-5107 >/dev/null 2>&1 || true
check "050b (audit): after a dispatch that found no prompt the task has no holder, as before" sh -c "'$squad' state T-5107 | grep -qx holders"
# the seat gets busy after the clear: the dispatch goes to the queue, with the line as before
rm -f "$H50/agents"; busy50=$(printf '%s' "$ag50" | sed 's/"dev-c","agent_status":"idle"/"dev-c","agent_status":"working"/')
B50=$busy50 MOCK_ON_PROMPT='case "$3:$4" in dev-c:/clear) printf "%s\n" "$B50" >"$H50/agents" ;; esac' SQUAD_QUEUE_POLL=60 WT50=1 sq50 dispatch dev-c T-5112 >/dev/null 2>&1 || true
unqueue50 dev-c T-5112; rm -f "$H50/agents"; reset_log; sq50 watch --once >/dev/null 2>&1 || true
check "050b (take-out): a dispatch that goes to the queue leaves no open intent" sh -c "grep -q ' dev-c T-5112 DISPATCH_QUEUED waits for dev-c to be free (busy)\$' .team/events.log && ! grep -q ' T-5112 DISPATCH_FAILED' .team/events.log && ! grep -q 'the dispatch of T-5112' '$MOCK_LOG'"
# a stuck lock does not end the watch
kill50 dev-a T-5108; kill50 dev-b T-5117; printf '999997 x y 1\n' >.team/.withdraw.lock; : >.team/.withdraw.lock.break
check "050b (audit): a lock that stays does not end the watch" env SQUAD_MUTEX_TRIES=2 sh -c "$(declare -f sq50); tmp='$tmp' ag50='$ag50' squad='$squad'; sq50 watch --once 2>'$tmp/o50'"
check "050b (bots): and the watch tries such a lock once in a look, not once for each intent" test "$(grep -c 'cannot create the lock' "$tmp/o50")" = 1
r50=0; SQUAD_MUTEX_TRIES=1 sq50 "done" lead T-5108 WITHDRAWN >/dev/null 2>&1 || r50=1
check "050b (take-out): a withdrawal waits for the lock of a move" test "$r50 $(n50 'lead T-5108 WITHDRAWN')" = "1 0"
rm -f .team/.withdraw.lock .team/.withdraw.lock.break
# a process number that another process has now
sleep 60 & p50=$!; e50 dev-a "T-5109 DISPATCH_QUEUED sending id=$p50-${id50#*-} intent=dispatch"; sq50 dispatch dev-b T-5109 >/dev/null 2>&1 || true; sq50 watch --once >/dev/null 2>&1 || true; kill "$p50" 2>/dev/null || true
check "050b (audit): an intent whose process number is another process now holds nothing, and ends" test "$(n50 'dev-b T-5109 DISPATCH round') $(n50 "dev-a T-5109 DISPATCH_FAILED id=$p50-${id50#*-} intent=ended")" = "1 1"
# a live dispatch: in another time zone, with no ps, for another id and for another role
rm -f "$H50"/g?; mkdir -p "$tmp/nops50"; printf '#!/bin/sh\nexit 1\n' >"$tmp/nops50/ps"; chmod +x "$tmp/nops50/ps"
TZ=UTC MOCK_ON_PROMPT=$(hold50 dev-a g1) sq50 dispatch dev-a 10 >/dev/null 2>&1 & p50=$!
line50 ' dev-a 10 .*intent=dispatch' || true; reset_log; TZ=America/New_York sq50 watch --once >/dev/null 2>&1 || true; sq50 dispatch dev-b 10 >"$tmp/o50" 2>&1 || true
check "050b (audit 2): a live dispatch is live in another time zone, and the refusal names its process" sh -c "! grep -q ' dev-a 10 DISPATCH_FAILED' .team/events.log && grep -q 'runs now (process [0-9]' '$tmp/o50'"
sq50 dispatch dev-b 010 >/dev/null 2>&1 || true; sq50 dispatch rev-a 10 >/dev/null 2>&1 || true
check "050b (audit 2): it excludes no other task id, and no reviewer" test "$(n50 'dev-b 010 DISPATCH round') $(n50 'rev-a 10 DISPATCH round')" = "1 1"
: >"$H50/g1"; wait "$p50" || true
PATH="$tmp/nops50:$PATH" MOCK_ON_PROMPT=$(hold50 dev-a g2) sq50 dispatch dev-a T-5113 >/dev/null 2>&1 & p50=$!
line50 ' T-5113 .*intent=dispatch' || true; sq50 watch --once >/dev/null 2>&1 || true
check "050b (audit 2): a live dispatch that has no ps is not ended" test "$(n50 'T-5113 DISPATCH_FAILED')" = 0
: >"$H50/g2"; wait "$p50" || true; PATH="$tmp/nops50:$PATH" kill50 dev-a T-5114; PATH="$tmp/nops50:$PATH" sq50 watch --once >/dev/null 2>&1 || true
check "050b (audit 2): a watch that has no ps ends a dead one" test "$(n50 'T-5114 DISPATCH_FAILED id=.* intent=ended')" = 1
if [ "$(id -u)" != 0 ]; then check "050b (bots): with no ps, a process that may not be signalled is not dead" env PATH="$tmp/nops50:$PATH" bash -c '. "$1"; proc_runs 1-4294967295' _ "$tmp/lib50"; fi
check "050b (bots): the warning after an event that cannot be written is no failure of the event" bash -c '. "$1"; find_repo; load_conf; printf "2026-01-01 10:00:00 %s\n" "dev-a T-5116 DISPATCH round=1" "dev-a T-5116 DONE x" "lead T-5116 APPROVE x" "lead T-5116 MERGE x" >>"$TEAM_DIR/events.log"; log_event dev-a T-5116 DISPATCH x || exit 1; grep -q " dev-a T-5116 DISPATCH x" "$TEAM_DIR/events.log"' _ "$tmp/lib50w"
e50 dev-a T-5115 INTENT; check "050b (audit 2): an event that is named INTENT is read" sh -c "'$squad' state T-5115 | grep -qx 'last INTENT'"
# a queued delivery waits while the move of its task is being sent
rm -f "$H50"/g?; e50 dev-a T-5110 'DISPATCH_QUEUED waits for dev-a to be free (busy)'; n5=$(wc -l <.team/events.log | tr -d ' ')
MOCK_ON_PROMPT=$(hold50 dev-b g1) sq50 dispatch dev-b T-5110 --reassign >/dev/null 2>&1 & p50=$!
line50 ' dev-b T-5110 .*intent=dispatch' || true; r50=0; SQUAD_DISPATCH_QUEUED=1 SQUAD_DISPATCH_SINCE=$n5 sq50 dispatch dev-a T-5110 >/dev/null 2>&1 || r50=$?; : >"$H50/g1"; wait "$p50" || true
check "050b (audit): a queued delivery waits while its task is being moved" test "$r50" = 75
# the tester gets the contract while its dev's dispatch waits
printf 'seat tester claude tester -\n' >>.team/team.conf; reset_log
ag50="${ag50%]\}\}},{\"name\":\"tester\",\"agent_status\":\"working\",\"pane_id\":\"w2:p1\"}]}}"
MOCK_ON_PROMPT='case "$3:$4" in dev-a:/clear) printf "2026-01-01 10:00:09 tester T-5018 DISPATCH contract=1 round=1\n" >>.team/events.log ;; esac' sq50 dispatch dev-a T-5018 >"$tmp/o50" 2>&1 || true
check "050b (review): a contract sent meanwhile is not reported as not sent" sh -c "grep -q ' dev-a T-5018 CONTRACT_DEFERRED' .team/events.log && ! grep -q 'could not be sent' '$tmp/o50' && ! grep -q 'contract for T-5018 was not sent' '$MOCK_LOG'"
MOCK_ON_PROMPT='case "$3:$4" in dev-a:/clear) printf "2026-01-01 10:00:09 tester T-5019 DISPATCH %s\n" round=1 >>.team/events.log ;; esac' sq50 dispatch dev-a T-5019 --reassign >/dev/null 2>&1 || true
check "050b (audit): a test sent meanwhile is no contract: the contract is asked for" grep -q ' tester T-5019 DISPATCH_QUEUED contract=1' .team/events.log
MOCK_ON_PROMPT='case "$3:$4" in dev-a:/clear) printf "2026-01-01 10:00:09 tester T-5020 DISPATCH%s\n" " contract=1 round=1" "_NOT_STARTED x" >>.team/events.log ;; esac' sq50 dispatch dev-a T-5020 --reassign >/dev/null 2>&1 || true
check "050b (audit): so is one that did not start" grep -q ' tester T-5020 DISPATCH_QUEUED contract=1' .team/events.log
unqueue50 tester T-5019; unqueue50 tester T-5020
# the tester's contract is being sent while the dev's dispatch ends
ag50=${ag50/\"tester\",\"agent_status\":\"working\"/\"tester\",\"agent_status\":\"idle\"}; rm -f "$H50"/g?; reset_log
MOCK_ON_PROMPT=$(hold50 tester g1) sq50 dispatch tester T-5021 --contract >/dev/null 2>&1 & p50=$!
line50 ' tester T-5021 .*intent=dispatch' || true; SQUAD_CONTRACT_DEFERRED=1 sq50 dispatch dev-b T-5021 >"$tmp/o50" 2>&1 || true; : >"$H50/g1"; wait "$p50" || true
check "050b (audit 2): a contract that is being sent is not reported as not sent" sh -c "grep -q ' dev-b T-5021 CONTRACT_DEFERRED' .team/events.log && ! grep -q 'could not be sent' '$tmp/o50' && [ \$(grep -c ' tester T-5021 DISPATCH contract=1' .team/events.log) = 1 ]"
rm -f "$H50"/g?
MOCK_ON_PROMPT=$(hold50 tester g1) sq50 dispatch tester T-5023 >/dev/null 2>&1 & p50=$!
line50 ' tester T-5023 .*intent=dispatch' || true; SQUAD_CONTRACT_DEFERRED=1 sq50 dispatch dev-c T-5023 >"$tmp/o50" 2>&1 || true; : >"$H50/g1"; wait "$p50" || true
check "050b (audit 2): a test that is being sent is no contract: the lead is told" grep -q 'the contract for T-5023 could not be sent' "$tmp/o50"
unset H50 WAIT50
# ---- 048 decision 3: bash changes no team of squad-ts (.team/.runtime -> squad-ts), and none with an unknown mark ----
r48="$tmp/rt48"; mkdir -p "$r48/.team/tasks"; git -C "$r48" init -q
printf 'seat lead claude lead\nseat dev-a claude dev\n' >"$r48/.team/team.conf"
printf '2026-12-01 10:00:00 dev-a T-1 DISPATCH round=1\n' >"$r48/.team/events.log"
snap48() { (cd "$r48" && find .team -print | LC_ALL=C sort | while IFS= read -r f; do if [ -L "$f" ]; then echo "$f -> $(readlink "$f")"; elif [ -f "$f" ]; then echo "$f $(cksum <"$f")"; else echo "$f"; fi; done; git for-each-ref) }
no48() { # <why: a pattern of the message> <command...>: exit 1 with that message, the team and git as before, no call to herdr
  local why=$1 b rc=0; shift; b=$(snap48); reset_log
  (cd "$r48" && HERDR_ENV=1 "$squad" "$@") </dev/null >"$tmp/o48" 2>&1 || rc=$?
  [ "$rc" = 1 ] && grep -q "$why" "$tmp/o48" && [ "$(snap48)" = "$b" ] && [ ! -s "$MOCK_LOG" ]
}
ln -s squad-ts "$r48/.team/.runtime"
for c48 in "dispatch dev-a T-2" "done dev-a T-1 DONE" "done lead T-1 WITHDRAWN" "merge CANDIDATE-1" "candidate CANDIDATE-1 T-1" "queue" "watch --once" "up" "down" "clean" "plan x" "update-conf" "tokens" "metrics --no-tokens --csv .team/events.log"; do
  # shellcheck disable=SC2086
  check "048 decision 3: bash refuses '$c48' on a team of squad-ts and changes nothing" no48 'this team runs on squad-ts' $c48
done
hook48() { # <hook json> <command...>: a hook of a seat of this team; it always exits 0, and here changes nothing
  local j=$1 b; shift; b=$(snap48); reset_log
  (cd "$r48" && printf '%s' "$j" | HERDR_ENV=1 TEAM_ROLE=dev-a "$squad" "$@") >/dev/null 2>&1 || return 1
  [ "$(snap48)" = "$b" ] && [ ! -s "$MOCK_LOG" ]
}
check "048 decision 3: the Stop hook of bash changes nothing on a team of squad-ts" hook48 '{"background_tasks":[]}' seat-hook Stop
check "048 decision 3: the session hook of bash changes nothing on a team of squad-ts" hook48 '{"session_id":"s1","source":"startup"}' session-id dev-a
for c48 in status doctor; do
  check "048 decision 3: bash reads a team of squad-ts ($c48) and changes nothing" sh -c "b=\$(cd '$tmp' && $(declare -f snap48); r48='$r48'; snap48); (cd '$r48' && HERDR_ENV=1 '$squad' $c48) </dev/null >/dev/null 2>&1 && [ \"\$(r48='$r48'; $(declare -f snap48); snap48)\" = \"\$b\" ]"
done
check "048 decision 3: bash reads a team of squad-ts (state)" sh -c "cd '$r48' && '$squad' state T-1 | grep -qx 'state open'"
check "048 decision 3: bash checks the log of a team of squad-ts (state --check)" sh -c "cd '$r48' && '$squad' state --check"
rm "$r48/.team/.runtime"; ln -s squad-x "$r48/.team/.runtime"
check "048 decision 3: a mark that names another program: bash changes nothing" no48 'names no program that squad knows' dispatch dev-a T-2
rm "$r48/.team/.runtime"; printf 'squad-ts\n' >"$r48/.team/.runtime"
check "048 decision 3: a plain file as the mark: bash changes nothing" no48 'names no program that squad knows' 'done' dev-a T-1 DONE
rm "$r48/.team/.runtime"
check "048 decision 3: with no mark the team is bash's: done works" sh -c "cd '$r48' && '$squad' done dev-a T-1 DONE >/dev/null 2>&1 && grep -q ' dev-a T-1 DONE' .team/events.log"
# ---- 050a: bin/squad is the join of src/ ----
check "050a: bin/squad is the join of src/" "$here/../build.sh" --check
mkdir -p "$tmp/j50/bin"; cp -R "$here/../src" "$here/../build.sh" "$tmp/j50/"; cp "$here/../bin/squad" "$tmp/j50/bin/"
j50() { "$tmp/j50/build.sh" --check >"$tmp/j50.out" 2>&1; }
check "050a: the check of the join passes on a copy" j50
printf '# a change by hand\n' >>"$tmp/j50/bin/squad"
check "050a: a change of bin/squad only is found" sh -c "! '$tmp/j50/build.sh' --check 2>'$tmp/j50.out' && grep -q 'is not the join of src/' '$tmp/j50.out'"
check "050a: build.sh writes the join again" sh -c "'$tmp/j50/build.sh' && '$tmp/j50/build.sh' --check && cmp -s '$tmp/j50/bin/squad' '$here/../bin/squad' && test -x '$tmp/j50/bin/squad'"
chmod 644 "$tmp/j50/bin/squad"
check "050a (verifier): a bin/squad that is not executable is found" sh -c "! '$tmp/j50/build.sh' --check 2>'$tmp/j50.out' && grep -q 'is not executable' '$tmp/j50.out'"
chmod 755 "$tmp/j50/bin/squad"
printf '# a change of a module\n' >>"$tmp/j50/src/task.sh"
check "050a: a change of a module only is found" refuses "$tmp/j50/build.sh" --check
printf 'if\n' >>"$tmp/j50/src/task.sh"
check "050a: a join that does not parse is not written" sh -c "! '$tmp/j50/build.sh' 2>/dev/null && cmp -s '$tmp/j50/bin/squad' '$here/../bin/squad' && test -z \"\$(ls -A '$tmp/j50/bin' | grep '^.squad')\""
cp "$here/../src/task.sh" "$tmp/j50/src/task.sh"; : >"$tmp/j50/src/extra.sh"
check "050a: a file in src/ that is not in the list is found" sh -c "! '$tmp/j50/build.sh' --check 2>'$tmp/j50.out' && grep -q 'extra.sh is not in the list' '$tmp/j50.out'"
rm -f "$tmp/j50/src/extra.sh" "$tmp/j50/src/plan.sh"
check "050a: a module that is missing is found" sh -c "! '$tmp/j50/build.sh' --check 2>'$tmp/j50.out' && grep -q 'plan.sh is missing' '$tmp/j50.out'"
# ---- 054: the defects that two reviews of the whole program found ----
# A repository of its own: CANDIDATE-1 (T-1, T-2) is built, checked and passed. $r54/on54 runs in the stand-in herdr at each prompt.
r54="$tmp/r54/repo"; H54="$tmp/r54/home"; L54="$r54/.team/events.log"; D54='2026-12-07 09:00:00'
g54() { git -C "$r54" -c user.name=t -c user.email=t@example.invalid "$@"; }
s54() { (cd "$r54" && env -u TEAM_ROLE HOME="$H54" PATH="$tmp/r54/bin:$PATH" HERDR_ENV=1 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid \
  SQUAD_MODEL_WAIT=0 SQUAD_DISPATCH_WAIT=4 SQUAD_QUEUE_POLL=1 SQUAD_DISPATCH_QUEUE_WAIT=${qwait54:-2} "$squad" "$@") >"$tmp/r54/out" 2>&1; }
says54() { grep -qE -- "$1" "$tmp/r54/out"; }
new54() {
  rm -rf "$tmp/r54"; mkdir -p "$r54" "$H54/.config/squad/approvals" "$tmp/r54/bin"; git -C "$r54" init -q -b main
  printf 'a\n' >"$r54/a.txt"; g54 add a.txt; g54 commit -qm base; g54 branch team/integration; g54 worktree add -q "$r54-team/integration" team/integration
  mkdir -p "$r54/.team/tasks" "$r54/.team/reports" "$r54/.team/seats"; echo .team/ >>"$r54/.git/info/exclude"
  printf 'seat lead claude lead\nseat dev-a claude dev - --model own\nseat tester codex tester\nescalate_model big\nnotify_os off\n' >"$r54/.team/team.conf"; : >"$L54"
  local t; for t in T-1 T-2; do g54 switch -q -c "task/$t" team/integration; echo "$t" >"$r54/$t.txt"; g54 add "$t.txt"; g54 commit -qm "$t"; echo "$D54 lead $t APPROVE head=$(g54 rev-parse HEAD)" >>"$L54"; done
  g54 switch -q main
  for t in 1 2; do printf '# CANDIDATE-%s\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | passes |\n' $t >"$r54/.team/tasks/CANDIDATE-$t.md"; echo true >"$r54/.team/tasks/CANDIDATE-$t.checks"; done
  for t in T-6 T-7 T-8; do echo "# $t" >"$r54/.team/tasks/$t.md"; echo x >"$r54/.team/reports/$t-contract.md"; done
  cat >"$tmp/r54/bin/herdr" <<X54
#!/bin/sh
R='$tmp/r54'; L='$L54'; D='$D54'
case "\$1 \$2" in
  "agent list") s=idle; [ ! -e "\$R/working" ] || s=working; [ ! -e "\$R/gone" ] || s=off; echo '{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"'\$s'","pane_id":"w1:p2"},{"name":"tester","agent_status":"idle","pane_id":"w1:p3"}]}}' ;;
  "agent read") printf 'Claude Code\n\342\235\257 \n' ;;
  "agent prompt") [ "\$3" != dev-a ] || echo "\$4" >>"\$R/typed"; [ ! -e "\$R/on" ] || . "\$R/on"; case "\$4" in 'do T-'*) : >"\$R/working" ;; esac; echo '{}' ;;
  *) echo '{}' ;;
esac
X54
  chmod +x "$tmp/r54/bin/herdr"
  s54 candidate CANDIDATE-1 T-1 T-2 || { cat "$tmp/r54/out"; return 1; }
  local rec="$r54/.team/candidates/CANDIDATE-1"; mkdir -p "$r54/.team/receipts/CANDIDATE-1"
  printf 'build=%s\nsha=%s\nchecks=%s\nsteps=1\nstep1=0\n' "$(sha "$rec")" "$(sed -n 's/^sha=//p' "$rec")" "$(sha "$r54/.team/tasks/CANDIDATE-1.checks")" >"$r54/.team/receipts/CANDIDATE-1/receipt"
  echo "$D54 tester CANDIDATE-1 PASS build=$(sha "$rec")" >>"$L54"
}
check "054: the test's own team is built" new54
twice54() { ! s54 candidate CANDIDATE-2 T-1 T-2 T-1 && says54 'T-1 is named twice'; }
check "054: candidate refuses a task that is named twice" twice54
feed54() { ! (cd "$r54" && TEAM_ROLE=dev-a HOME="$H54" "$squad" feedback 'D-1 is approved') >/dev/null 2>&1 && ! grep -q FEEDBACK "$L54"; }
check "054: feedback is the owner's word: refused in an agent's pane" feed54
stash54() { echo b >"$r54/a.txt"; s54 git stash push -m mine && ! s54 git stash show -p "--output=$tmp/r54/w" && [ ! -e "$tmp/r54/w" ] && s54 git stash list --oneline && s54 git stash pop && g54 checkout -q a.txt; }
check "054: squad git stash writes no file; a read of the stash works" stash54
html54() { printf '# Decisions\n\n## D-1 \302\267 title\t<script>x</script>\n- Status: final\n' >"$r54/.team/DECISIONS.md"; s54 report && [ -s "$r54/.team/report.html" ] && ! grep -q '<script>x' "$r54/.team/report.html"; }
check "054: a decision's title carries no HTML into the report" html54
idle54() { printf '| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-5 | a | dev-a | **stopped** at round 6 | |\n' >"$r54/.team/TASKS.md"
  mkdir -p "$r54/.team/observer/.idle"; echo $(($(date +%s) - 1890)) >"$r54/.team/observer/.idle/dev-a"; : >"$r54/.team/observer/.idle/dev-a.told"; s54 watch --once || true; grep -q ' dev-a - IDLE .* 1 wait for .*(T-5)' "$L54"; }
check "054: a stopped task waits for the owner" idle54
model54() { # /model is refused after an escalated round
  : >"$r54/.team/seats/dev-a.escalated"; echo '[ "$4" != "/model own" ] || exit 1' >"$tmp/r54/on"
  s54 dispatch dev-a T-6 'do T-6' && [ -e "$r54/.team/seats/dev-a.escalated" ] && ! grep -q ' T-6 DISPATCH .*model=' "$L54"; local rc=$?
  rm -f "$tmp/r54/on" "$tmp/r54/working" "$r54/.team/seats/dev-a.escalated"; return $rc
}
check "054: a refused /model keeps the mark of the escalation" model54
plan54() { # a run under a task's id is no start of it; the seal of another plan opens nothing
  cp "$r54/.team/team.conf" "$tmp/r54/conf"; echo 'plan required' >>"$r54/.team/team.conf"; echo '# plan' >"$r54/.team/PLAN.md"
  echo "$D54 dev-a T-7 HEAVY_START sha=a true" >>"$L54"; local rc=0
  ! s54 dispatch dev-a T-7 'do T-7' && says54 'approves the plan' || rc=1
  mv "$tmp/r54/conf" "$r54/.team/team.conf"; rm "$r54/.team/PLAN.md"; return $rc
}
check "054: a heavy run under a task's id does not open the plan gate" plan54
gone54() { # the task is merged while the seat is cleared
  echo "[ \"\$4\" != /clear ] || echo \"\$D lead T-8 MERGE abc\" >>\"\$L\"" >"$tmp/r54/on"; : >"$tmp/r54/typed"
  ! s54 dispatch dev-a T-8 'do T-8' && says54 'T-8, merged' && [ "$(cat "$tmp/r54/typed")" = /clear ]; local rc=$?
  rm "$tmp/r54/on"; grep -v ' T-8 MERGE abc' "$L54" >"$tmp/r54/l"; cat "$tmp/r54/l" >"$L54"; return $rc
}
check "054: a dispatch of a task that was merged meanwhile is not sent" gone54
quiet54() { local k; for ((k = 0; k < 150; k++)); do [ -n "$(ls "$r54/.team/seats/dev-a.pending" 2>/dev/null)" ] || [ -L "$r54/.team/seats/dev-a.dispatching" ] || return 0; sleep 0.2; done; return 1; }   # nothing waits and nothing is sent
two54() { # a second dispatch comes while the first one clears the seat
  : >"$tmp/r54/typed"; echo "case \"\$4\" in /clear) [ -e \"\$R/once\" ] || { : >\"\$R/once\"; '$squad' dispatch dev-a T-8 'do T-8' >\"\$R/second\" 2>&1; } ;; esac" >"$tmp/r54/on"
  s54 dispatch dev-a T-7 'do T-7' && grep -q 'dev-a is busy: T-8 waits' "$tmp/r54/second" && [ "$(tr '\n' ' ' <"$tmp/r54/typed")" = '/clear do T-7 ' ] && [ ! -L "$r54/.team/seats/dev-a.dispatching" ]; local rc=$?
  sleep 4; [ -n "$(ls "$r54/.team/seats/dev-a.pending" 2>/dev/null)" ] && ! grep -q ' T-8 DISPATCH_LOST' "$L54" || rc=1   # 061: past its 2 s it stays while the seat works on T-7
  printf "$D54 %s\n" "dev-a T-7 DONE" "lead T-8 WITHDRAWN" >>"$L54"; quiet54 || rc=1; rm -f "$tmp/r54/on" "$tmp/r54/working"; return $rc
}
check "054: two dispatches to one seat at once: the second waits in the queue" two54
lock54() { # one caller at a time clears the lock of a seat whose owner is gone; its claim names a process that runs
  local l="$r54/.team/seats/dev-a.dispatching" d rc=0; true & d=$!; wait "$d"
  ln -s "$d" "$l"; ln -s $$ "$l.break"
  printf '#!/bin/sh\ncase "$3" in *.break) kill -0 "$2" 2>/dev/null && r=lives || r=gone; echo "$r" >>"%s" ;; esac\nexec /bin/ln "$@"\n' "$tmp/r54/claims" >"$tmp/r54/bin/ln"; chmod +x "$tmp/r54/bin/ln"
  s54 dispatch dev-a T-7 'do T-7' && says54 'T-7 waits' && [ "$(readlink "$l")" = "$d" ] || rc=1
  : >"$tmp/r54/claims"; rm -f "$l.break"; quiet54 || rc=1; grep -q lives "$tmp/r54/claims" && ! grep -q gone "$tmp/r54/claims" || rc=1
  rm -f "$tmp/r54/working" "$tmp/r54/bin/ln"; return $rc
}
check "054: the lock of a dead owner is cleared by one caller at a time" lock54
twin54() { # the contract of T-8 times out in the queue after the test of T-8 was sent: a second request of that test is dropped
  : >"$tmp/r54/working"; qwait54=60 s54 dispatch dev-a T-8 'do T-8'; local rc=0 k
  for ((k = 0; k < 50; k++)); do [ -z "$(ls "$r54/.team/seats/dev-a.pending" 2>/dev/null)" ] || break; sleep 0.2; done   # its waiter runs
  printf "$D54 %s\n" "dev-a T-8 DISPATCH round=1" "dev-a T-8 DISPATCH_FAILED still busy contract=1" >>"$L54"
  quiet54 && grep -q ' T-8 DISPATCH_DROPPED already sent or done contract=0' "$L54" || rc=1
  rm -rf "$r54/.team/seats/dev-a.pending" "$tmp/r54/working"; return $rc
}
check "054: the end of a contract's request is not the end of the test's" twin54
lost54() { # the same, for a request whose waiter is gone
  local d="$r54/.team/seats/dev-a.pending" p; true & p=$!; wait "$p"; mkdir -p "$d"
  printf "$D54 %s\n" "dev-a T-7 DISPATCH round=1" "dev-a T-7 DISPATCH_FAILED still busy contract=1" >>"$L54"; printf 'squad-request 0\0dev-a\0T-7\0' >"$d/21765000000000000000-$p-T-7"
  s54 watch --once || true; [ -z "$(ls "$d")" ] && ! grep -q ' T-7 DISPATCH_LOST' "$L54"
}
check "054: nor when its waiter is gone" lost54
lapse54() { # a request for the task that the seat works on times out in the queue (the seat is gone for a while): the work goes on, in the background of an idle seat
  quiet54 || true; grep -v " dev-a " "$L54" >"$tmp/r54/l"; cat "$tmp/r54/l" >"$L54"; echo "$D54 dev-a T-7 DISPATCH round=1" >>"$L54"; : >"$tmp/r54/working"; s54 dispatch dev-a T-7 'more'; : >"$tmp/r54/gone"; local k rc=0
  for ((k = 0; k < 100; k++)); do ! grep -q ' T-7 DISPATCH_LOST dev-a was gone for' "$L54" || break; sleep 0.2; done; grep -q ' T-7 DISPATCH_LOST dev-a was gone for' "$L54" && quiet54 || rc=1
  rm "$tmp/r54/gone" "$tmp/r54/working"; echo "1 $(date +%s)" >"$r54/.team/seats/dev-a.background"; : >"$tmp/r54/typed"
  s54 dispatch dev-a T-6 'do T-6' && says54 'dev-a is busy: T-6 waits' || rc=1
  sleep 4; [ -n "$(ls "$r54/.team/seats/dev-a.pending" 2>/dev/null)" ] && ! grep -q ' T-6 DISPATCH_LOST' "$L54" || rc=1   # 061: past its 2 s
  echo "$D54 lead T-6 WITHDRAWN" >>"$L54"; quiet54 && grep -q ' T-6 DISPATCH_DROPPED' "$L54" || rc=1
  [ ! -s "$tmp/r54/typed" ] || rc=1; rm -f "$r54/.team/seats/dev-a.background" "$tmp/r54/working"; return $rc
}
check "054: a request that times out in the queue does not end the work of the seat" lapse54
wait54() { # <lines after the wait...>: owner-wait begins after the log's first lines; true: the wait is still open
  cp "$L54" "$tmp/r54/keep"; local n x; n=$(($(wc -l <"$L54") + 4)); printf "$D54 %s\n" "dev-a T-9 DISPATCH_QUEUED busy" "tester T-8 DISPATCH_QUEUED contract=1 busy" "tester T-8 DISPATCH_QUEUED busy" "lead - WAIT_OWNER logo" "$@" >>"$L54"
  x=$(date +%s); printf '%s %s %s\nlogo\n' "$x" "$n" "$x" >"$r54/.team/owner-wait"; s54 watch --once || true
  [ -e "$r54/.team/owner-wait" ]; local rc=$?; cat "$tmp/r54/keep" >"$L54"; rm -f "$r54/.team/owner-wait"; return $rc
}
check "054: a dispatch that was queued before the wait, and its own contract, do not end the wait for the owner" wait54 'dev-a T-9 DISPATCH round=1' 'dev-a T-9 CONTRACT_DEFERRED x' 'tester T-9 DISPATCH round=1 contract=1' 'tester T-8 DISPATCH round=1 contract=1' 'tester T-8 DISPATCH round=1'
held54() { # <holder after the lines, or nothing> <lines>: who holds T-7
  local h=$1; shift; cp "$L54" "$tmp/r54/l"; grep -v ' T-7 ' "$tmp/r54/l" >"$L54"; printf "$D54 dev-a T-7 %s\n" "$@" >>"$L54"
  s54 state T-7; cp "$tmp/r54/l" "$L54"; grep -qxE "holders ?$h" "$tmp/r54/out"
}
check "054: a failed send frees its task, also when a second request of it ends in the queue" held54 '' 'DISPATCH round=1' 'DISPATCH_QUEUED busy' 'DISPATCH_FAILED could not send contract=0' 'DISPATCH_LOST still busy contract=0'
check "054: a request that an older squad ended in the queue leaves the dispatch that runs" held54 dev-a 'DISPATCH round=1' 'DISPATCH_QUEUED busy' 'DISPATCH_FAILED still busy'
own54() { # squad's own contract for T-5 is refused before its send
  echo "# T-5" >"$r54/.team/tasks/T-5.md"; cp "$r54/.team/team.conf" "$tmp/r54/conf"
  echo "case \"\$4\" in 'do T-'*) grep -v '^seat tester' '$tmp/r54/conf' >'$r54/.team/team.conf' ;; esac" >"$tmp/r54/on"
  SQUAD_CONTRACT_DEFERRED=1 s54 dispatch dev-a T-5 'do T-5' || true; cp "$tmp/r54/conf" "$r54/.team/team.conf"; rm -f "$tmp/r54/on" "$tmp/r54/working"
  says54 'the contract for T-5 could not be sent' && grep -q ' tester T-5 DISPATCH_LOST .* contract=1$' "$L54"
}
check "054: squad's own contract that is refused before its send is on record: the lead's next one is an answer" own54
nolog54() { # the queue's log cannot be opened: no waiter can start
  local l="$r54/.team/seats/dev-a.queue.log" rc=0; rm -f "$l"; mkdir -p "$l"; : >"$tmp/r54/working"
  ! s54 dispatch dev-a T-6 'do T-6' && says54 'T-6 was not queued for dev-a' && grep -q ' dev-a T-6 DISPATCH_LOST its waiter did not start' "$L54" || rc=1
  rmdir "$l"; rm -f "$tmp/r54/working"; return $rc
}
check "054: a dispatch whose waiter cannot start does not say that it waits" nolog54
check "054: a new dispatch ends it" refuses wait54 'dev-a T-6 DISPATCH round=1'
check "054: a contract that the lead sends after squad's own one failed ends it" refuses wait54 'dev-a T-6 CONTRACT_DEFERRED x' 'tester T-6 DISPATCH_QUEUED contract=1 busy' 'tester T-6 DISPATCH_LOST still busy contract=1' 'tester T-6 DISPATCH contract=1 round=1'
notice54() { # <event before the DONE>: a kept notice of a DONE, then a dispatch of the task; true: the notice stays
  cp "$L54" "$tmp/r54/keep"; local n d="$r54/.team/observer/.notices"; n=$(($(wc -l <"$L54") + 2)); mkdir -p "$d"
  printf "$D54 %s\n" "$1" "dev-a T-9 DONE" "tester T-9 DISPATCH round=1" >>"$L54"; printf '%s %s dev-a DONE T-9\n[squad] dev-a DONE T-9\n' "$(date +%s)" "$n" >"$d/T-9.dev-a"
  s54 watch --once || true; [ -e "$d/T-9.dev-a" ]; local rc=$?; rm -f "$d"/T-9.dev-a "$d"/.*-T-9.dev-a; cat "$tmp/r54/keep" >"$L54"; return $rc
}
check "054: a dispatch that was queued before a DONE is no answer to its notice" notice54 'tester T-9 DISPATCH_QUEUED busy'
check "054: a dispatch that was asked for after it is one" refuses notice54 'tester T-9 CONTRACT x'
hook54() { mkdir -p "$r54/.git/hooks"; printf '#!/bin/sh\necho "the linter is missing" >&2; exit 1\n' >"$r54/.git/hooks/commit-msg"; chmod +x "$r54/.git/hooks/commit-msg"
  ! s54 candidate CANDIDATE-2 T-1 T-2 && says54 'the linter is missing' && ! says54 'send it back'; local rc=$?; rm "$r54/.git/hooks/commit-msg"; return $rc; }
check "054: a candidate that git cannot merge for another reason than a conflict names that reason" hook54
rerere54() { local k rc; g54 config rerere.enabled true; g54 config rerere.autoupdate true
  for k in T-3 T-4; do g54 switch -q -c "task/$k" team/integration; echo "$k" >"$r54/a.txt"; g54 commit -qam "$k"; echo "$D54 lead $k APPROVE head=$(g54 rev-parse HEAD)" >>"$L54"; done
  g54 switch -q --detach task/T-3; g54 merge -q task/T-4 >/dev/null 2>&1 || true; echo both >"$r54/a.txt"; g54 commit -qam both; g54 switch -q main
  ! s54 candidate CANDIDATE-2 T-3 T-4 && says54 'T-4 does not merge cleanly'; rc=$?; g54 config rerere.enabled false; return $rc; }
check "054: a conflict that git resolved before is still a conflict" rerere54
late54() { # <line>: the verdict comes during merge's checks
  local real; real=$(command -v git); printf '#!/bin/sh\ncase "$*" in *"read-tree -n "*) echo "%s %s" >>"%s" ;; esac\nexec "%s" "$@"\n' "$D54" "$1" "$L54" "$real" >"$tmp/r54/bin/git"; chmod +x "$tmp/r54/bin/git"
  cp "$L54" "$tmp/r54/keep"; ! s54 merge CANDIDATE-1 && says54 'merge refused' && ! grep -q ' T-1 MERGE ' "$L54"; local rc=$?; rm "$tmp/r54/bin/git"; cat "$tmp/r54/keep" >"$L54"; return $rc
}
check "054: a FAIL that comes while merge checks stops the merge" late54 'tester CANDIDATE-1 FAIL late'
changes54() { new54 && late54 'lead T-1 CHANGES late'; }   # a new team: without the fix, the check above has merged the candidate
check "054: a CHANGES that comes while merge checks stops the merge" changes54
from54() { # the candidate is merged while the call waits for the lock
  s54 merge CANDIDATE-1 || return 1; ! s54 candidate CANDIDATE-2 --from CANDIDATE-1 --without T-1 && says54 'CANDIDATE-1 is merged' || return 1
  grep -v CANDIDATE_MERGED "$L54" >"$tmp/r54/l"; cat "$tmp/r54/l" >"$L54"; local rc k
  printf '#!/bin/sh\n: >"%s"\nexec /bin/sleep "$@"\n' "$tmp/r54/slept" >"$tmp/r54/bin/sleep"; chmod +x "$tmp/r54/bin/sleep"   # it sleeps: it waits for the lock
  mkdir "$r54/.team/.candidate.lock"
  s54 candidate CANDIDATE-2 --from CANDIDATE-1 --without T-1 & local c=$!
  for ((k = 0; k < 150; k++)); do [ ! -e "$tmp/r54/slept" ] || break; sleep 0.2; done; echo "$D54 lead CANDIDATE-1 CANDIDATE_MERGED x" >>"$L54"; rmdir "$r54/.team/.candidate.lock"
  ! wait "$c" && says54 'CANDIDATE-1 is merged' && ! grep -q SENT_BACK "$L54"; rc=$?; rm "$tmp/r54/bin/sleep"; return $rc
}
check "054: a merged candidate is not taken apart, also when it is merged during the wait for the lock" from54
# squad up, in a repository whose folder has a quote in its name
q54="$tmp/r54q/it's"; mkdir -p "$q54/.team" "$tmp/r54q/bin"; git -C "$q54" init -q -b main; git -C "$q54" commit -q --allow-empty -m base
printf 'seat lead claude lead\nseat dev-a claude dev\nseat tester codex tester\nnotify_os off\nsetup echo ran >>%s; test -e %s-$(basename $PWD) || test $(basename $PWD) = tester\n' "$tmp/r54q/runs" "$tmp/r54q/ok" >"$q54/.team/team.conf"
up54() { (cd "$q54" && env -u TEAM_ROLE HERDR_ENV=1 MOCK_WIDTH=160 "$squad" up "$@") >"$tmp/r54q/out" 2>&1 || true; }
runs54() { wc -l <"$tmp/r54q/runs" | tr -d ' '; }
up54; r54q=$(runs54); : >"$tmp/r54q/ok-integration"; up54; r54q="$r54q $(runs54)"; : >"$tmp/r54q/ok-dev-a"   # the setup fails in integration, then in dev-a
mkdir -p "$q54/.team/seats"; echo cdx-old >"$q54/.team/seats/tester.session"
ws54='{"result":{"workspaces":[{"workspace_id":"w5","label":"'"it's"' team"}]}}'; panes54='{"result":{"panes":[{"pane_id":"w5:p1","label":"lead"},{"pane_id":"w5:p2","label":"dev-a"},{"pane_id":"w5:p3","label":"tester"},{"pane_id":"w5:p4","label":"report"}]}}'
reset_log; MOCK_WS="$ws54" MOCK_PANES="$panes54" up54 --fresh tester; strip54=$(grep -cE '^herdr pane rename [^ ]+ watch ' "$MOCK_LOG" || true); up54
check "054: up runs a setup that failed again, and not once more after it passed" test "$r54q $(runs54)" = "1 3 5"
quoted54() { local l; l=$(sed -n "s/^herdr pane run [^ ]* \(export TEAM_ROLE='dev-a' .*\); clear.*/\1/p" "$MOCK_LOG" | head -1); [ -n "$l" ] && (eval "$l" && [ "$TEAM_DIR" -ef "$q54/.team" ]); }
check "054: a seat's pane gets the right path when it has a quote" quoted54
check "054: up puts a missing watch strip back" test "$strip54" = 1
check "054: up --fresh of a Codex seat forgets its old session" refuses grep -qs cdx-old "$q54/.team/seats/tester.session"
printf '#!/bin/sh\n[ "$1 $2" != "session attach" ] || env >"%s"\nexec "%s" "$@"\n' "$tmp/r54q/attach" "$tmp/bin/herdr" >"$tmp/r54q/bin/herdr"; chmod +x "$tmp/r54q/bin/herdr"
(cd "$q54" && env -u TEAM_ROLE -u HERDR_ENV PATH="$tmp/r54q/bin:$PATH" MOCK_WIDTH=160 "$squad" up --fresh tester) >/dev/null 2>&1 || true
check "054: up --fresh from outside herdr gives the session no --fresh for later starts" sh -c "test -s '$tmp/r54q/attach' && ! grep -q '^SQUAD_FRESH' '$tmp/r54q/attach'"
finished=1
echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
