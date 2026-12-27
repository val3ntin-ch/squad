
# ==== config: team.conf, the presets, init ============================================================

# ---- team.conf ---------------------------------------------------------------

S_NAME=() S_KIND=() S_ROLE=() S_REVIEWS=() S_ARGS=()
TEAM_BASE="team/integration"
SETUP_CMD=""
REVIEW_ROUNDS=5
LEAD=""
HEAVY_TIMEOUT=20        # minutes a heavy run may hold the lock
PLAN_MODE=optional      # required: no task starts without an approved PLAN.md, also when the file is missing
HEAVY_TIMEOUT_DEV=""    # minutes for a dev seat's run (default: heavy_timeout)
SAMPLE_PERCENT=10       # squad heavy --sample: the share of the tests one dev run takes
HEAVY_SILENT_MINUTES=5  # a heavy run with no new output and no CPU for this long is hung (0: off)
IDLE_MINUTES=5          # a dev idle with no task for this long: the lead is told once (0: off)
IDLE_OWNER_MINUTES=30   # still no task after this long, with tasks open: the owner gets one notification
OWNER_MODE=all          # visual: the human tests what can be seen and gives feedback; the lead decides the rest
VERIFY_HOOK=on          # off: team worktrees get .agents-verify-off (the owner's global Stop hook skips them)
STALL_MINUTES=15        # a seat with an open task and no work for this long is stalled
OBSERVE_MINUTES=20      # the longest gap between two observer passes
TEST_ONCE=off          # team.conf "test_once on|off": a task is tested once, in its candidate (ticket 064)
FLAKE_RERUN=1           # team.conf "flake_rerun 0|1": a failed batch step runs once more alone; a pass then is a flake (0: off)
ESCALATE_MODEL=""       # model for a fix round from round 4 on (claude seats)
OBSERVER_DEEP_MODEL=""  # model for an observer pass that found a large loss
OWNER_NAME="the owner"  # team.conf "owner_name <name>": how the agents and messages name the human who owns the project
LIMIT_FALLBACK=""       # team.conf "limit_fallback <model>": a Claude seat at its usage limit switches to it (the owner's choice)
STALL_ALERT_MINUTES=30  # team.conf "stall_alert_minutes": no event this long while work waits for the lead: tell the owner
NOTICE_REDELIVER_MINUTES=15  # team.conf "notice_redeliver_minutes": a notice the lead has not acted on is sent to it again this often
NOTICE_OWNER_MINUTES=30      # team.conf "notice_owner_minutes": a notice the lead has not acted on for this long: tell the owner once
OWNER_REMINDER_HOURS=4       # team.conf "owner_reminder_hours": squad wait-owner reminds the owner this often
NOTIFY_OS=on                 # team.conf "notify_os off": only herdr's notification, none from the operating system
SEAT_RESTART=off             # team.conf "seat_restart on": squad watch starts a seat again that is gone or runs without its squad options; off: it only tells the owner
DONE_CHECKS=""               # team.conf "done_check <command>", one a line: a dev's DONE needs a passed, whole 'squad heavy' run of that command on the task's commit (ticket 030)
SEAT_MCP=""                  # team.conf "seat_mcp none [<seat>...]": "*" (every Claude seat) or " <seat> <seat> " starts with no MCP server; empty (inherit): the user's configuration, unless the seat's own line has --strict-mcp-config
LEAD_CLEAR_TOKENS=0          # team.conf "lead_clear_tokens <n>": after a merge, a lead whose conversation is larger is cleared (0: never)
SEAT_SKILLS=""               # team.conf "seat_skill <role> <case> /<skill>", as lines "<role> <case> <skill>": a dispatch types that skill before the task line
NIGHTLY_WORKFLOW=""          # team.conf "nightly_workflow <file name>": the GitHub workflow that runs the full suite at night (empty: squad nightly is off)
CONSULT_CMD="codex --search exec -m gpt-6.1-sol -c model_reasoning_effort=medium"
SESSION_NAME=""         # herdr session of this team (default: the repository's name)

