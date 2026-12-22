
# ==== herdr: the calls to herdr =======================================================================

write_herdr_socket() { # remember the herdr session squad runs in, for 'squad herdr'
  printf '%s\n' "${HERDR_SOCKET_PATH:-}" >"$TEAM_DIR/herdr.sock"
}

SEAT_JSON="" SEAT_LIST=""   # the agent list that agents_read read, as "<name> <status>" lines: many questions about one list need one jq
agents_read() { SEAT_LIST=$(jq -r '.result.agents[] | "\(.name) \(.agent_status // "off")"' <<<"$1" 2>/dev/null) && SEAT_JSON=$1 || SEAT_JSON=""; }   # <agents json>
seat_state() { # <agents json> <name> -> herdr agent_status, or "off"
  local name st
  if [ -n "$SEAT_JSON" ] && [ "$1" = "$SEAT_JSON" ]; then
    while read -r name st; do if [ "$name" = "$2" ]; then echo "$st"; return 0; fi; done <<<"$SEAT_LIST"
    echo off; return 0
  fi
  jq -r --arg n "$2" '[.result.agents[] | select(.name == $n) | .agent_status][0] // "off"' <<<"$1"
}

wait_for_state() { # <seat> <seconds> <state...>: true once herdr shows one of them; a failed 'agent list' is no state (not "off")
  local seat=$1 secs=$2 end s; shift 2
  end=$(( $(date +%s) + secs ))
  while :; do
    s=$(seat_state "$(herdr_team agent list 2>/dev/null || echo unreadable)" "$seat" 2>/dev/null) || s=unknown
    case " $* " in *" $s "*) return 0 ;; esac
    [ "$(date +%s)" -lt "$end" ] || return 1
    sleep 1
  done
}

pane_tail() { herdr_team agent read "$1" --source visible 2>/dev/null | tail -"${2:-15}" || true; }
pane_text() { herdr_team agent read "$1" --source visible 2>/dev/null || true; }   # <seat>: its whole visible screen

# squad herdr <args> — herdr, bound to the session of the team this directory
# belongs to. One stable command for every project, so one permission rule
# (squad permissions) covers them all.
cmd_herdr() {
  find_repo
  local sock; sock=$(cat "$TEAM_DIR/herdr.sock" 2>/dev/null || true)
  if [ -n "$sock" ]; then HERDR_SOCKET_PATH=$sock exec herdr "$@"; else exec herdr "$@"; fi
}

herdr_socket_call() { # <method> <params json>: one raw call on herdr's socket (no CLI for it); prints the reply
  local sock; sock=$(cat "$TEAM_DIR/herdr.sock" 2>/dev/null || true); [ -n "$sock" ] || sock=${HERDR_SOCKET_PATH:-$HOME/.config/herdr/herdr.sock}
  command -v python3 >/dev/null 2>&1 || return 1
  python3 - "$sock" "$1" "$2" <<'PY'
import json, socket, sys, time
end = time.time() + 5
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); s.settimeout(5); s.connect(sys.argv[1])
s.sendall((json.dumps({"id": "squad", "method": sys.argv[2], "params": json.loads(sys.argv[3])}) + "\n").encode())
buf = b""
while b"\n" not in buf:
    left = end - time.time()
    if left <= 0: sys.exit(1)
    s.settimeout(left)
    c = s.recv(65536)
    if not c: break
    buf += c
line = buf.split(b"\n", 1)[0].strip()
if not line: sys.exit(1)
print(line.decode())
r = json.loads(line)
sys.exit(0 if r.get("id") == "squad" and "result" in r and "error" not in r else 1)
PY
}

v_notify() { # <title> <body>: a herdr notification to the owner; an answer other than "shown" goes to events.log
  local r; r=$(herdr notification show "$1" --body "$2" --sound request 2>/dev/null | jq -r '.result.reason // .error.code // empty' 2>/dev/null | head -1) || true
  [ -n "$r" ] || r="no answer"
  [ "$r" = shown ] || log_event "$LEAD" - NOTIFY_NOT_SHOWN "$r: $1"
  # notify_os on: the operating system's notification too (macOS); the texts are arguments, never script text
  [ "$NOTIFY_OS" != on ] || ! command -v osascript >/dev/null 2>&1 \
    || osascript -e 'on run argv' -e 'display notification (item 2 of argv) with title (item 1 of argv)' -e 'end run' "$1" "$2" >/dev/null 2>&1 || true
  sleep 1   # herdr drops a second notification within about a second
  return 0
}

