
# ==== answer: a rule for the seats at work, and what a seat reports ==================================

# ---- squad notify: tell the seats at work that a rule changed ---------------
# squad notify "<file and section>" "<the new rule in one sentence>"
cmd_notify() {
  find_repo; load_conf
  [ $# -ge 2 ] || die "usage: squad notify \"<file and section>\" \"<the new rule in one sentence>\""
  local where=$1 rule=$2 seat open ag n=0 skipped="" left="" rc
  open=$(open_tasks | awk '{ printf " %s ", $1 }'); ag=$(herdr_team agent list 2>/dev/null | jq -ce 'select(.result.agents | type == "array")' 2>/dev/null) || ag=""
  while read -r seat; do   # also a seat that left team.conf with a task open. A seat at work has an open task, a run, a place in the heavy queue, or a turn that runs (on a task it reported BLOCKED); a pane that takes no text now, or no answer of herdr: squad cannot tell, and tries it
    [ "$seat" != "$LEAD" ] || continue
    case "$open" in *" $seat "*) ;; *) if [ -n "$ag" ] && [ "$(seat_state "$ag" "$seat" 2>/dev/null)" != working ] && { ! seat_busy "$seat" || [ "$BUSY_WHY" = "background work of its open task" ]; } && { [ "$(seat_state "$ag" "$seat" 2>/dev/null)" = off ] || seat_may_type message "$seat" "$ag"; }; then left="$left $seat"; continue; fi ;; esac
    rc=0; seat_send message "$seat" "[squad] Rule changed at $(date +%H:%M) in $where: $rule (Finish your current step, then follow it.)" || rc=$?
    case "$rc" in 0) n=$((n + 1)) ;; 2) skipped="$skipped $seat ($SEAT_NOW)" ;; *) skipped="$skipped $seat (herdr refused the message)" ;; esac   # 2: nothing is typed into a seat that shows a dialog or its limit
  done < <({ printf '%s\n' "${S_NAME[@]}"; tr ' ' '\n' <<<"$open"; } | awk 'NF && !s[$0]++')
  log_event "$LEAD" - RULE "$where: $rule"
  say "told $n seat(s) at work."
  [ -z "$left" ] || say "not told, no open task and no run:$left"
  [ -z "$skipped" ] || say "not told (nothing may be typed into the pane now):$skipped. Send the rule again when they are free: squad notify."
}

