
# ==== seat: the states of a seat, and what may be typed into it =======================================

# A seat is busy, whatever state herdr shows (ticket 024): its own heavy run is alive (a fresh
# heartbeat, or it owns the lock), it waits in the heavy queue, or its last turn ended with
# background work still running (the Stop hook: squad seat-hook Stop). A busy seat gets no dispatch
# and no STALLED or IDLE alarm.
BUSY_HOOK_MINUTES=60   # the hook's reading counts this long: a seat that ends no further turn is not busy for ever
seat_busy() { # <seat> (true: BUSY_WHY says what keeps it busy)
  local name=$1 me now hb ow f p bg at
  BUSY_WHY="its heavy run"
  me=$(heavy_me "$name"); now=$(date +%s)
  hb=$(cat "$TEAM_DIR/seats/$name.heartbeat" 2>/dev/null) || hb=0; past hb
  [ $((now - hb)) -lt 180 ] && return 0
  ow=$(heavy_owner)
  case "$ow" in "$me:"*) p=$(printf '%s' "$ow" | cut -d: -f2); kill -0 "$p" 2>/dev/null && return 0 ;; esac
  BUSY_WHY="it waits in the heavy queue"
  for f in "$HEAVY_DIR"/queue/*; do   # [0 for a tester]<arrival>-<pid>-<seat>@<repo>, written by squad heavy while it waits
    [ -f "$f" ] && [ "$(basename "$f" | cut -d- -f3-)" = "$me" ] || continue
    p=$(basename "$f" | cut -d- -f2); kill -0 "$p" 2>/dev/null && return 0
  done
  BUSY_WHY="background work of its open task"
  [ -f "$TEAM_DIR/seats/$name.background" ] || return 1
  read -r bg at <"$TEAM_DIR/seats/$name.background" || true
  digits bg; past at; [ "$bg" -gt 0 ] && [ $((now - at)) -lt $((BUSY_HOOK_MINUTES * 60)) ] || return 1
  # only while its task is open: a process the seat keeps alive after its report (a dev server) does not hold its next dispatch
  [ -n "$(open_tasks | awk -v s="$name" '$1 == s')" ]
}

# the agent's input line: from the last prompt-marked row to the rule below it (no rule: to the next blank row), so a long
# text that wraps is read whole. With no rule it ends among the last 6 rows of the pane; a submitted text has the output below it.
NBSP=$'\302\240'   # a no-break space can stand after the prompt mark; [[:space:]] has it in some locales only
input_line() {
  awk -v nb="$NBSP" '
    { l[NR] = $0 }
    /^([[:space:]]|│)*(❯|›)/ { p = NR; r = 0; e = 0 }
    p && NR > p && !e && $0 !~ /[^[:space:]]/ { e = NR - 1 }
    p && NR > p && !r { t = $0; gsub(/[[:space:]]/, "", t); if (t ~ /^(─|╌)(─|╌)(─|╌)(─|╌)+$/) r = NR - 1 }
    END {
      if (!p) exit
      t = l[p]; gsub(nb, " ", t)
      if (r) e = r
      else if (t ~ /^([[:space:]]|│)*(❯|›)([[:space:]]|│)*$/) e = p
      else if (!e) e = NR
      if (r || e > NR - 6) for (i = p; i <= e; i++) print l[i]
    }' <<<"$1"
}
input_empty() { local l; l=$(input_line "$(pane_text "$1")"); [ -n "$l" ] && ! grep -q "[^[:space:]│❯›$NBSP]" <<<"$l"; }   # <seat>: its input line is on the screen and nothing stands in it, no hint either

# <screen text>: it shows a dialog. The sign is the dialog's structure, never its words in the transcript (an idle screen
# holds the seat's last message and each submitted prompt as "❯ <text>"; the real captures of 21 Nov 2026):
# - a footer: "Esc to cancel", "Enter to select" (submit, confirm, continue) or "[y/n]" in the last 3 lines with text
#   below the last horizontal rule, joined: a narrow pane wraps "Esc to / cancel". An idle screen has its status line there.
# - or a picker: the last prompt-marked line of the screen is a numbered row ("❯ 1. Default") and a later line starts
#   with the next number. A long question has that row far above the bottom (22 lines in the trial); on an idle screen
#   the last prompt-marked line is the input line.
has_menu() { case "$(screen_look "$1")" in 1*) return 0 ;; esac; return 1; }

# <screen text> -> "<menu> <prompt>": one pass for both questions. menu 1: a dialog (above). prompt c or x: the ready prompt
# of claude or codex, in its input line: empty or with the agent's grey hint text, never a leftover "/clear"; else -.
screen_look() {
  awk -v nb="$NBSP" '
    function menu(   i, k, foot, t, n) {
      k = 0; foot = ""
      for (i = NR; i > r + 0 && k < 3; i--) { t = l[i]; gsub(/│/, " ", t); if (t ~ /[^[:space:]]/) { foot = t " " foot; k++ } }
      gsub(/[[:space:]]+/, " ", foot); foot = tolower(foot)
      if (foot ~ /esc to cancel|enter to (select|submit|confirm|continue)|\[y\/n\]/) return 1
      t = l[p + 0]; if (t !~ /^([[:space:]]|│)*(❯|›)[[:space:]]*[0-9]+\./) return 0
      sub(/^[^0-9]*/, "", t); n = t + 1
      for (i = p + 1; i <= NR; i++) { t = l[i]; sub(/^([[:space:]]|│)*/, "", t); if (index(t, n ".") == 1) return 1 }
      return 0
    }
    { gsub(nb, " "); l[NR] = $0 }
    /^([[:space:]]|│)*(❯|›)/ { p = NR }
    /[─╌]/ { t = $0; gsub(/[[:space:]]/, "", t); if (t ~ /^(─|╌)(─|╌)(─|╌)(─|╌)+$/) r = NR }
    END {
      m = menu(); pr = "-"
      if (!m && p > 0 && p > NR - 6) { t = l[p]; c = (t ~ /^([[:space:]]|│)*❯/) ? "c" : "x"
        if (t !~ /^([[:space:]]|│)*(❯|›)[[:space:]]*\//) pr = c }
      print m, pr
    }' <<<"$1"
}

# squad never answers a seat's question or permission prompt, so it types nothing into a seat that shows a
# dialog. No single sign is enough (the trials of 21 Nov 2026): herdr shows a seat with a question as idle in a
# narrow pane (45 columns) and as blocked in a wide one (120 columns), and a pane can hide a dialog. A seat shows a
# dialog when any of the three says so.
OWNER_WAIT_BOUND=120   # seconds: a younger record of the hook always counts
OWNER_WAIT_SCREEN=20   # seconds: from this age on the seat's screen can end the record
OWNER_WAIT_AGAIN=10    # seconds: between the two sightings of a free prompt that end it
wait_end() { # <record> <its first line>: remove the hook's record, but only the one with that line (its time, tool and
  # call: a new dialog of the same second has another). A hook can write the record of a NEW dialog between the caller's
  # decision and this removal: the record is claimed first (mv), and a claimed record with
  # another line goes back (ln: never over a still newer one). True: removed
  local c="$1.claim.$$"
  [ -z "${SQUAD_TEST_CLAIM_PAUSE:-}" ] || sleep "$SQUAD_TEST_CLAIM_PAUSE"   # the test replaces the record here
  mv "$1" "$c" 2>/dev/null || return 1
  if [ "$(head -1 "$c")" = "$2" ]; then rm -f "$c" "$1.free"; return 0; fi
  ln "$c" "$1" 2>/dev/null || true; rm -f "$c"; return 1
}
# The caller asks only when herdr does not show the seat blocked. The caller's agent list and the seat's screen are used
# when given (one read of each for a seat in a watch tick).
owner_wait_open() { # <seat> [<agents json> [<its screen text> [<its look>]]]: its hook recorded a dialog (seats/<seat>.owner-wait) and nothing the seat did later says it is over
  local w="$TEAM_DIR/seats/$1.owner-wait" at nr bat now i fat="" ft="" agents=${2:-} text wl=""
  [ -f "$w" ] || return 1
  { IFS= read -r wl <"$w"; } 2>/dev/null || true; read -r at _ nr _ <<<"$wl" || true
  past at
  now=$(date +%s)
  # The screen refutes the record: Escape closes a dialog and no hook fires (Claude Code 2.1.323). The proof is positive
  # (wait_ready: the prompt line at the bottom, no menu on the screen), seen twice in a row; the first sighting is kept
  # in <record>.free with the record's time. A pane that cannot be read, or shows anything else, keeps the record.
  if [ $((now - at)) -ge "$OWNER_WAIT_SCREEN" ] && i=$(seat_index "$1") \
     && { [ -n "$agents" ] || agents=$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}'); } \
     && [ "$(seat_state "$agents" "$1")" != working ] \
     && { if [ $# -ge 3 ]; then text=$3; else text=$(pane_text "$1"); fi; } \
     && case "${S_KIND[$i]}" in claude|codex) look_ready "${S_KIND[$i]}" "${4:-$(screen_look "$text")}" ;; *) false ;; esac; then
    { read -r fat ft <"$w.free"; } 2>/dev/null || true; past ft
    if [ "$fat" != "$at" ] || [ "$ft" = 0 ]; then put "$w.free" "$at $now"
    elif [ $((now - ft)) -ge "$OWNER_WAIT_AGAIN" ]; then
      if wait_end "$w" "$wl"; then owner_alert_end "wait-$1"; return 1; fi
      [ -f "$w" ] || return 1   # another process ended it
      return 0                  # a new dialog's record took its place: it counts
    fi
  else rm -f "$w.free"; fi
  [ $((now - at)) -ge "$OWNER_WAIT_BOUND" ] || return 0
  # an old record: a later turn end of the seat (its Stop hook), or a later report of its own, says the dialog is over
  { read -r _ bat <"$TEAM_DIR/seats/$1.background"; } 2>/dev/null || true
  past bat; if [ "$at" -gt 0 ] && [ "$bat" -gt "$at" ]; then return 1; fi   # at 0: when it opened is not known, so no other time is later
  [[ "${nr:-}" =~ ^[0-9]+$ ]] || return 0
  ! awk -v n="$nr" -v s="$1" "$LEDGER_AWK"'NR > n && D ~ / / && S == s && E ~ /^(DONE|PASS|FAIL|APPROVE|CHANGES|BLOCKED|CONTRACT|SEEN|WAIT_OWNER|MERGE|CANDIDATE|RULE|CONSULT)$/ { f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null
}

limit_end() { # <epoch of the report> <the resets text> -> when the limit ends: the first such clock time after the report; a date, no readable time, or more than 5 h ahead: 60 min after it
  local re h="" m=0 day x t=${2%%(*}   # a time zone in brackets is the machine's own: ignored
  re='(^|[^a-z])((jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|tomorrow)|in [0-9])|[0-9][-/][0-9]'
  if ! [[ "$t" =~ $re ]]; then
    re='(^|[^0-9:])([0-9]{1,2})(:([0-9]{2}))? ?(am|pm)([^a-z0-9]|$)'
    if [[ "$t" =~ $re ]]; then
      h=$((10#${BASH_REMATCH[2]})); m=$((10#${BASH_REMATCH[4]:-0}))
      if [ "$h" -ge 1 ] && [ "$h" -le 12 ]; then
        h=$((h % 12)); [ "${BASH_REMATCH[5]}" = am ] || h=$((h + 12))
      else h=""; fi
    else
      re='(^|[^0-9:])([0-9]{1,2}):([0-9]{2})([^0-9:]|$)'
      if [[ "$t" =~ $re ]]; then h=$((10#${BASH_REMATCH[2]})); m=$((10#${BASH_REMATCH[3]})); fi
    fi
  fi
  if [ -n "$h" ] && [ "$h" -le 23 ] && [ "$m" -le 59 ]; then
    day=$(date -r "$1" +%Y-%m-%d 2>/dev/null || date -d "@$1" +%Y-%m-%d 2>/dev/null) || day=""
    h=$(printf '%02d:%02d:00' "$h" "$m")
    x=$(day_epoch "$day $h") || x=""
    if [ -n "$x" ] && [ "$x" -le "$1" ]; then   # the next day, from its noon: a night on which the clock changes has 23 or 25 hours
      x=$(day_epoch "$day 12:00:00") || x=0
      day=$(date -r $((x + 86400)) +%Y-%m-%d 2>/dev/null || date -d "@$((x + 86400))" +%Y-%m-%d 2>/dev/null) || day=""
      x=$(day_epoch "$day $h") || x=""
    fi
    # more than 5 hours ahead (the length of a usage window) is a time that had passed before the report
    if [ -n "$x" ] && [ "$x" -gt "$1" ] && [ $((x - $1)) -le 18000 ]; then echo "$x"; return 0; fi
  fi
  echo $(($1 + 3600))
}
limit_text() { # <text> -> the "resets ..." words of its usage limit ("hit your ... limit"), or -: rate_limit is also the error of a busy service, and fast mode has a limit of its own
  awk '{ t = t " " tolower($0) }
    END { gsub(/│/, " ", t); gsub(/[[:space:]]+/, " ", t); while (i = index(t, "hit your ")) { t = substr(t, i + 9); f = 1 }
      if (!f || t !~ /^([^ ]+ )?([^ ]+ )?([^ ]+ )?limit/ || t ~ /^fast / || !match(t, / resets [0-9a-z: ]+/)) { print "-"; exit }
      t = substr(t, RSTART + 1, (RLENGTH < 40) ? RLENGTH - 1 : 39); sub(/ $/, "", t); print t }' <<<"$1"
}
limit_now() { # <seat>: its hook reported a usage limit (seats/<seat>.limit: "<epoch> <the resets text, or ->") that is not over
  local at="" t=""
  { read -r at t <"$TEAM_DIR/seats/$1.limit"; } 2>/dev/null || return 1
  local now; now=$(date +%s)
  past at; [ "$at" -gt 0 ] && [ "$now" -lt "$(limit_end "$at" "$t")" ]
}

# ---- the seat states (ticket 045): one answer to "may squad type into this seat now?" ----------
# stopped: herdr does not list it. dialog: any sign of a dialog (above). busy: herdr shows it at work. limit: its own
# hook reported a usage limit that is not over (no screen words make one; a seat without hooks is never limit). ready: idle at its prompt. starting: none of these, with no prompt yet (also a command that is
# stranded in its input line). unknown: herdr did not answer.
seat_now() { # <seat> [<agents json> [<its screen text>]] -> its state, one word
  local agents=${2:-} st text look i kind=""
  [ -n "$agents" ] || agents=$(herdr_team agent list 2>/dev/null) || agents=""
  st=$(seat_state "$agents" "$1" 2>/dev/null) || st=""
  case "$st" in "") echo unknown; return 0 ;; blocked) echo dialog; return 0 ;; esac
  if [ $# -ge 3 ]; then text=$3; else text=$(pane_text "$1"); fi
  look="0 -"; [ -z "$text" ] || look=$(screen_look "$text")
  case "$look" in 1*) echo dialog; return 0 ;; esac   # also when herdr does not list the seat: its pane shows an agent that asks
  case "$st" in off) echo stopped; return 0 ;; esac
  if owner_wait_open "$1" "$agents" "$text" "$look"; then echo dialog; return 0; fi
  if [ -e "$TEAM_DIR/seats/$1.limit" ]; then
    if [ "$st" = working ]; then   # herdr can still show the turn that just ended: the hold stands for 10 s; a seat at work after that is not at its limit
      [ $(($(date +%s) - $(num_in "$TEAM_DIR/seats/$1.limit"))) -ge 10 ] || ! limit_now "$1" || { echo limit; return 0; }
      rm -f "$TEAM_DIR/seats/$1.limit"
    elif limit_now "$1"; then echo limit; return 0; fi
  fi
  case "$st" in working) echo busy; return 0 ;; esac
  i=$(seat_index "$1") && kind=${S_KIND[$i]}
  # the prompt line of claude and codex is there at work too: with another herdr state it does not say that they are free
  case "$st:$kind" in idle:*|"done":*) ;; *:claude|*:codex) kind="" ;; esac
  if [ -n "$kind" ] && look_ready "$kind" "$look"; then echo ready; else echo starting; fi
}

