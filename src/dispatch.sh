
# ==== dispatch: a task to a seat, the queue, the answer of a seat =====================================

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
    dev) local sb; sb=$(awk -v t="$2" "$LEDGER_AWK"'D ~ / / && K == t && E ~ /^(SENT_BACK|APPROVE|CHANGES|PASS|FAIL|MERGE)$/ { l = $0 } END { print l }' "$TEAM_DIR/events.log" 2>/dev/null || true)
         # sent back from a candidate: the newest review is the APPROVE, so the line names the candidate and its step log
         if [[ "$sb" == *" $2 SENT_BACK from="* ]]; then sb=${sb#* SENT_BACK from=}
           if [[ "$sb" == *" log="*,/* ]]; then sb="${sb%% *} ${sb#* log=}"; echo "$2 was sent back: its candidate ${sb%% *} failed. Read the logs of the steps that failed, ${sb//,\//, /}, fix what they show, update your report."
           elif [[ "$sb" == *" log="* ]]; then echo "$2 was sent back: its candidate ${sb%% *} failed. Read the log of the step that failed, ${sb#* log=}, fix what it shows, update your report."
           elif [ "$TEST_ONCE" = on ] && [ -f "$TEAM_DIR/reports/$2-test.md" ]; then echo "$2 was sent back: its candidate ${sb%% *} failed. No failed step is on record: read the rows that failed in $TEAM_DIR/reports/$2-test.md, fix them, update your report."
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

DISPATCH_QUEUE_WAIT=${SQUAD_DISPATCH_QUEUE_WAIT:-7200}
# A seat's queue: a pending file per waiting dispatch (a candidate first, then first come, first served) and one delivery
# lock, a symlink to its owner's pid (made in one step, like the heavy lock).
queue_lock_held() { # <seat>: a queued dispatch is being delivered to it now (its owner is alive)
  local l="$TEAM_DIR/seats/$1.dispatching" p
  p=$(readlink "$l" 2>/dev/null) || return 1
  if kill -0 "$p" 2>/dev/null; then return 0; fi
  # left over from a killed owner: cleared under a claim, or two callers that saw it would delete each other's new lock
  # not $$: in a queue's waiter that is the call that started it, and it has ended
  if ln -s "$(exec sh -c 'echo "$PPID"')" "$l.break" 2>/dev/null; then
    [ "$(readlink "$l" 2>/dev/null)" != "$p" ] || rm -f "$l"
    rm -f "$l.break"; return 1
  fi
  p=$(readlink "$l.break" 2>/dev/null) || return 0
  kill -0 "$p" 2>/dev/null || rm -f "$l.break"   # killed while it cleared: the next look clears
}
queue_unlock() { [ "$(readlink "$QUEUE_LOCK" 2>/dev/null)" != $$ ] || rm -f "$QUEUE_LOCK"; }   # QUEUE_LOCK: the lock this call holds
QUEUE_LOCK=""
queue_pending() { # <seat> [<my pending file>]: another dispatch waits for this seat (ahead of mine, when given)
  local f p
  for f in "$TEAM_DIR/seats/$1.pending"/*; do
    [ -e "$f" ] || continue
    [ "$f" = "${2:-}" ] && return 1   # sorted: the files before mine are ahead of me
    p=$(cut -d- -f2 <<<"$(basename "$f")")
    if kill -0 "$p" 2>/dev/null; then return 0; fi   # a dead waiter's file stays: report_lost_requests tells the lead
  done
  return 1
}
QUEUE_MAX=20   # requests that may wait for one seat: each is a process with no time limit
queue_ahead() { # <seat> [<my pending file>] -> how many dispatches wait for this seat (ahead of mine, when given)
  local f n=0 me=${2:-}; me=${me##*/}; me=${me#*-}   # <pid>-<task>: 'squad queue' renames only what stands before it
  for f in "$TEAM_DIR/seats/$1.pending"/*; do
    f=${f##*/}; [ "${f#*-}" != "$me" ] || break
    if kill -0 "$(cut -d- -f2 <<<"$f")" 2>/dev/null; then n=$((n + 1)); fi
  done
  echo "$n"
}
queue_older() { # <seat> <my first file name without its rank> -> how many live requests came before mine, whatever their place; one that was moved counts as older
  local f n=0
  for f in "$TEAM_DIR/seats/$1.pending"/*; do
    f=${f##*/}
    if [[ "${f#?}" < "$2" && "${f#*-}" != "${2#*-}" ]] && kill -0 "$(cut -d- -f2 <<<"$f")" 2>/dev/null; then n=$((n + 1)); fi
  done
  echo "$n"
}
request_kind() { # <dispatch arguments...> -> 1 for a contract request (the option after seat, task and --escalate), else 0
  shift 2; [ "${1:-}" != --escalate ] || shift
  if [ "${1:-}" = --contract ]; then echo 1; else echo 0; fi
}

