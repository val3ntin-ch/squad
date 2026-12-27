
# ==== agents: start, hooks, sessions, brief, up and down ==============================================

clear_cmd() { # agent kind -> command that resets its conversation
  case "$1" in
    claude) echo "/clear" ;;
    # Codex 0.161: "/new" in a git checkout asks "Where should the new conversation run?" (the worktrees feature), and a
    # seat that shows a menu gets nothing typed; "/clear" starts a new conversation with no question (measured 23 Nov 2026)
    codex) echo "/clear" ;;
    opencode) echo "/new" ;;
    *) echo "-" ;;
  esac
}

seat_model_arg() { # <index> -> the --model / -m value in the seat's arguments, or nothing
  awk '{ for (i = 1; i <= NF; i++) { if (($i == "--model" || $i == "-m") && i < NF) { print $(i + 1); exit }
                                     if ($i ~ /^--model=/) { print substr($i, 9); exit } } }' <<<"${S_ARGS[$1]}"
}

cmd_start_seat() { # <seat>: start one seat in the running team (a seat added to team.conf later); the planner gets its plan tab
  find_repo; load_conf
  local seat=${1:-} i ws pane
  [ -n "$seat" ] || die "usage: squad start-seat <seat>"
  i=$(seat_index "$seat") || die "no seat named '$seat' in team.conf (run 'squad update-conf' to add the preset's new seats)."
  [ -z "$(herdr_team agent list 2>/dev/null | jq -r --arg n "$seat" '.result.agents[] | select(.name == $n) | .name' | head -1)" ] || die "$seat runs already."
  ws=$(herdr_team workspace list | jq -r --arg l "$(basename "$REPO") team" '.result.workspaces[] | select(.label == $l) | .workspace_id' | head -1)
  [ -n "$ws" ] || die "no running team workspace: start the team with 'squad up'."
  export HERDR_SOCKET_PATH; HERDR_SOCKET_PATH=$(cat "$TEAM_DIR/herdr.sock" 2>/dev/null || true)
  [ -n "$HERDR_SOCKET_PATH" ] || unset HERDR_SOCKET_PATH
  render_team_files
  case "${S_ROLE[$i]}" in
    planner) pane=$(plan_tab "$ws" "$i") ;;
    observer) pane=$(observer_tab "$ws" "$i") ;;
    critic) # beside the planner, in the plan tab
      local pp; pp=$(herdr_team pane list --workspace "$ws" | jq -r --arg l "$(first_role planner)" '.result.panes[] | select(.label == $l) | .pane_id' | head -1)
      [ -n "$pp" ] || die "no planner pane: start the planner first (squad start-seat $(first_role planner))."
      pane=$(split "$pp" right "$WT_ROOT/integration" 0.5) ;;
    *) die "start-seat starts a planner (and its critic), a critic or an observer; for other seats run 'squad up'." ;;
  esac
  START_FAILED=0; start_seat "$i" "$pane"
  [ "$START_FAILED" != stopped ] || exit 1
  [ "$START_FAILED" = 0 ] || die "$seat did not start: see its pane in the plan tab."
  say "$seat started in its tab."
  local c ci; c=$(first_role critic)
  if [ "${S_ROLE[$i]}" = planner ] && [ -n "$c" ] && [ -z "$(herdr_team agent list 2>/dev/null | jq -r --arg n "$c" '.result.agents[] | select(.name == $n) | .name' | head -1)" ]; then
    ci=$(seat_index "$c"); START_FAILED=0; start_seat "$ci" "$(split "$pane" right "$WT_ROOT/integration" 0.5)"
    [ "$START_FAILED" != stopped ] || exit 1
    [ "$START_FAILED" = 0 ] || die "$c did not start beside it: close its pane and run squad start-seat $c."
    say "$c started beside it."
  fi
}

