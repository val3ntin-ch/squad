
# ==== watch: the ticks, the alerts, the observer, the nightly run =====================================

lead_lines_tick() { # the kept lines, oldest first; the first that is not sent ends the tick
  # Two watches can run at once (the strip, and squad watch --once): each line is claimed (mv to a hidden name with the
  # pid) before it is sent, so it goes out once. A line that is not sent, or whose claimer is gone, gets its name back.
  local d="$TEAM_DIR/observer/.lead-lines" f c p
  for c in "$d"/.claim.*; do
    [ -f "$c" ] || continue
    p=${c##*/.claim.}; p=${p%%.*}
    kill -0 "$p" 2>/dev/null || mv "$c" "$d/${c##*/.claim."$p".}" 2>/dev/null || true
  done
  for f in "$d"/*; do
    [ -f "$f" ] || continue
    c="$d/.claim.$$.${f##*/}"
    mv "$f" "$c" 2>/dev/null || continue   # another watch has it
    if tell_lead "$(cat "$c")"; then rm -f "$c"; else mv "$c" "$f"; return 0; fi
  done
}

lead_session() { local id=""; { read -r id <"$TEAM_DIR/seats/$LEAD.session"; } 2>/dev/null || true; [[ "$id" =~ ^[A-Za-z0-9-]+$ ]] || id=-; echo "$id"; }
lead_context() { # <kind> <session> -> "<tokens> <call>": all that the lead's last model call held, and that call's id; nothing when it is not measured
  local f
  while IFS= read -r f; do
    case "$f" in */subagents/*) continue ;; esac
    # a call before the last compaction says nothing about the conversation now. LC_ALL=C: the cut can be inside a letter, and macOS's awk stops there
    tail -c 2000000 "$f" 2>/dev/null | LC_ALL=C awk '/"subtype":"compact_boundary"/ { n = 0; next } { l[n++] = $0 } END { for (i = 0; i < n; i++) print l[i] }' 2>/dev/null | token_extract "$1" /dev/stdin 2>/dev/null | awk -F '\t' '{ n = $3 + $4 + $5 + $6; k = $1; sub(/^.*:/, "", k) } END { if (NR) print n, k }' || true
    return 0
  done < <(token_files "$1" "$2")
}
lead_told() { # <kind> <session> -> when the newest message reached the lead (seconds), also one that was queued into its turn; 0: none
  local f s=""
  while IFS= read -r f; do
    case "$f" in */subagents/*) continue ;; esac
    s=$(tail -c 2000000 "$f" 2>/dev/null | jq -rR 'fromjson? | objects | select((.type == "user" and .isMeta != true and ((.message.content? | type) == "string" or ((.message.content? | type) == "array" and all(.message.content[]; .type? != "tool_result"))))
      or (.type == "attachment" and .attachment.type? == "queued_command")) | .timestamp | strings | try (sub("\\.[0-9]+"; "") | fromdateiso8601) catch empty' 2>/dev/null | tail -1) || true
    break
  done < <(token_files "$1" "$2")
  echo "${s:-0}"
}
lead_merges() { awk "$LEDGER_AWK"'D ~ / / && (E == "MERGE" || E == "CANDIDATE_MERGED") { n++ } END { print n + 0 }' "$TEAM_DIR/events.log" 2>/dev/null || echo 0; }
lead_news() { local f; for f in "$TEAM_DIR"/observer/.notices/* "$TEAM_DIR"/observer/.lead-lines/*; do [ ! -f "$f" ] || return 0; done; return 1; }

# ticket 041: after a merge, a lead with a large conversation writes HANDOFF.md and starts again from the files.
# observer/.lead-clear: <phase> <tokens> <since> <session> <last call>
#   asked: HANDOFF.md is asked for. written: it is there, and the lead did nothing after it. going: /clear is typed next, and
#   squad's other messages to the lead wait (lead_held). line: the new conversation got its
#   first line; <last call> is then the call before that line, often none.
lead_clear_tick() { mkdir -p "$TEAM_DIR/observer"; one_watch "$TEAM_DIR/observer/.lead-clear.tick" lead_clear_tick_1; }
lead_clear_tick_1() {
  local f="$TEAM_DIR/observer/.lead-clear" i kind clear phase="" tokens=0 at=0 was="" key="" id now ctx call i2 rc wrote
  i=$(seat_index "$LEAD") || return 0
  kind=${S_KIND[$i]}; clear=$(clear_cmd "$kind"); [ "$kind" = claude ] || return 0   # Codex: not measured when its new session id shows
  { read -r phase tokens at was key <"$f"; } 2>/dev/null || true; digits tokens; past at
  id=$(lead_session); now=$(date +%s)
  case "$phase" in going|line) lead_restart; return 0 ;; esac
  [ "$LEAD_CLEAR_TOKENS" -gt 0 ] || return 0
  if [ -f "$TEAM_DIR/READY.md" ] && [ "$(open_rows | cut -d' ' -f1)" = 0 ]; then return 0; fi   # the work is done: the owner may be talking to the lead
  if [ -n "$phase" ] && [ "$id" != "$was" ]; then rm -f "$f"; return 0; fi   # another conversation than the one that was asked
  [ "$(lead_merges)" -gt "$(num_in "$TEAM_DIR/observer/.lead-cleared")" ] || return 0
  seat_may_type command "$LEAD" && ! seat_busy "$LEAD" || return 0
  read -r ctx call <<<"$(lead_context "$kind" "$id")" || true
  if [ -n "$phase" ]; then
    if [ "$TEAM_DIR/HANDOFF.md" -nt "$f" ]; then
      # a message that came after the handoff, or in its second, before any look: what it said can be in no file: asked again
      wrote=$(stat -c %Y "$TEAM_DIR/HANDOFF.md" 2>/dev/null || stat -f %m "$TEAM_DIR/HANDOFF.md" 2>/dev/null) || wrote=0
      [ "$(lead_told "$kind" "$id")" -lt "$wrote" ] || { rm -f "$f"; return 0; }
      phase=written; key=$call; put "$f" "$phase $tokens $at $was $key"
    elif [ "$phase" = written ] && [ "$key" != "$call" ]; then rm -f "$f"; return 0   # it went on after the handoff: asked again
    elif [ "$phase" = asked ]; then [ $((now - at)) -ge 1800 ] || return 0; phase=""; fi
  fi
  ! lead_news || return 0   # it has reports to act on
  if [ -z "$phase" ]; then
    [ "${ctx:-0}" -gt "$LEAD_CLEAR_TOKENS" ] || { rm -f "$f"; return 0; }
    # only at its empty prompt: a /clear that was not taken can still stand there; with any text in the line the clear would not follow
    seat_may_type task "$LEAD" && input_empty "$LEAD" || return 0
    put "$f" "asked $ctx $now $id $call"   # before the send: the handoff is newer than its question
    tell_lead "[squad] Your conversation holds $ctx tokens, and each step reads them again. First put what $OWNER_NAME told you where it belongs: a decision in DECISIONS.md, a requirement in SPEC.md or the brief. Then write $TEAM_DIR/HANDOFF.md, about 40 lines: what $OWNER_NAME told you that is in no other file, in their own words (keep the lines of the old HANDOFF.md that still hold); what you wait for; your next step. Then end your turn: squad clears the conversation when you are free. When anything happens before that, correct HANDOFF.md before you end that turn." \
      || rm -f "$f"
    return 0
  fi
  put "$f" "going $tokens $now $was $key"
  sleep "${SQUAD_MODEL_WAIT:-2}"   # a message that was typed just before now shows: the lead works on it
  read -r ctx call <<<"$(lead_context "$kind" "$id")" || true
  if lead_news || [ "$call" != "$key" ] || ! input_empty "$LEAD"; then rc=2;   # a text the owner is still writing: /clear would go in behind it
  else rc=0; seat_send command "$LEAD" "$clear" 2>/dev/null || rc=$?; fi
  if [ "$rc" = 2 ]; then put "$f" "written $tokens $now $was $key"; return 0; fi   # nothing was typed. 1: herdr can have typed it all the same, and the session tells
  phase=going; at=$now
  for ((i2 = 0; i2 < ${SQUAD_CLEAR_WAIT:-30}; i2++)); do id=$(lead_session); [ "$id" = "$was" ] || break; sleep 1; done
  [ "$id" = "$was" ] || wait_ready "$LEAD" "$kind" 10 || true
  lead_restart
}
lead_restart() { # in lead_clear_tick_1, with its variables: the first line of the new conversation; not taken: a later tick goes on here
  local LEAD_CLEARING=1 line
  if [ "$id" = "$was" ]; then [ $((now - at)) -lt 120 ] || rm -f "$f"; return 0; fi   # the clear was not taken: from the start again
  seat_may_type task "$LEAD" || [ "$phase:$SEAT_NOW" = line:busy ] || return 0   # only at its empty prompt
  # going: the line was not sent, also when another message came first in the new conversation
  ctx=""; call=""; read -r ctx call <<<"$(lead_context "$kind" "$id")" || true
  if [ "$phase" = going ] || { [ "$SEAT_NOW" != busy ] && [ "$call" = "$key" ]; }; then
    line="[squad] Your conversation was cleared; the work goes on. Read $TEAM_DIR/HANDOFF.md, $TEAM_DIR/TASKS.md, \"Decisions and constraints\" in $TEAM_DIR/SPEC.md (it wins over your role file) and the last 60 lines of $TEAM_DIR/events.log, which is newer than HANDOFF.md where they differ. For a task that is not merged and that those lines do not name: grep -E '[ =]<ID>( |$)' $TEAM_DIR/events.log | tail -5 (an APPROVE with no candidate after it goes into the next candidate). Open a brief or a report only when a step needs it. Then continue from the current state; when every task is merged, that is \"Finishing\". Never redo a merged task."
    tell_lead "$line" || return 0
    put "$f" "line $tokens $now $was $call"
    wait_started "$LEAD" "$line" "${SQUAD_CLEAR_WAIT:-30}" || return 0
  fi
  put "$TEAM_DIR/observer/.lead-cleared" "$(lead_merges)"; rm -f "$f"
  seat_log_event "$LEAD" - SEAT_CLEARED "tokens=$tokens" || true
}

intents_tick() { # a dispatch whose process died between its intent and its send: the intent ends and the lead is told; squad sends nothing again
  local seat task id
  while read -r id seat task; do   # in a subshell: a lock that stays ends this look, not the watch
    [ -z "$id" ] || proc_runs "$id" || ( SQUAD_MUTEX_TRIES=${SQUAD_MUTEX_TRIES:-25}; transact intent_end "$id" "$seat" "$task" ) || break   # the next look goes on
  done <<<"$(open_intents)"
}
intent_end() { # <id> <seat> <task>: in transact: another watch, or a new dispatch, can have ended it meanwhile
  # the line for the lead is kept before the event: a watch that stops here tells it twice, never not at all
  [ -w "$TEAM_DIR/events.log" ] && grep -qxF -- "$*" <<<"$(open_intents)" \
    && lead_keep "[squad] the dispatch of $3 to $2 stopped before it was sent (its process is gone). Look at squad state $3 first; when no seat has it, send it again with the options and the text you gave it. (Notification: first finish what you were doing.)" \
    && log_event "$2" "$3" DISPATCH_FAILED "id=$1 intent=ended its process ended before the send"
}

# squad watch — the live board in the team tab, refreshed every 20 s:
#   plan usage · progress of the whole goal · every task with its state and
#   owner · every seat's state and the last event.
# Colour only on a terminal (and never with NO_COLOR), so --once stays plain.
# ---- trouble: dead, login, blocked and stalled seats ---------------------------
# A seat that stops on a sign-in error, a prompt, or simply stops working with a
# task open sends no message. The watch loop finds it, shows it in red, writes
# one line to events.log and tells the lead once (a live team: 72 min unseen).
seat_trouble() { # <agents json> <index> <open task or ""> [<the seat's screen text> <its state (seat_now)>] -> dead|login|blocked|stalled|""
  local json=$1 i=$2 task=$3 name state text since now f
  name=${S_NAME[$i]}
  state=$(seat_state "$json" "$name")
  f="$TEAM_DIR/observer/.seen/$name"
  now=$(date +%s)
  if [ "$state" = working ]; then rm -f "$f"; return 0; fi
  if [ "$state" = off ]; then [ -z "$task" ] || up_runs || echo dead; return 0; fi
  if [ $# -ge 4 ]; then text=$4; else text=$(pane_text "$name"); fi
  case "$(printf '%s\n' "$text" | tail -12)" in *"Please run /login"*|*"API Error: 401"*|*"API Error: 403"*|*"OAuth token has expired"*|*"Invalid API key"*) echo login; return 0 ;; esac
  # a seat that shows a dialog is blocked, never stalled: in a narrow pane herdr shows a seat with a question as idle
  if [ "$state" = blocked ] || [ "${5:-$(seat_now "$name" "$json" "$text")}" = dialog ]; then rm -f "$f"; echo blocked; return 0; fi   # and its stall clock starts again after the dialog
  [ -n "$task" ] || { rm -f "$f"; return 0; }
  # busy, not stalled: the seat's own heavy run is alive, or it waits in the heavy queue or on background work
  if seat_busy "$name"; then rm -f "$f"; return 0; fi
  mkdir -p "$(dirname "$f")"
  # the clock's file can be gone or empty here (the seat's hook removes it at any moment): the clock then starts now
  since=$(time_in "$f"); [ "$since" -gt 0 ] || { since=$now; echo "$now" >"$f"; }
  [ $((now - since)) -ge $((STALL_MINUTES * 60)) ] && echo stalled
  return 0
}

trouble_hint() { # <kind> <seat>
  case "$1" in
    dead) echo "its agent is gone (closed pane or crash): run 'squad up' to start it again" ;;
    login) echo "it shows a sign-in error: $OWNER_NAME must run /login in its pane" ;;
    blocked) echo "it shows a prompt or a question and waits for $OWNER_NAME's answer: squad queues any dispatch to it and sends it after the answer (read it with squad herdr agent read $2 --source visible)" ;;
    stalled) echo "it has an open task and has not worked for $STALL_MINUTES min: read its pane, then re-send or re-dispatch" ;;
  esac
}

alert_trouble() { # <index> <trouble> <task>: once per seat and kind
  local name=${S_NAME[$1]} kind=$2 task=$3 f hint
  f="$TEAM_DIR/observer/.alerted/$name"
  mkdir -p "$(dirname "$f")"
  if [ "$(cat "$f" 2>/dev/null)" = "$kind" ]; then
    [ -e "$f.untold" ] || return 0   # logged, and the lead could not be told yet (it showed a dialog): only the message, again
  else
    echo "$kind" >"$f"; rm -f "$f.untold"
    # the watch's own finding, never the seat's report: SEAT_BLOCKED is not the BLOCKED a seat reports with squad done
    seat_log_event "$name" "${task:--}" "SEAT_$(echo "$kind" | tr '[:lower:]' '[:upper:]')"
  fi
  hint=$(trouble_hint "$kind" "$name")
  [ "$name" = "$LEAD" ] && return 0
  # seat_restart on: the watch starts a gone seat again itself (seats_tick), so "run 'squad up'" is not typed into the
  # lead. The line is kept back, and goes out only when squad has stopped restarting the seat.
  if [ "$kind" = dead ] && [ "$SEAT_RESTART" = on ] && [ ! -e "$TEAM_DIR/observer/.watchdog/restart-$name.stopped" ]; then : >"$f.untold"; return 0; fi
  if tell_lead "[squad] $name is $kind${task:+ on $task}: $hint. (Notification: first finish what you were doing.)"; then rm -f "$f.untold"; else : >"$f.untold"; fi
}

# ticket 035: a row is open unless its status says merged, done, closed or not needed (a live team writes "**merged** 21 Nov …");
# the open rows that wait for the owner are named, so the owner sees what unblocks the team
open_rows() { # -> "<n> <id>...": the open rows of TASKS.md, and those that wait for the owner
  [ -f "$TEAM_DIR/TASKS.md" ] || { echo 0; return 0; }   # gawk prints its END for a missing file, then fails
  awk -F'|' -v o="$(printf '%s' "$OWNER_NAME" | tr '[:upper:]' '[:lower:]')" '/^\| *T-[0-9]/ { st = tolower($5); h = st; gsub(/[*_`]/, "", h); sub(/^ +/, "", h)
      if (h ~ /^(merged|done|closed|not needed)([^a-z]|$)/) next   # only the first word of the status: unmerged or reopened rows stay open
      n++; if (h ~ /^stopped([^a-z]|$)/ || st ~ /open decision|decision for|waits for d-[0-9]/ || index(st, "waits for " o)) { id = $2; gsub(/ /, "", id); w = w " " id } }
    END { print n + 0, w }' "$TEAM_DIR/TASKS.md" 2>/dev/null || echo 0
}

idle_dev_check() { # <index> <state> <open task> <its state (seat_now)>: a dev with nothing to do (GUPP: work on the hook gets run)
  local name=${S_NAME[$1]} f a now since
  f="$TEAM_DIR/observer/.idle/$name"; a="$TEAM_DIR/observer/.idle/$name.told"
  [ "$IDLE_MINUTES" -gt 0 ] || return 0
  if [ -n "$3" ] || [ "$2" = working ] || [ "$2" = off ] || seat_busy "$name" || [ "$4" = dialog ]; then rm -f "$f" "$a" "$a.owner"; return 0; fi
  # the work is done: the reminder would only cost the lead a turn; the idle time counts from the next open row
  if [ -f "$TEAM_DIR/READY.md" ] && [ "$(open_rows | cut -d' ' -f1)" = 0 ]; then rm -f "$f" "$a" "$a.owner"; return 0; fi
  mkdir -p "$(dirname "$f")"; now=$(date +%s)
  since=$(time_in "$f")   # the other watch can remove it meanwhile
  [ "$since" -gt 0 ] || { since=$now; echo "$now" >"$f"; }
  if [ $((now - since)) -ge $((IDLE_MINUTES * 60)) ] && [ ! -f "$a" ] \
     && tell_lead "[squad] $name has had no task for $(( (now - since) / 60 )) min: write its next brief and dispatch it (squad dispatch $name <ID>). (Notification: first finish what you were doing.)"; then
    : >"$a"   # told; a lead that shows a dialog is told at a later tick
    log_event "$name" - IDLE "no task for $(( (now - since) / 60 )) min"
  fi
  # nothing happened: after IDLE_OWNER_MINUTES the owner is told once, when tasks are open (ticket 024), also when the
  # lead could not be told (it shows a dialog)
  if [ $((now - since)) -ge $((IDLE_OWNER_MINUTES * 60)) ] && [ ! -f "$a.owner" ]; then
    local open waits nw
    read -r open waits < <(open_rows)
    [ "${open:-0}" -gt 0 ] || return 0
    nw=0; [ -z "$waits" ] || nw=$(wc -w <<<"$waits" | tr -d ' ')
    : >"$a.owner"
    log_event "$name" - IDLE "no task for $(( (now - since) / 60 )) min, $open open task(s)${waits:+, $nw wait for $OWNER_NAME ($waits)}: $OWNER_NAME is told"
    v_notify "squad: $name has no task" "$name has had no task for $(( (now - since) / 60 )) min; $open open task(s) in TASKS.md${waits:+; $nw wait for $OWNER_NAME: $waits}."
  fi
}

# A condition that still holds (ticket 025): the caller calls owner_alert at every tick while it holds and
# owner_alert_end when it ends. The owner is told at once, then again every OWNER_REPEAT_MINUTES, OWNER_REPEATS times at most.
OWNER_REPEAT_MINUTES=30 OWNER_REPEATS=3
owner_alert() { # <key> <title> <body>
  local f="$TEAM_DIR/observer/.watchdog/held-$1" n=0 last=0 now; now=$(date +%s)
  mkdir -p "$TEAM_DIR/observer/.watchdog"
  if [ -f "$f" ]; then
    read -r n last <"$f" || true; digits n; past last
    [ "$n" -le "$OWNER_REPEATS" ] && [ $((now - last)) -ge $((OWNER_REPEAT_MINUTES * 60)) ] || return 0
  fi
  put "$f" "$((n + 1)) $now"
  if [ "$n" -gt 0 ]; then v_notify "$2" "$3 (reminder $n of $OWNER_REPEATS)"; else v_notify "$2" "$3"; fi
}
owner_alert_end() { rm -f "$TEAM_DIR/observer/.watchdog/held-$1"; }

# ---- each seat by itself (ticket 023) ---------------------------------------------
# A seat that waits for the owner, is stuck, or runs without its squad options is handled while the other
# seats work. squad never answers a seat's question or permission prompt: it only tells the owner.
BLOCKED_MINUTES=5        # a seat blocked this long (and no hook told squad sooner): tell the owner
RESTART_GAP_MINUTES=10   # at most one automatic restart of a seat in this time
RESTART_MAX=3            # after this many restarts of a seat in one hour squad stops and tells the owner, until 'squad up'
NOTICE_RESENDS=3         # after the owner was told of a notice, it is sent to the lead this many times more, then no more

seat_question() { # <seat> -> the first line of what it asks, from its screen
  local t; t=$(pane_tail "$1" 15 | sed 's/^[[:space:]│]*//; s/[[:space:]│]*$//' | grep -v '^$' || true)
  clip 200 "$({ grep -m1 '?' <<<"$t" || head -1 <<<"$t"; } || true)"
}