# squad done <seat> <task> <status> — a worker's last step: tell the lead it
# finished, even while the lead is busy (herdr queues the message for it).
# herdr's 'agent wait' watches one agent at a time, so a lead waiting on one
# worker never noticed another one finishing; this push replaces that.
cmd_done() {
  [ $# -ge 3 ] || die "usage: squad done <seat> <task> <status>"
  local seat=$1 task=$2 status=$3 i role="" report culprit="" hint=""
  valid_task "$task"
  if [ "${4:-}" = --task ]; then culprit=${5:-}; [ -n "$culprit" ] || die "--task takes a task ID."; valid_task "$culprit"; fi
  [[ "$status" =~ ^[A-Z_]{2,20}$ ]] || die "status '$status' must be one word in capitals (DONE, BLOCKED, PASS, FAIL, APPROVE, CHANGES, CONTRACT)."
  find_repo; load_conf
  i=$(seat_index "$seat") || die "no seat named '$seat' in this team."
  role=${S_ROLE[$i]}
  [ -z "${TEAM_ROLE:-}" ] || [ "$TEAM_ROLE" = "$seat" ] || die "$TEAM_ROLE cannot report for $seat: a seat reports only as itself."
  case "$task:$status" in CANDIDATE-*:PASS|CANDIDATE-*:FAIL) [ "$role" = tester ] || die "only the tester reports a candidate's $status." ;; esac
  case "$status" in APPROVE|CHANGES) [ "$role" = lead ] || [ "$role" = reviewer ] || die "only the lead or a reviewer gives a verdict." ;; esac
  if [ -n "$culprit" ]; then   # ticket 028: the tester names the task it holds responsible for a candidate's FAIL
    case "$task:$status" in CANDIDATE-*:FAIL) ;; *) die "--task names the task that failed a candidate: squad done <tester> CANDIDATE-<n> FAIL --task <ID>." ;; esac
    grep -qxF -- "$culprit" < <(sed -n 's/^task=\([^:]*\):.*/\1/p' "$TEAM_DIR/candidates/$task" 2>/dev/null) \
      || die "$culprit is not a task of $task (its tasks: $(sed -n 's/^task=\([^:]*\):.*/\1/p' "$TEAM_DIR/candidates/$task" 2>/dev/null | tr '\n' ' '))."
    hint=$(failed_logs "$task")
    case "$hint" in *,/*) hint="; the logs of the failed steps: ${hint//,\//, /}" ;; ?*) hint="; the log of the failed step: $hint" ;; esac
    hint=" The tester names $culprit$hint. The next candidate without it: squad candidate CANDIDATE-$(candidate_next) --from $task --without $culprit."
  fi
  case "$role" in
    dev) report="$TEAM_DIR/reports/$task-dev.md" ;;
    tester) if [ "$status" = CONTRACT ]; then report="$TEAM_DIR/reports/$task-contract.md"; else report="$TEAM_DIR/reports/$task-test.md"; fi ;;
    reviewer|lead) report=$(ls -t "$TEAM_DIR/reports/$task"-review-*.md 2>/dev/null | head -1 || true)
      local rt="" rf=""; [ "$role" = lead ] || { read -r rt rf <"$TEAM_DIR/seats/$seat.review"; } 2>/dev/null || true   # its own report, not another reviewer's newer one
      [ "$rt" != "$task" ] || [ ! -f "$rf" ] || report=$rf ;;
    *) report="" ;;
  esac
  DONE_NOTE=""
  # one look at the task's commit: the one that the guard checks is the one that a verdict records
  local head=""; TASK_HEAD=$(git -C "$REPO" rev-parse -q --verify "refs/heads/task/$task" 2>/dev/null || true)
  local saw=0; [ ! -f "$TEAM_DIR/events.log" ] || saw=$(awk "$LEDGER_AWK"'END { print NR }' "$TEAM_DIR/events.log")
  task_guards "$role" "$status" "$task"
  pass_refused() { # <why>: the seat may stop here (30 Nov 2026: nobody heard of a candidate that passed), so the refusal is on record and the lead knows
    log_event "$seat" "$task" PASS_REFUSED "$1"
    if lead_line "[squad] $seat's PASS of $task was refused: $1 (Notification: first finish what you were doing. The task stays open for $seat until it reports again or you withdraw it.)"; then say "squad: $LEAD was told." >&2
    else say "squad: $LEAD could not be told now; squad watch tells it." >&2; fi
  }
  [ "$role:$status" != tester:PASS ] || ON_DIE=pass_refused
  case "$role:$status" in dev:DONE|tester:PASS) done_gate "$i" "$task" "$status" "$report" ;; esac
  ON_DIE=""
  [ "$role:$status" != dev:DONE ] || done_checks "$i" "$task"
  local build=""   # a verdict covers one exact commit of the task; a candidate's PASS one build (ticket 018)
  case "$task:$status" in CANDIDATE-*:PASS) build=$(plan_hash "$TEAM_DIR/candidates/$task" 2>/dev/null || true) ;; esac
  case "$role:$status" in lead:APPROVE|lead:CHANGES|reviewer:APPROVE|reviewer:CHANGES) head=$TASK_HEAD ;; esac
  # the tester and a reviewer: the commit their report says they checked (the branch may have moved meanwhile)
  case "$role:$status" in tester:PASS|reviewer:APPROVE|reviewer:CHANGES)
    local named raw; raw=$(tr -d '*`' <"$report" 2>/dev/null | sed -nE "s/.*(Tested|Reviewed): *(task\/)?${task//./\\.} *(@|at) *([0-9a-f]{7,40})([^0-9a-f].*)?\$/\4/p" | tail -1 || true)   # the newest one: a retest is written below
    named=""; [ -z "$raw" ] || named=$(git -C "$REPO" rev-parse -q --verify "$raw^{commit}" 2>/dev/null || true)
    local tip=$TASK_HEAD
    if [ -n "$tip" ] && [ "$named" != "$tip" ]; then
      say "squad: note — your report (${report##*/}) names $(if [ -n "$named" ]; then echo "commit ${named:0:7}"; else echo "no commit of $task"; fi), and ${tip:0:7} is the newest commit of task/$task. Write '$(if [ "$role" = tester ]; then echo Tested; else echo Reviewed; fi): task/$task @ <short sha>' with the commit you checked. When that is the newest one, run squad done again."
    fi
    head=$named ;;   # a report that names no commit is evidence for none
  esac
  [ -z "$report" ] || [ -f "$report" ] || say "squad: note — $report does not exist yet; write the report first."
  local tag; tag=$(usage_tag)   # slow: not under the lock, where a send waits for it
  local once=""; [ "$role:$status:$TEST_ONCE" != lead:APPROVE:on ] || once=" once=on seen=$saw"   # the candidate of this task has to test it; a FAIL below line <seen> came while this approval was made
  local move=""; [ "$role:$status" != lead:WITHDRAWN ] || move=transact   # against the lines of a dispatch (dispatch_accept, dispatch_line)
  $move log_event "$seat" "$task" "$status" "${report:+report=$(basename "$report")}" "$tag${DONE_UNTESTED:+ untested_rows=$DONE_UNTESTED}${head:+ head=$head}${build:+ build=$build}$once"
  [ -z "$culprit" ] || log_event "$seat" "$task" CANDIDATE_FAIL "task=$culprit"
  [ "$seat" = "$LEAD" ] && return 0
  # ticket 033: a sent-back task's fix goes to the reviewer before the next candidate (squad candidate refuses it until then)
  if [ "$role:$status" = dev:DONE ] && has_role reviewer; then
    local sb tst; sb=$(sent_back_from "$task" "$TEST_ONCE"); tst=$([ "$TEST_ONCE" = on ] || first_role tester)
    [ -z "$sb" ] || hint="$hint This task was sent back from ${sb%% *}: dispatch ${tst:+$tst, then }$(first_role reviewer) on it before the next candidate."
  fi
  # Codex injects a message that arrives mid-turn into the running turn and
  # would drop the unfinished step; told to finish first, it does (tested).
  local msg="[squad] $seat finished $task: $status${report:+ — report: $report}${DONE_NOTE:+ ($DONE_NOTE)}.$hint (Notification: first finish what you were doing, then handle this.)"
  notice_keep "$seat" "$task" "$status" "$msg"
  # herdr's answer is needed: a command that runs in a sandbox (a Codex seat that joined 'squad done' to another
  # command) cannot reach herdr (unknown), and that is neither "the lead shows a dialog" nor "the lead is free"
  local rc=0 unsent="$TEAM_DIR/observer/.notices/.unsent-$task.$seat"
  local away="not sent: $LEAD could not be reached from here (herdr refused the call or did not answer; a command that runs in a sandbox cannot reach it). The event is logged, and squad watch sends your notice to $LEAD: $msg"
  seat_send message "$LEAD" "$msg" || rc=$?
  if [ "$rc" != 0 ]; then   # nothing is typed into a lead that shows a dialog or its limit, or is being cleared: the watch sends the kept notice when it is free (notices_tick)
    : >"$unsent"
    case "$rc:$SEAT_NOW" in 2:dialog|2:limit|2:"being cleared") say "held: $LEAD $(seat_why). The event is logged, and squad watch sends your notice when $LEAD is free: $msg" ;; *) say "$away" ;; esac
    return 0
  fi
  say "told $LEAD: $msg"
}