TM_P="" TM_W=""
cmd_timed() { # <seconds> -- <command...>: run it, stop it (its whole process group) after the seconds
  local secs=${1:-} rc=0 hit=""
  [[ "$secs" =~ ^[1-9][0-9]{0,4}$ ]] || die "usage: squad timed <seconds> -- <command...>"
  shift; [ "${1:-}" = -- ] && shift
  [ $# -gt 0 ] || die "usage: squad timed <seconds> -- <command...>"
  command -v perl >/dev/null 2>&1 || die "squad timed needs perl (it gives the command its own process group, so all of it can be stopped)."
  # globals: the trap runs after this function's locals are gone
  trap '[ -z "$TM_P" ] || ! group_alive "$TM_P" || stop_group "$TM_P"; [ -z "$TM_W" ] || kill_tree "$TM_W" KILL' EXIT
  trap 'exit 130' INT TERM HUP
  ( run_in_group "$(pwd -P)" "$@" ) & TM_P=$!
  # the timer answers on a pipe: its process id first, then a line when the time is over.
  # Its sleeps hold no output: one that is left would keep the last read, or the caller, waiting. PIPE is ignored: it stops the command also when squad itself was killed
  exec 9< <(trap '' PIPE; sh -c 'echo $PPID'; sleep "$secs" >/dev/null 2>&1; echo stopped 2>/dev/null || true; kill -TERM -- "-$TM_P" 2>/dev/null || kill -TERM "$TM_P" 2>/dev/null; sleep 5 >/dev/null 2>&1; kill -KILL -- "-$TM_P" 2>/dev/null)
  read -r TM_W <&9
  wait "$TM_P" || rc=$?
  if group_alive "$TM_P"; then stop_group "$TM_P"; fi   # a child that ignored TERM ends too
  kill_tree "$TM_W" KILL; TM_W=""
  read -r hit <&9 || true; exec 9<&-   # after the group is gone: the time can end while its last child does
  if [ -n "$hit" ]; then say "squad timed: stopped after $secs s"; rc=124; fi
  TM_P=""
  return "$rc"
}

# ---- up / brief --------------------------------------------------------------

mark_briefed() { mkdir -p "$TEAM_DIR/.briefed" && : >"$TEAM_DIR/.briefed/$1"; }
is_briefed() { [ -f "$TEAM_DIR/.briefed/$1" ]; }

brief() { # [seat names...] — none: every seat. The lead goes last.
  local i n failed=0 name want=" $* "; n=$(seat_count)
  wanted() { [ "$want" = "  " ] || case "$want" in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
  for ((i = 0; i < n; i++)); do
    [ "${S_ROLE[$i]}" != lead ] || continue
    name=${S_NAME[$i]}
    wanted "$name" || continue
    # role already loaded as a system prompt: nothing to type, nothing to wait for
    if loads_role "${S_KIND[$i]}"; then mark_briefed "$name"; continue; fi
    if seat_send message "$name" \
      "You are '$name' on an agent team. Read $TEAM_DIR/PROTOCOL.md and $(role_file "${S_ROLE[$i]}") now. Do not start any work yet. Reply with the single word READY." \
      --wait --timeout 180000; then
      say "  briefed $name"; mark_briefed "$name"
    else
      say "  could not brief $name ($SEAT_NOW; see the error above; open its pane and check it)"
      failed=1
    fi
  done
  wanted "$LEAD" || return $failed
  # The lead is briefed last and not waited on: it goes straight to the human.
  # A restarted team (approved spec on disk) resumes from the files instead of
  # starting over: agents have no memory, everything is in .team/ and git.
  local lead_msg
  lead_msg="You are the lead of an agent team. Read $TEAM_DIR/PROTOCOL.md, $TEAM_DIR/ROSTER.md and $(role_file lead) now, then begin Phase 1: read $TEAM_DIR/GOAL.md (ask me for the goal only if it is empty), write the spec and continue without waiting for me."
  if grep -qE '^Status: *APPROVED' "$TEAM_DIR/SPEC.md" 2>/dev/null; then
    lead_msg="You are the lead of an agent team that is resuming after a restart; nobody remembers earlier work, it is all in files. Read $TEAM_DIR/PROTOCOL.md, $TEAM_DIR/ROSTER.md and $(role_file lead), then follow \"After a restart\" in the role file ($TEAM_DIR/SPEC.md is already approved). Tell me in a few lines where things stand and what you will do next, then continue Phase 3 from the current state: never redo merged tasks, and check git for work on task branches that TASKS.md does not show yet."
  fi
  local k; for ((k = 0; k < n; k++)); do [ "${S_NAME[$k]}" = "$LEAD" ] && break; done
  if loads_role "${S_KIND[$k]}"; then
    # the role is in the lead's system prompt: one short line to start it
    lead_msg="Start: read GOAL.md (ask me for the goal only if it is empty), write the spec, then run the team until everything is green."
    grep -qE '^Status: *APPROVED' "$TEAM_DIR/SPEC.md" 2>/dev/null \
      && lead_msg="Resume after a restart: follow \"After a restart\" in your role file (SPEC.md is approved), tell me where things stand, then continue from the current state."
  fi
  case " ${RESUMED[*]:-} " in *" $LEAD "*) lead_msg=$(restart_note lead) ;; esac
  rm -f "$TEAM_DIR/observer/.lead-clear"   # this start replaces a clear that a stopped watch left
  if seat_send message "$LEAD" "$lead_msg"; then
    say "  briefed $LEAD"; mark_briefed "$LEAD"
  else
    say "  could not brief $LEAD ($SEAT_NOW; open its pane and check it)"
    failed=1
  fi
  return $failed
}

restart_note() { # [lead]
  echo "squad restarted the team at $(date +%H:%M); your conversation is resumed. Before you go on, check what the stop left behind: squad heavy --status (the lock and the queue), uncommitted work in each worktree under $WT_ROOT, and $TEAM_DIR/events.log since the stop. Then continue from the files.${1:+ When nothing is above this line, squad had just cleared your conversation: first follow \"After a restart\" in $(role_file lead).}"
}

cmd_brief() {
  require_herdr; find_repo; load_conf; render_team_files; write_herdr_socket; write_roster
  brief || die "some seats were not briefed. Fix them, then run 'squad brief' again."
}

split() { # <pane> <direction> <cwd> [ratio kept by <pane>] -> new pane id
  local ratio=()
  [ -n "${4:-}" ] && ratio=(--ratio "$4")
  herdr pane split "$1" --direction "$2" --cwd "$3" ${ratio[@]+"${ratio[@]}"} --no-focus \
    | jq -er '.result.pane.pane_id' || die "unexpected response from herdr while creating panes."
}

watch_strip() { # <pane above> <ratio>: the watch; it runs also when herdr refuses its name (no watch: no alerts)
  local w; w=$(split "$1" down "$WT_ROOT/integration" "$2")
  herdr pane rename "$w" watch >/dev/null 2>&1 || echo "  herdr refused the name of the watch pane: close that pane before the next 'squad up', which adds one" >&2
  herdr pane run "$w" "$(squad_cmd) watch" >/dev/null
}

# lay_row <first pane> <direction> <seat index...> — put the seats in equal
# parts along <direction>; the first seat takes <first pane>. Sets PANES[].
lay_row() {
  local pane=$1 dir=$2; shift 2
  local total=$# k=0 i
  for i in "$@"; do
    if [ "$k" -eq 0 ]; then PANES[$i]=$pane
    else
      # keep 1/(remaining) of the space for what is already there
      PANES[$i]=$(split "$pane" "$dir" "$(seat_cwd "$i")" "$(awk -v r="$((total - k + 1))" 'BEGIN { printf "%.3f", 1 / r }')")
      pane=${PANES[$i]}
    fi
    k=$((k + 1))
  done
}

new_tab() { # <workspace> <label> <cwd> -> root pane of the new tab
  herdr tab create --workspace "$1" --label "$2" --cwd "$3" --no-focus \
    | jq -er '.result.root_pane.pane_id' || die "unexpected response from herdr while creating a tab."
}

# The team workspace, layout picked by terminal width (SQUAD_LAYOUT overrides):
#   talk     (default)      tab team: lead 60% | devs, live strip below
#                           tab review: reviewers + tester · tab changes: lazygit
#   mission  (>= 220 cols)  one tab: lead | each dev | reviewers + tester, strip below
#   focus    (< 120 cols)   tabs: lead + strip · devs · review · changes
make_layout() { # <workspace> <tab> <root pane>; sets PANES[] and says the mode
  local ws=$1 tab=$2 root=$3 width height mode i p ratio obs="" plnr="" crt=""
  local devs=() others=()
  for ((i = 0; i < $(seat_count); i++)); do
    case "${S_ROLE[$i]}" in dev) devs+=("$i") ;; reviewer|tester) others+=("$i") ;; observer) obs=$i ;; planner) plnr=$i ;; critic) crt=$i ;; esac
  done
  read -r width height < <(herdr pane layout --pane "$root" | jq -r '.result.layout.area | "\(.width) \(.height)"')
  mode=${SQUAD_LAYOUT:-}
  if [ -z "$mode" ]; then
    # no client attached yet (started from outside herdr): width 0 -> talk
    if [ "${width:-0}" -ge 220 ]; then mode=mission; elif [ "${width:-0}" -gt 0 ] && [ "${width:-0}" -lt 120 ]; then mode=focus; else mode="talk"; fi
  fi
  herdr tab rename "$tab" team >/dev/null 2>&1 || true
  # live board: 5 rows at the bottom of the first tab
  [ "${height:-0}" -gt 0 ] 2>/dev/null || height=40
  ratio=$(awk -v h="$height" 'BEGIN { r = 1 - 6 / h; if (r < 0.75) r = 0.75; if (r > 0.95) r = 0.95; printf "%.3f", r }')
  watch_strip "$root" "$ratio"
  PANES[$LEAD_I]=$root
  case "$mode" in
    mission)
      p=$(split "$root" right "$(seat_cwd "${devs[0]:-$LEAD_I}")" 0.4)
      [ "${#devs[@]}" -gt 0 ] && lay_row "$p" right "${devs[@]}"
      if [ "${#others[@]}" -gt 0 ]; then
        p=$(split "${PANES[${devs[$((${#devs[@]} - 1))]:-$LEAD_I}]}" right "$(seat_cwd "${others[0]}")" 0.5)
        lay_row "$p" down "${others[@]}"
      fi ;;
    focus)
      [ "${#devs[@]}" -gt 0 ] && lay_row "$(new_tab "$ws" devs "$(seat_cwd "${devs[0]}")")" down "${devs[@]}"
      [ "${#others[@]}" -gt 0 ] && lay_row "$(new_tab "$ws" review "$(seat_cwd "${others[0]}")")" down "${others[@]}" ;;
    *)
      mode="talk"
      if [ "${#devs[@]}" -gt 0 ]; then
        p=$(split "$root" right "$(seat_cwd "${devs[0]}")" 0.6)
        lay_row "$p" down "${devs[@]}"
      fi
      [ "${#others[@]}" -gt 0 ] && lay_row "$(new_tab "$ws" review "$(seat_cwd "${others[0]}")")" right "${others[@]}" ;;
  esac
  if command -v lazygit >/dev/null 2>&1; then
    p=$(new_tab "$ws" changes "$WT_ROOT/integration")
    herdr pane rename "$p" changes >/dev/null 2>&1 || true
    herdr pane run "$p" "lazygit" >/dev/null
  fi
  if [ -n "$plnr" ]; then
    PANES[$plnr]=$(plan_tab "$ws" "$plnr")
    [ -z "$crt" ] || PANES[$crt]=$(split "${PANES[$plnr]}" right "$WT_ROOT/integration" 0.5)   # the critic beside the planner
  fi
  [ -z "$obs" ] || PANES[$obs]=$(observer_tab "$ws" "$obs")
  report_tab "$ws"
  # name every seat's pane now, not when its agent starts: a seat held back
  # (trust dialog) must still be found by its label when 'squad up' resumes
  for ((i = 0; i < $(seat_count); i++)); do
    [ -z "${PANES[$i]:-}" ] || herdr pane rename "${PANES[$i]}" "${S_NAME[$i]}" >/dev/null 2>&1 || true
  done
  say "  layout: $mode (${width:-?} columns; SQUAD_LAYOUT=talk|mission|focus to choose)"
}