seat_restart() { # <index> <open task> <why>: start the seat again with its full options (start_seat, as 'squad up' does); true when it runs again
  local i=$1 task=$2 why=$3 name=${S_NAME[$1]} mk="$TEAM_DIR/observer/.watchdog" f now n ws pane round quit agents st last first hold=""
  ! up_runs || return 1   # 'squad up' runs: it starts the seats itself
  f="$mk/restart-$name"; now=$(date +%s)
  if [ ! -e "$f.stopped" ]; then
    n=$(awk -v t="$now" '$1 ~ /^[1-9][0-9]*$/ && $1 > t - 3600 && $1 <= t + 60' "$f" 2>/dev/null | wc -l | tr -d ' ')
    [ "$n" -lt "$RESTART_MAX" ] || { : >"$f.stopped"; seat_log_event "$name" "${task:--}" SEAT_RESTART_STOPPED "$n restarts in one hour: $why"; }
  fi
  if [ -e "$f.stopped" ]; then   # stopped: nothing more, also after the hour, until 'squad up' or the seat is seen healthy (seats_tick)
    owner_alert "restart-$name" "squad: $name does not stay up" "squad restarted it $RESTART_MAX times in one hour ($why) and stopped. Read its pane, then run squad up."
    return 1
  fi
  last=$(tail -1 "$f" 2>/dev/null || true); past last
  [ $((now - last)) -ge $((RESTART_GAP_MINUTES * 60)) ] || return 1
  ws=$(herdr_team workspace list 2>/dev/null | jq -r --arg l "$(basename "$REPO") team" '.result.workspaces[] | select(.label == $l) | .workspace_id' 2>/dev/null | head -1) || ws=""
  pane=""; [ -z "$ws" ] || pane=$(herdr_team pane list --workspace "$ws" 2>/dev/null | jq -r --arg l "$name" '.result.panes[] | select(.label == $l) | .pane_id' 2>/dev/null | head -1) || pane=""
  if [ -z "$pane" ]; then   # its pane is closed: only 'squad up' lays out a new one
    owner_alert "restart-$name" "squad: $name is gone" "Its pane is closed${task:+ and $task is open}: run squad up."
    return 1
  fi
  # The tick's state is old by now, and herdr reads it from the screen: read it again, and type only into a seat that
  # is free. squad never types into a seat that works, is busy, gets a dispatch or shows a dialog.
  agents=$(herdr_team agent list 2>/dev/null) || agents=""
  st=$(seat_state "$agents" "$name" 2>/dev/null) || st=""
  case "$st" in
    idle|"done")
      if seat_busy "$name"; then hold="it has a run, a place in the heavy queue or background work"
      elif queue_lock_held "$name"; then hold="a dispatch is being delivered to it"
      # the input line must be empty: wait_ready takes a line with text (a hint), and "/exit" would go in after a draft
      elif ! seat_may_type command "$name" "$agents" || ! wait_ready "$name" "${S_KIND[$i]}" 0 || ! input_empty "$name"; then hold="it is not at an empty prompt (a dialog, a menu, its usage limit or text in its input line; $SEAT_NOW)"; fi ;;
    off)   # as 'squad up': an agent herdr sees in the pane without a name is not gone; anything but a bare shell is not typed into
      if [ -n "$(jq -r --arg p "$pane" '.result.agents[] | select(.pane_id == $p and .name == null) | .pane_id' <<<"$agents" 2>/dev/null)" ]; then hold="an agent without a name runs in its pane"
      elif [ "$(pane_shell "$pane")" != shell ]; then hold="its pane does not show a bare shell"; fi ;;
    *) hold="it is ${st:-not readable} now" ;;
  esac
  if [ -n "$hold" ]; then   # nothing is typed; the next tick looks again, and the owner is told when it stays so
    [ -f "$mk/defer-$name" ] || put "$mk/defer-$name" "$now"
    first=$(time_in "$mk/defer-$name")
    [ $((now - first)) -lt $((RESTART_GAP_MINUTES * 60)) ] \
      || owner_alert "restart-$name" "squad: $name needs a restart" "squad does not start it again ($why) while $hold. Read its pane, then run squad up."
    return 1
  fi
  rm -f "$mk/defer-$name"
  echo "$now" >>"$f"
  if [ "$st" != off ]; then   # the agent runs: end it at its own prompt, then start it again in the same pane
    quit=/exit; [ "${S_KIND[$i]}" != codex ] || quit=/quit
    : >"$f.undone"   # squad ends it: it owes the start, also for a seat with no task
    seat_send command "$name" "$quit" 2>/dev/null || true
    wait_for_state "$name" "${SQUAD_EXIT_WAIT:-20}" off || { seat_log_event "$name" "${task:--}" SEAT_RESTART_FAILED "it did not exit: $why"; return 1; }
  fi
  local rc=0
  ( HERDR_SOCKET_PATH=$(cat "$TEAM_DIR/herdr.sock" 2>/dev/null || true)
         if [ -n "$HERDR_SOCKET_PATH" ]; then export HERDR_SOCKET_PATH; else unset HERDR_SOCKET_PATH; fi
         START_FAILED=0; start_seat "$i" "$pane"; case "$START_FAILED" in 0) ;; stopped) exit 3 ;; *) exit 1 ;; esac ) >/dev/null 2>&1 || rc=$?
  [ "$rc" != 3 ] || return 1   # herdr stopped (logged): the seat did not fail
  if [ "$rc" != 0 ]; then
    seat_log_event "$name" "${task:--}" SEAT_RESTART_FAILED "it did not become ready: $why"
    owner_alert "restart-$name" "squad: $name did not start again" "squad started it again ($why) and it did not become ready. Read its pane, then run squad up."
    return 1
  fi
  owner_alert_end "restart-$name"; rm -f "$f.undone"
  seat_log_event "$name" "${task:--}" SEAT_RESTART "$why"
  # a lead or a dev goes on with its open task (ticket 023); other seats wait for the lead's next dispatch
  case "${S_ROLE[$i]}" in lead|dev) ;; *) return 0 ;; esac
  # what is not sent now (it started into a dialog) goes out at a later tick: lead_lines_tick, and seats_tick for a dev (seats/<seat>.note)
  local note=""
  if [ -n "$task" ]; then
    round=$(awk -v s="$name" -v t="$task" "$LEDGER_AWK"'D ~ / / && S == s && K == t && E == "DISPATCH" { r = 1; for (k = A; k <= NF; k++) if ($k ~ /^round=[0-9]+$/) r = substr($k, 7) } END { print r + 0 }' "$TEAM_DIR/events.log" 2>/dev/null || echo 1)
    [ "$round" -ge 1 ] 2>/dev/null || round=1
    note="[squad] squad started you again at $(date +%H:%M) ($why). Your open task: $(default_task_line "${S_ROLE[$i]}" "$task" "$round" "$name")"
  elif [ "${S_ROLE[$i]}" = lead ]; then note=$(restart_note lead); fi
  [ -n "$note" ] || return 0
  if [ "$name" = "$LEAD" ]; then lead_line "$note" || true
  elif seat_send message "$name" "$note" 2>/dev/null; then rm -f "$TEAM_DIR/seats/$name.note"
  else put "$TEAM_DIR/seats/$name.note" "$task" "$note"; fi
  return 0
}