pane_shell() { # <pane> -> "shell" when its foreground is only a bare shell (the test revive_helpers uses); anything else, or no answer: nothing
  herdr_team pane process-info --pane "$1" 2>/dev/null | jq -r '.result.process_info.foreground_processes | if length > 0 and all(.cmdline | test("^-?([^ ]*/)?(zsh|bash|sh|fish)$")) then "shell" else empty end' 2>/dev/null || true
}

herdr_team() { # herdr bound to this team's session
  local sock; sock=$(cat "$TEAM_DIR/herdr.sock" 2>/dev/null || true)
  if [ -n "$sock" ]; then HERDR_SOCKET_PATH=$sock herdr "$@"; else herdr "$@"; fi
}

require_herdr() {
  need herdr "See https://herdr.dev"
  need jq "(brew install jq / apt install jq)"
  [ "${HERDR_ENV:-}" = 1 ] || die "run this from a pane inside herdr (start 'herdr' in the repository first)."
}

herdr_stopped() { # true: the last start failed because herdr's server is gone, not the seat or its conversation; said and logged once
  case "$START_ERR" in *'"server_not_running"'*) ;; *) return 1 ;; esac
  START_FAILED=stopped
  log_event squad - HERDR_STOPPED "herdr is not running: its server stopped while squad started the seats"
  say "herdr is not running: its server stopped while squad started the seats. The conversations are kept; run 'squad up' again."
}

# ---- one herdr session per repository -------------------------------------------
herdr_home() { echo "${HERDR_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr}"; }

session_socket() { # the socket of this team's herdr session (it may not run yet)
  local sock
  sock=$(herdr session list --json 2>/dev/null \
    | jq -r --arg n "$SESSION_NAME" '[.. | objects | select(.name? == $n) | (.socket // .socket_path // empty)][0] // empty' 2>/dev/null) || true
  [ -n "$sock" ] || sock="$(herdr_home)/sessions/$SESSION_NAME/herdr.sock"
  echo "$sock"
}

# Inside herdr: refuse to start this repository's team in another repository's
# session. Outside herdr: start (or attach) the repository's own session and
# start the team in it.
up_from_outside() {
  need herdr "See https://herdr.dev"
  need jq "(brew install jq / apt install jq)"
  local sock; sock=$(session_socket)
  mkdir -p "$TEAM_DIR"
  if HERDR_SOCKET_PATH=$sock herdr workspace list >/dev/null 2>&1; then
    say "herdr session '$SESSION_NAME' is running: bringing the team up in it."
    HERDR_SOCKET_PATH=$sock HERDR_ENV=1 SQUAD_HEADLESS=1 "$SQUAD_HOME/bin/squad" up || {
      case "$(HERDR_SOCKET_PATH=$sock herdr workspace list 2>&1 || true)" in *'"server_not_running"'*) exit 1 ;; esac   # herdr stopped: said above
      say "(see the messages above; the session opens anyway)"
    }
  else
    say "Starting herdr session '$SESSION_NAME'; the team starts in it (log: .team/up.log)."
    ( for _ in $(seq 1 60); do HERDR_SOCKET_PATH=$sock herdr workspace list >/dev/null 2>&1 && break; sleep 1; done
      HERDR_SOCKET_PATH=$sock HERDR_ENV=1 SQUAD_HEADLESS=1 "$SQUAD_HOME/bin/squad" up ) >"$TEAM_DIR/up.log" 2>&1 &
  fi
  [ "${SQUAD_NO_ATTACH:-0}" = 1 ] && return 0
  unset SQUAD_FRESH SQUAD_FRESH_SEATS   # of this start only: a pane of the session would hand them to every later start
  exec herdr session attach "$SESSION_NAME"
}

check_session() {
  local here=${HERDR_SOCKET_PATH:-} want
  [ -n "$here" ] || return 0
  want=$(session_socket)
  [ "$here" = "$want" ] && return 0
  # an older team that already runs in this session keeps it
  [ "$(cat "$TEAM_DIR/herdr.sock" 2>/dev/null)" = "$here" ] && return 0
  die "this herdr session is not '$SESSION_NAME', the session of $(basename "$REPO"). Each repository runs in its own session: run 'squad up' from a terminal outside herdr, or 'herdr session attach $SESSION_NAME' and 'squad up' there. (To keep this session, add 'session <its name>' to .team/team.conf.)"
}