plan_tab() { # <workspace> <planner index> -> the planner's pane, in its own tab "plan"
  local p
  p=$(new_tab "$1" plan "$WT_ROOT/integration")
  herdr pane rename "$p" "${S_NAME[$2]}" >/dev/null 2>&1 || true
  echo "$p"
}

observe_pane() { # <the observer's pane>: the watcher that drives its passes, below it
  local w; w=$(split "$1" down "$WT_ROOT/integration" 0.7) || w=""
  if [ -n "$w" ] && herdr pane rename "$w" observe >/dev/null 2>&1 && herdr pane run "$w" "$(squad_cmd) watch --observe" >/dev/null 2>&1; then return 0; fi
  [ -z "$w" ] || herdr pane close "$w" >/dev/null 2>&1 || true   # up finds it by its name: one without a name would get a second one beside it
  echo "  the observe pane did not start: run 'squad up' again" >&2; return 1
}

observer_tab() { # <workspace> <observer index> -> the observer's pane; the watcher that drives its passes below
  local p
  p=$(new_tab "$1" observer "$WT_ROOT/integration")
  observe_pane "$p" || true
  herdr pane rename "$p" "${S_NAME[$2]}" >/dev/null 2>&1 || true
  echo "$p"
}

revive_helpers() { # <pane list json>: after a herdr restart a helper pane holds only its shell: run its program again
  local l c p fg
  for l in watch observe report changes; do
    case " ${S_NAME[*]} " in *" $l "*) continue ;; esac   # a seat with that name is an agent's pane, not the helper
    p=$(jq -r --arg l "$l" '.result.panes[] | select(.label == $l) | .pane_id' <<<"$1" | head -1)
    [ -n "$p" ] || continue
    # idle: herdr names only bare shells (no arguments) in the foreground; anything else, or no answer, is left alone
    fg=$(herdr pane process-info --pane "$p" 2>/dev/null | jq -r '.result.process_info.foreground_processes | if length > 0 and all(.cmdline | test("^-?([^ ]*/)?(zsh|bash|sh|fish)$")) then "shell" else "busy" end' 2>/dev/null) || fg=""
    [ "$fg" = shell ] || continue
    case "$l" in
      watch) c="$(squad_cmd) watch" ;;
      observe) c="$(squad_cmd) watch --observe" ;;
      report) c="$(squad_cmd) report --live" ;;
      changes) command -v lazygit >/dev/null 2>&1 || continue; c=lazygit ;;
    esac
    if herdr pane run "$p" "$c" >/dev/null 2>&1; then say "  restarted the $l pane"; fi
  done
}

report_tab() { # <workspace>: the report, live, in the terminal ('o' opens the HTML page)
  local p
  p=$(new_tab "$1" report "$WT_ROOT/integration")
  herdr pane rename "$p" report >/dev/null 2>&1 || true
  herdr pane run "$p" "$(squad_cmd) report --live" >/dev/null
}

# herdr's `agent start` does not wait for the pane's shell: on a shell that is
# still starting (rc files, plugin managers) it fails at once with
# agent_pane_busy. Retry that case for up to a minute; anything else is final.
START_ERR=""
start_agent() { # <herdr agent start args...>
  local out deadline=$((SECONDS + 60))
  while :; do
    if out=$(herdr agent start "$@" 2>&1); then START_ERR=""; return 0; fi
    START_ERR=$out
    case "$out" in
      *agent_pane_busy*) [ "$SECONDS" -lt "$deadline" ] || { printf '%s\n' "$out" >&2; return 1; }; sleep 1 ;;
      *) printf '%s\n' "$out" >&2; return 1 ;;
    esac
  done
}

# Name the first-run dialog a stuck agent is showing, from its pane's text.
explain_stuck() { # <name> <pane> [herdr's error]
  local text; text=$(herdr pane read "$2" 2>/dev/null || true)
  case "${3:-}" in
    *agent_name_taken*)
      say "    → another workspace of this herdr session already runs a seat named '$1' (usually a second 'squad up')."
      say "      Close the extra workspace (squad down closes one), then run 'squad up' once."
      return 0 ;;
  esac
  case "$text" in
    *"rust this folder"*|*"o you trust"*|*"afety check"*)
      say "    → it asks whether to trust this folder (first run of this project only)."
      say "      Open pane '$1', choose trust."
      STUCK_ON_TRUST=1 ;;
    *"pdate available"*)
      say "    → Codex wants to update itself before starting. Open pane '$1' and choose Skip."
      say "      To stop this for good: check_for_update_on_startup = false in ~/.codex/config.toml" ;;
    *"ign in"*|*"og in"*|*"login"*)
      say "    → it is not signed in. Open pane '$1' and sign in once." ;;
    *)
      say "    → open pane '$1' and answer what it shows (usually a first-run dialog)." ;;
  esac
}

# Agents whose CLI can load a system prompt at start: their role is loaded
# there (survives /clear and /new, nothing typed into the pane, no READY
# round trip). Others are briefed with a typed message.
loads_role() { case "$1" in claude|codex) return 0 ;; *) return 1 ;; esac; }

write_seat_file() { # <index> -> path of .team/seats/<seat>.md
  local i=$1 f="$TEAM_DIR/seats/${S_NAME[$1]}.md"
  mkdir -p "$TEAM_DIR/seats"
  {
    printf '# You are seat `%s` (role: %s) on an agent team\n\n' "${S_NAME[$i]}" "${S_ROLE[$i]}"
    printf 'This is loaded at start and stays across context clears. Team directory: %s\n\n' "$TEAM_DIR"
    cat "$TEAM_DIR/PROTOCOL.md"; printf '\n\n'
    cat "$(role_file "${S_ROLE[$i]}")"
  } >"$f"
  echo "$f"
}

START_FAILED=0
STUCK_ON_TRUST=0
TRUST_WAIT=" "  # agent kinds held back until one trust dialog is answered
STARTED=()  # seats started or adopted in this run: only these get briefed
RESUMED=()  # seats that came back with their own conversation

write_seat_settings() { # <index> -> settings file with the SessionStart hook that records the session id
  local f="$TEAM_DIR/seats/${S_NAME[$1]}.settings.json"
  mkdir -p "$TEAM_DIR/seats"
  # promptSuggestionEnabled: a suggested prompt costs a request after each turn, and it looks like a text in the input line
  # the observer runs in dontAsk mode: it never waits on a prompt; what it may do is listed here
  # (Claude Code docs, permissions: "//path" is absolute; Edit rules cover every file-writing tool;
  # read-only commands such as git log, cat and ls need no rule)
  local allow='[]'
  if [ "${S_ROLE[$1]}" = observer ]; then
    # rules match the command text as written: both the plain name and the full path the role file renders
    allow=$(jq -n --arg obs "Edit(/$TEAM_DIR/observer/**)" --arg sq "$(squad_cmd)" \
      '[$obs] + ([$sq, "squad"] | map("Bash(" + . + " heavy --status)", "Bash(" + . + " herdr agent read *)", "Bash(" + . + " herdr agent list*)", "Bash(" + . + " report*)"))')
  fi
  jq -n --arg c "$(sq_quote) session-id '${S_NAME[$1]}'" --argjson allow "$allow" --argjson h "$(seat_hooks)" \
    '{promptSuggestionEnabled: false, hooks: ($h + {SessionStart: ([{hooks: [{type: "command", command: $c}]}] + $h.SessionStart)})} + (if ($allow | length) > 0 then {permissions: {allow: $allow}} else {} end)' >"$f"
  echo "$f"
}