seats_tick() { # <agents json>
  local agents=$1 mk="$TEAM_DIR/observer/.watchdog" i n name st task now up=0 w q kind why opt opens wl bare="it ran without its squad options"
  n=$(seat_count); now=$(date +%s); opens=$(open_tasks)
  for ((i = 0; i < n; i++)); do [ "$(seat_state "$agents" "${S_NAME[$i]}")" = off ] || up=1; done
  [ "$up" = 1 ] || return 0   # a team that is down (no seat runs) is not in trouble
  for ((i = 0; i < n; i++)); do
    name=${S_NAME[$i]}; st=$(seat_state "$agents" "$name"); task=$(awk -v s="$name" '$1 == s { print $2; exit }' <<<"$opens")
    # the note of its restart that could not be typed then, while the same task is open
    # (claimed before it is typed, as in lead_lines_tick; a claim whose watch is gone, or that is not sent, goes back, never over a newer note)
    w="$TEAM_DIR/seats/$name.note"
    for q in "$w".claim.*; do
      if [ -f "$q" ] && ! kill -0 "${q##*.}" 2>/dev/null; then ln "$q" "$w" 2>/dev/null || true; rm -f "$q"; fi
    done
    q="$w.claim.$$"
    if [ "$st" != off ] && [ -f "$w" ] && mv "$w" "$q" 2>/dev/null; then
      [ "$(head -1 "$q")" != "$task" ] || seat_send message "$name" "$(sed 1d "$q")" 2>/dev/null || ln "$q" "$w" 2>/dev/null || true
      rm -f "$q"
    fi
    # a. it waits for the owner: its hook said so (seats/<seat>.owner-wait), or herdr shows it blocked for BLOCKED_MINUTES
    #    (a seat with no record that herdr shows idle while its screen shows a menu counts as blocked)
    w="$TEAM_DIR/seats/$name.owner-wait"; wl=$(head -1 "$w" 2>/dev/null || true)
    if [ "$st" = blocked ] || { [ ! -f "$w" ] && { [ "$st" = idle ] || [ "$st" = "done" ]; } && has_menu "$(pane_text "$name")"; }; then
      [ -f "$mk/blocked-$name" ] || put "$mk/blocked-$name" "$now"
      if [ -f "$w" ] || [ $((now - $(time_in "$mk/blocked-$name"))) -ge $((BLOCKED_MINUTES * 60)) ]; then
        q=$(sed -n '2p' "$w" 2>/dev/null || true); [ -n "$q" ] || q=$(seat_question "$name")
        owner_alert "wait-$name" "squad: $name waits for you${task:+ ($task)}" "${q:-It shows a prompt or a question.}"
      fi
    elif owner_wait_open "$name" "$agents"; then   # the hook's record: in a narrow pane herdr shows a seat with a question as idle for the whole dialog
      q=$(sed -n '2p' "$w" 2>/dev/null || true)
      owner_alert "wait-$name" "squad: $name waits for you${task:+ ($task)}" "${q:-It shows a prompt or a question.}"
    else   # a record that is over ends; the record of a new dialog, written meanwhile, stays (wait_end)
      rm -f "$mk/blocked-$name"; [ ! -f "$w" ] || wait_end "$w" "$wl" || true
      [ -f "$w" ] || owner_alert_end "wait-$name"
    fi
    [ "$st" != working ] || owner_alert_end "fail-$name"
    # b. it is stuck (watch_once found it): the lead was told; the owner is told too, also while other seats work
    kind=$(cat "$TEAM_DIR/observer/.alerted/$name" 2>/dev/null || true)
    case "$kind" in
      stalled) owner_alert "stuck-$name" "squad: $name stalled${task:+ on $task}" "$(trouble_hint "$kind" "$name")" ;;
      login) owner_alert "stuck-$name" "squad: $name needs a sign-in" "$(trouble_hint "$kind" "$name")" ;;
      *) owner_alert_end "stuck-$name" ;;
    esac
    # c. its agent is gone with a task open (the lead: always), or it runs without its squad options (herdr resumed
    #    it bare). seat_restart off (the default; the owner, 21 Nov 2026): the watch ends and starts no seat; it logs
    #    the case and tells the owner. seat_restart on: start it again; a seat at work or at a prompt is left alone
    #    until it is idle.
    why=""
    if [ "$st" = off ]; then { [ -z "$task" ] && [ "$name" != "$LEAD" ] && [ ! -e "$mk/restart-$name.undone" ]; } || up_runs || why="its agent was gone"
    elif { [ "$st" = idle ] || [ "$st" = "done" ]; } && loads_role "${S_KIND[$i]}"; then
      opt=$(seat_options "$agents" "$i")
      if [ "$opt" = yes ]; then rm -f "$TEAM_DIR/seats/$name.no-options" "$mk/bare-$name"; owner_alert_end "bare-$name"; owner_alert_end "options-$name"
      elif [ "$opt" = no ] || [ -f "$TEAM_DIR/seats/$name.no-options" ]; then why=$bare; fi
    fi
    if [ "$SEAT_RESTART" != on ]; then
      case "$why" in
        "") owner_alert_end "gone-$name" ;;
        "$bare")
          owner_alert_end "gone-$name"
          [ -e "$mk/held-options-$name" ] || seat_log_event "$name" "${task:--}" SEAT_NO_OPTIONS "it runs without its squad options: $OWNER_NAME is told"
          owner_alert "options-$name" "squad: $name runs without its squad options" "$name runs without its squad options: end its agent in its pane when its work is finished, then run squad up." ;;
        *)
          [ -e "$mk/held-gone-$name" ] || seat_log_event "$name" "${task:--}" SEAT_GONE "its agent is gone: $OWNER_NAME is told"
          owner_alert "gone-$name" "squad: $name is gone${task:+ ($task)}" "$name is gone: run squad up." ;;
      esac
    elif [ "$why" = "$bare" ] && [ -e "$mk/bare-$name" ]; then
      # squad started it with its options and they still do not show: the check cannot be trusted here; never restart in a loop
      owner_alert "bare-$name" "squad: check $name's options" "squad started $name again and still cannot see its squad options in its process. Read its pane."
    elif [ -n "$why" ]; then
      if seat_restart "$i" "$task" "$why" && [ "$why" = "$bare" ]; then : >"$mk/bare-$name"; rm -f "$TEAM_DIR/seats/$name.no-options"; fi
    else   # nothing to start: a seat that runs is healthy again, so a stop of its restarts ends
      owner_alert_end "restart-$name"; rm -f "$mk/defer-$name"; [ "$st" = off ] || rm -f "$mk/restart-$name.stopped" "$mk/restart-$name.undone"
    fi
  done
}