# What may be typed into a seat, as data: <states> <purpose>. message: a notice, a rule, a note (herdr refuses a name it
# does not list, so a message to a stopped seat types nothing and fails). task: a dispatch. command: /clear, /model, /exit.
# enter: the one Enter that submits a stranded prompt. escape: the key of limit_fallback (the watchdog saw the words of a limit on its screen).
SEAT_TABLE='
ready|busy|starting|stopped  message
ready                        task
ready|starting               command
ready|busy|starting          enter
limit|ready|starting         escape
'
SEAT_NOW=""   # the state that the last seat_may_type found: for the caller's message
seat_may_type() { # <purpose> <seat> [<agents json> [<its screen text>]]: SEAT_TABLE allows it now. Not in a subshell: it leaves SEAT_NOW
  local from purpose
  SEAT_NOW=$(seat_now "${@:2}")
  while read -r from purpose; do
    if [ "$purpose" = "$1" ]; then case "|$from|" in *"|$SEAT_NOW|"*) return 0 ;; esac; fi
  done <<<"$SEAT_TABLE"
  return 1
}
seat_send() { # <purpose> <seat> <text> [herdr options...]: the only prompt that squad types. 3: the caller's line says no; 2: SEAT_TABLE does not allow it now (SEAT_NOW); 1: herdr refused it
  seat_may_type "$1" "$2" || return 2
  if [ "$1:$2" = "message:$LEAD" ] && lead_held; then SEAT_NOW="being cleared"; return 2; fi
  ${SEAT_SENDING:-:} || return 3   # the caller's line in the log: after the look, before the prompt
  herdr_team agent prompt "${@:2}" >/dev/null || return 1
}
lead_held() { # the watch clears the lead's conversation, or asked for its handoff: a message would be lost with it, or stop the clear (at most 3 minutes)
  local phase="" at=0
  [ -z "${LEAD_CLEARING:-}" ] || return 1
  { read -r phase _ at _ <"$TEAM_DIR/observer/.lead-clear"; } 2>/dev/null || true; past at
  case "$phase" in asked|written|going|line) [ $(($(date +%s) - at)) -lt 180 ] ;; *) return 1 ;; esac
}
seat_press() { # <purpose> <seat> <key>: the only key that squad presses; returns as seat_send
  seat_may_type "$1" "$2" || return 2
  herdr_team agent send-keys "$2" "$3" >/dev/null || return 1
}
seat_why() { # -> why the last seat_may_type said no, in words
  case "$SEAT_NOW" in dialog) echo "shows a dialog" ;; limit) echo "is at its usage limit" ;; unknown) echo "could not be reached (unknown)" ;; *) echo "is $SEAT_NOW" ;; esac
}