load_conf() {
  local conf="$TEAM_DIR/team.conf" kw name kind role reviews rest n=0 line_no=0 b
  [ -f "$conf" ] || die "$conf not found. Run 'squad init' first."
  S_NAME=() S_KIND=() S_ROLE=() S_REVIEWS=() S_ARGS=()
  DONE_CHECKS=""; SEAT_SKILLS=""
  while IFS= read -r line || [ -n "$line" ]; do
    line_no=$((line_no + 1))
    line=${line%%#*}
    read -r kw rest <<<"$line" || true
    case "${kw:-}" in
      "") continue ;;
      base)  [ -n "$rest" ] && TEAM_BASE=$rest ;;
      setup) SETUP_CMD=$rest ;;
      rounds|round_limit)   # one number under two names: the limit the role files name and 'squad dispatch' enforces
              [[ "$rest" =~ ^[1-9][0-9]?$ ]] || die "team.conf line $line_no: '$kw' needs a number from 1 to 99."
              REVIEW_ROUNDS=$rest ;;
      heavy_silent_minutes|idle_minutes)
              [[ "$rest" =~ ^[0-9]{1,3}$ ]] || die "team.conf line $line_no: '$kw' needs a number of minutes (0 to 999; 0 turns it off)."
              rest=$((10#$rest))   # decimal: a leading 0 must not make it octal
              if [ "$kw" = heavy_silent_minutes ]; then HEAVY_SILENT_MINUTES=$rest; else IDLE_MINUTES=$rest; fi ;;
      lead_clear_tokens)
              [[ "$rest" =~ ^[0-9]{1,7}$ ]] || die "team.conf line $line_no: '$kw' needs a number of tokens (0 to 9999999; 0 turns it off)."
              LEAD_CLEAR_TOKENS=$((10#$rest)) ;;
      heavy_timeout|heavy_timeout_dev|stall_minutes|observe_minutes)
              [[ "$rest" =~ ^[1-9][0-9]{0,2}$ ]] || die "team.conf line $line_no: '$kw' needs a number of minutes (1 to 999)."
              rest=$((10#$rest))
              case "$kw" in heavy_timeout) HEAVY_TIMEOUT=$rest ;; heavy_timeout_dev) HEAVY_TIMEOUT_DEV=$rest ;; stall_minutes) STALL_MINUTES=$rest ;; *) OBSERVE_MINUTES=$rest ;; esac ;;
      flake_rerun) case "$rest" in 0|1) FLAKE_RERUN=$rest ;; *) die "team.conf line $line_no: 'flake_rerun' is 0 or 1." ;; esac ;;
      test_once) case "$rest" in on|off) TEST_ONCE=$rest ;; *) die "team.conf line $line_no: 'test_once' is on or off." ;; esac ;;
      verify_hook) case "$rest" in on|off) VERIFY_HOOK=$rest ;; *) die "team.conf line $line_no: 'verify_hook' is on or off." ;; esac ;;
      name|notify|step) ;;   # Squad Deck lines (reverted 16 Nov 2026): a team.conf that has them still loads
      # read by update_conf from the file itself; here it is only checked
      upgrade) case "$rest" in on|off) ;; *) die "team.conf line $line_no: 'upgrade' is on or off." ;; esac ;;
      owner) case "$rest" in visual|all) OWNER_MODE=$rest ;; *) die "team.conf line $line_no: 'owner' is visual or all." ;; esac ;;
      sample_percent) [[ "$rest" =~ ^[1-9][0-9]?$ ]] || die "team.conf line $line_no: 'sample_percent' is a number from 1 to 99."
                      SAMPLE_PERCENT=$rest ;;
      escalate_model) ESCALATE_MODEL=$rest ;;
      observer_deep_model) OBSERVER_DEEP_MODEL=$rest ;;
      owner_name) [ -n "$rest" ] || die "team.conf line $line_no: 'owner_name' needs a name."; OWNER_NAME=$rest ;;
      limit_fallback) LIMIT_FALLBACK=$rest ;;
      stall_alert_minutes) [[ "$rest" =~ ^[1-9][0-9]{0,2}$ ]] || die "team.conf line $line_no: 'stall_alert_minutes' needs minutes (1 to 999)."; STALL_ALERT_MINUTES=$((10#$rest)) ;;
      notice_redeliver_minutes|notice_owner_minutes|owner_reminder_hours)
              [[ "$rest" =~ ^[1-9][0-9]{0,2}$ ]] || die "team.conf line $line_no: '$kw' needs a number (1 to 999)."
              rest=$((10#$rest))
              case "$kw" in notice_redeliver_minutes) NOTICE_REDELIVER_MINUTES=$rest ;; notice_owner_minutes) NOTICE_OWNER_MINUTES=$rest ;; *) OWNER_REMINDER_HOURS=$rest ;; esac ;;
      notify_os) case "$rest" in on|off) NOTIFY_OS=$rest ;; *) die "team.conf line $line_no: 'notify_os' is on or off." ;; esac ;;
      plan) case "$rest" in required|optional) PLAN_MODE=$rest ;; *) die "team.conf line $line_no: 'plan' is required or optional." ;; esac ;;
      seat_restart) case "$rest" in on|off) SEAT_RESTART=$rest ;; *) die "team.conf line $line_no: 'seat_restart' is on or off." ;; esac ;;
      done_check) [ -n "$rest" ] || die "team.conf line $line_no: 'done_check' needs the text of a check command, e.g. done_check yarn knip"
                  # the text is compared with a run's command as events.log has it: its words joined by one space, with no quotes
                  rest=$(printf '%s' "$rest" | tr -s ' \t' ' ')
                  case "$rest" in *\'*|*\"*|*"&&"*|*";"*|*"|"*) die "team.conf line $line_no: a 'done_check' command has no quote, &&, ; or |: its run is logged without quotes and could never match. Put the command in a script or a package script, and name that (e.g. done_check yarn check:unit)." ;; esac
                  DONE_CHECKS="$DONE_CHECKS$rest"$'\n' ;;
      seat_mcp) if [ "$rest" = inherit ]; then SEAT_MCP=""
                elif [ "$rest" = none ]; then SEAT_MCP="*"
                elif [[ "$rest" =~ ^none([[:space:]]+[a-z][a-z0-9_-]*)+$ ]]; then SEAT_MCP="$(printf '%s' "${rest#none}" | tr -s '[:space:]' ' ') "
                else die "team.conf line $line_no: 'seat_mcp' is inherit, none, or none <seat> [<seat>...]."; fi ;;
      seat_skill) b=$'[ \t\n\r\f\v]+'   # not [[:space:]]: in a UTF-8 locale that takes a no-break space too
                  [[ "$rest" =~ ^(dev$b(task|fix)|reviewer$b"task")$b/[A-Za-z0-9_-]+$ ]] || die "team.conf line $line_no: 'seat_skill' is dev task, dev fix or reviewer task, then /<skill>, e.g. seat_skill dev fix /diagnosing-bugs"
                  rest=$(printf '%s' "${rest/\//}" | tr -s '[:space:]' ' ')
                  case $'\n'"$SEAT_SKILLS" in *$'\n'"${rest% *} "*) die "team.conf line $line_no: 'seat_skill ${rest% *}' is there twice: one skill for each case." ;; esac
                  SEAT_SKILLS="$SEAT_SKILLS$rest"$'\n' ;;
      nightly_workflow) [[ "$rest" =~ ^[A-Za-z0-9._-]*$ ]] || die "team.conf line $line_no: 'nightly_workflow' is the file name of a workflow, e.g. nightly.yml."
                        NIGHTLY_WORKFLOW=$rest ;;
      consult) [ -n "$rest" ] || die "team.conf line $line_no: 'consult' needs a command, e.g. consult codex --search exec -m gpt-6.1-sol"
               CONSULT_CMD=$rest ;;
      session) [[ "$rest" =~ ^[A-Za-z0-9._-]+$ ]] || die "team.conf line $line_no: 'session' is a herdr session name (letters, digits, . _ -)."
               SESSION_NAME=$rest ;;
      seat)
        read -r name kind role reviews rest <<<"$rest" || true
        [ -n "${role:-}" ] || die "team.conf line $line_no: expected 'seat <name> <agent> <role> <reviews> [args]'."
        [[ "$name" =~ ^[a-z][a-z0-9_-]{0,31}$ ]] || die "team.conf line $line_no: seat name '$name' must be lowercase letters, digits, - or _."
        case "$role" in lead|dev|reviewer|tester|observer|planner|critic) ;; *) die "team.conf line $line_no: role '$role' must be lead, dev, reviewer, tester, observer, planner or critic." ;; esac
        local i
        for ((i = 0; i < n; i++)); do
          [ "${S_NAME[$i]}" != "$name" ] || die "team.conf line $line_no: seat '$name' is defined twice."
        done
        S_NAME[$n]=$name; S_KIND[$n]=$kind; S_ROLE[$n]=$role
        S_REVIEWS[$n]=${reviews:--}; S_ARGS[$n]=${rest:-}
        n=$((n + 1)) ;;
      *) die "team.conf line $line_no: unknown keyword '$kw'." ;;
    esac
  done <"$conf"

  local leads=0 i
  for ((i = 0; i < n; i++)); do
    if [ "${S_ROLE[$i]}" = lead ]; then leads=$((leads + 1)); LEAD=${S_NAME[$i]}; fi
  done
  [ "$leads" = 1 ] || die "team.conf must define exactly one seat with the role 'lead' (found $leads)."
  [ -n "$SESSION_NAME" ] || SESSION_NAME=$(basename "$REPO" | tr -c 'A-Za-z0-9._\n-' '-')
  local m
  [ "$SEAT_MCP" = "*" ] || for m in $SEAT_MCP; do
    seat_index "$m" >/dev/null || die "team.conf: 'seat_mcp none' names '$m', which is not a seat."
  done

  # Every name a reviewer points at must be a dev.
  local r target found j
  for ((i = 0; i < n; i++)); do
    [ "${S_ROLE[$i]}" = reviewer ] || continue
    r=${S_REVIEWS[$i]}
    [ "$r" != "-" ] || die "team.conf: reviewer '${S_NAME[$i]}' must name the dev(s) it reviews."
    IFS=, read -r -a _targets <<<"$r"
    for target in "${_targets[@]}"; do
      found=0
      for ((j = 0; j < n; j++)); do
        if [ "${S_NAME[$j]}" = "$target" ] && [ "${S_ROLE[$j]}" = dev ]; then found=1; fi
      done
      [ "$found" = 1 ] || die "team.conf: reviewer '${S_NAME[$i]}' reviews '$target', which is not a dev seat."
    done
  done
}