# ---- notices to the lead, and the lead's wait for the owner (ticket 025) -------------
# A DONE, a verdict or a BLOCKED is one line in the lead's pane. squad keeps each one until the lead acts
# on the task, sends it again, and tells the owner when it stays unanswered.
notice_keep() { # <seat> <task> <status> <the line sent to the lead>
  local d="$TEAM_DIR/observer/.notices"; mkdir -p "$d"
  # the boundary is the report's own line: an event of the lead that came after it (a 'squad seen') counts
  [ -z "${SQUAD_TEST_NOTICE_PAUSE:-}" ] || sleep "$SQUAD_TEST_NOTICE_PAUSE"   # the test adds an event of the lead here
  put "$d/$2.$1" "$(date +%s) $(awk -v s="$1" -v t="$2" -v e="$3" "$LEDGER_AWK"'D ~ / / && S == s && K == t && E == e { n = NR } END { print n + 0 }' "$TEAM_DIR/events.log") $1 $3 $2" "$4"
  rm -f "$d/.sent-$2.$1" "$d/.owner-$2.$1" "$d/.unsent-$2.$1"
}

notices_tick() { mkdir -p "$TEAM_DIR/observer/.notices"; one_watch "$TEAM_DIR/observer/.notices/.tick" notices_tick_1; }
one_watch() { # <lock> <command>: one watch at a time: two watches (the strip, and squad watch --once) would each do the same
  local lk=$1 p
  # the lock is a symbolic link to its owner's pid, made in one step (like the heavy lock): it never exists without its owner
  [ ! -d "$lk" ] || rm -rf "$lk"   # a lock folder of an older squad
  if ! ln -s "$$" "$lk" 2>/dev/null; then
    p=$(readlink "$lk" 2>/dev/null || true)
    if [[ "$p" =~ ^[0-9]+$ ]] && kill -0 "$p" 2>/dev/null; then return 0; fi   # another watch's tick holds it
    rm -rf "$lk"; ln -s "$$" "$lk" 2>/dev/null || return 0                      # its holder is gone
  fi
  "$2" || true
  [ "$(readlink "$lk" 2>/dev/null)" != "$$" ] || rm -f "$lk"
}
# asked: the line at which this line's dispatch was asked for: its DISPATCH_QUEUED line when it waited in the queue
ASKED_AWK='
D ~ / / { asked = NR
  qc = ckind(0)   # the contract and the test of one task can both wait for the tester
  if (E == "DISPATCH_QUEUED") { if (!((S, K, qc) in qat)) qat[S, K, qc] = NR }
  else if (E ~ /^DISPATCH(_FAILED|_LOST|_DROPPED)?$/) {
    if (E != "DISPATCH" && !((S, K, qc) in qat)) qc = ckind(1)
    if ((S, K, qc) in qat) asked = qat[S, K, qc]; delete qat[S, K, qc] } }
'
notices_tick_1() {
  local d="$TEAM_DIR/observer/.notices" f b at nr raw seat status task line now sent once; now=$(date +%s)
  for f in "$d"/*; do
    [ -f "$f" ] || continue
    b=${f##*/}
    { read -r at nr seat status task && IFS= read -r line; } <"$f" || continue
    raw="$at $nr"; past at
    # the lead acted on the task after the notice: its own event for it (a verdict, a merge, 'squad seen', a candidate
    # that holds it), a new dispatch of it (not a contract request to another seat: squad sends those itself), or, for
    # a BLOCKED, a wait for the owner. A candidate's notice: the lead's event for it (CANDIDATE_MERGED, a new build of
    # it, 'squad seen'), any newer candidate build, or, after a FAIL, a dispatch of the candidate or of one of its tasks, or, after a PASS with test_once, a task sent back from it.
    # (a dispatch that was in the queue before the notice is older than it)
    once=""; case "$task" in CANDIDATE-*) [ ! -f "$TEAM_DIR/candidates/$task" ] || ! grep -qx once=on "$TEAM_DIR/candidates/$task" || once=on ;; esac
    if awk -v n="$nr" -v l="$LEAD" -v t="$task" -v st="$status" -v s="$seat" -v once="$once" "$LEDGER_AWK$ASKED_AWK"'
         D !~ / / { next }
         K == t && E == "CANDIDATE" { mine = $0; sub(/.*tasks=/, "", mine); mine = " " mine " " }   # a candidate: its tasks
         NR <= n { next }
         { disp = ((E == "DISPATCH" && asked > n) || E == "DISPATCH_QUEUED") }
         S == l && K == t && E != "ILLEGAL_TRANSITION" && E != "QUEUE_FIRST" { f = 1 }   # a warning, or a move in a queue, is no action
         t ~ /^CANDIDATE-/ {
           if (S == l && (E == "CANDIDATE" || (once == "on" && st == "PASS" && E == "SENT_BACK" && arg("from") == t))) f = 1   # sent back with no task left: no new candidate
           if (st == "FAIL" && disp && (K == t || index(mine, " " K " "))) f = 1
           next }
         disp && K == t && (index($0, "contract=1") == 0 || S == s) { f = 1 }
         S == l && E == "CANDIDATE" { x = $0; sub(/tasks=/, " ", x); if (index(x " ", " " t " ")) f = 1 }
         st == "BLOCKED" && S == l && E == "WAIT_OWNER" { f = 1 }
         END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null; then
      rm -f "$f" "$d/.sent-$b" "$d/.owner-$b" "$d/.unsent-$b"; continue
    fi
    sent=$(time_in "$d/.sent-$b"); [ "$sent" -gt 0 ] || sent=$at
    if [ -e "$d/.unsent-$b" ]; then   # its first send was held (the lead showed a dialog) or failed (squad done could not reach herdr): it goes out as soon as the lead is free
      # the lead's state is asked again for each line (tell_lead): a line just sent can make the lead open a dialog
      # squad done can replace the notice during the send (a newer report, with its own marker): then the marker stays
      if tell_lead "$line"; then
        put "$d/.sent-$b" "$now"
        [ "$(cat "$f" 2>/dev/null)" != "$raw $seat $status $task"$'\n'"$line" ] || rm -f "$d/.unsent-$b"
      fi
    elif [ $((now - sent)) -ge $((NOTICE_REDELIVER_MINUTES * 60)) ]; then
      # nothing is typed into a lead that shows a dialog (squad never answers one): the line goes out at a later tick
      if [ -e "$d/.owner-$b" ] && [ "$(num_in "$d/.owner-$b")" -ge "$NOTICE_RESENDS" ]; then :   # the owner knows: no line for ever
      elif tell_lead "$line (Sent again: no event of yours for $task since $(fmt_hm "$at"). When it needs no action: squad seen $task)"; then
        put "$d/.sent-$b" "$now"
        [ ! -e "$d/.owner-$b" ] || put "$d/.owner-$b" "$(( $(num_in "$d/.owner-$b") + 1 ))"
      fi
    fi
    if [ $((now - at)) -ge $((NOTICE_OWNER_MINUTES * 60)) ] && [ ! -e "$d/.owner-$b" ]; then
      : >"$d/.owner-$b"
      v_notify "squad: $task $status waits for the lead" "$seat reported $status on $task at $(fmt_hm "$at"); the lead has not acted on it$([ "$at" = 0 ] || echo " for $(( (now - at) / 60 )) min")."
    fi
  done
  return 0
}

