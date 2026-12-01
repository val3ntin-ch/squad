
# ==== dispatch: a task to a seat, the queue, the answer of a seat =====================================

# ---- squad dispatch: clear a seat, give it a task, confirm it started ---------
# squad dispatch <seat> <task> [--escalate] [text...]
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
lead_keep() { # <text> [<task> <line of events.log> <seat> <1: a contract>, as one text]: a line for the lead that the watch sends (lead_lines_tick), while the task is not withdrawn or moved after that line
  local d="$TEAM_DIR/observer/.lead-lines"; mkdir -p "$d" && put "$d/$(date +%s)-$$-$RANDOM" "$1" ${2:+"squad-if $2"}
}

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
           else echo "$2 was sent back: its candidate ${sb%% *} failed. No failed step is on record: ask the lead what failed, fix it, update your report."; fi
         elif [ "$3" -gt 1 ] || [ -f "$TEAM_DIR/reports/$2-test.md" ]; then echo "$2 needs changes. Read the newest review in $TEAM_DIR/reports/$2-review-*.md (and $TEAM_DIR/reports/$2-test.md if it failed), fix every finding, update your report."
         else echo "Task $2 is yours. Read $TEAM_DIR/tasks/$2.md and follow your role file."; fi ;;
    tester) echo "Test task $2. Read $TEAM_DIR/tasks/$2.md and follow your role file." ;;
    reviewer) echo "Review task $2, round $3. Read $TEAM_DIR/tasks/$2.md, follow your role file, and write your review to $(review_file "$2" "$3" "${4:-}")." ;;
    *) echo "Task $2: read $TEAM_DIR/tasks/$2.md." ;;
  esac
}

REASSIGN_FROM=""

# ---- the claim of a dispatch (050b): written before the first key, so a dispatch that comes second types nothing ----
CLAIM="" CLAIM_SEAT="" CLAIM_TASK="" CLAIM_LOGGED=0 CLAIM_MOVED=0 CLAIM_LOST=0 CLAIM_KIND=""   # this process's open claim; 1: its DISPATCH line is written
REFUSED_WHY="" QUEUE_SINCE=0 QUEUE_REQ=""

claims_open() { # [<task>] -> "<id> <seat> <task> <1: a contract> <1: its DISPATCH is written> <owner>" for each claim that is not closed
  awk -v t="${1:-}" "$LEDGER_AWK"'
    E !~ /^DISPATCH/ || (t != "" && K != t) { next }
    { id = arg("id"); if (id == "") next }
    E == "DISPATCH_SENDING" { n++; ids[n] = id; at[id] = n; s[id] = S; k[id] = K; c[id] = (arg("contract") == "1"); d[id] = 0; o[id] = arg("owner"); next }
    E == "DISPATCH" { if (id in at) d[id] = 1; next }
    { delete at[id] }
    END { for (i = 1; i <= n; i++) if ((ids[i] in at) && at[ids[i]] == i) print ids[i], s[ids[i]], k[ids[i]], c[ids[i]] + 0, d[ids[i]], o[ids[i]] }' "$TEAM_DIR/events.log" 2>/dev/null || true
}

request_sent() { # <task> <seat> <line of events.log> <1: a contract>: after that line it was sent to the seat, for the same purpose, and did not fail
  awk -v s="$2" -v t="$1" -v n="$3" -v c="$4" "$LEDGER_AWK"'NR > n && D ~ / / && S == s && K == t {
    if (E == "DISPATCH") { k = (index($0, "contract=1") > 0) ? 1 : 0; if (k == c) f = 1 } else if (E ~ /^DISPATCH_(NOT_STARTED|FAILED)$/ && k == c) f = 0 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null
}

claim_gone() { # <id> <owner>: the process of the claim is gone; a process that started after the claim only has its number
  local pid machine boot t
  IFS=: read -r pid machine boot <<<"$2"
  if owner_gone "$pid" "$machine" "$boot"; then return 0; fi
  machine_id >/dev/null; [ "$machine" = "${MACHINE_ID% *}" ] && [[ "${1%%-*}" =~ ^[0-9]+$ ]] || return 1
  t=$(ps -o etime= -p "$pid" 2>/dev/null | awk -F'[-:]' '{ s = $NF + 60 * $(NF - 1); if (NF > 2) s += 3600 * $(NF - 2); if (NF > 3) s += 86400 * $(NF - 3); print s }') || return 1
  [ -n "$t" ] && [ $(( $(date +%s) - t )) -gt $(( ${1%%-*} + 60 )) ]
}