seat_hooks() { # -> the hooks every Claude seat gets, as JSON: one event a line (a new hook is one more line)
  jq -n --arg s "$(sq_quote) seat-hook" '
    def h(e): [{hooks: [{type: "command", command: ($s + " " + e)}]}];
    {}
    + {SessionStart: h("SessionStart")}
    + {PermissionRequest: h("PermissionRequest")}
    + {PreToolUse: (h("AskUserQuestion") | map({matcher: "AskUserQuestion"} + .))}
    + {PostToolUse: h("PostToolUse")}
    + {PostToolUseFailure: h("PostToolUseFailure")}
    + {UserPromptSubmit: h("UserPromptSubmit")}
    + {StopFailure: h("StopFailure")}
    + {Stop: h("Stop")}'
}

write_local_hooks() { # <worktree>: the same hooks in the worktree's own Claude settings, which Claude Code loads at
  # every start: a seat that herdr resumed without squad's options still has them. Other content of the file is kept:
  # only squad's own commands of an earlier write are replaced, also in a group that holds the user's command too.
  local f="$1/.claude/settings.local.json" cur='{}' tmp exclude="$GIT_COMMON/info/exclude"
  [ -d "$1" ] || return 0
  git -C "$1" ls-files --error-unmatch .claude/settings.local.json >/dev/null 2>&1 && return 0   # tracked: the project's own file
  [ ! -s "$f" ] || cur=$(cat "$f")
  jq -e 'type == "object"' <<<"$cur" >/dev/null 2>&1 || return 0   # not JSON squad can read: left alone
  mkdir -p "$1/.claude"; tmp="$f.squad.$$"
  if jq --argjson h "$(seat_hooks)" --arg m "/bin/squad' seat-hook " \
       '.hooks = (reduce ($h | to_entries[]) as $e (.hooks // {}; .[$e.key] = ([(.[$e.key] // [])[]
           | if any(.hooks[]?; (.command // "") | contains($m)) then .hooks |= map(select((.command // "") | contains($m) | not)) | select(.hooks | length > 0) else . end]
         + $e.value)))' \
       <<<"$cur" >"$tmp" 2>/dev/null; then mv "$tmp" "$f"; else rm -f "$tmp"; return 0; fi
  mkdir -p "$(dirname "$exclude")"
  grep -qxF '.claude/settings.local.json' "$exclude" 2>/dev/null || printf '.claude/settings.local.json\n' >>"$exclude"
}

# squad seat-hook <event> — the hooks of a Claude seat (stdin: the hook's JSON). It prints nothing and never
# fails, so Claude Code goes on as without a hook: squad never answers for the seat, it only tells the owner.
cmd_seat_hook() { ( seat_hook "$@" ) >/dev/null 2>&1 || true; return 0; }

hook_args() { # the argument lists of this process's ancestors: the agent that ran the hook is one of them
  local p=$$ k
  for k in 1 2 3 4 5 6; do
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ') || break
    [ -n "$p" ] && [ "$p" -gt 1 ] || break
    ps -o args= -p "$p" 2>/dev/null || true
  done
}

hook_seat() { # <hook json> <ancestors' arguments> -> the seat this session is: its pane's TEAM_ROLE, the seat file in its arguments, or its recorded conversation
  local s=${TEAM_ROLE:-} id f
  [ -n "$s" ] || s=$(printf '%s\n' "$2" | sed -n "s|.*$TEAM_DIR/seats/\\([a-z][a-z0-9_-]*\\)\\.md.*|\\1|p" | head -1)
  if [ -z "$s" ]; then
    id=$(jq -r '.session_id // empty' <<<"$1" 2>/dev/null || true)
    [ -z "$id" ] || for f in "$TEAM_DIR"/seats/*.session; do
      [ -f "$f" ] && [ "$(cat "$f")" = "$id" ] && { s=${f##*/}; s=${s%.session}; break; }
    done
  fi
  [ -n "$s" ] && seat_index "$s" >/dev/null && echo "$s"
}

seat_hook() {
  local ev=${1:-} json seat task q err src args w n now wat wn ws sum wl=""; now=$(date +%s)
  json=$(cat)
  find_repo
  [ "$ev" != PostToolUseFailure ] || ev=PostToolUse   # a tool that failed has ended too: the same handling
  # PostToolUse runs after every tool of every seat: it ends at once when no seat has an open wait
  [ "$ev" != PostToolUse ] || compgen -G "$TEAM_DIR/seats/*.owner-wait" >/dev/null || return 0
  load_conf
  args=$(hook_args)
  seat=$(hook_seat "$json" "$args") || return 0
  w="$TEAM_DIR/seats/$seat.owner-wait"
  wat=""; wn=""; ws=""; { IFS= read -r wl <"$w"; } 2>/dev/null || true; read -r wat wn _ ws <<<"$wl" || true; past wat
  # the call the event is for: its tool and a checksum of its input (a question: of its questions; the answers come later)
  n=$(jq -r '.tool_name // "-" | gsub("[^A-Za-z0-9_.-]"; "_")' <<<"$json" 2>/dev/null || echo -)
  sum=$(jq -cS '.tool_input | (.questions? // .)' <<<"$json" 2>/dev/null | cksum | cut -d' ' -f1 || true)
  # the dialog is over, so its record ends: the call it asked for ended (PostToolUse or PostToolUseFailure of that tool
  # with that input: another call of the same tool, in parallel or in a subagent, does not end it), the turn ended (Stop),
  # a prompt was submitted (UserPromptSubmit), or the session started again (SessionStart)
  case "$ev" in
    PostToolUse) [ -f "$w" ] && [ "$n" = "$wn" ] && { [ -z "$ws" ] || [ "$sum" = "$ws" ]; } || return 0 ;;   # no checksum: a record of an older squad
  esac
  # only the record the event is for: the record of a new dialog, written meanwhile, stays (wait_end)
  case "$ev" in PostToolUse|Stop|UserPromptSubmit|SessionStart) [ ! -f "$w" ] || ! wait_end "$w" "$wl" || owner_alert_end "wait-$seat" ;; esac
  case "$ev" in Stop|UserPromptSubmit|SessionStart) rm -f "$TEAM_DIR/observer/.seen/$seat" "$TEAM_DIR/seats/$seat.limit" ;; esac   # the seat did something: its stall clock starts again, and its usage limit is over
  case "$ev" in PostToolUse|UserPromptSubmit) return 0 ;; esac
  task=$(open_tasks | awk -v s="$seat" '$1 == s { print $2; exit }')
  case "$ev" in
    PermissionRequest|AskUserQuestion)   # the seat stops and waits for the owner: the state file, and the owner is told at once
      [ "$ev" = PermissionRequest ] || n=AskUserQuestion
      # the same wait, reported twice (the seat's settings and its worktree's settings both carry the hook)
      [ ! -f "$w" ] || [ $((now - wat)) -ge 10 ] || [ "$n $sum" != "$wn $ws" ] || return 0
      if [ "$ev" = AskUserQuestion ]; then q=$(jq -r '.tool_input.questions[0].question // .tool_input.question // empty' <<<"$json" 2>/dev/null || true)
      else q=$(jq -r '"permission for \(.tool_name // "a tool"): \(.tool_input | (.command // .file_path // .url // tostring))"' <<<"$json" 2>/dev/null || true); fi
      q=$(clip 200 "$(printf '%s\n' "$q" | head -1)")
      # line 1: when, the tool the dialog is for, the length of events.log then, the checksum of the call's input
      mkdir -p "$TEAM_DIR/seats"; src=$(wc -l <"$TEAM_DIR/events.log" 2>/dev/null | tr -d ' ') || true   # no events.log yet: 0, so every field has its place
      put "$w" "$now ${n:--} ${src:-0} $sum" "$q"
      owner_alert_end "wait-$seat"
      # in the background: the seat's dialog does not wait for the notification commands
      detached owner_alert "wait-$seat" "squad: $seat waits for you${task:+ ($task)}" "${q:-It shows a prompt or a question.}" ;;
    StopFailure)   # the turn ended on an error of the service: a usage limit, a sign-in error
      err=$(jq -r '.error // "error"' <<<"$json" 2>/dev/null || echo error)
      w=fail; [ "$err" != rate_limit ] || w=limit   # a usage limit: the key of the watchdog's own alert, so one notification
      [ -e "$TEAM_DIR/observer/.watchdog/held-$w-$seat" ] || seat_log_event "$seat" "${task:--}" SEAT_STOPPED "$err"
      if [ "$err" = rate_limit ]; then
        # the limit state of the seat (limit_now): only an event that names its limit and the reset; the screen can show another seat's
        q=$(limit_text "$(jq -r '.last_assistant_message // .error_details // empty' <<<"$json" 2>/dev/null || true)")
        [ "$q" = - ] || { mkdir -p "$TEAM_DIR/seats"; put "$TEAM_DIR/seats/$seat.limit" "$now $q"; }
        [ -n "$LIMIT_FALLBACK" ] || detached owner_alert "limit-$seat" "squad: $seat at its usage limit" "Its turn stopped (rate_limit). It waits for you: answer its pane, or set limit_fallback <model> in team.conf."
      else   # told once until the seat works again (seats_tick ends it)
        detached owner_alert "fail-$seat" "squad: $seat stopped: $err" "Its turn ended on an error${task:+ with $task open}. Read its pane$([ "$err" != authentication_failed ] || printf ' and run /login there')."
      fi ;;
    SessionStart)   # started or resumed without squad's options (herdr resumed it bare)
      src=$(jq -r '.source // empty' <<<"$json" 2>/dev/null || true)
      case "$src" in startup|resume) ;; *) return 0 ;; esac
      case "$args" in *"$TEAM_DIR/seats/$seat.md"*) rm -f "$TEAM_DIR/seats/$seat.no-options"; owner_alert_end "options-$seat"; return 0 ;; esac
      if [ ! -f "$TEAM_DIR/seats/$seat.no-options" ]; then   # once per seat; the owner is told here too: the watch may not run (after a herdr restart its pane is only a shell)
        seat_log_event "$seat" - SEAT_NO_OPTIONS "source=$src: it runs without its squad options"
        detached owner_alert "options-$seat" "squad: $seat runs without its squad options" "$seat runs without its squad options: end its agent in its pane when its work is finished, then run squad up."   # the watch's key: one notification
      fi
      : >"$TEAM_DIR/seats/$seat.no-options" ;;
    Stop)   # the turn ended: how many background tasks the seat still waits for (0: free), and when; seat_busy reads it (ticket 024)
      n=$(jq -r '(.background_tasks // []) | length' <<<"$json" 2>/dev/null) || return 0
      [ -z "$n" ] || { mkdir -p "$TEAM_DIR/seats"; put "$TEAM_DIR/seats/$seat.background" "$n $now"; } ;;
  esac
}

