
# ==== queue: the dispatches that wait for a seat =====================================================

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
    st=""; held_by=""; mute=""; n=0; noted=""; sends=""; free_at=""; told=""; gone=0; poll=${SQUAD_QUEUE_POLL:-15}; asleep=${poll%%.*}; asleep=$((300 + ${asleep:-0})); t0=$(date +%s); q0=$t0; nth=""; remind=0
    pause() { # not sent at this look: the lead gets a reminder after each DISPATCH_QUEUE_WAIT for the first task of the queue, after two for the next one, and so on: the first one can hang; one that cannot be sent is tried at the next look
      local why=${held_by:-$sends}
      [ "$n" = "$nth" ] || { nth=$n; remind=$((t0 + (n + 1) * DISPATCH_QUEUE_WAIT)); }
      case "$n:$st" in
        *:off|[1-9]*:idle|[1-9]*:done) ;;   # gone ends the wait; a free seat has its own line below
        *) if [ "$t0" -ge "$remind" ]; then
            [ -n "$why" ] || [ "$st" != working ] || [ -z "$(open_tasks | awk -v s="$seat" '$1 == s')" ] || why="it works on its open task"
            why=${why:-its state: $st}; [ "$n" = 0 ] || why="$n before it in the queue, $why"
            # tell_lead, here and below: a line kept for later could be false when the lead reads it
            ! tell_lead "[squad] $task still waits for $seat after $(((t0 - q0) / 60)) min ($why). It stays in the queue." || remind=$((t0 + (n + 1) * DISPATCH_QUEUE_WAIT))
          fi ;;
      esac
      sleep "$poll"
    }
    while :; do
      t1=$(date +%s); dt=$((t1 - t0)); t0=$t1
      # a longer step is a sleep of the machine, in which nobody could see the seat; a usage limit ends by itself, and the lead knows of it
      if [ "$st" = limit ] || [ "$dt" -gt "$asleep" ]; then remind=$((remind + dt)); fi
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