# squad seen <task> — the lead says that it read the pending notices of a task and that they need no event of
# its own (a BLOCKED answered in the dev's pane, a CONTRACT answered with squad notify): they are not sent again.
cmd_seen() {
  find_repo; load_conf
  [ $# -eq 1 ] || die "usage: squad seen <task>"
  valid_task "$1"
  [ -z "${TEAM_ROLE:-}" ] || [ "$TEAM_ROLE" = "$LEAD" ] || die "only the lead (or $OWNER_NAME at a terminal) runs squad seen."
  log_event "$LEAD" "$1" SEEN
  say "$1: its pending notices are not sent again."
}

# squad wait-owner "<what>" | --done — the lead says that the team waits for the owner: a chosen wait, not a
# lost one. The owner is told now and reminded every owner_reminder_hours; the stall alarm is silent meanwhile.
cmd_wait_owner() {
  find_repo; load_conf
  local f="$TEAM_DIR/owner-wait" what=${1:-} now; now=$(date +%s)
  [ -z "${TEAM_ROLE:-}" ] || [ "$TEAM_ROLE" = "$LEAD" ] || die "$TEAM_ROLE cannot set the team's wait for $OWNER_NAME: only the lead runs squad wait-owner (report BLOCKED with squad done)."
  if [ "$what" = --done ]; then
    [ -f "$f" ] || { say "no wait for $OWNER_NAME is set."; return 0; }
    rm -f "$f" "$f.reminded"; log_event "$LEAD" - WAIT_OWNER_DONE
    say "the wait for $OWNER_NAME is over."; return 0
  fi
  [ -n "$what" ] || die 'usage: squad wait-owner "<what the team waits for>"  |  squad wait-owner --done'
  what=${what//$'\n'/ }
  log_event "$LEAD" - WAIT_OWNER "$what"
  put "$f" "$now $(wc -l <"$TEAM_DIR/events.log" | tr -d ' ') $now" "$what"; rm -f "$f.reminded"
  v_notify "squad: $(basename "$REPO") waits for you" "$what"
  say "$OWNER_NAME was told and is reminded every $OWNER_REMINDER_HOURS h. When the answer is there: squad wait-owner --done (a new dispatch ends the wait too)."
}

owner_wait_tick() {
  local f="$TEAM_DIR/owner-wait" at nr last what now r; now=$(date +%s)
  [ -f "$f" ] || return 0
  { read -r at nr last && IFS= read -r what; } < <(plain "$f") || return 0
  past at last
  # squad sends a deferred contract itself (dispatch): it is no answer. When that one failed in the queue, a later one is the lead's
  if [ -n "$(awk -v n="$nr" "$LEDGER_AWK$ASKED_AWK"'E == "CONTRACT_DEFERRED" { own[K] = 1 }
      E ~ /^DISPATCH_(FAILED|LOST|DROPPED)$/ && qc && (asked < NR || index($0, "contract=1")) { delete own[K] }
      E == "DISPATCH" && index($0, "contract=1") && (K in own) { delete own[K]; next }
      D ~ / / && asked > n && E == "DISPATCH" { print; exit }' "$TEAM_DIR/events.log" 2>/dev/null)" ]; then
    rm -f "$f" "$f.reminded"; log_event "$LEAD" - WAIT_OWNER_DONE "a new dispatch"; return 0
  fi
  r=$(time_in "$f.reminded"); [ "$r" -le "$last" ] || last=$r   # the newest reminder of this wait (one of an earlier wait is older than its start)
  [ $((now - last)) -ge $((OWNER_REMINDER_HOURS * 3600)) ] || return 0
  [ -z "${SQUAD_TEST_REMIND_PAUSE:-}" ] || sleep "$SQUAD_TEST_REMIND_PAUSE"   # the test ends the wait here
  # the reminder's time has its own file: writing the wait again would bring back a wait that 'squad wait-owner --done' just ended
  put "$f.reminded" "$now"
  v_notify "squad: $(basename "$REPO") still waits for you" "$what (since $(fmt_hm "$at"))"
}

READY_MINUTES=10   # approved work with no candidate in test: the lead is told after this long, then every 30 minutes, 3 times for one list
ready_tick() { # ticket 061: a merge that nobody starts
  local f="$TEAM_DIR/observer/.ready" r r1="" at n=0 last=0 key="" now; now=$(date +%s)
  has_role tester && { [ ! -f "$TEAM_DIR/owner-wait" ] || [ -L "$TEAM_DIR/owner-wait" ]; } || return 0
  # ok: the approved tasks, also those of the candidate in test (then nothing is told); one that its candidate failed on leaves, and waits again with the next candidate that takes it
  r=$(awk -v l="$LEAD" -v devs=" $(dev_seats) " "$LEDGER_AWK"'
    function add(k) { if (!(k in ok)) { ok[k] = D; ord[++n] = k; pos[k] = n } }
    BEGIN { ID = "^[A-Za-z0-9][A-Za-z0-9._-]*$" }
    D !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]$/ { next }   # a seat can write the log, and the text after the time goes into a command
    (K in us) && E !~ /^(DISPATCH|SEAT_|STALLED$|IDLE$|ILLEGAL_TRANSITION$)/ { delete us[K] }   # a finding of the watch about the seat is not its next event
    E == "DISPATCH_QUEUED" && index(devs, " " S " ") { q[K] = S; next }   # it goes back to its dev as soon as the seat is free
    (K in q) && q[K] == S && E ~ /^DISPATCH(_LOST|_DROPPED|_FAILED)?$/ { delete q[K] }
    (K in us) && us[K] == S && E ~ /^DISPATCH_(FAILED|NOT_STARTED)$/ { delete us[K]   # that dispatch did not start: as before it
      if (K == built) cur = uc; else { if (K in uo) ok[K] = uo[K]; if (K in ut) took[K] }
      next }
    S == l && E == "CANDIDATE" { cur = built = K; split("", inc); names = $0; if (!sub(/^.* tasks=/, "", names)) names = ""; m = split(names, a, " ")
      for (i = 1; i <= m; i++) if (a[i] ~ ID) { inc[a[i]]; took[a[i]]; add(a[i]) }
      # left out on purpose, but not when --from fixed the list, nor a task that a candidate took before
      if (arg("from") == "") for (k in ok) if (!(k in took)) delete ok[k]
      next }
    built != "" && K == built && E == "DISPATCH" { us[K] = S; uc = cur; cur = K; next }
    cur != "" && K == cur && E ~ /^(CANDIDATE_MERGED|FAIL|WITHDRAWN)$/ { cur = ""; end = D
      if (E == "CANDIDATE_MERGED") { built = ""; for (k in inc) delete ok[k] }
      next }
    built != "" && K == built && E == "PASS" { cur = K; next }   # also after its FAIL or WITHDRAWN: it waits for its merge
    S == l && E == "APPROVE" && K ~ ID && arg("head") != "" { add(K); delete q[K]; next }   # with no commit it has no branch, and no candidate can take it
    E == "CANDIDATE_FAIL" { if (K == built) { k = arg("task"); if (k in took) delete ok[k]; delete took[k]; delete us[k]; delete uo[k]; delete ut[k] } next }
    E ~ /^(MERGE|FAIL|SENT_BACK)$/ || (E == "DISPATCH" && index(devs, " " S " ")) || (S == l && E ~ /^(CHANGES|WITHDRAWN)$/) {
      if (E == "DISPATCH") { us[K] = S; delete uo[K]; delete ut[K]; if (K in ok) uo[K] = ok[K]; if (K in took) ut[K] }
      delete ok[K]; delete took[K] }
    END { if (cur != "") exit
      for (i = 1; i <= n; i++) { k = ord[i]; if (!(k in ok) || (k in q) || pos[k] != i) continue; if (since == "" || ok[k] < since) since = ok[k]; t = t " " k }
      if (t != "") print (end > since ? end : since) t }' "$TEAM_DIR/events.log" 2>/dev/null) || return 0
  [ -n "$r" ] || { rm -f "$f"; return 0; }
  at=$(day_epoch "${r:0:19}") || return 0
  [ $((now - at)) -ge $((READY_MINUTES * 60)) ] || return 0
  { IFS= read -r r1 && IFS= read -r key; } < <(plain "$f") || true
  [[ "$r1" =~ ^([0-3])\ (0|[1-9][0-9]{0,9})$ ]] && { n=${BASH_REMATCH[1]}; last=${BASH_REMATCH[2]}; } || r1=""   # a seat can write this file, and $(( )) runs a command in it
  [ "$last" -le "$now" ] || { n=0; last=0; }   # a time ahead (the clock was wrong) would keep the lead waiting
  [ "$key" = "$r" ] || n=0   # another list counts from 0, but the 30 minutes hold
  [ "$n" -lt 3 ] && [ $((now - last)) -ge 1800 ] || return 0
  # stored before it is sent: without a count the lead would get the line at each look
  { [ ! -e "$f" ] || [ -f "$f" ]; } && mkdir -p "$TEAM_DIR/observer" && put "$f" "$((n + 1)) $now" "$r" || return 0
  # a line that was not typed (2, 3) is not kept and not counted: the next look reads the list again. 1: herdr can have typed it, so it counts
  local rc=0; tell_lead "[squad] approved and in no candidate: ${r:20} (since $(fmt_hm "$at")), and no candidate is in test. Build one: squad candidate CANDIDATE-<n> ${r:20}. (Notification: first finish what you were doing.)" || rc=$?
  [ "$rc" -lt 2 ] || { if [ -n "$r1" ]; then put "$f" "$r1" "$key"; else rm -f "$f"; fi; }
}

# ---- squad nightly: the night's full run on GitHub (ticket 029) ----------------
# Each candidate runs the fast checks; the full suite runs once a night in GitHub Actions (the team's own workflow,
# team.conf "nightly_workflow <file name>"). squad reads the newest scheduled run of that workflow through gh.
# GitHub records a scheduled run under the repository's default branch, whatever ref the workflow checks out: the run
# is found by its workflow and its event, never by a branch, and its commit is the workflow's, not the tested one.
# One NIGHTLY event per run; a failed run is told to the lead (one line) and to the owner (one notification), once.
GH_LIMIT=${SQUAD_GH_LIMIT:-30}   # seconds one gh call may take: a gh that hangs must not stop the watch
gh_limited() { # <command...>: its output; false when it fails (then: the first line of its error) or does not end in GH_LIMIT s (124)
  local out p k=0 rc=0
  out=$(mktemp) || return 1
  ( run_in_group "$REPO" "$@" ) >"$out" 2>"$out.err" & p=$!
  while kill -0 "$p" 2>/dev/null; do
    if [ "$k" -ge $((GH_LIMIT * 5)) ]; then
      stop_group "$p"; kill_tree "$p" KILL; wait "$p" 2>/dev/null || true
      rm -f "$out" "$out.err"; echo "no answer in $GH_LIMIT s"; return 124
    fi
    sleep 0.2; k=$((k + 1))
  done
  wait "$p" || rc=$?
  if [ "$rc" = 0 ]; then cat "$out"; else head -1 "$out.err"; fi
  rm -f "$out" "$out.err"
  return "$rc"
}
cmd_nightly() { # prints the run; with no setting, no gh or no run it says so; always true
  find_repo; load_conf
  local gh=${SQUAD_GH:-gh} j id sha concl status at url res jobs="" names="" n ts old="" hint=""
  [ -n "$NIGHTLY_WORKFLOW" ] || { say "squad nightly: no workflow is set. Name the workflow that runs the full suite at night: nightly_workflow <file name> in $TEAM_DIR/team.conf."; return 0; }
  command -v "$gh" >/dev/null 2>&1 || { say "squad nightly: gh (the GitHub CLI) is not installed; the night's result is not read."; return 0; }
  j=$(gh_limited "$gh" run list --workflow "$NIGHTLY_WORKFLOW" --event schedule --limit 1 --json databaseId,headSha,conclusion,status,createdAt,url) \
    || { case "$j" in *[Aa]uth*|*401*|*403*|*[Ll]ogin*) hint=" (see: gh auth status)" ;; esac   # the hint only for an error about authentication
         say "squad nightly: gh could not list the runs of $NIGHTLY_WORKFLOW${j:+: $j}$hint."; return 0; }
  jq -e 'type == "array"' >/dev/null 2>&1 <<<"$j" || { say "squad nightly: the answer of gh is not a list of runs; the night's result is not read."; return 0; }
  id=$(jq -r '.[0].databaseId // empty' <<<"$j" 2>/dev/null || true)
  [[ "$id" =~ ^[0-9]+$ ]] || { say "squad nightly: no scheduled run of $NIGHTLY_WORKFLOW yet."; return 0; }
  { IFS=$'\t' read -r sha concl status at url ts; } < <(jq -r '.[0] | [.headSha, .conclusion, .status, .createdAt, .url, (.createdAt | try fromdateiso8601 catch 0)] | map(. // "" | tostring | gsub("[[:space:]]"; " ") | if . == "" then "-" else . end) | @tsv' <<<"$j") || true
  if [ "$status" != completed ]; then say "squad nightly: $at  $status (not ended yet)  $url"; return 0; fi
  res=FAIL; [ "$concl" != success ] || res=PASS
  if [ "$res" = FAIL ]; then   # the jobs that did not pass, each with its URL
    jobs=$(gh_limited "$gh" run view "$id" --json jobs | jq -r '.jobs[]? | select((.conclusion // "") as $c | $c != "" and $c != "success" and $c != "skipped" and $c != "neutral") | "\(.name) \(.url)" | gsub("[[:space:]]+"; " ")' 2>/dev/null || true)
  fi
  # a newest run older than 36 hours: the schedule may not be running
  [[ "$ts" =~ ^[0-9]+$ ]] && [ "$ts" -gt 0 ] && [ $(($(date +%s) - ts)) -gt 129600 ] && old=" ($(( ($(date +%s) - ts + 43200) / 86400 )) days old: the schedule may not be running)"
  say "squad nightly: $at$old  $res  $url  (workflow commit ${sha:0:12}: the default branch, not the tested commit)"
  [ -z "$jobs" ] || printf '  failed: %s\n' "$jobs" | sed '2,$s/^/  failed: /'
  # this run is on record: one event, one line, one notification. The watch and this command, or two watches, can read
  # the same run at once: bash makes the run's marker in one step (set -C: a new file or a failure), and only the caller
  # that made it logs and tells. Never mkdir for this: the mkdir of uutils 0.2.2 to 0.10.0 (the Rust coreutils of newer
  # Ubuntu releases) looks first and creates after, and it answers "made" for a folder that another caller made in between.
  mkdir -p "$TEAM_DIR/observer/.nightly-runs"
  ( set -C; : >"$TEAM_DIR/observer/.nightly-runs/$id" ) 2>/dev/null || return 0
  # the event and the lead's line: the number of failed jobs and the first 5; the run's page has the others
  if [ -n "$jobs" ]; then
    n=$(printf '%s\n' "$jobs" | grep -c . || true)
    names="$n failed job$([ "$n" = 1 ] || echo s): $(printf '%s\n' "$jobs" | sed -n '1,5p' | tr '\n' ';' | sed 's/;$//; s/;/; /g')"
    [ "$n" -le 5 ] || names="$names; and $((n - 5)) more: $url"
  fi
  log_event "$LEAD" - NIGHTLY "$res run=$id workflow_commit=$sha date=$at url=$url${names:+ failed: $names}"
  [ "$res" = FAIL ] || return 0
  lead_line "[squad] The nightly run of $at$old ($NIGHTLY_WORKFLOW) failed: ${names:-see the run}. Run: $url. Make a fix task for each failure (PROTOCOL, \"The fast gate and the nightly full run\"). (Notification: first finish what you were doing.)" || true
  v_notify "squad: the nightly run failed" "$(basename "$REPO"), $at: ${names:-see the run}. $url"
}
NIGHTLY_POLL=${SQUAD_NIGHTLY_POLL:-600}   # seconds between two questions of the watch to GitHub
nightly_tick() { # the watch: the same check, silent, once per NIGHTLY_POLL; a new run is handled once (cmd_nightly)
  local f="$TEAM_DIR/observer/.nightly-asked" now; now=$(date +%s)
  [ -n "$NIGHTLY_WORKFLOW" ] && command -v "${SQUAD_GH:-gh}" >/dev/null 2>&1 || return 0
  [ $((now - $(time_in "$f"))) -ge "$NIGHTLY_POLL" ] || return 0
  mkdir -p "$TEAM_DIR/observer"; put "$f" "$now"
  ( cmd_nightly ) >/dev/null 2>&1 || true
}
# The watchdog (observer S-48), from the team tab's strip: it tells the owner when the team stalls while
# work waits for the lead, when a seat stops at its usage limit, and when Claude's week reaches 80 %.
watchdog_tick() {
  local now last lastev wait key mk="$TEAM_DIR/observer/.watchdog" agents i name st text p7 rc w
  mkdir -p "$mk"; now=$(date +%s)
  # 1. a stall: no team event for stall_alert_minutes, and a verdict, a DONE or a test result is the newest event of a task
  lastev=$(awk "$LEDGER_AWK"'D ~ / / && S != "observer" && E != "IDLE" && E != "OBSERVE" && E != "STALLED" && E != "NOTIFY_NOT_SHOWN" && E != "NIGHTLY" && E != "ILLEGAL_TRANSITION" && E !~ /^SEAT_/ { l = D } END { print l }' "$TEAM_DIR/events.log" 2>/dev/null)
  if [ -n "$lastev" ]; then
    last=$(date -j -f '%Y-%m-%d %H:%M:%S' "$lastev" +%s 2>/dev/null || date -d "$lastev" +%s 2>/dev/null || echo "$now")
    agents=$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')
    if [ $(( (now - last) / 60 )) -ge "$STALL_ALERT_MINUTES" ] && [ -z "$(heavy_owner)" ] && { [ ! -f "$TEAM_DIR/owner-wait" ] || [ -L "$TEAM_DIR/owner-wait" ]; } \
       && ! jq -e '.result.agents[] | select(.agent_status == "working")' <<<"$agents" >/dev/null 2>&1; then
      # waiting for the lead: a task whose newest event is a verdict, a DONE or a test result, with no
      # queued dispatch after it, and (for an approved task) no candidate run started after it
      wait=$(awk "$LEDGER_AWK"'D ~ / / {
          if (K ~ /^CANDIDATE-/ && E == "DISPATCH") { open[K] = NR }
          if (K ~ /^CANDIDATE-/ && (E == "PASS" || E == "FAIL")) { delete open[K]; ended = NR }
          if (K ~ /^T-/ && E ~ /^(DISPATCH|DISPATCH_QUEUED|DONE|PASS|FAIL|APPROVE|CHANGES|SENT_BACK|MERGE|BLOCKED)$/) { e[K] = E; at[K] = NR } }
        END { held = 0; for (c in open) if (open[c] > held) held = open[c]
          for (t in e) if (e[t] ~ /^(DONE|PASS|FAIL|APPROVE|CHANGES|SENT_BACK)$/ && !(e[t] == "APPROVE" && held > at[t])) printf "%s %s ", t, e[t] }' "$TEAM_DIR/events.log" 2>/dev/null)
      key="$mk/stall-$last"
      if [ -n "$wait" ] && [ ! -e "$key" ]; then
        [ -e "$key.logged" ] || { : >"$key.logged"; log_event "$LEAD" - STALLED "no event for $(( (now - last) / 60 )) min while waiting: $wait"; }
        # a lead that shows a dialog gets the line at a later tick (the owner is told below at once)
        ! tell_lead "[squad] No event for $(( (now - last) / 60 )) min, and these wait for you: $wait. Read their newest report or review and act (dispatch the next round, merge, or put it in a candidate). (Notification: first finish what you were doing.)" || : >"$key"
      fi
      if [ -n "$wait" ]; then owner_alert "stall-$last" "squad: $(basename "$REPO") stalled" "No event for $(( (now - last) / 60 )) min; waiting for the lead: $wait"; fi
    fi
  fi
  # the alert ends when the newest event changes, not when the condition is false for one tick (the lead works for a minute)
  for key in "$mk"/held-stall-*; do [ "$key" = "$mk/held-stall-${last:-}" ] || rm -f "$key"; done
  # 2. a seat at its usage limit: tell the owner once; with limit_fallback, switch a Claude seat to that model
  [ -n "${agents:-}" ] || agents=$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')   # one list for the tick's parts
  for ((i = 0; i < $(seat_count); i++)); do
    name=${S_NAME[$i]}; st=$(seat_state "$agents" "$name")
    case "$st" in off|working) owner_alert_end "limit-$name"; continue ;; esac   # a seat at work is not stopped (its screen may only show the words)
    text=$(herdr_team agent read "$name" --source visible 2>/dev/null | tail -15) || continue   # no read: decide nothing
    case "$text" in *"hit your limit"*|*"hit your "*" limit"*|*"limit reached"*|*"Limit reached"*|*"reached your usage limit"*) ;; *) limit_now "$name" || { rm -f "$mk/limit-$name" "$mk/fallback-$name"; owner_alert_end "limit-$name"; continue; } ;; esac   # the hook's report counts whatever the screen shows
    local resets; resets=$(printf '%s' "$text" | grep -oE 'resets [^·)]*' | head -1 || true)
    if [ ! -e "$mk/limit-$name" ]; then
      : >"$mk/limit-$name"; log_event "$name" - LIMIT "${resets:-usage limit}"
    fi
    [ -n "$LIMIT_FALLBACK" ] && [ "${S_KIND[$i]}" = claude ] || owner_alert "limit-$name" "squad: $name at its usage limit" "${resets:-usage limit}. It waits for you: answer its pane, or set limit_fallback <model> in team.conf."
    if [ -n "$LIMIT_FALLBACK" ] && [ "${S_KIND[$i]}" = claude ] && [ ! -e "$mk/fallback-$name" ]; then
      rc=0; seat_press escape "$name" Escape 2>/dev/null || rc=$?
      if [ "$rc" = 0 ]; then
        sleep "${SQUAD_MODEL_WAIT:-2}"
        w=$(cat "$TEAM_DIR/seats/$name.limit" 2>/dev/null || true); rm -f "$TEAM_DIR/seats/$name.limit"   # it goes on with another model
        if seat_send command "$name" "/model $LIMIT_FALLBACK" 2>/dev/null; then
          : >"$mk/fallback-$name"
          log_event "$name" - FALLBACK "model=$LIMIT_FALLBACK"
          v_notify "squad: $name at its usage limit" "${resets:-usage limit}; switched to $LIMIT_FALLBACK (limit_fallback in team.conf). Set it back after the reset."
        else
          [ -z "$w" ] || put "$TEAM_DIR/seats/$name.limit" "$w"
          v_notify "squad: $name at its usage limit" "${resets:-usage limit}; the switch to $LIMIT_FALLBACK did not go through ($SEAT_NOW); squad tries again."
        fi
      else   # a dialog gets no key and no /model (squad never answers one): the owner is told, with the state
        owner_alert "limit-$name" "squad: $name at its usage limit" "${resets:-usage limit}. squad did not switch it to $LIMIT_FALLBACK: $([ "$rc" = 2 ] && printf 'it %s' "$(seat_why)" || printf 'herdr refused the key'). Answer its pane."
      fi
    elif [ -e "$mk/fallback-$name" ] && limit_now "$name"; then
      owner_alert "limit-$name" "squad: $name at its usage limit" "${resets:-usage limit}. It is on $LIMIT_FALLBACK already: answer its pane."
    fi
  done
  # 3. Claude's week at 80 %: once a day
  p7=$(usage_claude | jq -r --argjson now "$now" 'if (.r7 // 0) > 0 and (.r7 // 0) < $now then empty else (.p7 // empty) end' 2>/dev/null | cut -d. -f1 || true)   # a window past its reset is 0 %
  if [ -n "$p7" ] && [ "$p7" -ge 80 ] 2>/dev/null && [ ! -e "$mk/week-$(date +%Y%m%d)" ]; then
    : >"$mk/week-$(date +%Y%m%d)"
    v_notify "squad: Claude week at $p7 %" "The 7-day Claude usage is at $p7 %. Consider limit_fallback in team.conf before a seat stops."
  fi
  # 4. each seat by itself (ticket 023); 5. notices the lead has not acted on, the lead's wait for the owner (ticket 025)
  seats_tick "$agents" || true
  lead_clear_tick || true   # first: a lead that was just cleared gets its line before a notice
  notices_tick || true
  lead_lines_tick || true
  owner_wait_tick || true
  ready_tick || true
  nightly_tick || true
  return 0
}