# squad session-id <seat> — the SessionStart hook of a Claude seat (stdin: the
# hook's JSON). Never fails: a hook error must not stop the agent.
cmd_session_id() { ( session_id "$@" ) >/dev/null 2>&1 || true; return 0; }
session_id() {
  local seat=${1:-} json id
  json=$(cat); id=$(jq -r '.session_id // empty' <<<"$json")
  [ -n "$seat" ] && [ -n "$id" ] || return 0
  find_repo; mkdir -p "$TEAM_DIR/seats"; printf '%s\n' "$id" >"$TEAM_DIR/seats/$seat.session"
  # a new or cleared session waits for no background work; a compaction keeps the session and what it waits for
  local source; source=$(jq -r '.source // empty' <<<"$json")
  case "$source" in startup|resume|clear) rm -f "$TEAM_DIR/seats/$seat.background" ;; esac
  # a conversation from before the floor in use again (the owner wrote it into .session): it counts again
  local list=$TEAM_DIR/seats/$seat.sessions ln fl
  ln=$(grep -nxF -- "$id" "$list" 2>/dev/null | head -1 | cut -d: -f1); fl=$(cat "$TEAM_DIR/seats/$seat.floor" 2>/dev/null || echo 0)
  digits fl
  if [ -n "$ln" ] && [ "$ln" -le "$fl" ]; then
    { grep -vxF -- "$id" "$list"; printf '%s\n' "$id"; } >"$list.tmp" && mv "$list.tmp" "$list"; put "$TEAM_DIR/seats/$seat.floor" "$((fl - 1))"
  fi
  grep -qxF -- "$id" "$TEAM_DIR/seats/$seat.sessions" 2>/dev/null || printf '%s\n' "$id" >>"$TEAM_DIR/seats/$seat.sessions"   # .sessions: every one, for 'squad tokens'
  # a /clear means a blank page: no resume goes back past it (.floor: the sessions recorded before it)
  [ "$source" != clear ] || resume_floor "$seat" "$(grep -nxF -- "$id" "$TEAM_DIR/seats/$seat.sessions" | head -1 | cut -d: -f1)"
}
before_floor() { # <seat> <id>: the id is listed at or before the seat's floor
  local ln fl; ln=$(grep -nxF -- "$2" "$TEAM_DIR/seats/$1.sessions" 2>/dev/null | head -1 | cut -d: -f1) || true
  fl=$(cat "$TEAM_DIR/seats/$1.floor" 2>/dev/null) || fl=0
  digits fl; [ -n "$ln" ] && [ "$ln" -le "$fl" ]
}
resume_floor() { # <seat> <line of the first session that counts>: sessions recorded before that line are never resumed
  put "$TEAM_DIR/seats/$1.floor" "$(( ${2:-1} - 1 ))"
}

record_sessions() { # <agents json>: herdr knows each running seat's conversation; keep it for resume
  local i n id; n=$(seat_count)
  mkdir -p "$TEAM_DIR/seats"
  for ((i = 0; i < n; i++)); do
    id=$(jq -r --arg n "${S_NAME[$i]}" '[.result.agents[] | select(.name == $n) | .agent_session.value // empty][0] // empty' <<<"$1" 2>/dev/null || true)
    # an id from before the floor is stale (a /clear's hook wrote a newer one after this list was taken)
    if [ -n "$id" ] && [ "$id" != "$(cat "$TEAM_DIR/seats/${S_NAME[$i]}.session" 2>/dev/null)" ] && ! before_floor "${S_NAME[$i]}" "$id"; then
      printf '%s\n' "$id" >"$TEAM_DIR/seats/${S_NAME[$i]}.session"
    fi
    [ -z "$id" ] || grep -qxF -- "$id" "$TEAM_DIR/seats/${S_NAME[$i]}.sessions" 2>/dev/null || printf '%s\n' "$id" >>"$TEAM_DIR/seats/${S_NAME[$i]}.sessions"
  done
  return 0
}