MOVE_WHY=""; MOVE_RUNS=0
INTENT=""   # the id of this process's own intent
dispatch_refused() { # ends a dispatch that may not go on; a queued delivery waits while another dispatch of its task is being sent
  [ "${SQUAD_DISPATCH_QUEUED:-0}:$MOVE_RUNS" != 1:1 ] || exit 75
  die "${MOVE_WHY:-not sent: cannot write $TEAM_DIR/events.log.}"
}
dispatch_free() { # <seat> <task> <line of events.log> <1: a contract> <1: --reassign>: may this dispatch go on? False: MOVE_WHY
  # sets REASSIGN_FROM: the dev that a move takes the task from
  local k a b h dev=0; MOVE_WHY=""; MOVE_RUNS=0; REASSIGN_FROM=""
  case " $(dev_seats) " in *" $1 "*) dev=1 ;; esac
  while read -r k a b; do
    case "$k" in
      holders)   # one dev per task (ticket 033)
        for h in $a $b; do [ "$dev" = 0 ] || [ "$h" = "$1" ] || [ -n "$REASSIGN_FROM" ] || REASSIGN_FROM=$h; done
        [ -z "$REASSIGN_FROM" ] || [ "$5" = 1 ] || MOVE_WHY="$2 is with $REASSIGN_FROM (its dispatch has no DONE or BLOCKED yet): one dev per task. Not sent. To move the task: squad dispatch $1 $2 --reassign, and tell $REASSIGN_FROM to stop." ;;
      sending) if [ "$b" != "$INTENT" ] && proc_runs "$b"; then MOVE_RUNS=1; MOVE_WHY="${MOVE_WHY:-a dispatch of $2 to $a runs now (process ${b%%-*}). Not sent. If it hangs, end that process.}"; fi ;;
      gone) MOVE_WHY="not sent: $2, $a${b:+ $b} meanwhile." ;;
      sent) MOVE_WHY="not sent: $2, sent to $1 by another dispatch meanwhile." ;;
    esac
  done <<<"$(task_state "$2" "$1" "$3" "$4")"
  [ -z "$MOVE_WHY" ]
}
dispatch_accept() { # <the arguments of dispatch_free> <send or queue>: in transact: gives the task to this dispatch
  local how="waits for $1 to be free ($SEAT_NOW)"
  dispatch_free "$@" || return 1
  # a direct move is logged with its DISPATCH: one that fails before it moves nothing
  if [ "$6" = send ]; then how="sending id=$INTENT intent=dispatch"; else reassign_commit "$1" "$2"; fi
  log_event "$1" "$2" DISPATCH_QUEUED "$([ "$4" = 1 ] && printf 'contract=1 ')$how" || return 1
  [ "$6:${INTENT:+1}" != queue:1 ] || log_event "$1" "$2" DISPATCH_QUEUED "id=$INTENT intent=ended it waits in the queue"
}