seat_mark() { # <seat> <state>: keep it with its time (seats/<seat>.state), only on a change
  local f="$TEAM_DIR/seats/$1.state" old=""
  { read -r old _ <"$f"; } 2>/dev/null || true
  [ "$old" = "$2" ] || { mkdir -p "$TEAM_DIR/seats" && put "$f" "$2 $(date +%s)"; } 2>/dev/null || true
}
# The watch's findings about a seat: <event> <the state it says, or - for none>
SEAT_EVENTS='
SEAT_STALLED          -
SEAT_BLOCKED          dialog
SEAT_DEAD             stopped
SEAT_LOGIN            -
SEAT_GONE             stopped
SEAT_STOPPED          -
SEAT_NO_OPTIONS       -
SEAT_RESTART          starting
SEAT_RESTART_FAILED   -
SEAT_RESTART_STOPPED  -
SEAT_CLEARED          -
'
seat_log_event() { # <seat> <task> <SEAT_EVENT> [detail...]: the only writer of a SEAT_ event; the state it says is kept too
  local ev st
  log_event "$@"
  while read -r ev st; do
    if [ "$ev" = "$3" ] && [ "$st" != - ]; then seat_mark "$1" "$st"; fi
  done <<<"$SEAT_EVENTS"
}
seat_list() { # squad state --seats: each seat's state as the watch last saw it, and for how long
  local i n st at s; n=$(seat_count)
  for ((i = 0; i < n; i++)); do
    st=""; at=""; { read -r st at <"$TEAM_DIR/seats/${S_NAME[$i]}.state"; } 2>/dev/null || true; past at
    if [ "$at" = 0 ]; then st=-; s=-
    else
      s=$(( $(date +%s) - at ))
      if [ "$s" -lt 60 ]; then s="$s s"; elif [ "$s" -lt 3600 ]; then s="$((s / 60)) min"; else s="$((s / 3600)) h $((s % 3600 / 60)) min"; fi
    fi
    printf '%-16s %-9s %s\n' "${S_NAME[$i]}" "$st" "$s"
  done
}