dispatch_refused() { # <task> <seat> <role> <line of events.log: the request> <1: a contract>: REFUSED_WHY. 0: free; 4: another dev has it; 5: a dispatch of it runs; 6: sent meanwhile
  local h id s t c d o i
  if [ "$3" = dev ]; then
    h=$(task_holder "$1" "$2")
    if [ -n "$h" ] && [ "$h" != "$REASSIGN_FROM" ]; then REFUSED_WHY="it is with $h (one dev per task)"; return 4; fi
    [ -n "$h" ] || REASSIGN_FROM=""   # the old holder is done meanwhile: nothing to move
  fi
  while read -r id s t c d o; do
    [ -n "$id" ] && [ "$id" != "$CLAIM" ] || continue
    if [ "$3" = dev ]; then i=$(seat_index "$s") && [ "${S_ROLE[$i]}" = dev ] || continue
    else [ "$s:$c" = "$2:$5" ] || continue; fi
    if claim_gone "$id" "$o"; then continue; fi   # the watch ends it
    REFUSED_WHY="a dispatch of it to $s is under way (process ${o%%:*})"; return 5
  done < <(claims_open "$1")
  if request_sent "$1" "$2" "$4" "$5"; then
    REFUSED_WHY="it was sent to $2 meanwhile"; return 6
  fi
}

claim_decide() { # <task> <seat> <role> <line of the request> <1: a contract>: 0: claimed (CLAIM); 1: withdrawn; 4, 5, 6: dispatch_refused
  if request_withdrawn "$1" "$4" "$2" "$5"; then return 1; fi
  dispatch_refused "$@" || return $?
  CLAIM="$(date +%s)-$$-$RANDOM" CLAIM_SEAT=$2 CLAIM_TASK=$1 CLAIM_LOGGED=0 CLAIM_MOVED=0 CLAIM_KIND=""; [ "$5" = 0 ] || CLAIM_KIND=" contract=1"
  log_event "$2" "$1" DISPATCH_SENDING "$([ "$5" = 0 ] || printf 'contract=1 ')intent=dispatch owner=$$:${MACHINE_ID% *}:${MACHINE_ID#* } id=$CLAIM" || { CLAIM="" REFUSED_WHY="events.log could not be written"; return 7; }
}

queue_decide() { # <task> <seat> <role> <line of the request> <1: a contract> <why it waits>: the same, for the queue; QUEUE_SINCE: the place in the log
  if request_withdrawn "$1" "$4" "$2" "$5"; then return 1; fi
  dispatch_refused "${@:1:5}" || return $?
  if awk -v s="$2" -v t="$1" -v n="$4" -v c="$5" "$LEDGER_AWK"'NR > n && D ~ / / && S == s && K == t { if (E == "DISPATCH_QUEUED") { if ((index($0, "contract=1") > 0) == c) f = 1 } else if (E ~ /^DISPATCH(_FAILED|_LOST|_DROPPED)?$/ && (index($0, "contract=1") > 0) == c) f = 0 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null; then
    REFUSED_WHY="it waits for $2 already"; return 5
  fi
  reassign_commit "$2" "$1"
  QUEUE_SINCE=$(events_count)   # before the QUEUED line: a DISPATCH right after it still counts
  log_event "$2" "$1" DISPATCH_QUEUED "$([ "$5" = 0 ] || printf 'contract=1 ')$6${QUEUE_REQ:+ req=$QUEUE_REQ}${CLAIM:+ id=$CLAIM}" || { REFUSED_WHY="events.log could not be written"; return 7; }
  CLAIM=""
}

claim_fail() { # <why>: this process's claim ends; without its DISPATCH line nothing was sent
  [ -n "$CLAIM" ] || return 0
  # a queued delivery: the plain form ends the copy in the queue, also for a waiter that an older squad started
  log_event "$CLAIM_SEAT" "$CLAIM_TASK" DISPATCH_FAILED "$1$CLAIM_KIND id=$CLAIM$([ "$CLAIM_LOGGED$CLAIM_MOVED" != 00 ] || [ "${SQUAD_DISPATCH_QUEUED:-0}" = 1 ] || printf ' sent=0')" || true
  CLAIM=""
}

back_decide() { # <task> <seat> <line of the request> <1: a contract>: a queued delivery that cannot go out now (SEAT_NOW) waits on, and has not failed. 1: withdrawn
  if request_withdrawn "$1" "$3" "$2" "$4"; then log_event "$2" "$1" DISPATCH_DROPPED "$WITHDRAWN_WHY$CLAIM_KIND id=$CLAIM"; CLAIM=""; return 1; fi   # a QUEUED line after it would give the task a holder again
  log_event "$2" "$1" DISPATCH_QUEUED "$([ "$4" = 0 ] || printf 'contract=1 ')waits again for $2 ($SEAT_NOW) id=$CLAIM"
  CLAIM=""
}