contract_tag() { printf ' contract=%s' "$1"; }   # <1: a contract>: every line that ends a dispatch says which one
# DISPATCH_FAILED and DISPATCH_NOT_STARTED: the seat was cleared, so its earlier DISPATCH ends too; DISPATCH_LOST and DISPATCH_DROPPED: a request ended before its send, and what the seat does goes on
WITHDRAWN_WHY=""
request_withdrawn() { # <task> <line of events.log> [<seat> [<1: a contract>]]: after that line the task was merged, the lead withdrew it or moved it away
  # from the seat (REASSIGNED), or, for a contract, a dev reported it DONE; WITHDRAWN_WHY says which
  WITHDRAWN_WHY=$(task_state "$1" "${3:-}" "$2" "${4:-0}" | sed -n 's/^gone //p') || true
  [ -n "$WITHDRAWN_WHY" ]
}
dispatch_queue() { # <seat> <task> <the dispatch arguments...> (SEAT_NOW: the state that holds it): wait in the background until the seat is free, then dispatch
  local seat=$1 task=$2; shift 2
  queue_unlock
  local log="$TEAM_DIR/seats/$seat.queue.log" since contract=0 a asked=${since:-}   # since of cmd_dispatch: a withdrawal during its waits counts
  contract=$(request_kind "$@")
  mkdir -p "$TEAM_DIR/seats/$seat.pending"
  since=$(events_count)   # before the QUEUED line: a DISPATCH right after it still counts
  [ "$(queue_ahead "$seat")" -lt "$QUEUE_MAX" ] || die "$QUEUE_MAX requests wait for $seat already, so $task was not queued: each is a process that waits with no time limit. squad queue $seat lists them; withdraw what is not needed (squad done $LEAD <ID> WITHDRAWN)."
  transact dispatch_accept "$seat" "$task" "${asked:-$since}" "$contract" "$reassign" queue || dispatch_refused
  { : >>"$log"; } 2>/dev/null || {   # the waiter could not start: nothing would ever send it
    log_event "$seat" "$task" DISPATCH_LOST "its waiter did not start: not sent$(contract_tag "$contract")"
    die "$task was not queued for $seat: the process that waits for the seat did not start. Send it again."; }
  (
    set +e
    case "$task" in CANDIDATE-*) rank=0 ;; *) rank=2 ;; esac   # a candidate goes before task tests and contracts (ticket 047a); 1<time> is the file of an older squad
    me=$(exec sh -c 'echo "$PPID"'); mine="$TEAM_DIR/seats/$seat.pending/$rank$(date +%s%N 2>/dev/null | tr -dc 0-9 | cut -c1-19)-$me-$task"
    printf '%s\0' "squad-request ${asked:-$since}" "$@" >"$mine"; lockd="$TEAM_DIR/seats/$seat.dispatching"   # the request, NUL-separated: after a restart the lead is told (report_lost_requests)
    place() { # my file: found by my number, because 'squad queue' moves it by renaming it. False: it is gone, or no longer names me
      local f k
      for k in 1 2 3; do   # a look at a folder in which a file is renamed at that moment can miss it
        [ ! -e "$mine" ] || return 0
        for f in "$TEAM_DIR/seats/$seat.pending"/*-"$me-$task"; do [ ! -e "$f" ] || { mine=$f; return 0; }; done
        [ "$k" = 3 ] || sleep 0.2
      done
      return 1
    }
    # a waiter stopped by a signal (a restart) keeps its file, so report_lost_requests can tell the lead
    keep=0; trap 'keep=1; exit 129' HUP; trap 'keep=1; exit 143' TERM; trap 'keep=1; exit 130' INT
    trap '[ "$keep" = 1 ] || { ! place || rm -f "$mine"; }; [ "$(readlink "$lockd" 2>/dev/null)" = "$me" ] && rm -f "$lockd"' EXIT
    sent() { # this request is done meanwhile: sent for the same purpose (a contract, or the task), or the contract written
      # a DISPATCH that ended in DISPATCH_NOT_STARTED or DISPATCH_FAILED was never sent
      [ "$contract" = 1 ] && [ -f "$TEAM_DIR/reports/$task-contract.md" ] && return 0
      tail -n +"$((since + 1))" "$TEAM_DIR/events.log" 2>/dev/null | awk -v s="$seat" -v t="$task" -v c="$contract" "$LEDGER_AWK"'
        D ~ / / && S == s && K == t && E == "DISPATCH" { k = (index($0, "contract=1") > 0) ? 1 : 0; if (k == c) ok = 1 }
        D ~ / / && S == s && K == t && (E == "DISPATCH_NOT_STARTED" || E == "DISPATCH_FAILED") && ckind(k) == c { ok = 0 }
        END { exit !ok }' 
    }
    withdrawn() { request_withdrawn "$task" "${asked:-$since}" "$seat" "$contract"; }
    # 061: a waiting task has no time limit: it ends when it is sent or withdrawn, or when its seat was gone for a whole DISPATCH_QUEUE_WAIT
    # dispatches of the same moment all saw a free place: near the limit each counts again, once all have their file
    came=${mine##*/}; came=${came#?}
    [ "$(queue_older "$seat" "$came")" -lt $((QUEUE_MAX / 2)) ] || sleep 1
    if [ "$(queue_older "$seat" "$came")" -ge "$QUEUE_MAX" ]; then
      log_event "$seat" "$task" DISPATCH_LOST "$QUEUE_MAX requests wait already: not sent$(contract_tag "$contract")"
      lead_line "[squad] $task was not queued for $seat: $QUEUE_MAX requests wait there already. When it is still needed, send it again later: squad dispatch $seat $task$([ "$contract" = 0 ] || printf ' --contract')." || true
      exit 0
    fi
    st=""; held_by=""; mute=""; n=0; noted=""; sends=""; free_at=""; told=""; gone=0; poll=${SQUAD_QUEUE_POLL:-15}; asleep=${poll%%.*}; asleep=$((300 + ${asleep:-0})); t0=$(date +%s); q0=$t0; remind=$((t0 + DISPATCH_QUEUE_WAIT))
    pause() { # not sent at this look: the first task of the queue gets the lead a reminder after each DISPATCH_QUEUE_WAIT; one that cannot be sent is tried at the next look
      local why=${held_by:-$sends}
      if [ "$n" != 0 ]; then remind=$((t0 + DISPATCH_QUEUE_WAIT))
      elif [ "$t0" -ge "$remind" ] && [ "$st" != off ]; then
        [ -n "$why" ] || [ "$st" != working ] || [ -z "$(open_tasks | awk -v s="$seat" '$1 == s')" ] || why="it works on its open task"
        # tell_lead, here and below: a line kept for later could be false when the lead reads it
        ! tell_lead "[squad] $task still waits for $seat after $(((t0 - q0) / 60)) min (${why:-its state: $st}). It stays in the queue." || remind=$((t0 + DISPATCH_QUEUE_WAIT))
      fi
      sleep "$poll"
    }
    while :; do
      t1=$(date +%s); dt=$((t1 - t0)); t0=$t1
      [ "$st" != limit ] || remind=$((remind + dt))   # a usage limit ends by itself, and the lead knows of it
      # a longer step is a sleep of the machine, in which nobody could see the seat
      if [ "$dt" -gt "$asleep" ]; then free_at=""; elif [ "$st" = off ]; then gone=$((gone + dt)); fi
      [ "$st" = off ] || gone=0
      [ -d "$TEAM_DIR" ] || exit 0   # the team is gone (deleted, or a test's folder): nothing to send to
      if ! place; then   # without its place it would wait for itself, and every later waiter behind it
        log_event "$seat" "$task" DISPATCH_LOST "its place in the queue was removed or renamed: not sent$(contract_tag "$contract")"
        lead_line "[squad] $task waits no longer for $seat: its file in the queue was removed or renamed, so it was not sent. When it is still needed, send it again: squad dispatch $seat $task$([ "$contract" = 0 ] || printf ' --contract')." || true
        exit 0
      fi
      if withdrawn; then log_event "$seat" "$task" DISPATCH_DROPPED "$WITHDRAWN_WHY$(contract_tag "$contract")"; exit 0; fi
      if sent; then log_event "$seat" "$task" DISPATCH_DROPPED "already sent or done$(contract_tag "$contract")"; exit 0; fi
      mute=""; ag=$(herdr_team agent list 2>/dev/null | jq -ce 'select(.result.agents | type == "array")' 2>/dev/null) || { ag=unreadable; mute=1; }
      st=$(seat_state "$ag" "$seat" 2>/dev/null) || st=off
      held_by=""; ! seat_busy "$seat" || { st=working; held_by=$BUSY_WHY; }   # its own heavy run, the heavy queue, or background work (ticket 024)
      [ "$st" != off ] || [ "$gone" -lt "$DISPATCH_QUEUE_WAIT" ] || break   # after this look: the seat can be back since the last one
      case "$st" in idle|done) seat_may_type command "$seat" "$ag" || st=$SEAT_NOW ;; esac   # a question (in a narrow pane herdr shows the seat idle for the whole dialog), its usage limit
      n=$(queue_ahead "$seat" "$mine"); note=""; after=${SQUAD_QUEUE_TELL:-120}; sends=""
      case "$st" in idle|done) ! queue_lock_held "$seat" || ! p=$(readlink "$lockd") || sends="process $p has its delivery lock. If ps -p $p shows a squad process that hangs, end what it started: pgrep -P $p" ;; esac
      case "$n:$st:$held_by" in   # 061: squad cannot tell what is wrong, so the lead looks
        0:working:|0:working:background*)   # a shell it left, or what herdr shows
          [ -n "$(open_tasks | awk -v s="$seat" '$1 == s')" ] || note="which has no open task but counts as busy. Read its pane: a background command that it left can hold it (ask it to stop that command), or it works on a task that it reported BLOCKED." ;;
        [1-9]*:idle:|[1-9]*:done:)   # an earlier waiter hangs, or another process got its number: the next one says so, and after each whole wait the one behind it; while a delivery runs only so
          note="which is free, but an earlier request does not move: squad queue $seat first $task puts this one in front."
          if [ -n "$sends" ]; then after=$((n * DISPATCH_QUEUE_WAIT)); note="which is free, but $sends."
          elif [ "$n" -gt 1 ]; then after=$(((n - 1) * DISPATCH_QUEUE_WAIT)); fi ;;
      esac
      if [ -n "$note" ]; then
        [ "$after $note" = "$noted" ] || { noted="$after $note"; free_at=""; told=""; }
        free_at=${free_at:-$t0}
        if [ -z "$told" ] && [ $((t0 - free_at)) -ge "$after" ]; then ! tell_lead "[squad] $task waits for $seat, $note" || told=1; fi
      elif [ "$mute:$held_by" != 1: ]; then   # no answer of herdr is no other state
        free_at=""
        case "$held_by" in ""|background*) told="" ;; esac   # its run, or its place in the lane: the lead knows the rest already
      fi
      case "$st" in
        idle|done)   # free, my turn (no earlier waiter), the delivery lock taken in one step
          if ! queue_pending "$seat" "$mine" && ! queue_lock_held "$seat" && ln -s "$me" "$lockd" 2>/dev/null; then
            if ! place || queue_pending "$seat" "$mine"; then rm -f "$lockd"; continue; fi   # moved or removed before the lock was mine ('squad queue' takes it too)
            st=$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$seat" 2>/dev/null) || st=off
            ! seat_busy "$seat" || { st=working; held_by=$BUSY_WHY; }
            if withdrawn; then log_event "$seat" "$task" DISPATCH_DROPPED "$WITHDRAWN_WHY$(contract_tag "$contract")"; exit 0; fi
            if sent; then log_event "$seat" "$task" DISPATCH_DROPPED "already sent or done$(contract_tag "$contract")"; exit 0; fi
            case "$st" in idle|done) ;; *) rm -f "$lockd"; pause; continue ;; esac
            rc=0; SQUAD_DISPATCH_QUEUED=1 SQUAD_DISPATCH_SINCE=${asked:-$since} "$SQUAD_HOME/bin/squad" dispatch "$@" || rc=$?
            [ "$rc" != 0 ] || exit 0
            if [ "$rc" = 75 ]; then rm -f "$lockd"; pause; continue; fi   # the seat cannot take it now (a dialog, its limit): the task waits on
            # refused before it was sent (a gate, the round limit): the queued copy ends here, so it holds the task no longer (ticket 033)
            awk -v s="$seat" -v t="$task" -v n="$since" -v c="$contract" "$LEDGER_AWK"'NR > n && D ~ / / && S == s && K == t && E ~ /^DISPATCH(_FAILED|_NOT_STARTED|_DROPPED|_LOST)?$/ && ckind(E == "DISPATCH" ? 0 : c) == c { f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null \
              || log_event "$seat" "$task" DISPATCH_LOST "queued dispatch refused (exit $rc)$(contract_tag "$contract")"
            tell_lead "[squad] the queued dispatch of $task to $seat failed: $log" || keep=1   # not told: the request stays, and the watch tells the lead (report_lost_requests)
            exit 1
          fi ;;
      esac   # working, a dialog, a usage limit, off: wait
      pause
    done
    log_event "$seat" "$task" DISPATCH_LOST "$seat was gone for $((gone / 60)) min: not sent$(contract_tag "$contract")"
    tell_lead "[squad] $task was not sent: $seat was not there for $((gone / 60)) min. When it is still needed and $seat runs again, send it again: squad dispatch $seat $task$([ "$contract" = 0 ] || printf ' --contract')." || keep=1
  ) >>"$log" 2>&1 </dev/null &
  disown $! 2>/dev/null || true
  case "$SEAT_NOW" in
    dialog) say "$seat shows a dialog or a question: $task waits and is sent when it is answered (queued; log: ${log#"$REPO"/})." ;;
    limit) say "$seat is at its usage limit: $task waits and is sent when the limit is over (queued; log: ${log#"$REPO"/})." ;;
    *) say "$seat is busy: $task waits and is sent when $seat is free (queued; log: ${log#"$REPO"/})." ;;
  esac
}