look_ready() { # <kind> <a screen's look>: it shows the agent's ready prompt and no menu (screen_look); a kind squad does not know is always ready
  case "$1:$2" in claude:"0 c"|codex:"0 x") return 0 ;; claude:*|codex:*) return 1 ;; esac
}
pane_ready() { look_ready "$1" "$(screen_look "$2")"; }   # <kind> <screen text>
wait_ready() { # <seat> <kind> <seconds>: the pane shows the agent's ready prompt and no menu
  local seat=$1 kind=$2 end
  end=$(( $(date +%s) + $3 ))
  while :; do
    if pane_ready "$kind" "$(pane_text "$seat")"; then return 0; fi
    [ "$(date +%s)" -lt "$end" ] || return 1
    sleep 1
  done
}

# a narrow pane breaks a text between two words or inside one: the input line is compared without blanks, the output above it with one for each run
one_line() { LC_ALL=C tr -s '[:space:]' ' '; }
no_blanks() { LC_ALL=C tr -d '[:space:]'; }
wait_started() { # <seat> <task text> <seconds>
  local seat=$1 key typed end text half nudged=0 rc
  key=$(grep -m1 '[^[:space:]]' <<<"$2" | one_line | LC_ALL=C sed 's/^ //; s/ $//' | cut -c1-40 || true)
  [ -n "$key" ] || key="(empty)"
  typed=$(no_blanks <<<"$key")
  end=$(( $(date +%s) + $3 )); half=$(( $(date +%s) + $3 / 2 ))
  while :; do
    text=$(pane_text "$seat")
    has_menu "$text" && return 0   # it started and now asks: the watcher reports it as blocked; never press Enter on a menu
    local cur; cur=$(input_line "$text" | no_blanks)
    text=$(printf '%s\n' "$text" | tail -15)
    grep -qi 'esc to interrupt' <<<"$text" && return 0
    text=$(one_line <<<"$text")
    # submitted: the task text is in the transcript, not in the input line (also a turn that already ended)
    if ! grep -qF -- "$typed" <<<"$cur" && grep -qF -- "$key" <<<"$text"; then return 0; fi
    if [ "$(seat_state "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')" "$seat")" = working ] \
       && ! grep -qF -- "$typed" <<<"$cur"; then return 0; fi
    # still in the input line halfway: press Enter once (Gas Town re-submits a stranded prompt)
    # never into a dialog: herdr or the seat's hook can show one that this screen does not (the Enter would answer it).
    # (seat_press asks). No Enter then, and a dispatch whose text stays in the input line ends as not started.
    if [ "$nudged" = 0 ] && [ "$(date +%s)" -ge "$half" ] && grep -qF -- "$typed" <<<"$cur"; then
      rc=0; seat_press enter "$seat" enter 2>/dev/null || rc=$?; [ "$rc" = 2 ] || nudged=1
    fi
    [ "$(date +%s)" -lt "$end" ] || return 1
    sleep 1
  done
}

seat_options() { # <agents json> <index> -> yes | no | nothing (not known): the seat's process carries its seat file
  local name=${S_NAME[$2]} pane cl
  pane=$(jq -r --arg n "$name" '[.result.agents[] | select(.name == $n) | .pane_id // empty][0] // empty' <<<"$1" 2>/dev/null) || return 0
  [ -n "$pane" ] || return 0
  cl=$(herdr_team pane process-info --pane "$pane" 2>/dev/null | jq -r '.result.process_info.foreground_processes[]?.cmdline // empty' 2>/dev/null) || return 0
  case "$cl" in *"$TEAM_DIR/seats/$name.md"*) echo yes ;; *"${S_KIND[$2]}"*) echo no ;; esac   # only a shell, or no answer: decide nothing
  return 0
}