seat_resume_id() { # <index> -> the conversation to resume, or nothing
  local i=$1 id f rc
  case "${S_KIND[$i]}" in
    claude)
      # the seat's recorded conversations, the one used last first (its transcript changed last): the first with a
      # user turn is resumed. An exit with "Move to background" records an empty one, which Claude Code refuses.
      # Only sessions after the floor count: a /clear or a fresh start means a blank page, never one from before it.
      local seats=$TEAM_DIR/seats/${S_NAME[$i]} files=() seen=" "
      # the recorded one first: the seat's last start, or what the owner wrote there to fix a resume
      id=$(cat "$seats.session" 2>/dev/null) || id=""
      if [[ "$id" =~ ^[A-Za-z0-9-]+$ ]]; then
        for f in "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$id".jsonl; do
          # grep 2: the transcript cannot be read; squad cannot tell, so it tries the resume (a failure is a RESUME_FAILED)
          [ -f "$f" ] || continue; rc=0; grep -q '"type":"user"' "$f" 2>/dev/null || rc=$?
          [ "$rc" = 1 ] || { echo "$id"; return 0; }
        done
      fi
      while IFS= read -r id; do
        [[ "$id" =~ ^[A-Za-z0-9-]+$ ]] && [ "${seen#* "$id" }" = "$seen" ] || continue
        seen="$seen$id "
        for f in "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$id".jsonl; do [ -f "$f" ] && files+=("$f"); done
      done < <(awk -v f="$(num_in "$seats.floor")" 'NR > f + 0' "$seats.sessions" 2>/dev/null)
      [ "${#files[@]}" -gt 0 ] || return 0
      # shellcheck disable=SC2012  # ls -t: the portable sort by change time; the names are ids squad checked
      while IFS= read -r f; do
        id=$(basename "$f" .jsonl)
        rc=0; grep -q '"type":"user"' "$f" 2>/dev/null || rc=$?
        [ "$rc" = 1 ] || { echo "$id"; return 0; }
      done < <(ls -t "${files[@]}")
      ;;
    codex)
      # the id squad recorded for this seat (from herdr, while it ran); its rollout file must still exist
      id=$(cat "$TEAM_DIR/seats/${S_NAME[$i]}.session" 2>/dev/null) || return 0
      [ -n "$id" ] || return 0
      [[ "$id" =~ ^[A-Za-z0-9-]+$ ]] || return 0
      [ -n "$(find "${CODEX_HOME:-$HOME/.codex}/sessions" -name "rollout-*$id*.jsonl" -print 2>/dev/null | head -1)" ] && echo "$id" ;;
  esac
  return 0
}
start_seat() { # <index> <pane>
  local i=$1 pane=$2 name kind args
  name=${S_NAME[$i]}; kind=${S_KIND[$i]}; args=${S_ARGS[$i]}
  rm -f "$TEAM_DIR/seats/$name.limit"   # a new start: an old report of a usage limit holds nothing
  herdr pane rename "$pane" "$name" >/dev/null 2>&1 || true
  # The agent inherits its identity from the shell environment of its pane.
  local a="'" q="'\\''"   # a quote in the path ends no word of the pane's shell
  START_ERR=$(herdr pane run "$pane" "export TEAM_ROLE='$name' TEAM_DIR='${TEAM_DIR//$a/$q}' TEAM_BASE='${TEAM_BASE//$a/$q}'; clear" 2>&1) || {
    if herdr_stopped; then return 0; fi
    printf '%s\n' "$START_ERR" >&2; START_FAILED=1; return 1
  }
  # Agent arguments: the seat's own (split on spaces by design), then write
  # access to $TEAM_DIR — it lives outside the seat's worktree, and without it
  # every report, spec or task edit stops on a permission prompt.
  local -a start_args=("$name" --kind "$kind" --pane "$pane" --timeout 90000) agent_args=()
  # shellcheck disable=SC2206  # split on spaces by design
  [ -n "$args" ] && agent_args=($args)
  # …and the repository's git directory: a worktree's commits and merges write
  # there, outside the worktree, so without it every commit asks first.
  case "$kind" in claude|codex) agent_args+=(--add-dir "$TEAM_DIR" --add-dir "$GIT_COMMON") ;; esac
  # the lead reviews each task where it was built. Each worktree by name: the repository's trust covers it; for the folder
  # above them Claude Code (2.1.326 and later) stops the seat with a trust dialog at every start.
  case "${S_ROLE[$i]}:$kind" in lead:claude|observer:claude)
    local j; for ((j = 0; j < $(seat_count); j++)); do case "${S_ROLE[$j]}" in dev|tester) agent_args+=(--add-dir "$(seat_cwd "$j")") ;; esac; done ;;
  esac
  # the seat's identity, protocol and role as a system prompt
  if loads_role "$kind"; then
    local seat_file; seat_file=$(write_seat_file "$i")
    if [ "$kind" = claude ]; then agent_args+=(--append-system-prompt-file "$seat_file")
    else   # Codex: a short pointer; the whole text typed into the pane is cut by the terminal's input line limit
      agent_args+=(-c "developer_instructions=$(printf 'You are seat %s on an agent team. Before anything else, read %s: it is your identity, the team protocol and your role, and it stays true across context clears. Read it again after a clear.' "$name" "$seat_file" | jq -Rs .)")
    fi
  fi
  # Codex rejects --add-dir under its read-only default (an untrusted folder)
  # and exits; workspace-write is its normal mode in a trusted project.
  if [ "$kind" = codex ]; then
    case " $args " in *" -s "*|*" --sandbox "*|*" --sandbox="*) ;; *) agent_args+=(-s workspace-write) ;; esac
  fi
  # the seat's conversation: a Claude seat records its session id at every
  # start, /clear and compaction (SessionStart hook); after a restart, both
  # agents resume the seat's own conversation instead of starting blank
  # seat_mcp none: Claude Code takes its MCP servers only from --mcp-config (--strict-mcp-config), and that file's list
  # is empty (a file: no quotes or braces on the command line); before --settings, because --mcp-config takes every
  # value that follows it up to the next option
  if [ "$kind" = claude ]; then
    case "$SEAT_MCP" in "*"|*" $name "*)
      mkdir -p "$TEAM_DIR/seats" && put "$TEAM_DIR/seats/no-mcp.json" '{"mcpServers":{}}'
      agent_args+=(--strict-mcp-config --mcp-config "$TEAM_DIR/seats/no-mcp.json") ;;
    esac
  fi
  [ "$kind" = claude ] && agent_args+=(--settings "$(write_seat_settings "$i")")
  [ "$kind" != claude ] || write_local_hooks "$(seat_cwd "$i")"
  local resume_id="" fresh=${SQUAD_FRESH:-0}
  case "${SQUAD_FRESH_SEATS:-}" in *" $name "*) fresh=1 ;; esac
  [ "$fresh" = 1 ] || resume_id=$(seat_resume_id "$i")
  if [ -n "$resume_id" ]; then
    # .resumed before the start: an agent whose start timed out and that a later run adopts still had its conversation
    mkdir -p "$TEAM_DIR/seats"; : >"$TEAM_DIR/seats/$name.resumed"
    case "$kind" in
      claude) agent_args=(--resume "$resume_id" "${agent_args[@]}") ;;
      codex)   # codex 0.178 and later refuse a resume with --add-dir; without the folders the seat loses them at its next /clear
        local -a rest=() roots=(); local k=0
        while [ "$k" -lt "${#agent_args[@]}" ]; do
          if [ "${agent_args[$k]}" = --add-dir ] && [ -n "${agent_args[$((k + 1))]:-}" ] && [[ "${agent_args[$((k + 1))]}" != -* ]]; then roots+=("${agent_args[$((k + 1))]}"); k=$((k + 2))
          elif [[ "${agent_args[$k]}" == --add-dir=?* ]]; then roots+=("${agent_args[$k]#--add-dir=}"); k=$((k + 1))
          else rest+=("${agent_args[$k]}"); k=$((k + 1)); fi
        done
        agent_args=(resume "$resume_id" "${rest[@]}" -c "sandbox_workspace_write.writable_roots=$(jq -cn '$ARGS.positional' --args -- "${roots[@]}")") ;;
    esac
  else
    rm -f "$TEAM_DIR/seats/$name.resumed"   # a fresh start gets the fresh-start brief, never the restart note
    if [ -f "$TEAM_DIR/seats/$name.started" ] && [ "$fresh" != 1 ]; then
      log_event "$name" - FRESH_START "no saved conversation to resume (none had a message yet, or it was deleted)"
    fi
    # a fresh start is a blank page: no session from before it is resumed, also when the agent fails before its hook
    # records the new one (the owner can still write a session into .session to resume it)
    case "$kind" in claude|codex) rm -f "$TEAM_DIR/seats/$name.session" ;; esac
    [ "$kind" != claude ] || { mkdir -p "$TEAM_DIR/seats"; resume_floor "$name" "$(( $(cat "$TEAM_DIR/seats/$name.sessions" 2>/dev/null | wc -l) + 1 ))"; }
  fi
  [ "${#agent_args[@]}" -gt 0 ] && start_args+=(-- "${agent_args[@]}")
  if [ -n "$resume_id" ] && ! start_agent "${start_args[@]}"; then
    if herdr_stopped; then return 0; fi
    # never start fresh in its place: a fresh seat has lost its context and acts on a blank page. herdr gives the
    # same error for a refused conversation, a dialog and a slow load, so the pane says which one it is.
    log_event "$name" - RESUME_FAILED "the resume of $resume_id did not start; the seat stays stopped"
    v_notify "squad: $name could not resume" "Conversation $resume_id did not start: see its pane. Only when that conversation is gone: squad up --fresh $name"
    say "  $name did not resume $resume_id; it stays stopped. See its pane; only when that conversation is gone: squad up --fresh $name"
    STUCK_ON_TRUST=0
    explain_stuck "$name" "$pane" "$START_ERR"
    [ "$STUCK_ON_TRUST" = 1 ] && TRUST_WAIT="$TRUST_WAIT$kind "
    START_FAILED=1
    return 0
  fi
  if [ -n "$resume_id" ] || start_agent "${start_args[@]}"; then
    mkdir -p "$TEAM_DIR/seats"; : >"$TEAM_DIR/seats/$name.started"
    # .resumed: the seat came back in its conversation and still needs the restart note, also when this run stops early
    if [ -n "$resume_id" ]; then say "  resumed $name ($kind, conversation $resume_id)"; RESUMED+=("$name")
    else say "  started $name ($kind${args:+ $args})"; fi
    STARTED+=("$name")
  else
    if herdr_stopped; then return 0; fi
    say "  $name did not become ready."
    STUCK_ON_TRUST=0
    explain_stuck "$name" "$pane" "$START_ERR"
    # Claude and Codex both save trust per repository: one answer covers every
    # seat of that agent, so don't make the human answer the same dialog again
    [ "$STUCK_ON_TRUST" = 1 ] && TRUST_WAIT="$TRUST_WAIT$kind "
    START_FAILED=1
  fi
}