watch_once() {
  local agents_json states="" i n state ev mark color=0 trouble task opens text="" listed="" is
  [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && color=1
  agents_json=$(herdr_team agent list 2>/dev/null) || { agents_json='{"result":{"agents":[]}}'; listed=unreadable; }
  agents_read "$agents_json"
  n=$(seat_count)
  opens=$(open_tasks)
  record_sessions "$agents_json"
  # a team that is down (no seat runs) is not in trouble
  local up=0
  for ((i = 0; i < n; i++)); do [ "$(seat_state "$agents_json" "${S_NAME[$i]}")" = off ] || up=1; done
  for ((i = 0; i < n; i++)); do
    state=$(seat_state "$agents_json" "${S_NAME[$i]}")
    trouble=""
    # the seat's screen is read once for this tick's checks, and one look at it answers them; a seat at work is busy, or
    # its hook says dialog: its screen is not read
    text=""; case "$state" in working|off) ;; *) text=$(pane_text "${S_NAME[$i]}") ;; esac
    is=$(seat_now "${S_NAME[$i]}" "${listed:-$agents_json}" "$text")
    if [ "$up" = 1 ]; then
      task=$(awk -v s="${S_NAME[$i]}" '$1 == s { print $2; exit }' <<<"$opens")
      trouble=$(seat_trouble "$agents_json" "$i" "$task" "$text" "$is")
      if [ -n "$trouble" ]; then alert_trouble "$i" "$trouble" "$task"; else rm -f "$TEAM_DIR/observer/.alerted/${S_NAME[$i]}" "$TEAM_DIR/observer/.alerted/${S_NAME[$i]}.untold"; fi
    fi
    seat_mark "${S_NAME[$i]}" "$is"
    [ "$up" = 1 ] && [ "${S_ROLE[$i]}" = dev ] && idle_dev_check "$i" "$state" "$task" "$is"
    case "$state" in working) mark="●" ;; blocked) mark="!" ;; idle|done) mark="○" ;; *) mark="·" ;; esac
    if [ "$color" = 1 ]; then
      case "$state" in working) mark=$'\033[36m●\033[0m' ;; blocked) mark=$'\033[1;31m!\033[0m' ;; esac
    fi
    if [ -n "$trouble" ]; then
      if [ "$color" = 1 ]; then mark="$mark"$'\033[1;31m'" $trouble"$'\033[0m'; else mark="$mark $trouble"; fi
    fi
    states="$states${S_NAME[$i]} $mark  "
  done
  ev=$(tail -1 "$TEAM_DIR/events.log" 2>/dev/null || true)  # no events yet on a fresh team
  printf '\033[H\033[2J'
  printf ' %s\n' "$(usage_line)"
  # the status table of TASKS.md: | ID | Title | Owner | Status | Depends on |
  awk -F'|' -v color="$color" '
    function trim(x) { gsub(/^ +| +$/, "", x); return x }
    function paint(code, text) { return color == 1 ? "\033[" code "m" text "\033[0m" : text }
    /^\| *T-[0-9]/ {
      id = trim($2); owner = trim($4); st = trim($5); total++
      if (st == "merged")            { merged++;  chip = paint("32", "✔ " id) }
      else if (st ~ /^review/)       { review++;  chip = paint("35", "◆ " id " " st " " owner) }
      else if (st == "test")         { test++;    chip = paint("34", "▲ " id " test " owner) }
      else if (st == "dev")          { dev++;     chip = paint("36", "● " id " dev " owner) }
      else if (st == "blocked")      { blocked++; chip = paint("1;31", "! " id " blocked " owner) }
      else                           { todo++;    chip = paint("2", "○ " id) }
      chips = chips (chips == "" ? "" : "   ") chip
    }
    END {
      if (total == 0) { print " no tasks yet"; exit }
      cells = int(merged * 20 / total); bar = ""
      for (k = 0; k < 20; k++) bar = bar (k < cells ? "▓" : "░")
      printf " %s %d/%d merged", paint("32", bar), merged, total
      if (review)  printf " · review %d", review
      if (test)    printf " · test %d", test
      if (dev)     printf " · dev %d", dev
      if (todo)    printf " · todo %d", todo
      if (blocked) printf " · %s", paint("1;31", "blocked " blocked)
      printf "\n %s\n", chips
    }' "$TEAM_DIR/TASKS.md" 2>/dev/null || true
  printf ' %s%s\n' "$states" "${ev:+  last: $ev}"
  [ ! -L "$HEAVY_DIR/lock" ] || printf ' %s\n' "$(heavy_status | tr '\n' ' ')"
}