seat_count() { echo "${#S_NAME[@]}"; }

role_file() { # role -> path
  case "$1" in
    lead) echo "$TEAM_DIR/roles/lead.md" ;;
    dev) echo "$TEAM_DIR/roles/dev.md" ;;
    reviewer) echo "$TEAM_DIR/roles/reviewer.md" ;;
    tester) echo "$TEAM_DIR/roles/tester.md" ;;
    observer) echo "$TEAM_DIR/roles/observer.md" ;;
    planner) echo "$TEAM_DIR/roles/planner.md" ;;
    critic) echo "$TEAM_DIR/roles/critic.md" ;;
  esac
}

first_role() { local i n; n=$(seat_count); for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = "$1" ] && { echo "${S_NAME[$i]}"; return 0; }; done; return 0; }   # <role> -> its first seat, or nothing

seat_index() { # name -> index, or fail
  local i n; n=$(seat_count)
  for ((i = 0; i < n; i++)); do [ "${S_NAME[$i]}" = "$1" ] && { echo "$i"; return 0; }; done
  return 1
}

seat_cwd() { # index -> working directory
  case "${S_ROLE[$1]}" in
    lead|reviewer|observer|planner|critic) echo "$WT_ROOT/integration" ;;
    *) echo "$WT_ROOT/${S_NAME[$1]}" ;;
  esac
}

write_roster() {
  local i n; n=$(seat_count)
  {
    echo "# Roster"
    echo
    echo "Generated by squad from team.conf on every start. Do not edit; change team.conf instead."
    echo
    echo "| Seat | Role | Agent | Arguments | Reviews | Clear |"
    echo "|---|---|---|---|---|---|"
    for ((i = 0; i < n; i++)); do
      printf '| `%s` | %s | %s | %s | %s | `%s` |\n' \
        "${S_NAME[$i]}" "${S_ROLE[$i]}" "${S_KIND[$i]}" "${S_ARGS[$i]:--}" \
        "${S_REVIEWS[$i]}" "$(clear_cmd "${S_KIND[$i]}")"
    done
    echo
    echo "\"Reviews\" is the dev whose tasks that reviewer checks. \"Clear\" is the command"
    echo "to send a seat, as a prompt of its own, to reset its context between tasks"
    echo "(\"-\" means none is known for that agent; leave its context alone)."
  } >"$TEAM_DIR/ROSTER.md"
}