# One 'squad up' at a time per team: worktrees and npm installs take minutes,
# and a second run in that time creates a second workspace (seen on a team).
up_lock() { # .team/up.lock -> <pid>: a link, created atomically; a dead owner's lock is taken over
  local f="$TEAM_DIR/up.lock" pid
  mkdir -p "$TEAM_DIR"
  until ln -s "$$" "$f" 2>/dev/null; do
    pid=$(readlink "$f" 2>/dev/null || true)
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      die "another 'squad up' for this team is running (pid $pid; started from outside herdr, it logs to .team/up.log). Wait for it to finish; the team appears in herdr's workspace '$(basename "$REPO") team'."
    fi
    mutex "$TEAM_DIR/.up.clean"
    [ "$(readlink "$f" 2>/dev/null || true)" != "$pid" ] || rm -f "$f"
    rm -f "$TEAM_DIR/.up.clean"
  done
  trap '[ "$(readlink "$TEAM_DIR/up.lock" 2>/dev/null)" = "$$" ] && rm -f "$TEAM_DIR/up.lock"' EXIT
}

up_runs() { # 'squad up' is starting the seats: a seat that does not run yet is not gone
  local p; p=$(readlink "$TEAM_DIR/up.lock" 2>/dev/null || true)
  [ -n "$p" ] && kill -0 "$p" 2>/dev/null
}