claim_end_decide() { # <task> <seat> <id> <1: the seat works>: ends a claim whose process is gone, from the log as it is now. False: it is closed already
  local s t c d o n later moved=" sent=0" end="stopped halfway (its process ended" again
  read -r _ s t c d o < <(claims_open "$1" | awk -v id="$3" '$1 == id') || return 1
  # after the claim: "over": the lead withdrew the task, moved it away from the seat, or it is merged; after its DISPATCH: "mine": the seat got
  # it again or answered; "other": it got another task
  later=$(awk -v s="$2" -v t="$1" -v id="$3" -v l="$LEAD" -v c="$c" -v d="$d" "$LEDGER_AWK"'
    K == t && E == "DISPATCH_SENDING" && arg("id") == id { in_ = NR; next }
    !in_ { next }
    K == t && (E == "MERGE" || (S == l && (E == "WITHDRAWN" || (E == "REASSIGNED" && $A == s)))) { r = "over"; exit }
    K == t && S == l && E == "REASSIGNED" && $(A + 2) == s && d == 0 { m = 1 }
    S != s { next }
    E == "DISPATCH" && K == t && arg("id") == id { on = 1; next }
    { k = (arg("contract") == "1") }
    # got it again, for the same purpose; or, after its own DISPATCH, answered
    K == t && E == "DISPATCH" && k == c { r = "mine"; exit }
    !on { next }
    K == t && (E == "BLOCKED" || (c == 1 ? E == "CONTRACT" : E ~ /^(DONE|PASS|FAIL|APPROVE|CHANGES|HEAVY_START)$/)) { r = "mine"; exit }
    E == "DISPATCH" { r = "other" }
    END { print (r == "" ? "-" : r), in_, m + 0 }' "$TEAM_DIR/events.log" 2>/dev/null) || true
  read -r later n moved <<<"$later"; if [ "$moved" = 1 ]; then moved=""; else moved=" sent=0"; fi   # a logged move and no DISPATCH: the plain form gives the task back
  again="Check the seat first; if it does not have the task, send it again: squad dispatch $2 $1$([ "$c" = 0 ] || printf ' --contract')."
  # the line for the lead is on disk before the claim is closed: a watch that stops in between tells it twice, never not at all
  case "$d:$later:$4" in
    0:over:*|0:mine:*) log_event "$2" "$1" DISPATCH_FAILED "its process stopped before the send id=$3$moved" ;;
    1:over:*|1:mine:*) log_event "$2" "$1" DISPATCH_SENT "repaired=1 id=$3" ;;   # nothing to end, or it arrived
    0:*) lead_keep "[squad] the dispatch of $1 to $2 $end before the send). $again" "$1 $n $2 $c" || return 1   # no line for the lead: the claim stays for the next tick
      log_event "$2" "$1" DISPATCH_FAILED "its process stopped before the send id=$3$moved" ;;
    1:-:1) lead_keep "[squad] the dispatch of $1 to $2 $end at the send), and $2 works now: look that it works on $1. If it does not, send it again: squad dispatch $2 $1$([ "$c" = 0 ] || printf ' --contract')." "$1 $n $2 $c" || return 1
      log_event "$2" "$1" DISPATCH_SENT "repaired=1 id=$3" ;;
    *) lead_keep "[squad] the dispatch of $1 to $2 $end at the send). $again" "$1 $n $2 $c" || return 1
      log_event "$2" "$1" DISPATCH_FAILED "its process stopped at the send id=$3" ;;
  esac
}

claims_tick() { # a dispatch whose process is gone: its claim ends and the lead is told; squad sends nothing again by itself (val3ntin-ch, 1 Dec 2026)
  local id s t c d o now told=0
  while read -r id s t c d o <&3; do
    claim_gone "$id" "$o" || continue
    now=$(seat_now "$s" </dev/null)   # a call of herdr: before the lock
    [ "$now" != unknown ] || continue   # herdr did not answer: the next tick
    if transact "$t" claim_end_decide "$s" "$id" "$([ "$now" = busy ] && echo 1 || echo 0)"; then told=1; fi
  done 3< <(claims_open)
  [ "$told" = 0 ] || lead_lines_tick </dev/null || true
}