# ---- observer passes --------------------------------------------------------------
# squad starts each pass itself (no timer inside the observer's session, which
# dies with it): after a merge or new trouble, and at least every
# observe_minutes. A pass that reports a loss over 30 min is followed by a deep
# pass on observer_deep_model.
observer_index() { local i n; n=$(seat_count); for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = observer ] && { echo "$i"; return 0; }; done; return 1; }

pass_done() { # <passes.log> <n>: a line of pass n; its number is the first "pass <number>" of the line, another pass can be named after it
  LC_ALL=C awk -v n="$2" '{ t = tolower($0); if (match(t, /pass[ #*_:]*[0-9]+/)) { t = substr(t, RSTART, RLENGTH); gsub(/[^0-9]/, "", t); if (t + 0 == n + 0) f = 1 } } END { exit !f }' "$1" 2>/dev/null
}

team_has_work() { # a task is open (a dispatch with no merge or withdrawal after it), or a candidate run holds the lock
  # a dispatch that failed or did not start (the seat's next event) closes what that attempt opened, not another seat's dispatch
  local lock=0; [ ! -L "$HEAVY_DIR/lock" ] || lock=1
  awk -v lock="$lock" "$LEDGER_AWK"'D ~ / / {
      a = att[S]; if (E !~ /^(SEAT_|STALLED$|IDLE$|ILLEGAL_TRANSITION$)/) att[S] = ""   # a finding of the watch about the seat is not the next event of the seat
      if (E == "HEAVY_START") { run[S] = (K ~ /^CANDIDATE-/); next }
      if (E == "HEAVY_END") { run[S] = 0; next }
      if (K ~ /^CANDIDATE-/) next
      if (E == "DISPATCH") { open[K]++; att[S] = K }
      else if ((E == "DISPATCH_FAILED" || E == "DISPATCH_NOT_STARTED") && a == K && (K in open)) { if (--open[K] < 1) delete open[K] }
      else if (E == "MERGE" || E == "WITHDRAWN") delete open[K] }
    END { for (t in open) exit 0; if (lock) for (s in run) if (run[s]) exit 0; exit 1 }' "$TEAM_DIR/events.log" 2>/dev/null
}

