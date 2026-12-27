
# ==== dispatch: a task to a seat =====================================================================

# ---- squad dispatch: clear a seat, give it a task, confirm it started ---------
# squad dispatch <seat> <task> [--escalate] [--reassign] [--contract | text...]
# The lead's one command for every hand-out. Replaces "send the clear, sleep,
# send the task, read the pane": a seat that got "/clearTask …" never started.
DISPATCH_WAIT=${SQUAD_DISPATCH_WAIT:-60}

tell_lead() { # <text>: squad's own message to the lead. False: not sent (SEAT_TABLE does not allow it now, or the lead is not reachable); the caller sends it at a later tick
  seat_send message "$LEAD" "$1" 2>/dev/null
}
lead_line() { # <text>: tell the lead now; a line that is not sent is kept, and the watch sends it when the lead is free (lead_lines_tick). False: kept
  tell_lead "$1" && return 0
  lead_keep "$1"
  return 1
}
lead_keep() { mkdir -p "$TEAM_DIR/observer/.lead-lines" && put "$TEAM_DIR/observer/.lead-lines/$(date +%s)-$$-$RANDOM" "$1"; }

review_file() { # <task> <round> <seat> -> the report of the seat's next review: no review is written over, and no file that another seat was given (two reviewers of one round)
  local f=$2 p o
  while :; do
    p="$TEAM_DIR/reports/$1-review-$f.md"
    if [ ! -e "$p" ]; then
      for o in "$TEAM_DIR"/seats/*.review; do [ "$o" != "$TEAM_DIR/seats/$3.review" ] && grep -qxF -- "$1 $p" "$o" 2>/dev/null && p=""; done
      [ -z "$p" ] || break
    fi
    f=$((f + 1))
  done
  printf '%s\n' "$p"
}
default_task_line() { # <role> <task> <round> [<seat>]
  case "$1" in
    dev) local sb; sb=$(awk -v t="$2" -v once="$TEST_ONCE" "$LEDGER_AWK"'D ~ / / && E ~ /^(PASS|FAIL)$/ { v[K ""] = E }
             D ~ / / && K == t && E ~ /^(SENT_BACK|APPROVE|CHANGES|PASS|FAIL|MERGE)$/ { l = $0; x = arg("from"); if (once == "on" && E == "SENT_BACK" && (x in v) && v[x] == "PASS") l = "passed " x } END { print l }' "$TEAM_DIR/events.log" 2>/dev/null || true)
         # sent back from a candidate: the newest review is the APPROVE, so the line names the candidate and its step log
         if [[ "$sb" == "passed "* ]]; then echo "$2 was sent back by the lead from ${sb#passed }, which passed its test: ask the lead which row is wrong, fix it, update your report."
         elif [[ "$sb" == *" $2 SENT_BACK from="* ]]; then sb=${sb#* SENT_BACK from=}; local rp="$TEAM_DIR/reports/$2-test.md" rows=""
           if [ "$TEST_ONCE" = on ] && [ -f "$rp" ]; then rows=" Read also the rows that are not pass in $rp, if it is about ${sb%% *}."; fi   # the step can have failed for the other task
           if [[ "$sb" == *" log="*,/* ]]; then sb="${sb%% *} ${sb#* log=}"; echo "$2 was sent back: its candidate ${sb%% *} failed. Read the logs of the steps that failed, ${sb//,\//, /}, fix what they show, update your report.$rows"
           elif [[ "$sb" == *" log="* ]]; then echo "$2 was sent back: its candidate ${sb%% *} failed. Read the log of the step that failed, ${sb#* log=}, fix what it shows, update your report.$rows"
           elif [ -n "$rows" ]; then echo "$2 was sent back: its candidate ${sb%% *} failed. No failed step is on record: if $rp is about ${sb%% *}, read its rows that are not pass; else, or when each row passed, ask the lead what failed. Fix it, update your report."
           else echo "$2 was sent back: its candidate ${sb%% *} failed. No failed step is on record: ask the lead what failed, fix it, update your report."; fi
         elif [ "$3" -gt 1 ] || [ -f "$TEAM_DIR/reports/$2-test.md" ]; then echo "$2 needs changes. Read the newest review in $TEAM_DIR/reports/$2-review-*.md (and $TEAM_DIR/reports/$2-test.md if it failed), fix every finding, update your report."
         else echo "Task $2 is yours. Read $TEAM_DIR/tasks/$2.md and follow your role file."; fi ;;
    tester) echo "Test task $2. Read $TEAM_DIR/tasks/$2.md and follow your role file." ;;
    reviewer) echo "Review task $2, round $3. Read $TEAM_DIR/tasks/$2.md, follow your role file, and write your review to $(review_file "$2" "$3" "${4:-}")." ;;
    *) echo "Task $2: read $TEAM_DIR/tasks/$2.md." ;;
  esac
}

skill_line() { # <seat index> <task> <text> -> what to type before it: team.conf's seat_skill for this role and case, or nothing. A skill that is typed needs no Skill tool.
  local role=${S_ROLE[$1]} kind=${S_KIND[$1]} when=task name mark home d
  if [ -z "$SEAT_SKILLS" ] || [[ "$3" == [/$]* ]] || [[ "$3" != *[!$' \t\n\r\f\v']* ]]; then return 0; fi   # (a blank text: the skill alone would look like a task that started)
  d="$TEAM_DIR/events.log"; [ -f "$d" ] || d=/dev/null
  # fix: a FAIL or SENT_BACK that no DONE or PASS followed yet: a reviewer's verdict does not end it
  [ "$role" != dev ] || when=$(awk -v t="$2" "$LEDGER_AWK"'D ~ / / && K == t { if (E ~ /^(SENT_BACK|FAIL)$/) f = 1; else if (E ~ /^(DONE|PASS|MERGE)$/) f = 0
    if (E ~ /^(SENT_BACK|APPROVE|CHANGES|PASS|FAIL|MERGE)$/) v = 1 } END { print (f ? "fix" : v ? "-" : "task") }' "$d")
  name=$(awk -v r="$role" -v w="$when" '$1 == r && $2 == w { n = $3 } END { print n }' <<<"$SEAT_SKILLS")
  case "$kind" in claude) mark=/ home=.claude ;; codex) mark='$' home=.agents ;; *) name="" ;; esac
  [ -n "$name" ] || return 0
  for d in "$(seat_cwd "$1")/$home" "$([ "$kind" = claude ] && [ -n "${CLAUDE_CONFIG_DIR:-}" ] && echo "$CLAUDE_CONFIG_DIR" || echo "$HOME/$home")"; do
    [ ! -f "$d/skills/$name/SKILL.md" ] || { printf '%s' "$mark$name "; return 0; }
  done
  echo "squad dispatch: ${S_NAME[$1]} has no skill '$name' (seat_skill in team.conf): it gets the plain task line." >&2
}

REASSIGN_FROM=""

cmd_dispatch() {
  find_repo; load_conf
  local rfile="" seat=${1:-} task=${2:-} escalate=0 reassign=0 started=0 i role kind clear text round deferred=0 a contract=0
  # a queued delivery runs without --reassign: the move is logged once, when this call is accepted (REASSIGN_FROM)
  local -a orig=(); for a in "$@"; do [ "$a" = --reassign ] || orig+=("$a"); done
  REASSIGN_FROM=""
  local since; since=${SQUAD_DISPATCH_SINCE:-$(events_count)}   # a withdrawal after this line of events.log stops the dispatch, also during its waits
  [ -n "$seat" ] && [ -n "$task" ] || die "usage: squad dispatch <seat> <task> [--escalate] [--reassign] [text...]"
  valid_task "$task"
  shift 2
  while :; do case "${1:-}" in --escalate) escalate=1; shift ;; --reassign) reassign=1; shift ;; *) break ;; esac; done
  i=$(seat_index "$seat") || die "no seat named '$seat' in this team."
  role=${S_ROLE[$i]}; kind=${S_KIND[$i]}
  [ "$seat" != "$LEAD" ] || die "the lead does not dispatch to itself."
  dispatch_free "$seat" "$task" 999999999 0 "$reassign" || dispatch_refused   # a first look (no event is after that line), for the message: dispatch_accept and dispatch_line decide
  # the gate holds a task's first start; a task already under way (its test, review, a fix) goes on
  # (started = real work on it: a run, a report, a verdict; a dispatch that failed does not count,
  # and a run only after a dispatch: anyone can run a test under a task's id)
  awk -v t="$task" "$LEDGER_AWK"'K == t && E == "DISPATCH" { h = 1 }
    K == t && (E ~ /^(DONE|PASS|FAIL|APPROVE|CHANGES|BLOCKED|CONTRACT|DONE-FOR-SWITCH)$/ || (h && E ~ /^HEAVY_(START|END)$/)) { f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null && started=1
  [ "$started" = 1 ] || task_guards "$role" DISPATCH "$task"
  round=$(review_round "$task")
  # the round limit: a later round is refused; the owner is told once per task and limit (027)
  # (not a task whose newest verdict of the lead is APPROVE: it goes back to its dev when its candidate fails)
  local lv; lv=$(lead_verdict "$task")
  if [ "$round" -gt "$REVIEW_ROUNDS" ] && [ "${lv%% *}" != APPROVE ]; then
    if ! grep -qE " $task ROUND_LIMIT .*limit=$REVIEW_ROUNDS\$" "$TEAM_DIR/events.log" 2>/dev/null; then
      log_event "$seat" "$task" ROUND_LIMIT "round=$round limit=$REVIEW_ROUNDS"
      v_notify "squad: $task reached the round limit" "Round $round, the limit is $REVIEW_ROUNDS. Reviews: $(cd "$TEAM_DIR/reports" && echo "$task"-review-*.md) in $TEAM_DIR/reports. More rounds: round_limit in team.conf."
    fi
    die "$task is at round $round: the round limit is $REVIEW_ROUNDS. Not sent. Stop the task and bring it to $OWNER_NAME with its reviews ($TEAM_DIR/reports/$task-review-*.md)."
  fi
  # the contract comes first: a dev starts only on a table the tester agreed
  # (only a task's first hand-out: a task already under way, for example from an older squad, goes on)
  if [ "$role" = dev ] && has_role tester && [ ! -f "$TEAM_DIR/reports/$task-contract.md" ] \
     && ! awk -v t="$task" -v devs=" $(dev_seats) " "$LEDGER_AWK"'
          (K "") == (t "") && index(devs, " " S " ") && E !~ /^(DISPATCH_FAILED|DISPATCH_QUEUED|DISPATCH_DROPPED|DISPATCH_LOST|DISPATCH_NOT_STARTED|CONTRACT_DEFERRED)$/ { f = 1 }
          END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null; then
    # the tester busy in a run (a candidate takes 45 min): the dev starts on the brief, the contract follows (observer S-47)
    local tst; tst=$(first_role tester)
    if [ "${SQUAD_CONTRACT_DEFERRED:-0}" = 1 ] || [ "$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$tst")" = working ]; then
      deferred=1
    else
      die "no contract for $task yet: send the tester 'squad dispatch <tester> $task --contract' first ($TEAM_DIR/reports/$task-contract.md)."
    fi
  fi
  if [ "${1:-}" = --contract ]; then
    [ "$role" = tester ] || die "--contract goes to the tester."
    shift; text="Contract for task $task: read $TEAM_DIR/tasks/$task.md and follow 'The contract' in your role file."; contract=1
  else
    text="$*"; [ -n "$text" ] || text=$(default_task_line "$role" "$task" "$round" "$seat")
    [ "$role" != reviewer ] || rfile=$(review_file "$task" "$round" "$seat")
    [ $# = 0 ] || [ "$role" != reviewer ] || text="$text (Follow your role file, and write your review to $rfile.)"
    text="$(skill_line "$i" "$task" "$text")$text"
  fi
  [ "$deferred" = 0 ] || text="$text The contract is not written yet: the tester is in a run. Start on the brief; the tester's contract notes come to you as a RULE line."
  # a direct dispatch holds the seat's delivery lock, as a waiter does, until the seat has started: two at once for one
  # seat would both clear it and both type
  local locked=0
  if [ "${SQUAD_DISPATCH_QUEUED:-0}" != 1 ]; then
    mkdir -p "$TEAM_DIR/seats"; QUEUE_LOCK="$TEAM_DIR/seats/$seat.dispatching"
    if ! queue_lock_held "$seat" && ln -s $$ "$QUEUE_LOCK" 2>/dev/null; then locked=1; trap queue_unlock EXIT; fi
  fi
  # a busy seat: the task waits for it and is sent when it is free (observer S-39); the call returns at once
  if [ "${SQUAD_DISPATCH_QUEUED:-0}" != 1 ] && { [ "$locked" = 0 ] || [ "$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$seat")" = working ] || seat_busy "$seat" || queue_pending "$seat"; }; then
    SEAT_NOW=busy; SQUAD_CONTRACT_DEFERRED=$deferred dispatch_queue "$seat" "$task" "${orig[@]}"
    return 0
  fi
  # a seat that shows a dialog or its usage limit gets nothing typed, not the clear and not the task (the trial of 21 Nov
  # 2026: a "/clear" answered a seat's question): the task waits in the queue; a queued delivery goes back to its waiter (exit 75)
  stop_withdrawn() { # withdrawn during the waits of this dispatch: it ends here, and nothing is queued again
    request_withdrawn "$task" "$since" "$seat" "$contract" || return 0
    [ "${SQUAD_DISPATCH_QUEUED:-0}" = 1 ] || die "not sent: $task, $WITHDRAWN_WHY meanwhile."
    log_event "$seat" "$task" DISPATCH_DROPPED "$WITHDRAWN_WHY$(contract_tag "$contract")"; exit 0
  }
  held() { # SEAT_TABLE said no (SEAT_NOW): true when the task waits for the seat; false for the caller's own answer
    stop_withdrawn
    case "$SEAT_NOW:${SQUAD_DISPATCH_QUEUED:-0}" in dialog:1|limit:1|busy:1|unknown:1) exit 75 ;; dialog:*|limit:*|busy:*) ;; *) return 1 ;; esac
    SQUAD_CONTRACT_DEFERRED=$deferred dispatch_queue "$seat" "$task" "${orig[@]}"
  }
  if [ "${SQUAD_DISPATCH_QUEUED:-0}" != 1 ]; then   # a queued delivery has its DISPATCH_QUEUED line
    INTENT=$(proc_id $$)
    transact dispatch_accept "$seat" "$task" "$since" "$contract" "$reassign" send || dispatch_refused
    intent_lost() { log_event "$seat" "$task" DISPATCH_FAILED "id=$INTENT intent=ended $1$(contract_tag "$contract")"; }
    ON_DIE=intent_lost
  fi
  clear=$(clear_cmd "$kind")
  if [ "$clear" != "-" ]; then
    seat_send command "$seat" "$clear" || { if held; then return 0; fi; die "could not reach $seat ($SEAT_NOW)."; }
    sleep "${SQUAD_MODEL_WAIT:-2}"
    if ! wait_for_state "$seat" "$DISPATCH_WAIT" idle "done"; then
      stop_withdrawn
      # a dialog opened after the clear: the task waits for its answer, it has not failed
      if ! seat_may_type command "$seat" && held; then return 0; fi
      die "$seat did not come back to idle after $clear ($SEAT_NOW; see its pane)."
    fi
  fi
  # model: a fix round from round 4 on runs one tier higher; every other task runs the seat's own model
  local model="" mark="$TEAM_DIR/seats/$seat.escalated"
  if [ "$kind" = claude ]; then
    # the seat's own model is known only from its arguments: without one, no escalation (it could not be undone)
    if [ "$escalate" = 1 ] && [ -n "$ESCALATE_MODEL" ] && [ -n "$(seat_model_arg "$i")" ]; then model=$ESCALATE_MODEL; mkdir -p "$TEAM_DIR/seats"; : >"$mark"
    elif [ "$escalate" = 1 ]; then say "squad dispatch: no --escalate for $seat (no escalate_model, or no --model in its seat line)."
    elif [ -f "$mark" ]; then model=$(seat_model_arg "$i"); fi
    if [ -n "$model" ]; then
      if seat_send command "$seat" "/model $model"; then [ "$escalate" = 1 ] || rm -f "$mark"
      elif held; then return 0
      else model=""; fi   # refused: its model stays, and so does the mark
      sleep "${SQUAD_MODEL_WAIT:-2}"; wait_for_state "$seat" "$DISPATCH_WAIT" idle "done" || true
    fi
  fi
  # the seat must be at its own prompt, with no menu open (Gas Town: WaitForRuntimeReady)
  wait_ready "$seat" "$kind" "$DISPATCH_WAIT" || true
  if [ "${SQUAD_DISPATCH_QUEUED:-0}" != 1 ] && [ "$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$seat")" = working ]; then
    stop_withdrawn; SEAT_NOW=busy; SQUAD_CONTRACT_DEFERRED=$deferred dispatch_queue "$seat" "$task" "${orig[@]}"; return 0
  fi
  # logged before the task is sent: a fast seat's report can never come before its dispatch
  [ "$started" = 1 ] || task_guards "$role" DISPATCH "$task"   # again: the plan may have changed during the waits above
  local tag rc tries=$((DISPATCH_WAIT < 5 ? DISPATCH_WAIT : 5)); tag=$(usage_tag)
  dispatch_line() {   # in transact: a withdrawal (cmd_done) is before it, and stops it, or after it
    dispatch_free "$seat" "$task" "$since" "$contract" "$reassign" || return 1
    reassign_commit "$seat" "$task"; rm -f "$TEAM_DIR/seats/$seat.note"
    [ "$role" != reviewer ] || put "$TEAM_DIR/seats/$seat.review" "$task $rfile"   # its verdict reads this report
    log_event "$seat" "$task" DISPATCH "$([ "$contract" = 1 ] && printf 'contract=1 ')round=$round${model:+ model=$model} $tag${INTENT:+ id=$INTENT}" || return 1
    ON_DIE=""
  }
  # one look decides, logs and sends; a screen that is being drawn, or one failed answer of herdr, is asked again, 5 times at most
  while :; do
    rc=0; SEAT_SENDING="transact dispatch_line" seat_send task "$seat" "$text" || rc=$?
    case "$rc" in 2|3) stop_withdrawn ;; esac
    [ "$rc" != 3 ] || dispatch_refused
    case "$rc:$SEAT_NOW" in 2:starting|2:unknown) [ "$tries" -gt 0 ] || break; tries=$((tries - 1)); sleep 1 ;; *) break ;; esac
  done
  if [ "$rc" = 2 ]; then
    if held; then return 0; fi
    log_event "$seat" "$task" DISPATCH_FAILED "not at its prompt ($SEAT_NOW)$(contract_tag "$contract")"; die "$seat is not at its prompt (a menu, a dialog or its start screen). Read its pane: squad herdr agent read $seat --source visible"
  fi
  [ "$rc" = 0 ] || { log_event "$seat" "$task" DISPATCH_FAILED "could not send ($SEAT_NOW)$(contract_tag "$contract")"; die "could not send the task to $seat ($SEAT_NOW)."; }
  # started = the pane shows a running turn, or the task left the input line (Gas Town: submit_verify.go)
  if ! wait_started "$seat" "$text" "$DISPATCH_WAIT"; then
    log_event "$seat" "$task" DISPATCH_NOT_STARTED "no running turn in ${DISPATCH_WAIT}s$(contract_tag "$contract")"
    die "$seat did not start on $task within ${DISPATCH_WAIT}s ($(seat_now "$seat")). Read its pane: squad herdr agent read $seat --source visible"
  fi
  say "$seat started on $task (round $round${model:+, $model})."
  ui_sync >/dev/null 2>&1 || true   # its sidebar entry now, not at the strip's next tick
  if [ "$deferred" = 1 ]; then   # the contract follows: queued for the tester, sent when its run ends
    log_event "$seat" "$task" CONTRACT_DEFERRED "the tester was in a run"
    local tq; tq=$(first_role tester)
    # a contract request already waiting, being sent, or sent since this dispatch began (or the contract written): no second one
    if [ -f "$TEAM_DIR/reports/$task-contract.md" ] || awk -v s="$tq" -v t="$task" -v l="$LEAD" -v n="$since" "$LEDGER_AWK$LEDGER_INTENTS"'D ~ / / && S == l && K == t && E == "WITHDRAWN" { q = 0 } D ~ / / && S == s && K == t { if (E == "DISPATCH_QUEUED") q = 1; else if (E == "DISPATCH") q = (NR > n && arg("contract") == 1); else if (E ~ /^DISPATCH_(DROPPED|FAILED|LOST|NOT_STARTED)$/) q = 0 } END { for (x in sending) if ((x in asks) && sending[x] == s " " t) q = 1; exit !q }' "$TEAM_DIR/events.log" 2>/dev/null; then :
    elif ! ( SQUAD_DISPATCH_SINCE=$since SQUAD_DISPATCH_QUEUED=0 SQUAD_CONTRACT_DEFERRED=0 "$SQUAD_HOME/bin/squad" dispatch "$(first_role tester)" "$task" --contract ) >/dev/null 2>&1 && ! request_withdrawn "$task" "$since" "$tq" 1; then
      log_event "$tq" "$task" DISPATCH_LOST "the contract that squad sends itself was not sent contract=1"   # the next one is the lead's (owner_wait_tick)
      say "squad dispatch: the contract for $task could not be sent to $(first_role tester); send it: squad dispatch $(first_role tester) $task --contract"
      lead_line "[squad] the contract for $task was not sent to $(first_role tester): send it again (squad dispatch $(first_role tester) $task --contract)." || true
    fi
  fi
}