cmd_dispatch() {
  find_repo; load_conf
  local rfile="" seat=${1:-} task=${2:-} escalate=0 reassign=0 holder started=0 i role kind clear text round deferred=0 a contract=0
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
  # one dev per task (ticket 033; hive, 22 Nov 2026: a task went to a second dev 80 s after the first)
  if [ "$role" = dev ]; then
    holder=$(task_holder "$task" "$seat")
    if [ -n "$holder" ]; then
      [ "$reassign" = 1 ] || die "$task is with $holder (its dispatch has no DONE or BLOCKED yet): one dev per task. Not sent. To move the task: squad dispatch $seat $task --reassign, and tell $holder to stop."
      REASSIGN_FROM=$holder   # logged with the DISPATCH or DISPATCH_QUEUED line: a dispatch refused later moves nothing
    fi
  fi
  # the gate holds a task's first start; a task already under way (its test, review, a fix) goes on
  # (started = real work on it: a run, a report, a verdict; a dispatch that failed does not count)
  awk -v t="$task" "$LEDGER_AWK"'K == t && E ~ /^(DONE|PASS|FAIL|APPROVE|CHANGES|HEAVY_START|HEAVY_END|BLOCKED|CONTRACT|DONE-FOR-SWITCH)$/ { f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null && started=1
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
          (K "") == (t "") && index(devs, " " S " ") && E !~ /^(DISPATCH_FAILED|DISPATCH_QUEUED|DISPATCH_DROPPED|DISPATCH_LOST|DISPATCH_NOT_STARTED|DISPATCH_SENDING|DISPATCH_SENT|DISPATCH_UNSENT|CONTRACT_DEFERRED)$/ { f = 1 }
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
    text=${*:-$(default_task_line "$role" "$task" "$round" "$seat")}
    [ "$role" != reviewer ] || rfile=$(review_file "$task" "$round" "$seat")
    [ $# = 0 ] || [ "$role" != reviewer ] || text="$text (Follow your role file, and write your review to $rfile.)"
  fi
  [ "$deferred" = 0 ] || text="$text The contract is not written yet: the tester is in a run. Start on the brief; the tester's contract notes come to you as a RULE line."
  # a busy seat: the task waits for it and is sent when it is free (observer S-39); the call returns at once
  if [ "${SQUAD_DISPATCH_QUEUED:-0}" != 1 ] && { [ "$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$seat")" = working ] || seat_busy "$seat" || queue_lock_held "$seat" || queue_pending "$seat"; }; then
    SEAT_NOW=busy; SQUAD_CONTRACT_DEFERRED=$deferred dispatch_queue "$seat" "$task" "${orig[@]}"
    return 0
  fi
  # a seat that shows a dialog or its usage limit gets nothing typed, not the clear and not the task (the trial of 21 Nov
  # 2026: a "/clear" answered a seat's question): the task waits in the queue; a queued delivery goes back to its waiter (exit 75)
  stop_withdrawn() { # withdrawn during the waits of this dispatch: it ends here, and nothing is queued again
    request_withdrawn "$task" "$since" "$seat" "$contract" || return 0
    [ "${SQUAD_DISPATCH_QUEUED:-0}" = 1 ] || { claim_fail "$WITHDRAWN_WHY"; die "not sent: $task, $WITHDRAWN_WHY meanwhile."; }
    log_event "$seat" "$task" DISPATCH_DROPPED "$WITHDRAWN_WHY${CLAIM:+$CLAIM_KIND id=$CLAIM}"; CLAIM=""; exit 0
  }
  held() { # SEAT_TABLE said no (SEAT_NOW): true when the task waits for the seat; false for the caller's own answer
    stop_withdrawn
    case "$SEAT_NOW:${SQUAD_DISPATCH_QUEUED:-0}" in dialog:1|limit:1|busy:1|unknown:1) transact "$task" back_decide "$seat" "$since" "$contract" || exit 0; exit 75 ;; dialog:*|limit:*|busy:*) ;; *) return 1 ;; esac
    SQUAD_CONTRACT_DEFERRED=$deferred dispatch_queue "$seat" "$task" "${orig[@]}"
  }
  # the claim: from here to the send no other dispatch of this task types into a seat
  local rc=0; machine_id >/dev/null; ON_DIE=claim_fail   # a refusal closes the claim; a process that ends in another way (a signal, a crash) leaves it for the watch
  transact "$task" claim_decide "$seat" "$role" "$since" "$contract" || rc=$?
  case "$rc:${SQUAD_DISPATCH_QUEUED:-0}" in
    0:*) ;;
    1:*) stop_withdrawn ;;
    5:1) exit 75 ;;   # the other one ends first: the waiter looks again
    6:1) log_event "$seat" "$task" DISPATCH_DROPPED "already sent or done$([ "$contract" = 0 ] || printf ' contract=1')"; exit 0 ;;
    *) die "not sent: $task, $REFUSED_WHY." ;;
  esac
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
    elif [ -f "$mark" ]; then model=$(seat_model_arg "$i"); rm -f "$mark"; fi
    if [ -n "$model" ]; then
      seat_send command "$seat" "/model $model" || { if held; then return 0; fi; }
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
  local tag tries=$((DISPATCH_WAIT < 5 ? DISPATCH_WAIT : 5)); tag=$(usage_tag)
  dispatch_line() { transact "$task" dispatch_decide; }
  dispatch_decide() {   # the last look at a withdrawal and the DISPATCH line are one step (cmd_done takes the same lock): a withdrawal is before it, and stops it, or after it
    if request_withdrawn "$task" "$since" "$seat" "$contract"; then return 1; fi
    # the claim must still be open: whatever ended it (a watch that took this process for gone), another dispatch may have the task now
    if ! claims_open "$task" | awk -v id="$CLAIM" '$1 == id { f = 1 } END { exit !f }'; then CLAIM=""; CLAIM_LOST=1; return 1; fi
    [ -z "$REASSIGN_FROM" ] || CLAIM_MOVED=1   # a failure after the move is logged in the plain form: it gives the task back to the old holder
    reassign_commit "$seat" "$task" || return 1; rm -f "$TEAM_DIR/seats/$seat.note"
    [ "$role" != reviewer ] || put "$TEAM_DIR/seats/$seat.review" "$task $rfile"   # its verdict reads this report
    log_event "$seat" "$task" DISPATCH "$([ "$contract" = 1 ] && printf 'contract=1 ')round=$round${model:+ model=$model} $tag id=$CLAIM" || return 1
    CLAIM_LOGGED=1
  }
  # one look decides, logs and sends; a screen that is being drawn, or one failed answer of herdr, is asked again, 5 times at most
  while :; do
    rc=0; SEAT_SENDING=dispatch_line seat_send task "$seat" "$text" || rc=$?
    case "$rc" in 2|3) stop_withdrawn ;; esac
    [ "$CLAIM_LOST" = 0 ] || die "not sent: $task, the claim of this dispatch was ended meanwhile (see events.log)."
    case "$rc:$SEAT_NOW" in 2:starting|2:unknown) [ "$tries" -gt 0 ] || break; tries=$((tries - 1)); sleep 1 ;; *) break ;; esac
  done
  if [ "$rc" = 2 ]; then
    if held; then return 0; fi
    claim_fail "not at its prompt ($SEAT_NOW)"; die "$seat is not at its prompt (a menu, a dialog or its start screen). Read its pane: squad herdr agent read $seat --source visible"
  fi
  [ "$rc" = 0 ] || { claim_fail "could not send ($SEAT_NOW)"; die "could not send the task to $seat ($SEAT_NOW)."; }
  local sent_id=$CLAIM; log_event "$seat" "$task" DISPATCH_SENT "id=$CLAIM"; CLAIM=""
  # started = the pane shows a running turn, or the task left the input line (Gas Town: submit_verify.go)
  if ! wait_started "$seat" "$text" "$DISPATCH_WAIT"; then
    log_event "$seat" "$task" DISPATCH_NOT_STARTED "no running turn in ${DISPATCH_WAIT}s id=$sent_id"
    die "$seat did not start on $task within ${DISPATCH_WAIT}s ($(seat_now "$seat")). Read its pane: squad herdr agent read $seat --source visible"
  fi
  say "$seat started on $task (round $round${model:+, $model})."
  ui_sync >/dev/null 2>&1 || true   # its sidebar entry now, not at the strip's next tick
  if [ "$deferred" = 1 ]; then   # the contract follows: queued for the tester, sent when its run ends
    log_event "$seat" "$task" CONTRACT_DEFERRED "the tester was in a run"
    local tq; tq=$(first_role tester)
    # a contract request already waiting (or the contract written): no second one
    if [ -f "$TEAM_DIR/reports/$task-contract.md" ] || request_sent "$task" "$tq" "$since" 1 || awk -v s="$tq" -v t="$task" -v l="$LEAD" "$LEDGER_AWK"'D ~ / / && S == l && K == t && E == "WITHDRAWN" { q = 0 } D ~ / / && S == s && K == t { if (E == "DISPATCH_QUEUED") q = 1; else if (E == "DISPATCH" || E == "DISPATCH_DROPPED" || E == "DISPATCH_FAILED" || E == "DISPATCH_LOST") q = 0 } END { exit !q }' "$TEAM_DIR/events.log" 2>/dev/null; then :
    elif ! ( SQUAD_DISPATCH_SINCE=$since SQUAD_DISPATCH_QUEUED=0 SQUAD_CONTRACT_DEFERRED=0 "$SQUAD_HOME/bin/squad" dispatch "$(first_role tester)" "$task" --contract ) >/dev/null 2>&1 && ! request_withdrawn "$task" "$since" "$tq" 1; then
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
  [ "$(readlink "$l" 2>/dev/null)" = "$p" ] && rm -f "$l"   # left over from a killed queue: cleared
  return 1
}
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
request_kind() { # <dispatch arguments...> -> 1 for a contract request (the option after seat, task and --escalate), else 0
  shift 2; [ "${1:-}" != --escalate ] || shift
  if [ "${1:-}" = --contract ]; then echo 1; else echo 0; fi
}