cmd_queue() { # squad queue <seat> [first <task>]: the dispatches that wait for the seat, in their order; move one to the front
  local usage="usage: squad queue <seat> [first <task>]" seat=${1:-} task=${3:-} f p k d n=0 to="" front="" mode
  find_repo; load_conf
  [ -n "$seat" ] || die "$usage"
  case "$#:${2:-}" in 1:) ;; 3:first) valid_task "$task" ;; *) die "$usage" ;; esac
  seat_index "$seat" >/dev/null || die "no seat named '$seat' in this team."
  d="$TEAM_DIR/seats/$seat.pending"; QUEUE_LOCK="$TEAM_DIR/seats/$seat.dispatching"
  if [ $# = 3 ]; then
    [ -z "${TEAM_ROLE:-}" ] || [ "$TEAM_ROLE" = "$LEAD" ] || die "only $LEAD reorders a queue."
    # no waiter delivers while the order changes
    if queue_lock_held "$seat" || ! ln -s $$ "$QUEUE_LOCK" 2>/dev/null; then die "a dispatch is being sent to $seat now: try again in a moment."; fi
    trap queue_unlock EXIT
  fi
  for f in "$d"/*; do
    [ -f "$f" ] || continue
    p=$(basename "$f" | cut -d- -f2); kill -0 "$p" 2>/dev/null || continue   # a waiter that stopped: report_lost_requests tells the lead
    n=$((n + 1)); k=$(basename "$f" | cut -d- -f3-); [ -n "$front" ] || front=$f
    if [ $# = 3 ]; then [ "$k" != "$task" ] || [ -n "$to" ] || to=$f; continue; fi
    mode=$(tr '\0' '\n' <"$f" 2>/dev/null | sed -n '4,5p' | grep -x -- --contract || true)   # squad-request, seat, task, [--escalate,] [--contract]
    say "$n. $k${mode:+ contract}"
  done
  [ $# = 3 ] || { [ "$n" -gt 0 ] || say "nothing waits for $seat."; return 0; }
  [ -n "$to" ] || die "$task does not wait for $seat."
  case "$(basename "$to")" in 1*) die "$task waits with an older squad's program, which cannot follow a move: withdraw it (squad done $LEAD $task WITHDRAWN) and dispatch it again." ;; esac
  p=$(basename "$to" | cut -d- -f2)
  if [ "$to" != "$front" ]; then   # 00<10 digits> sorts before a candidate (0<time>); each move is one before the first file
    k=$(basename "$front" | cut -d- -f1)
    if [[ "$k" =~ ^00[0-9]{10}$ ]] && [ "$((10#$k))" -gt 1 ]; then k=$((10#$k - 1))
    elif [[ "$k" =~ ^0?[1-9][0-9]*$ ]]; then k=5000000000
    else die "the first file in $d has a damaged name, so nothing can go before it: look at the names (ls -b), remove that file, then run this again."; fi
    mv "$to" "$d/$(printf '%012d' "$k")-$p-$task"
  fi
  log_event "$LEAD" "$task" QUEUE_FIRST "$seat"
  say "$task is the next one for $seat."
}

report_lost_requests() { # a queued request whose waiter is gone (a restart): the lead is told, squad sends nothing itself (the owner, 18 Nov 2026)
  local f c p a args kc since at
  mkdir -p "$TEAM_DIR/seats/claims"
  for f in "$TEAM_DIR"/seats/*.pending/*; do
    [ -f "$f" ] || continue
    p=$(basename "$f" | cut -d- -f2)
    kill -0 "$p" 2>/dev/null && continue
    c="$TEAM_DIR/seats/claims/$(basename "$f")"; mv "$f" "$c" 2>/dev/null || continue   # one strip tells
    args=(); while IFS= read -r -d '' a; do args+=("$a"); done <"$c"
    case "${args[0]:-}" in squad-request|squad-request\ *) true ;; *) false ;; esac && [ "${#args[@]}" -ge 3 ] || { rm -f "$c"; continue; }   # an older file without its request
    since=${args[0]#squad-request}; since=${since# }
    args=("${args[@]:1}"); kc=$(request_kind "${args[@]}")
    if [ "$kc" = 1 ] && [ -f "$TEAM_DIR/reports/${args[1]}-contract.md" ]; then rm -f "$c"; continue; fi   # the contract is written meanwhile
    # withdrawn after it was queued: nothing to send (ticket 031)
    # a file of an older squad has no place in the log: it is the newest QUEUED line that is not after the file's own time (its name)
    [ -n "$since" ] || { at=${f##*/}; at=${at%%-*}; at=${at:0:10}; at=$(date -r "$at" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || date -d "@$at" '+%Y-%m-%d %H:%M:%S' 2>/dev/null) || at=9
      since=$(awk -v s="${args[0]}" -v t="${args[1]}" -v at="$at" "$LEDGER_AWK"'D ~ / / && S == s && K == t && E == "DISPATCH_QUEUED" && (D "") <= at { n = NR } END { print n + 0 }' "$TEAM_DIR/events.log" 2>/dev/null); }
    if request_withdrawn "${args[1]}" "$since" "${args[0]}" "$kc"; then
      log_event "${args[0]}" "${args[1]}" DISPATCH_DROPPED "$WITHDRAWN_WHY$(contract_tag "$kc")"; rm -f "$c"; continue
    fi
    # delivered: its newest send for this seat, task and purpose is a DISPATCH that did not fail afterwards
    if awk -v s="${args[0]}" -v t="${args[1]}" -v c="$kc" "$LEDGER_AWK"'D ~ / / && S == s && K == t {
         if (E == "DISPATCH") { k = (index($0, "contract=1") > 0) ? 1 : 0; if (k == c) ok = 1 }
         else if (E == "DISPATCH_QUEUED") { if (((index($0, "contract=1") > 0) ? 1 : 0) == c) ok = 0 }   # queued again: a new request
         else if (E ~ /^DISPATCH_(NOT_STARTED|FAILED)$/ && ckind(k) == c) ok = 0 } END { exit !ok }' "$TEAM_DIR/events.log" 2>/dev/null; then
      rm -f "$c"; continue
    fi
    if tell_lead "[squad] ${args[1]} waited for ${args[0]} and was not sent when squad checked (its waiter stopped, for example at a herdr restart). Check the seat first; if it does not have the task, send it again: squad dispatch ${args[*]:0:2}$( [ "$kc" = 1 ] && printf ' --contract' ). (Notification: first finish what you were doing.)"; then
      log_event "${args[0]}" "${args[1]}" DISPATCH_LOST "its waiter stopped (a restart); the lead was told$(contract_tag "$kc")"
      rm -f "$c"
    else
      mv "$c" "$f" 2>/dev/null || true   # the lead is not reachable yet, or shows a dialog: the next tick tells it
    fi
  done
}

