
# ==== ledger: the line format of events.log, and the append ===========================================

# ---- the ledger ----------------------------------------------------------------
# .team/events.log: one line per event, read by the lead after a restart, by the
# observer and by 'squad report'. Format:
#   YYYY-MM-DD HH:MM:SS <seat> <task or -> <EVENT> [detail...]
# Older teams wrote "HH:MM:SS <seat> <task> <status>"; the readers accept both.
valid_task() { # task ids reach file names, git branches and the report
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || die "task id '$1' must be letters, digits, '.', '_' or '-' (for example T-001)."
}

log_event() { # <seat> <task> <EVENT> [detail...]
  local seat=$1 task=$2 ev=$3; shift 3
  mkdir -p "$TEAM_DIR"
  local d="$*"; d=${d//$'\n'/ }; d=${d//$'\r'/ }   # one event is one line: a text cannot add a forged event
  local line v; line="$(date '+%Y-%m-%d %H:%M:%S') $seat ${task:--} $ev${d:+ $d}"
  printf '%s\n' "$line" >>"$TEAM_DIR/events.log" || return 1   # set -e is off in a condition
  # after the append: the event is judged at its own place in the log, whatever another seat writes at the same moment
  case "$task:$ev" in T-*:ILLEGAL_TRANSITION) ;; T-*:*) v=$(task_warn "$task" "$line"); [ -z "$v" ] || printf '%s\n' "$v" >>"$TEAM_DIR/events.log" || true ;; esac   # the event is in the log: a lost warning is no failure of it
}

usage_tag() { # "u=<Claude 5h %>/<7d %> c=<Codex 5h %>/<7d %>" for cost lines (each only when known)
  local json out=""
  json=$(usage_claude)
  [ -z "$json" ] || out=$(jq -r '"u=\(.p5 // "?" | tostring | split(".")[0])/\(.p7 // "?" | tostring | split(".")[0])"' <<<"$json" 2>/dev/null || true)
  json=$(usage_codex)
  [ -z "$json" ] || out="$out${out:+ }$(jq -r '"c=\(.p5 // "?" | tostring | split(".")[0])/\(.p7 // "?" | tostring | split(".")[0])"' <<<"$json" 2>/dev/null || true)"
  printf '%s' "$out"
}

transact() { # <decide> [args]: one move of a task: the lock, the decision, its lines. False: the decision said no
  # the decision calls no herdr and no git, does not sleep, and returns where others die
  local rc=0
  mutex "$TEAM_DIR/.withdraw.lock"   # the name of ticket 031: a program of an older release waits for it too
  "$@" || rc=$?
  rm -f "$TEAM_DIR/.withdraw.lock"
  return "$rc"
}

# ---- the task ledger: the one reader of events.log (ticket 039) ---------------------------------
# A line is "<date> <time> <seat> <task> <EVENT> [k=v...]", or, before 13 Nov 2026, the same with no date.
# LEDGER_AWK is the only code that knows that: every reader runs it first and uses S, K, E and arg().
# ckind(<k>): 1 for a contract's dispatch, 0 for the task's; k when the line does not say it (the end of a dispatch in an older squad)
LEDGER_AWK='
function lp() { if ($1 ~ /^[0-9][0-9][0-9][0-9]-/) { D = $1 " " $2; S = $3; K = $4 ""; E = $5; A = 6 } else { D = $1; S = $2; K = $3 ""; E = $4; A = 5 }
  hid = (E ~ /^DISPATCH_(QUEUED|FAILED)$/ && arg("intent") != ""); if (hid) { IK = K; K = "-"; E = "-" } }
function arg(k,   i) { for (i = A; i <= NF; i++) if (index($i, k "=") == 1) return substr($i, length(k) + 2); return "" }
function ckind(k) { return index($0, "contract=1") ? 1 : index($0, "contract=0") ? 0 : k }
{ lp() }
hid { if (arg("contract") == 1) asks[arg("id")] = 1
  if (arg("intent") == "dispatch") sending[arg("id")] = S " " IK; else delete sending[arg("id")]; next }'
# An intent (a dispatch that has not sent yet) is no event of its task: LEDGER_AWK skips it, and keeps sending[<id>] = "<seat> <task>".
# This ends it at its DISPATCH, and at a withdrawal by the lead (-v l).
LEDGER_INTENTS='
E == "WITHDRAWN" && S == l { for (x in sending) if (substr(sending[x], index(sending[x], " ") + 1) == K) delete sending[x] }
E == "DISPATCH" { delete sending[arg("id")] }'

events_count() { if [ -f "$TEAM_DIR/events.log" ]; then wc -l <"$TEAM_DIR/events.log" | tr -d ' '; else echo 0; fi; }