WITHDRAWN_WHY=""
request_withdrawn() { # <task> <line of events.log> [<seat> [<1: a contract>]]: after that line the lead withdrew the task or moved it away
  # from the seat (REASSIGNED), or, for a contract, a dev reported it DONE (the test comes next: 047a); WITHDRAWN_WHY says which
  WITHDRAWN_WHY=$(awk -v t="$1" -v n="$2" -v l="$LEAD" -v s="${3:-}" -v c="${4:-0}" -v devs=" $(dev_seats) " "$LEDGER_AWK"'NR > n && D ~ / / && K == t {
      if (S == l && E == "WITHDRAWN") w = "withdrawn"; else if (S == l && E == "REASSIGNED" && s != "" && $A == s) w = "moved to " $(A + 2)
      else if (c == 1 && E == "DONE" && index(devs, " " S " ")) w = "its dev reported DONE" } END { print w }' "$TEAM_DIR/events.log" 2>/dev/null) || true
  [ -n "$WITHDRAWN_WHY" ]
}
dispatch_queue() { # <seat> <task> <the dispatch arguments...> (SEAT_NOW: the state that holds it): wait in the background until the seat is free, then dispatch
  local seat=$1 task=$2; shift 2
  local log="$TEAM_DIR/seats/$seat.queue.log" since contract=0 a asked=${since:-}   # since of cmd_dispatch: a withdrawal during its waits counts
  contract=$(request_kind "$@"); local kind=""; [ "$contract" = 0 ] || kind=" contract=1"   # at the end of the line that ends the request
  mkdir -p "$TEAM_DIR/seats/$seat.pending"
  # one step against a withdrawal (cmd_done): a QUEUED line after it would give the task a holder again
  # the request is on disk before its QUEUED line: a process that dies at any point from here leaves a file that report_lost_requests finds
  local rc=0 rank req; case "$task" in CANDIDATE-*) rank=0 ;; *) rank=2 ;; esac   # a candidate goes before task tests and contracts (ticket 047a); 1<time> is the file of an older squad
  req="$TEAM_DIR/seats/$seat.pending/$rank$(date +%s%N 2>/dev/null | tr -dc 0-9 | cut -c1-19)-$$-$task"
  QUEUE_REQ="$(date +%s)-$$-$RANDOM"   # the request's own number: in its file and in its QUEUED line
  printf '%s\0' "squad-request ${asked:-$(events_count)} $QUEUE_REQ" "$@" >"$req" || { rm -f "$req"; die "not sent: $task, its request could not be written ($TEAM_DIR/seats/$seat.pending)."; }
  transact "$task" queue_decide "$seat" "$role" "${asked:-$(events_count)}" "$contract" "waits for $seat to be free ($SEAT_NOW)" || rc=$?
  [ "$rc" = 0 ] || rm -f "$req"
  case "$rc" in 0) ;; 1) die "not sent: $task, $WITHDRAWN_WHY meanwhile." ;; *) die "not sent: $task, $REFUSED_WHY." ;; esac
  since=$QUEUE_SINCE
  (
    set +e
    me=$(exec sh -c 'echo "$PPID"'); mine=${req%-$$-"$task"}-$me-$task
    for a in 1 2 3 4 5; do   # 'squad queue' can have moved it (renamed it) under the number of the process that made it
      for f in "$TEAM_DIR/seats/$seat.pending"/*-$$-"$task"; do [ ! -e "$f" ] || ! mv "$f" "${f%-$$-"$task"}-$me-$task" 2>/dev/null || { mine=${f%-$$-"$task"}-$me-$task; break 2; }; done
    done; lockd="$TEAM_DIR/seats/$seat.dispatching"   # the request, NUL-separated: after a restart the lead is told (report_lost_requests)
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
    end=$(( $(date +%s) + DISPATCH_QUEUE_WAIT ))
    sent() { # this request is done meanwhile: sent for the same purpose (a contract, or the task), or the contract written
      # a DISPATCH that ended in DISPATCH_NOT_STARTED or DISPATCH_FAILED was never sent
      [ "$contract" = 1 ] && [ -f "$TEAM_DIR/reports/$task-contract.md" ] && return 0
      tail -n +"$((since + 1))" "$TEAM_DIR/events.log" 2>/dev/null | awk -v s="$seat" -v t="$task" -v c="$contract" "$LEDGER_AWK"'
        D ~ / / && S == s && K == t && E == "DISPATCH" { k = (index($0, "contract=1") > 0) ? 1 : 0; if (k == c) ok = 1 }
        D ~ / / && S == s && K == t && (E == "DISPATCH_NOT_STARTED" || E == "DISPATCH_FAILED") && k == c { ok = 0 }
        END { exit !ok }' 
    }
    withdrawn() { request_withdrawn "$task" "${asked:-$since}" "$seat" "$contract"; }
    st=""; held_by=""; t0=$(date +%s)
    # the time at a usage limit does not count: it can last longer than the wait, and ends by itself
    while t1=$(date +%s); [ "$st" != limit ] || end=$((end + t1 - t0)); t0=$t1; [ "$t0" -lt "$end" ]; do
      [ -d "$TEAM_DIR" ] || exit 0   # the team is gone (deleted, or a test's folder): nothing to send to
      if ! place; then   # without its place it would wait for itself, and every later waiter behind it
        log_event "$seat" "$task" DISPATCH_LOST "its place in the queue was removed or renamed: not sent$kind"
        lead_line "[squad] $task waits no longer for $seat: its file in the queue was removed or renamed, so it was not sent. When it is still needed, send it again: squad dispatch $seat $task$([ "$contract" = 0 ] || printf ' --contract')." || true
        exit 0
      fi
      if withdrawn; then log_event "$seat" "$task" DISPATCH_DROPPED "$WITHDRAWN_WHY$kind"; exit 0; fi
      if sent; then log_event "$seat" "$task" DISPATCH_DROPPED "already sent or done$kind"; exit 0; fi
      ag=$(herdr_team agent list 2>/dev/null) || ag=unreadable
      st=$(seat_state "$ag" "$seat" 2>/dev/null) || st=off
      held_by=""; ! seat_busy "$seat" || { st=working; held_by=$BUSY_WHY; }   # its own heavy run, the heavy queue, or background work (ticket 024)
      case "$st" in idle|done) seat_may_type command "$seat" "$ag" || st=$SEAT_NOW ;; esac   # a question (in a narrow pane herdr shows the seat idle for the whole dialog), its usage limit
      case "$st" in
        idle|done)   # free, my turn (no earlier waiter), the delivery lock taken in one step
          if ! queue_pending "$seat" "$mine" && ! queue_lock_held "$seat" && ln -s "$me" "$lockd" 2>/dev/null; then
            if ! place || queue_pending "$seat" "$mine"; then rm -f "$lockd"; continue; fi   # moved or removed before the lock was mine ('squad queue' takes it too)
            st=$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$seat" 2>/dev/null) || st=off
            ! seat_busy "$seat" || st=working
            if withdrawn; then log_event "$seat" "$task" DISPATCH_DROPPED "$WITHDRAWN_WHY$kind"; exit 0; fi
            if sent; then log_event "$seat" "$task" DISPATCH_DROPPED "already sent or done$kind"; exit 0; fi
            case "$st" in idle|done) ;; *) rm -f "$lockd"; sleep "${SQUAD_QUEUE_POLL:-15}"; continue ;; esac
            rc=0; SQUAD_DISPATCH_QUEUED=1 SQUAD_DISPATCH_SINCE=${asked:-$since} "$SQUAD_HOME/bin/squad" dispatch "$@" || rc=$?
            [ "$rc" != 0 ] || exit 0
            if [ "$rc" = 75 ]; then rm -f "$lockd"; sleep "${SQUAD_QUEUE_POLL:-15}"; continue; fi   # the seat cannot take it now (a dialog, its limit): the task waits on
            # refused before it was sent (a gate, the round limit): the queued copy ends here, so it holds the task no longer (ticket 033)
            awk -v s="$seat" -v t="$task" -v n="$since" "$LEDGER_AWK"'NR > n && D ~ / / && S == s && K == t && E ~ /^DISPATCH(_FAILED|_NOT_STARTED|_DROPPED)?$/ { f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null \
              || log_event "$seat" "$task" DISPATCH_FAILED "queued dispatch refused (exit $rc)$kind"
            tell_lead "[squad] the queued dispatch of $task to $seat failed: $log" || keep=1   # not told: the request stays, and the watch tells the lead (report_lost_requests)
            exit 1
          fi ;;
      esac   # working, a dialog, a usage limit, off: wait
      sleep "${SQUAD_QUEUE_POLL:-15}"
    done
    log_event "$seat" "$task" DISPATCH_FAILED "still busy after $((DISPATCH_QUEUE_WAIT / 60)) min in the queue (${st:-$SEAT_NOW}${held_by:+: $held_by})$kind"
    tell_lead "[squad] $task waited $((DISPATCH_QUEUE_WAIT / 60)) min for $seat (${st:-$SEAT_NOW}${held_by:+: $held_by}) and was not sent." || keep=1
  ) >>"$log" 2>&1 </dev/null &
  local waiter=$!; disown "$waiter" 2>/dev/null || true
  # while the waiter has not taken it over
  for ((a = 0; a < 300; a++)); do { ls "$TEAM_DIR/seats/$seat.pending"/*-$$-"$task" >/dev/null 2>&1 && kill -0 "$waiter" 2>/dev/null; } || break; sleep 0.1; done   # the waiter has taken the request over: until then this process owns it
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
    trap '[ "$(readlink "$QUEUE_LOCK" 2>/dev/null)" != $$ ] || rm -f "$QUEUE_LOCK"' EXIT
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
    k=$(basename "$front" | cut -d- -f1); case "$k" in 00*) k=$((10#$k - 1)) ;; *) k=5000000000 ;; esac
    mv "$to" "$d/$(printf '%012d' "$k")-$p-$task"
  fi
  log_event "$LEAD" "$task" QUEUE_FIRST "$seat"
  say "$task is the next one for $seat."
}

report_lost_requests() { # a queued request whose waiter is gone (a restart): the lead is told, squad sends nothing itself (the owner, 18 Nov 2026)
  local f c p a args kc since at rq kind
  mkdir -p "$TEAM_DIR/seats/claims"
  for f in "$TEAM_DIR"/seats/*.pending/*; do
    [ -f "$f" ] || continue
    p=$(basename "$f" | cut -d- -f2)
    kill -0 "$p" 2>/dev/null && continue
    c="$TEAM_DIR/seats/claims/$(basename "$f")"; mv "$f" "$c" 2>/dev/null || continue   # one strip tells
    args=(); while IFS= read -r -d '' a; do args+=("$a"); done <"$c"
    case "${args[0]:-}" in squad-request|squad-request\ *) true ;; *) false ;; esac && [ "${#args[@]}" -ge 3 ] || { rm -f "$c"; continue; }   # an older file without its request
    since=${args[0]#squad-request}; since=${since# }; rq=""; case "$since" in *" "*) rq=${since#* }; since=${since%% *} ;; esac
    args=("${args[@]:1}"); kc=$(request_kind "${args[@]}"); kind=""; [ "$kc" = 0 ] || kind=" contract=1"
    # never accepted: its process ended before the QUEUED line, so it holds nothing and ends nothing (its claim, if it had one, is told by claims_tick)
    if [ -n "$rq" ] && ! awk -v r="$rq" "$LEDGER_AWK"'E == "DISPATCH_QUEUED" && arg("req") == r { f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null; then rm -f "$c"; continue; fi
    if [ "$kc" = 1 ] && [ -f "$TEAM_DIR/reports/${args[1]}-contract.md" ]; then rm -f "$c"; continue; fi   # the contract is written meanwhile
    # withdrawn after it was queued: nothing to send (ticket 031)
    # a file of an older squad has no place in the log: it is the newest QUEUED line that is not after the file's own time (its name)
    [ -n "$since" ] || { at=${f##*/}; at=${at%%-*}; at=${at:0:10}; at=$(date -r "$at" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || date -d "@$at" '+%Y-%m-%d %H:%M:%S' 2>/dev/null) || at=9
      since=$(awk -v s="${args[0]}" -v t="${args[1]}" -v at="$at" "$LEDGER_AWK"'D ~ / / && S == s && K == t && E == "DISPATCH_QUEUED" && (D "") <= at { n = NR } END { print n + 0 }' "$TEAM_DIR/events.log" 2>/dev/null); }
    if request_withdrawn "${args[1]}" "$since" "${args[0]}" "$kc"; then
      log_event "${args[0]}" "${args[1]}" DISPATCH_DROPPED "$WITHDRAWN_WHY$kind"; rm -f "$c"; continue
    fi
    # delivered: its newest send for this seat, task and purpose is a DISPATCH that did not fail afterwards
    if awk -v s="${args[0]}" -v t="${args[1]}" -v c="$kc" "$LEDGER_AWK"'D ~ / / && S == s && K == t {
         if (E == "DISPATCH") { k = (index($0, "contract=1") > 0) ? 1 : 0; if (k == c) ok = 1 }
         else if (E == "DISPATCH_QUEUED") { if (((index($0, "contract=1") > 0) ? 1 : 0) == c) ok = 0 }   # queued again: a new request
         else if (E ~ /^DISPATCH_(NOT_STARTED|FAILED)$/ && k == c) ok = 0 } END { exit !ok }' "$TEAM_DIR/events.log" 2>/dev/null; then
      rm -f "$c"; continue
    fi
    if tell_lead "[squad] ${args[1]} waited for ${args[0]} and was not sent when squad checked (its waiter stopped, for example at a herdr restart). Check the seat first; if it does not have the task, send it again: squad dispatch ${args[*]:0:2}$( [ "$kc" = 1 ] && printf ' --contract' ). (Notification: first finish what you were doing.)"; then
      log_event "${args[0]}" "${args[1]}" DISPATCH_LOST "its waiter stopped (a restart); the lead was told$kind"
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
  local where=$1 rule=$2 seat task n=0 skipped="" rc
  while read -r seat task; do
    [ -n "$seat" ] || continue
    rc=0; seat_send message "$seat" "[squad] Rule changed at $(date +%H:%M) in $where: $rule (Finish your current step, then follow it.)" || rc=$?
    case "$rc" in 0) n=$((n + 1)) ;; 2) skipped="$skipped $seat ($SEAT_NOW)" ;; esac   # 2: nothing is typed into a seat that shows a dialog or its limit
  done < <(open_tasks)
  log_event "$LEAD" - RULE "$where: $rule"
  say "told $n seat(s) at work."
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
    sed -n 's/^task=\([^:]*\):.*/\1/p' "$TEAM_DIR/candidates/$task" 2>/dev/null | grep -qxF -- "$culprit" \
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
  done_line() { log_event "$seat" "$1" "$status" "${report:+report=$(basename "$report")}" "$tag${DONE_UNTESTED:+ untested=$DONE_UNTESTED}${head:+ head=$head}${build:+ build=$build}"; }   # <task>
  if [ "$role:$status" = lead:WITHDRAWN ]; then transact "$task" done_line   # against the DISPATCH line of a send (cmd_dispatch)
  else done_line "$task"; fi
  [ -z "$culprit" ] || log_event "$seat" "$task" CANDIDATE_FAIL "task=$culprit"
  [ "$seat" = "$LEAD" ] && return 0
  # ticket 033: a sent-back task's fix goes to the reviewer before the next candidate (squad candidate refuses it until then)
  if [ "$role:$status" = dev:DONE ] && has_role reviewer; then
    local sb tst; sb=$(sent_back_from "$task"); tst=$(first_role tester)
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
  if [ "$rc" != 0 ]; then   # nothing is typed into a lead that shows a dialog or its limit: the watch sends the kept notice when it is free (notices_tick)
    : >"$unsent"
    case "$rc:$SEAT_NOW" in 2:dialog|2:limit) say "held: $LEAD $(seat_why). The event is logged, and squad watch sends your notice when $LEAD is free: $msg" ;; *) say "$away" ;; esac
    return 0
  fi
  say "told $LEAD: $msg"
}