observe_tick() {
  local i name dir="$TEAM_DIR/observer" now last marks prev due="" pass state loss
  i=$(observer_index) || return 0
  name=${S_NAME[$i]}
  mkdir -p "$dir"
  state=$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$name")
  case "$state" in idle|"done") ;; *) return 0 ;; esac
  seat_may_type message "$name" || return 0   # nothing is typed into a seat that shows a dialog or its limit
  now=$(date +%s)
  last=$(time_in "$dir/.last-pass")
  # no pass while no task is open (ticket 026); the timer starts again at the first event that opens work
  marks=$(grep -cE ' (MERGE|STALLED|SEAT_STALLED|SEAT_DEAD|SEAT_LOGIN|SEAT_BLOCKED|BLOCKED|RESTART|FAIL)( |$)' "$TEAM_DIR/events.log" 2>/dev/null || true)
  # (the marks too: the merge that closed the last task is no "new event" for the next pass)
  # ticket 033: a timed pass needs a work event since the last pass (a live team: 43 passes in 14 h in which nothing happened).
  # The watch's own lines and the observer's are no work; a stall the watch finds is a mark above and brings a pass.
  local work; work=$(awk "$LEDGER_AWK"'D ~ / / && E !~ /^(OBSERVE|IDLE|STALLED|ILLEGAL_TRANSITION|SEAT_[A-Z_]+)$/ { n++ } END { print n + 0 }' "$TEAM_DIR/events.log" 2>/dev/null || echo 0)
  if ! team_has_work; then [ "$last" = 0 ] || { echo "$now" >"$dir/.last-pass"; echo "${marks:-0}" >"$dir/.last-marks"; echo "$work" >"$dir/.last-work"; }; return 0; fi
  prev=$(cat "$dir/.last-marks" 2>/dev/null || echo 0)
  if [ "$last" = 0 ]; then due="first pass"
  elif [ "${marks:-0}" != "$prev" ]; then due="new events"
  elif [ $((now - last)) -ge $((OBSERVE_MINUTES * 60)) ] && [ "$work" != "$(cat "$dir/.last-work" 2>/dev/null || echo -)" ]; then due="$OBSERVE_MINUTES min"; fi
  [ -n "$due" ] || return 0
  pass=$(num_in "$dir/.pass"); pass=$((pass + 1))
  local lines; lines=$(grep -c '' "$TEAM_DIR/events.log" 2>/dev/null || true); lines=${lines:-0}   # before the pass: a line written meanwhile is new for the next one
  # ticket 041: each pass starts with an empty conversation (what the observer knows is in its files); before a change of
  # model, which reads the whole conversation again
  local clear from began; clear=$(clear_cmd "${S_KIND[$i]}")
  if { [ "$last" != 0 ] || [ "$pass" -gt 1 ]; } && [ "$clear" != - ]; then   # also when the time of the last pass is not known
    seat_send command "$name" "$clear" 2>/dev/null || return 0
    sleep "${SQUAD_MODEL_WAIT:-2}"; wait_ready "$name" "${S_KIND[$i]}" 10 || return 0
  fi
  from=$(num_in "$dir/.last-line")
  # a team from before this file: from its last pass on
  [ -e "$dir/.last-line" ] || from=$(awk "$LEDGER_AWK"'E == "OBSERVE" { n = NR } END { print n + 0 }' "$TEAM_DIR/events.log" 2>/dev/null || echo 0)
  # the last pass did not finish (no line in passes.log): its lines again. .last-line: the lines at the last pass, and those before its first
  began=$(awk '{ print $2; exit }' "$dir/.last-line" 2>/dev/null) || began=""
  if [[ "$began" =~ ^[0-9]+$ ]] && ! pass_done "$dir/passes.log" $((pass - 1)); then from=$began; digits from; fi
  from=$((from + 1))
  # back to the seat's own model after a deep pass
  if [ -f "$dir/.deep" ]; then
    seat_send command "$name" "/model $(seat_model_arg "$i")" 2>/dev/null || true
    rm -f "$dir/.deep"; sleep "${SQUAD_MODEL_WAIT:-2}"
  else
    loss=$(awk '/^Largest loss:/ { sub(/^Largest loss: */, ""); if (match($0, /^[0-9]+/)) print substr($0, 1, RLENGTH); exit }' "$dir/NOW.md" 2>/dev/null || true)
    # one deep pass per loss (observer S-49): the loss is known by the first time in its line (when it started)
    local lkey lline; lline=$(grep -m1 '^Largest loss:' "$dir/NOW.md" 2>/dev/null || true)
    lkey=$(printf '%s' "$lline" | grep -oE '[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?' | head -1 || true)
    [ -n "$lkey" ] || lkey=$(printf '%s' "$lline" | sed 's/[0-9]//g' | cut -c1-60)   # no time: its cause, without the growing numbers
    if [ -n "$OBSERVER_DEEP_MODEL" ] && [ -n "$(seat_model_arg "$i")" ] && [ "${loss:-0}" -gt 30 ] && [ "$(cat "$dir/.deep-for" 2>/dev/null)" != "$((pass - 1))" ] \
       && { [ -z "$lkey" ] || ! grep -qxF -- "$lkey" "$dir/.deep-keys" 2>/dev/null; }; then
      [ -z "$lkey" ] || echo "$lkey" >>"$dir/.deep-keys"
      seat_send command "$name" "/model $OBSERVER_DEEP_MODEL" 2>/dev/null || true
      : >"$dir/.deep"; echo "$((pass - 1))" >"$dir/.deep-for"; sleep "${SQUAD_MODEL_WAIT:-2}"
      due="deep pass: pass $((pass - 1)) found a loss of $loss min; find its cause and the change that prevents it"
    fi
  fi
  seat_send message "$name" "Observer pass $pass ($due). First read your NOW.md, SUGGESTIONS.md and the end of passes.log, if they are there: your conversation is new. Follow 'A pass' in your role file. events.log is new from line $from." 2>/dev/null || return 0
  echo "$lines $((from - 1))" >"$dir/.last-line"
  echo "$pass" >"$dir/.pass"; echo "$now" >"$dir/.last-pass"; echo "${marks:-0}" >"$dir/.last-marks"; echo "$work" >"$dir/.last-work"
  log_event "$name" - OBSERVE "pass=$pass $due"
}

cmd_watch() {
  find_repo; load_conf
  local once=0 observe=0 a self sum csum
  for a in "$@"; do case "$a" in --once) once=1 ;; --observe) observe=1 ;; esac; done
  watch_self() { self="$SQUAD_HOME/bin/squad"; [ -z "$RELEASE" ] || [ ! -e "$(release_pin "$REPO")/bin/squad" ] || self="$(release_pin "$REPO")/bin/squad"; }   # an upgrade moves (or makes) the pin
  watch_sum() { { cat "$self"; cat "${self%/bin/squad}/.tag"; } 2>/dev/null | cksum || true; }   # the program and its release: two releases can have the same program; a checkout has no .tag
  # the baseline is the release that runs, not the pin: an upgrade between the start and this line restarts it too
  if [ -n "$RELEASE" ]; then self="$RELEASE/bin/squad"; else watch_self; fi; sum=$(watch_sum); csum=$(cksum <"$TEAM_DIR/team.conf" 2>/dev/null || true)
  [ "$observe" = 1 ] || [ "$once" = 1 ] || ui_reset   # a new strip (squad up, a herdr restart): send herdr everything again; one check (--once) leaves the running strip's folder
  while :; do
    watch_once
    [ "$observe" = 1 ] || { intents_tick || true; watchdog_tick || true; ui_sync || true; report_lost_requests || true; }
    [ "$observe" = 0 ] || observe_tick
    [ "$once" = 1 ] && return 0
    sleep "${SQUAD_WATCH_POLL:-20}"
    # a new bin/squad on disk (an update): run it, so a long watch never keeps old code; a file that does not parse is not run
    watch_self
    if [ "$(watch_sum)" != "$sum" ] && bash -n "$self" 2>/dev/null; then exec "$self" watch "$@"; fi
    # a changed team.conf (seat_restart on, a new limit): the same new start, so every setting is read again; a file that does not load is not used
    if [ "$(cksum <"$TEAM_DIR/team.conf" 2>/dev/null || true)" != "$csum" ] && ( load_conf ) >/dev/null 2>&1 && bash -n "$self" 2>/dev/null; then exec "$self" watch "$@"; fi
  done
}