# ---- init / new / config -----------------------------------------------------

preset_path() {
  [ -f "$PRESETS/$1.conf" ] || die "no preset named '$1'. Run 'squad presets' to list them."
  echo "$PRESETS/$1.conf"
}

parse_preset_flag() { # sets PRESET from "--preset NAME" in "$@"
  PRESET=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --preset) [ $# -ge 2 ] || die "--preset needs a name."; PRESET=$2; shift 2 ;;
      --preset=*) PRESET=${1#--preset=}; shift ;;
      *) die "unknown option '$1'." ;;
    esac
  done
}

copy_if_missing() { # src dst
  if [ -e "$2" ]; then say "  kept     ${2#"$REPO"/}"; else cp "$1" "$2"; say "  created  ${2#"$REPO"/}"; fi
}

# Agents can't rely on their environment: Codex runs commands through a shared
# daemon that keeps the environment of whichever pane started it first (seen:
# another herdr server's socket and pane). So squad writes the real values into
# the files agents read, and gives them a herdr wrapper bound to this team's
# session.
# Literal replacement with awk (values through the environment, so no escape
# processing): bash 3.2's ${text//…} takes minutes on the larger templates.
subst() { # <file> NAME=VALUE... : print <file> with each {{NAME}}-style key replaced; keys and values in SUBST_* env
  awk '
    function rep(s, from, to,   out, i) { out = ""; while ((i = index(s, from)) > 0) { out = out substr(s, 1, i - 1) to; s = substr(s, i + length(from)) } return out s }
    BEGIN { n = ENVIRON["SUBST_N"] + 0; for (k = 1; k <= n; k++) { from[k] = ENVIRON["SUBST_F" k]; to[k] = ENVIRON["SUBST_T" k] } }
    { l = $0; for (k = 1; k <= n; k++) l = rep(l, from[k], to[k]); print l }' "$1"
}