# ---- squad notify: tell the seats at work that a rule changed ---------------
# squad notify "<file and section>" "<the new rule in one sentence>"
cmd_notify() {
  find_repo; load_conf
  [ $# -ge 2 ] || die "usage: squad notify \"<file and section>\" \"<the new rule in one sentence>\""
  local where=$1 rule=$2 seat open ag i n=0 skipped="" left="" rc
  open=$(open_tasks | awk '{ printf " %s ", $1 }'); ag=$(herdr_team agent list 2>/dev/null | jq -ce 'select(.result.agents | type == "array")' 2>/dev/null) || ag=""
  for ((i = 0; i < $(seat_count); i++)); do   # a seat at work has an open task, a run, a place in the heavy queue, or a turn that runs (on a task it reported BLOCKED); a pane that takes no text now, or no answer of herdr: squad cannot tell, and tries it
    seat=${S_NAME[$i]}; [ "$seat" != "$LEAD" ] || continue
    case "$open" in *" $seat "*) ;; *) if [ -n "$ag" ] && [ "$(seat_state "$ag" "$seat" 2>/dev/null)" != working ] && { ! seat_busy "$seat" || [ "$BUSY_WHY" = "background work of its open task" ]; } && { [ "$(seat_state "$ag" "$seat" 2>/dev/null)" = off ] || seat_may_type message "$seat" "$ag"; }; then left="$left $seat"; continue; fi ;; esac
    rc=0; seat_send message "$seat" "[squad] Rule changed at $(date +%H:%M) in $where: $rule (Finish your current step, then follow it.)" || rc=$?
    case "$rc" in 0) n=$((n + 1)) ;; 2) skipped="$skipped $seat ($SEAT_NOW)" ;; *) skipped="$skipped $seat (herdr refused the message)" ;; esac   # 2: nothing is typed into a seat that shows a dialog or its limit
  done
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
  local move=""; [ "$role:$status" != lead:WITHDRAWN ] || move=transact   # against the lines of a dispatch (dispatch_accept, dispatch_line)
  $move log_event "$seat" "$task" "$status" "${report:+report=$(basename "$report")}" "$tag${DONE_UNTESTED:+ untested=$DONE_UNTESTED}${head:+ head=$head}${build:+ build=$build}"
  [ -z "$culprit" ] || log_event "$seat" "$task" CANDIDATE_FAIL "task=$culprit"
  [ "$seat" = "$LEAD" ] && return 0
  # ticket 033: a sent-back task's fix goes to the reviewer before the next candidate (squad candidate refuses it until then)
  if [ "$role:$status" = dev:DONE ] && has_role reviewer; then
    local sb tst; sb=$(sent_back_from "$task"); tst=$([ "$TEST_ONCE" = on ] || first_role tester)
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