cmd_up() {
  find_repo
  if [ "${HERDR_ENV:-}" = 1 ]; then up_lock; fi
  if [ -f "$TEAM_DIR/team.conf" ]; then update_conf; else cmd_init; fi
  load_conf
  local s; for s in ${SQUAD_FRESH_SEATS:-}; do seat_index "$s" >/dev/null || die "squad up --fresh: '$s' is not a seat of this team."; done
  release_pin_here
  [ -n "${SQUAD_HEADLESS:-}" ] || codex_note   # headless: the 'squad up' in the owner's terminal has said it
  if [ "${HERDR_ENV:-}" != 1 ]; then up_from_outside; return; fi
  require_herdr
  check_session
  mkdir -p "$TEAM_DIR/reports"
  render_team_files
  write_herdr_socket
  write_roster
  local i n; n=$(seat_count)

  git -C "$REPO" rev-parse --verify -q HEAD >/dev/null \
    || die "the repository has no commits yet. Make a first commit, then run 'squad up'."

  say "Preparing worktrees under $WT_ROOT"
  mkdir -p "$WT_ROOT"
  if [ ! -d "$WT_ROOT/integration" ]; then
    if git -C "$REPO" show-ref --verify --quiet "refs/heads/$TEAM_BASE"; then
      git -C "$REPO" worktree add "$WT_ROOT/integration" "$TEAM_BASE" >/dev/null \
        || die "git could not create the integration worktree (see the error above)."
    else
      git -C "$REPO" worktree add -b "$TEAM_BASE" "$WT_ROOT/integration" HEAD >/dev/null \
        || die "git could not create the integration worktree (see the error above)."
    fi
    setup_worktree "$WT_ROOT/integration"
  elif [ -e "$TEAM_DIR/.setup/integration" ]; then setup_worktree "$WT_ROOT/integration"   # it failed or was stopped
  fi
  for ((i = 0; i < n; i++)); do
    case "${S_ROLE[$i]}" in dev|tester) ;; *) continue ;; esac
    if [ ! -d "$WT_ROOT/${S_NAME[$i]}" ]; then
      git -C "$REPO" worktree add --detach "$WT_ROOT/${S_NAME[$i]}" "$TEAM_BASE" >/dev/null \
        || die "git could not create the worktree for ${S_NAME[$i]} (see the error above)."
      setup_worktree "$WT_ROOT/${S_NAME[$i]}"
    elif [ -e "$TEAM_DIR/.setup/${S_NAME[$i]}" ]; then setup_worktree "$WT_ROOT/${S_NAME[$i]}"
    fi
  done

  apply_verify_switch

  # herdr agent names are unique per herdr session (server), not per workspace
  local ws_label agents_json ws_json ws other
  ws_label="$(basename "$REPO") team"
  agents_json=$(herdr agent list) || die "herdr did not answer 'agent list'."
  ws_json=$(herdr workspace list) || die "herdr did not answer 'workspace list'."
  ws=$(jq -r --arg l "$ws_label" '.result.workspaces[] | select(.label == $l) | .workspace_id' <<<"$ws_json" | head -1)
  for ((i = 0; i < n; i++)); do
    other=$(jq -r --arg n "${S_NAME[$i]}" --arg w "$ws" '.result.agents[] | select(.name == $n and .workspace_id != $w) | .pane_id' <<<"$agents_json" | head -1)
    [ -z "$other" ] || die "an agent named '${S_NAME[$i]}' already runs in another workspace of this herdr session (pane $other) — probably another project's team. Run this team in its own session: herdr --session $(basename "$REPO")"
  done

  if [ -n "$ws" ] && team_restored "$agents_json"; then
    case "${HERDR_PANE_ID:-}" in
      "$ws":*) say "herdr restored the seats without their squad options. Run 'squad up' from a terminal outside herdr: it starts them all again." ;;   # the close would end this command too
      *) say "herdr restored the seats without their squad options (its session had stopped): each one starts again in its conversation."
         herdr workspace close "$ws" >/dev/null || die "herdr could not close workspace $ws."
         ws=""; agents_json='{"result":{"agents":[]}}' ;;
    esac
  fi

  local lead_i=0 p_lead pane
  for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = lead ] && lead_i=$i; done
  local PANES=()
  if [ -z "$ws" ]; then
    say "Creating the team workspace"
    # new agents: nobody has been briefed yet
    rm -f "$TEAM_DIR"/.briefed/*
    local created
    created=$(herdr workspace create --cwd "$WT_ROOT/integration" --label "$ws_label" --focus) \
      || die "unexpected response from herdr while creating the workspace."
    p_lead=$(jq -er '.result.root_pane.pane_id' <<<"$created") || die "unexpected response from herdr while creating the workspace."
    ws=$(jq -er '.result.workspace.workspace_id' <<<"$created")
    LEAD_I=$lead_i
    make_layout "$ws" "$(jq -r '.result.tab.tab_id' <<<"$created")" "$p_lead"
  else
    # Resume: panes carry their seat name as label (squad sets it on start).
    say "Resuming the team workspace ($ws)"
    local panes_json
    panes_json=$(herdr pane list --workspace "$ws") || die "herdr did not answer 'pane list'."
    for ((i = 0; i < n; i++)); do
      PANES[$i]=$(jq -r --arg l "${S_NAME[$i]}" '.result.panes[] | select(.label == $l) | .pane_id' <<<"$panes_json" | head -1)
    done
    if i=$(observer_index) && [ -n "${PANES[$i]}" ] && [ -z "$(jq -r '.result.panes[] | select(.label == "observe") | .pane_id' <<<"$panes_json" | head -1)" ]; then
      if observe_pane "${PANES[$i]}"; then say "  added the observe pane"; fi   # without it no pass starts
    fi
    p_lead=${PANES[$lead_i]:-$(jq -r '.result.panes[0].pane_id' <<<"$panes_json")}
    for ((i = 0; i < n; i++)); do
      [ -z "${PANES[$i]}" ] || continue
      if [ "${S_ROLE[$i]}" = observer ]; then PANES[$i]=$(observer_tab "$ws" "$i")
      elif [ "${S_ROLE[$i]}" = planner ]; then PANES[$i]=$(plan_tab "$ws" "$i")
      elif [ "${S_ROLE[$i]}" = critic ] && [ -n "${PANES[$(seat_index "$(first_role planner)" 2>/dev/null || echo 0)]:-}" ]; then
        PANES[$i]=$(split "${PANES[$(seat_index "$(first_role planner)")]}" right "$WT_ROOT/integration" 0.5)
      else PANES[$i]=$(split "$p_lead" down "$(seat_cwd "$i")"); fi
      say "  added a pane for ${S_NAME[$i]}"
    done
    if [ -z "$(jq -r '.result.panes[] | select(.label == "report") | .pane_id' <<<"$panes_json" | head -1)" ]; then
      report_tab "$ws"; say "  added the report tab"
    fi
    if [ -z "$(jq -r '.result.panes[] | select(.label == "watch") | .pane_id' <<<"$panes_json" | head -1)" ]; then
      watch_strip "$p_lead" 0.850; say "  added the watch strip"   # no watch: no alerts, no kept lines sent, no repair
    fi
    revive_helpers "$panes_json"
  fi

  rm -f "$TEAM_DIR"/observer/.watchdog/restart-* "$TEAM_DIR"/observer/.watchdog/defer-* "$TEAM_DIR"/observer/.watchdog/held-restart-*   # the owner ran squad up: the watch may restart a seat again
  say "Starting agents"
  local name detected
  for ((i = 0; i < n; i++)); do
    name=${S_NAME[$i]}; pane=${PANES[$i]}
    if [ -n "$(jq -r --arg n "$name" '.result.agents[] | select(.name == $n) | .pane_id' <<<"$agents_json")" ]; then
      ! bare_seat "$agents_json" "$i" || continue
      if is_briefed "$name"; then say "  $name already running"
      else say "  $name already running, not briefed yet"; STARTED+=("$name"); fi
      # resumed by a run that stopped before the restart note was sent (a briefed observer too)
      [ ! -f "$TEAM_DIR/seats/$name.resumed" ] || RESUMED+=("$name")
      continue
    fi
    # an agent herdr detected in the seat's pane but never named (its start
    # timed out on a first-run dialog that was answered later): adopt it
    detected=$(jq -r --arg p "$pane" '.result.agents[] | select(.pane_id == $p and .name == null) | .agent' <<<"$agents_json" | head -1)
    if [ -n "$detected" ] && herdr agent rename "$pane" "$name" >/dev/null; then
      say "  adopted the running $detected in $name's pane"
      ! bare_seat "$(jq --arg p "$pane" --arg n "$name" '(.result.agents[] | select(.pane_id == $p)).name = $n' <<<"$agents_json")" "$i" || continue
      STARTED+=("$name")
      [ ! -f "$TEAM_DIR/seats/$name.resumed" ] || RESUMED+=("$name")   # its start was a resume that timed out
      continue
    fi
    case "$TRUST_WAIT" in
      *" ${S_KIND[$i]} "*) say "  $name waits: answer ${S_KIND[$i]}'s trust dialog once (above), it covers this seat too"; START_FAILED=1; continue ;;
    esac
    start_seat "$i" "$pane"
    [ "$START_FAILED" != stopped ] || exit 1
  done

  if [ "$START_FAILED" = 1 ]; then
    say ""
    say "Some agents need attention (see above). Answer them in their panes, then run"
    say "'squad up' again: it keeps what runs and starts only what is missing."
    exit 1
  fi

  if [ "${#STARTED[@]}" -gt 0 ]; then
    say "Briefing agents"
    brief "${STARTED[@]}" || die "some seats were not briefed. Fix them, then run 'squad brief'."
  fi
  if [ "${#RESUMED[@]}" -gt 0 ]; then
    log_event squad - RESTART "resumed: ${RESUMED[*]}"
    # the restart note: the observer, and a lead that brief did not reach in this run (it got the note there);
    # a seat's .resumed mark goes only once its note was sent, so a later 'squad up' sends it again
    for name in "${RESUMED[@]}"; do
      i=$(seat_index "$name") || continue
      case "${S_ROLE[$i]}" in
        observer) seat_send message "$name" "$(restart_note) Write that as your next pass." && rm -f "$TEAM_DIR/seats/$name.resumed" || true ;;
        lead) case " ${STARTED[*]:-} " in
                *" $name "*) rm -f "$TEAM_DIR/seats/$name.resumed" ;;
                *) seat_send message "$name" "$(restart_note lead)" && rm -f "$TEAM_DIR/seats/$name.resumed" || true ;;
              esac ;;
        *) rm -f "$TEAM_DIR/seats/$name.resumed" ;;
      esac
    done
  fi

  say ""
  say "Team is up. The '$LEAD' pane reads .team/GOAL.md (or asks you for the goal once),"
  say "writes the spec, runs the team and reviews every task. It calls you when"
  say ".team/READY.md says everything is green."
}

# squad down — stop the team: close its herdr workspace (and every agent in
# it). Worktrees, branches and .team/ stay; 'squad up' starts it again.
cmd_down() {
  require_herdr; find_repo
  local ws
  ws=$(herdr workspace list | jq -r --arg l "$(basename "$REPO") team" '.result.workspaces[] | select(.label == $l) | .workspace_id' | head -1)
  herdr_socket_call agent.view.clear '{"source":"squad:view"}' >/dev/null 2>&1 || true; ui_reset
  local f; for f in "$HOME/.config/squad/teams"/*; do   # the tab bar line stops counting this team
    [ -f "$f" ] && [ "$(cat "$f")" = "$TEAM_DIR" ] && rm -f "$f"; done
  [ -n "$ws" ] || { say "No team workspace is open."; return 0; }
  herdr workspace close "$ws" >/dev/null || die "herdr could not close workspace $ws."
  rm -f "$TEAM_DIR"/.briefed/*
  say "Team stopped (workspace $ws closed). Worktrees and branches are kept; 'squad clean' removes the worktrees."
}

cmd_clean() {
  find_repo
  [ -d "$WT_ROOT" ] || { say "No team worktrees to remove."; return 0; }
  local wt kept=0
  # the dev snapshots first: they hold nothing but committed code
  for wt in "$WT_ROOT"/.runs/*/; do
    [ -d "$wt" ] && git -C "$REPO" worktree remove --force "${wt%/}" 2>/dev/null && say "  removed snapshot .runs/$(basename "$wt")"
  done
  rmdir "$WT_ROOT/.runs" 2>/dev/null || true
  for wt in "$WT_ROOT"/*/; do
    [ -d "$wt" ] || continue
    wt=${wt%/}
    # No --force: git refuses to remove a worktree with uncommitted changes.
    if git -C "$REPO" worktree remove "$wt" 2>/dev/null; then say "  removed ${wt#"$WT_ROOT"/}"
    else say "  kept    ${wt#"$WT_ROOT"/} (has uncommitted changes, or is not a worktree)"; kept=1; fi
  done
  rmdir "$WT_ROOT" 2>/dev/null || true
  say "Branches were not deleted. Your work is on '$(sed -n 's/^base  *//p' "$TEAM_DIR/team.conf" 2>/dev/null | head -1)' and the task/* branches."
  return $kept
}