owner_filter() { # keep the <!-- owner:MODE --> and <!-- test_once:on|off --> sections of this team's settings, drop the others and the markers;
  # sections do not nest, and every one is closed by its own marker: anything else is a template error
  awk -v m="$OWNER_MODE" -v once="$TEST_ONCE" '
    function bad(msg) { printf "squad: template error, line %d: %s\n", NR, msg > "/dev/stderr"; err = 1; exit 1 }
    /^<!-- (owner|test_once):[a-z]+ -->$/ { if (sec != "") bad("an owner section opens inside another"); sec = $0; sub(/^<!-- /, "", sec); sub(/ -->$/, "", sec); next }
    /^<!-- \/(owner|test_once):[a-z]+ -->$/ { c = $0; sub(/^<!-- \//, "", c); sub(/ -->$/, "", c); if (c != sec) bad("closes " c " but " (sec == "" ? "owner:" : sec) " is open"); sec = ""; next }
    /<!-- \/?(owner|test_once):/ { bad("an owner marker must be alone on its line") }
    sec == "" || sec == "owner:" m || sec == "test_once:" once { print }
    END { if (!err && sec != "") bad(sec " is never closed") }'
}

render() { # <template> <dest>
  local sq k=0 sub; sq=$(squad_cmd)
  local -a pairs=(
    "\$TEAM_DIR" "$TEAM_DIR"  "\$TEAM_BASE" "$TEAM_BASE"  "\$REVIEW_ROUNDS" "$REVIEW_ROUNDS"
    "\$HEAVY_TIMEOUT" "$HEAVY_TIMEOUT"  "\$STALL_MINUTES" "$STALL_MINUTES"  "\$OWNER" "$OWNER_NAME"
    "herdr agent " "$sq herdr agent ")
  # every squad command an agent runs: the absolute path, so one permission rule covers it
  for sub in "done" heavy dispatch queue merge consult notify decisions wait-owner seen candidate plan timed; do pairs+=("squad $sub " "$sq $sub "); done
  pairs+=("squad git push" "$sq git push" "squad nightly" "$sq nightly" "squad report" "$sq report")
  for sub in switch add commit merge rebase restore stash; do pairs+=("git $sub " "$sq git $sub "); done
  (
    while [ "$k" -lt "${#pairs[@]}" ]; do
      export "SUBST_F$((k / 2 + 1))=${pairs[$k]}" "SUBST_T$((k / 2 + 1))=${pairs[$((k + 1))]}"
      k=$((k + 2))
    done
    export SUBST_N=$((k / 2))
    subst "$1" | owner_filter >"$2"
  )
}

render_team_files() {
  local f
  mkdir -p "$TEAM_DIR/roles" "$TEAM_DIR/tasks"
  render "$TEMPLATES/PROTOCOL.md" "$TEAM_DIR/PROTOCOL.md"
  render "$TEMPLATES/TASK.md" "$TEAM_DIR/tasks/_TEMPLATE.md"
  for f in "$TEMPLATES"/roles/*.md; do render "$f" "$TEAM_DIR/roles/$(basename "$f")"; done
}

dev_seats() { local i n out=""; n=$(seat_count); for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = dev ] && out="$out ${S_NAME[$i]}"; done; echo "${out# }"; }

has_role() { local i n; n=$(seat_count); for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = "$1" ] && return 0; done; return 1; }

# ---- the verify switch -----------------------------------------------------------
# the owner's global Stop hook runs the whole repository's verify at every turn end;
# in a team that is a heavy run outside the lock. verify_hook off writes the
# file that hook already honours into every team worktree.
apply_verify_switch() {
  local wt exclude
  exclude="$GIT_COMMON/info/exclude"
  for wt in "$WT_ROOT"/*/; do
    [ -d "$wt" ] || continue
    if [ "$VERIFY_HOOK" = off ]; then : >"${wt}.agents-verify-off"; else rm -f "${wt}.agents-verify-off"; fi
  done
  if [ "$VERIFY_HOOK" = off ]; then
    mkdir -p "$(dirname "$exclude")"
    grep -qxF '.agents-verify-off' "$exclude" 2>/dev/null || printf '.agents-verify-off\n' >>"$exclude"
  fi
}

# herdr's sidebar and status line for squad, written into the owner's herdr config (a backup is kept)
SIDEBAR_MARK="# squad sidebar (ticket 016)"
SIDEBAR_END="# end of squad sidebar"
cmd_ui_setup() {
  local cfg="${HERDR_CONFIG_PATH:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr/config.toml}" bak tmp
  [ -f "$cfg" ] || { mkdir -p "$(dirname "$cfg")"; : >"$cfg"; }
  bak="$cfg.before-squad"; [ -e "$bak" ] || cp "$cfg" "$bak"   # the first backup is the one from before squad
  cp "$cfg" "$cfg.squad-last"
  # take out squad's earlier block (from its mark to its end mark, or to the next table that is not squad's)
  tmp=$(mktemp)
  # squad's earlier block: everything to its end mark; an older block without one: only its own lines
  awk -v m="$SIDEBAR_MARK" -v e="$SIDEBAR_END" '
    index($0, m) == 1 { skip = 1; old = 1; next }
    skip && index($0, e) == 1 { skip = 0; next }
    skip && index($0, "[ui]") == 1 { old = 0 }
    skip && old && $0 ~ /^[[:space:]]*(\[ui\.sidebar\.(agents|spaces)\]|rows[[:space:]]*=|row_gap[[:space:]]*=|#|$)/ { next }
    skip && old && $0 ~ /^[[:space:]]*\[/ { skip = 0 }
    skip && !old { next }
    !skip { print }' "$cfg" >"$tmp"
  if grep -qE '^[[:space:]]*\[[[:space:]]*ui[[:space:]]*\][[:space:]]*(#.*)?$|^[[:space:]]*\[[[:space:]]*ui\.sidebar\.(agents|spaces)[[:space:]]*\]|^[[:space:]]*ui[[:space:]]*\.' "$tmp"; then rm -f "$tmp"; die "your herdr config already has its own [ui] or sidebar settings: squad leaves them alone ($cfg)."; fi
  cat "$tmp" >"$cfg"; rm -f "$tmp"
  cat >>"$cfg" <<TOML
$SIDEBAR_MARK: who does what, who needs you; written by 'squad ui-setup' (backup: $(basename "$bak"))
[ui]
status_indicators = "symbols"
tab_bar_right = [{ type = "command", command = "$(squad_cmd | str_esc) herdr-line", interval_seconds = 10, timeout_seconds = 3 }]

[ui.sidebar.agents]
row_gap = 1
rows = [
  ["state_icon", "agent", "state_text"],
  [{ token = "\$role", bold = true, rules = [{ equals = "lead", fg = "#cba6f7" }, { equals = "dev", fg = "#89b4fa" }, { equals = "tester", fg = "#a6e3a1" }, { equals = "reviewer", fg = "#f9e2af" }, { equals = "observer", fg = "#f5c2e7" }, { equals = "planner", fg = "#b4befe" }, { equals = "critic", fg = "#fab387" }] }, "\$ticket", { token = "\$when", dim = true }],
  [{ token = "\$task", dim = true }],
]

[ui.sidebar.spaces]
rows = [
  ["state_icon", "workspace"],
  [{ token = "\$team", fg = "#a6e3a1" }],
  [{ token = "\$needs", fg = "#a6adc8", rules = [{ contains = "need you", fg = "#f38ba8", bold = true }] }, { token = "\$lock", dim = true }],
]
$SIDEBAR_END
TOML
  if ! HERDR_CONFIG_PATH="$cfg" herdr config check >/dev/null 2>&1; then cp "$cfg.squad-last" "$cfg"; die "herdr did not accept the settings; your config is back as it was."; fi
  herdr server reload-config >/dev/null 2>&1 || true
  say "herdr's sidebar and status line now show squad (backup: $bak)."
}

# the squad commands that a Codex seat runs, one a line, and the rule that lets it: squad permissions writes them, squad doctor looks for them
CODEX_SUBS="herdr git done heavy dispatch queue merge notify consult decisions report wait-owner seen push"
codex_rule() { # <command> <program> -> sub (its name for the reader) and rule
  local pat="\"$1\""; sub=$1
  # the lead's push after a merge (061): this one command, for timed runs any
  [ "$1" != push ] || { sub="timed 90 -- squad git push"; pat="\"timed\", \"90\", \"--\", \"$2\", \"git\", \"push\""; }
  rule="prefix_rule(pattern=[\"$2\", $pat], decision=\"allow\")"
}

codex_missing() { # the squad commands with no rule in Codex's file, joined by a comma; empty: none, or no codex here
  local rules="${CODEX_HOME:-$HOME/.codex}/rules/default.rules" c sub rule missing="" prog
  command -v codex >/dev/null 2>&1 || return 0
  prog=$(printf '%s' "$SQUAD_HOME/bin/squad" | str_esc)
  for c in $CODEX_SUBS; do
    codex_rule "$c" "$prog"
    grep -qxF "$rule" "$rules" 2>/dev/null || missing="$missing${missing:+, }$sub"
  done
  printf '%s' "$missing"
}

codex_note() { # a team with a Codex seat hears of a missing rule before the seat's prompt does (up, upgrade)
  local missing; case " ${S_KIND[*]} " in *" codex "*) ;; *) return 0 ;; esac
  missing=$(codex_missing)
  [ -z "$missing" ] || say "note     Codex seats will ask before these squad commands: $missing; run: squad permissions, then start the team again (a running Codex keeps the rules it started with)"
}

# squad permissions — one-time machine setup: Claude Code's status line set to
# 'squad statusline' (plan usage) unless you already have one. On a machine
# with Codex it also adds the rules so 'squad herdr', 'squad git' and
# 'squad done' never ask.
cmd_permissions() {
  local rules="${CODEX_HOME:-$HOME/.codex}/rules/default.rules"
  local c sub rule prog; prog=$(printf '%s' "$SQUAD_HOME/bin/squad" | str_esc)
  # Codex rules only on a machine that has Codex (a team may still seat it)
  command -v codex >/dev/null 2>&1 || rules=""
  [ -z "$rules" ] || mkdir -p "$(dirname "$rules")"
  for c in $CODEX_SUBS; do
    [ -n "$rules" ] || break
    codex_rule "$c" "$prog"
    if grep -qxF "$rule" "$rules" 2>/dev/null; then say "ok       Codex may run 'squad $sub' ($rules)"; continue; fi
    printf '%s\n' "$rule" >>"$rules"
    say "Added to $rules:"
    say "  $rule"
  done
  local claude_settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" current tmp
  local line='command -v squad >/dev/null 2>&1 && squad statusline 2>/dev/null || true'
  current=$(jq -r '.statusLine.command // empty' "$claude_settings" 2>/dev/null || true)
  if [ "$current" = "$line" ]; then
    say "ok       Claude status line shows plan usage"
  elif [ -n "$current" ]; then
    say "note     Claude already has a status line; left as is. For usage bars, use: squad statusline"
  else
    mkdir -p "$(dirname "$claude_settings")"
    [ -s "$claude_settings" ] || echo '{}' >"$claude_settings"
    tmp=$(mktemp)
    jq --arg c "$line" '.statusLine = {type: "command", command: $c}' "$claude_settings" >"$tmp" && cat "$tmp" >"$claude_settings"
    rm -f "$tmp"
    say "Set Claude's status line to 'squad statusline' ($claude_settings)"
  fi
}

cmd_init() {
  parse_preset_flag "$@"
  find_repo
  local conf_src
  if [ -n "$PRESET" ]; then conf_src=$(preset_path "$PRESET")
  elif [ -f "$USER_CONF" ]; then conf_src=$USER_CONF
  else conf_src=$(preset_path default); fi

  mkdir -p "$TEAM_DIR/roles" "$TEAM_DIR/reports" "$TEAM_DIR/tasks"
  say "Setting up $TEAM_DIR"
  local new_conf=0; [ -e "$TEAM_DIR/team.conf" ] || new_conf=1
  copy_if_missing "$conf_src" "$TEAM_DIR/team.conf"
  if [ "$new_conf" = 1 ] && [ -n "$PRESET" ]; then mark_preset "$TEAM_DIR/team.conf" "$PRESET"
  elif [ "$new_conf" = 1 ] && [ "$conf_src" != "$USER_CONF" ]; then mark_preset "$TEAM_DIR/team.conf" default; fi
  # a new team.conf with an empty 'setup' line gets the repo's install command
  local detected; detected=$(detect_setup)
  if [ "$new_conf" = 1 ] && [ -n "$detected" ] && grep -qE '^setup[[:space:]]*$' "$TEAM_DIR/team.conf"; then
    local tmp; tmp=$(mktemp)
    awk -v cmd="$detected" '/^setup[[:space:]]*$/ && !done {print "setup " cmd; done=1; next} {print}' "$TEAM_DIR/team.conf" >"$tmp" \
      && cat "$tmp" >"$TEAM_DIR/team.conf"; rm -f "$tmp"
    say "  setup    $detected (detected; change it in .team/team.conf)"
  fi
  copy_if_missing "$TEMPLATES/SPEC.md" "$TEAM_DIR/SPEC.md"
  copy_if_missing "$TEMPLATES/TASKS.md" "$TEAM_DIR/TASKS.md"
  copy_if_missing "$TEMPLATES/GOAL.md" "$TEAM_DIR/GOAL.md"
  copy_if_missing "$TEMPLATES/DECISIONS.md" "$TEAM_DIR/DECISIONS.md"
  copy_if_missing "$TEMPLATES/LESSONS.md" "$TEAM_DIR/LESSONS.md"
  mutex "$TEAM_DIR/.feedback.lock"   # the same lock as squad feedback: never copy over a saved entry
  copy_if_missing "$TEMPLATES/FEEDBACK.md" "$TEAM_DIR/FEEDBACK.md"
  rm -f "$TEAM_DIR/.feedback.lock"
  mkdir -p "$TEAM_DIR/observer" "$TEAM_DIR/consult"

  # Keep team files out of commits without touching the tracked .gitignore.
  local exclude; exclude="$(cd "$REPO" && git rev-parse --git-common-dir)/info/exclude"
  case "$exclude" in /*) ;; *) exclude="$REPO/$exclude" ;; esac
  mkdir -p "$(dirname "$exclude")"
  grep -qxF '.team/' "$exclude" 2>/dev/null || printf '.team/\n' >>"$exclude"

  # a new team has 'plan required', also from a default of yours that update_conf leaves alone ('upgrade off', an own preset)
  [ "$new_conf" = 0 ] || grep -qE '^[[:space:]]*plan([[:space:]]|$)' "$TEAM_DIR/team.conf" || { [ -z "$(tail -c 1 "$TEAM_DIR/team.conf")" ] || echo; echo 'plan required'; } >>"$TEAM_DIR/team.conf"
  update_conf
  load_conf
  [ "$new_conf" = 0 ] || release_pin_here
  # a new team starts with a draft plan: no task starts before the planner proves it and the owner approves it
  [ "$new_conf" = 1 ] && grep -qE '^[[:space:]]*seat[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+planner([[:space:]]|$)' "$TEAM_DIR/team.conf" 2>/dev/null && [ ! -f "$TEAM_DIR/PLAN.md" ] \
    && SUBST_N=1 SUBST_F1="{{GOAL}}" SUBST_T1="(the goal: squad plan \"<goal>\")" subst "$TEMPLATES/PLAN.md" >"$TEAM_DIR/PLAN.md"
  # Protocol and roles belong to the tool: refresh them so upgrades take effect.
  render_team_files
  say "  updated  .team/PROTOCOL.md, .team/roles/ and .team/tasks/_TEMPLATE.md"
  write_roster
  say ""
  say "Team of $(seat_count) seats defined in .team/team.conf (from ${conf_src/#$HOME/~})."
  say "Next: write your goal in .team/GOAL.md, then run 'squad up' (from any terminal: it opens this repository's own herdr session)."
}

# ---- keeping team.conf up to date ---------------------------------------------------
# A new squad version brings new settings and seats. update_conf adds to an existing
# team.conf what its preset has and the file lacks (settings by keyword, seats by role),
# says what it added, and leaves everything that is there alone. 'upgrade off' stops it.
# The preset is the one recorded at init ("# preset: <name>"), else 'default'.
conf_preset() { sed -n 's/^# preset: *\([A-Za-z0-9_-]*\).*/\1/p' "$1" 2>/dev/null | head -1; }

mark_preset() { # <conf> <name>: record the preset a team.conf came from (atomic rename)
  local tmp="$1.tmp.$$"
  { printf '# preset: %s\n' "$2"; grep -v '^# preset:' "$1" || true; } >"$tmp" && mv "$tmp" "$1"
}

update_conf() { # the whole read, decide and write runs under one mutex
  [ -f "$TEAM_DIR/team.conf" ] || return 0
  local rc=0
  mutex "$TEAM_DIR/.conf.lock"
  update_conf_locked || rc=$?
  rm -f "$TEAM_DIR/.conf.lock" 2>/dev/null || true
  return "$rc"
}

update_conf_locked() {
  local conf="$TEAM_DIR/team.conf" preset src key rest line role devs adds="" tmp n
  grep -qE '^[[:space:]]*upgrade[[:space:]]+off([[:space:]]|#|$)' "$conf" && return 0
  preset=$(conf_preset "$conf")
  if [ -z "$preset" ]; then
    # an older team.conf has no mark: judge by its seats (one dev and no reviewer: small; five or more devs: large)
    local nd nr; nd=$(grep -cE '^[[:space:]]*seat[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+dev([[:space:]]|$)' "$conf" || true)
    nr=$(grep -cE '^[[:space:]]*seat[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+reviewer([[:space:]]|$)' "$conf" || true)
    if [ "$nd" -le 1 ] && [ "$nr" = 0 ]; then preset=small; elif [ "$nd" -ge 5 ]; then preset=large; else preset=default; fi
    mark_preset "$conf" "$preset"
    say "  note     team.conf had no preset mark; squad takes it as '$preset' (from its seats) and wrote '# preset: $preset' at the top. Change that line to choose another."
  fi
  src="$PRESETS/$preset.conf"
  [ -f "$src" ] || { say "  note     team.conf names preset '$preset', which squad does not have: not updated."; return 0; }
  # settings: each keyword of the preset that team.conf does not have
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%%#*}
    read -r key rest <<<"$line" || true
    case "${key:-}" in ""|seat) continue ;; esac
    grep -qE "^[[:space:]]*$key([[:space:]]|$)" "$conf" && continue
    [ "$key" != rounds ] || ! grep -qE '^[[:space:]]*round_limit([[:space:]]|$)' "$conf" || continue   # the same setting under its other name
    [ "$key" = setup ] && [ -z "$rest" ] && rest=$(detect_setup)
    [ "$key" != plan ] || rest=optional   # a team that already works is not stopped
    adds="$adds$key${rest:+ $rest}"$'\n'
  done <"$src"
  # seats: each role of the preset that team.conf has no seat for
  devs=$(awk '$1 == "seat" && $4 == "dev" { d = d (d ? "," : "") $2 } END { print d }' "$conf")
  for role in tester reviewer observer planner critic; do
    awk -v r="$role" '$1 == "seat" && $4 == r { f = 1 } END { exit !f }' "$conf" && continue
    line=$(awk -v r="$role" '$1 == "seat" && $4 == r { print; exit }' "$src")
    [ -n "$line" ] || continue
    if awk -v n="$(awk '{print $2}' <<<"$line")" '$1 == "seat" && $2 == n { f = 1 } END { exit !f }' "$conf"; then
      say "  note     preset seat '$(awk '{print $2}' <<<"$line")' not added: team.conf already has a seat with that name."
      continue
    fi
    if [ "$role" = reviewer ]; then
      [ -n "$devs" ] || continue
      line=$(awk -v d="$devs" '{ $5 = d; print }' <<<"$line")
    fi
    adds="$adds$line"$'\n'
  done
  # seats that must never wait on a prompt: a Codex reviewer gets -a never (an action that needs
  # approval is refused, not asked: openai/codex mcp_tool_call.rs), a Claude observer gets dontAsk
  local fixed
  local seatfix='
    { c = index($0, "#"); code = c ? substr($0, 1, c - 1) : $0; com = c ? substr($0, c) : ""; sub(/[[:space:]]+$/, "", code); sub(/^[[:space:]]+/, "", code)
      split(code, f, /[[:space:]]+/); add = ""
      # a seat that already bypasses approvals is left alone: codex refuses -a together with the bypass flag
      if (f[1] == "seat" && f[3] == "codex" && (f[4] == "reviewer" || f[4] == "critic") && (" " code " ") !~ / (-a|--ask-for-approval|--dangerously-bypass-approvals-and-sandbox|--yolo)[ =]/) add = "-a never"
      if (f[1] == "seat" && f[3] == "claude" && f[4] == "observer" && (" " code " ") !~ / (--permission-mode|--dangerously-skip-permissions)[ =]/) add = "--permission-mode dontAsk" }'
  fixed=$(awk "$seatfix"' add != "" { print f[2] ": " add }' "$conf")
  if [ -n "$fixed" ]; then
    tmp="$conf.tmp.$$"
    awk "$seatfix"' { if (add != "") print code " " add (com != "" ? "  " com : ""); else print }' "$conf" >"$tmp" && mv "$tmp" "$conf"
    say "  updated  .team/team.conf: seats that must never wait on a prompt:"
    printf '%s\n' "$fixed" | sed 's/^/             /'
  fi
  [ -n "$adds" ] || return 0
  tmp="$conf.tmp.$$"
  { cat "$conf"; printf '\n# added by squad update-conf on %s (preset %s)\n%s' "$(date '+%Y-%m-%d %H:%M')" "$preset" "$adds"; } >"$tmp" && mv "$tmp" "$conf"
  n=$(printf '%s' "$adds" | grep -c .)
  say "  updated  .team/team.conf: $n line(s) added from preset '$preset' (put 'upgrade off' in it to stop this):"
  printf '%s' "$adds" | sed 's/^/             /'
}

cmd_update_conf() {
  find_repo
  [ -f "$TEAM_DIR/team.conf" ] || die "no .team/team.conf here. Run 'squad init' first."
  local before; before=$(cksum <"$TEAM_DIR/team.conf")
  update_conf
  [ "$before" != "$(cksum <"$TEAM_DIR/team.conf")" ] || say "team.conf has every setting and seat of its preset: nothing to add."
  load_conf
}

cmd_new() {
  [ $# -ge 1 ] || die "usage: squad new <dir> [--preset NAME]"
  local dir=$1; shift
  need git ""
  [ ! -e "$dir" ] || die "'$dir' already exists. Use 'squad init' inside it instead."
  mkdir -p "$dir"
  ( cd "$dir"
    git init -q
    git commit -q --allow-empty -m "Initial commit" \
      || die "git could not create the first commit (set user.name and user.email)."
    cmd_init "$@" )
  say ""
  say "Project created in $dir. Then:  cd $dir && squad up"
}

cmd_config() {
  parse_preset_flag "$@"
  if [ -n "$PRESET" ] || [ ! -f "$USER_CONF" ]; then
    mkdir -p "$(dirname "$USER_CONF")"
    cp "$(preset_path "${PRESET:-default}")" "$USER_CONF"
    mark_preset "$USER_CONF" "${PRESET:-default}"
    say "Wrote your default team from the '${PRESET:-default}' preset."
  fi
  say "Your default team: $USER_CONF"
  say "Edit it to change the seats every new 'squad init' starts with."
}

cmd_presets() {
  local f
  for f in "$PRESETS"/*.conf; do
    printf '%-10s %s\n' "$(basename "$f" .conf)" "$(grep -c '^seat ' "$f") seats"
  done
}

# ---- doctor ------------------------------------------------------------------

cmd_doctor() {
  local ok=0 tool i n kinds=""
  for tool in git jq herdr; do
    if command -v "$tool" >/dev/null 2>&1; then say "ok       $tool"; else say "MISSING  $tool"; ok=1; fi
  done
  if git rev-parse --git-dir >/dev/null 2>&1; then
    find_repo
    if [ -f "$TEAM_DIR/team.conf" ]; then
      load_conf; n=$(seat_count)
      for ((i = 0; i < n; i++)); do
        case " $kinds " in *" ${S_KIND[$i]} "*) continue ;; esac
        kinds="$kinds ${S_KIND[$i]}"
        if command -v "${S_KIND[$i]}" >/dev/null 2>&1; then say "ok       ${S_KIND[$i]} (agent)"
        else say "MISSING  ${S_KIND[$i]} (agent used in team.conf; if its command has another name, ignore this)"; ok=1; fi
      done
    else
      say "note     no .team/team.conf here yet (run 'squad init')"
    fi
  fi
  if command -v codex >/dev/null 2>&1; then
    local missing; missing=$(codex_missing)
    if [ -z "$missing" ]; then
      say "ok       codex may run the squad commands of its seats without asking (squad candidate, squad plan, squad nightly and any other squad timed ask)"
    else
      say "note     Codex seats will ask before these squad commands: $missing; run: squad permissions, then start the team again (a running Codex keeps the rules it started with)"
    fi
  fi
  # Codex shows an "Update available" dialog on start that blocks a seat
  if command -v codex >/dev/null 2>&1; then
    local codex_conf="${CODEX_HOME:-$HOME/.codex}/config.toml"
    if grep -Eq '^check_for_update_on_startup *= *false' "$codex_conf" 2>/dev/null; then
      say "ok       codex update check off (no update dialog blocking seats)"
    else
      say "note     codex may show an update dialog that blocks a seat on start; to avoid it add"
      say "         check_for_update_on_startup = false   to $codex_conf"
    fi
  fi
  if [ "${HERDR_ENV:-}" = 1 ]; then say "ok       running inside herdr"; else say "note     not inside herdr ('squad up' opens this repository's own herdr session)"; fi
  return $ok
}