team_restored() { # <agents json>: true when herdr restored the team after its session stopped: the lead and another seat run, none has its squad options and none is at work
  local i names run="" lead=""
  ! jq -e 'any(.result.agents[]; .agent_status == "working")' <<<"$1" >/dev/null 2>&1 || return 1
  names=$(jq -r '.result.agents[].name // empty' <<<"$1" 2>/dev/null) || return 1
  for ((i = 0; i < $(seat_count); i++)); do
    grep -qxF -- "${S_NAME[$i]}" <<<"$names" && loads_role "${S_KIND[$i]}" || continue
    run="$run $i"; [ "${S_ROLE[$i]}" != lead ] || lead=1
  done
  case "$lead:$run" in 1:*" "*" "*) ;; *) return 1 ;; esac
  for i in $run; do [ "$(seat_options "$1" "$i")" = no ] || return 1; done
}

bare_seat() { # <agents json> <index>: true when the seat's agent runs without its squad options (said): it gets no brief and no note
  loads_role "${S_KIND[$2]}" && [ "$(seat_options "$1" "$2")" = no ] || return 1
  say "  ${S_NAME[$2]} runs without its squad options: herdr restored it. End its agent in its pane when its work is finished, then run 'squad up' again. To stop this for good: resume_agents_on_restore = false in herdr's config.toml ([session])."
}
