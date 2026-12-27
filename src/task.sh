
# ==== task: the states of a task ======================================================================

task_warn() { # <task> <the event's line> -> warn mode (039b): the ILLEGAL_TRANSITION line for an event the table does not allow, or nothing
  local v; v=$(TASK_TABLE=$TASK_TABLE LINE=$2 awk -v t="$1" -v roles="squad=squad $(task_roles 2>/dev/null)" "$LEDGER_AWK$LEDGER_FOLD"'
    K == t { before = (K in st) ? st[K] : "new"; r = (S in role) ? role[S] : "?"; v = step(K, r); if ($0 == ENVIRON["LINE"]) last = v ? D " " S " " K " ILLEGAL_TRANSITION " v " from=" before " event=" r ":" E : "" }
    END { print last }' "$TEAM_DIR/events.log" 2>/dev/null) || return 0
  printf '%s' "$v"
}

review_round() { # <task> -> the round the next review gets: 1 + the review rounds in the log (the verdicts of reviewer and lead up to the dev's next DONE are one round)
  local i n revs=" $LEAD"; n=$(seat_count); for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = reviewer ] && revs="$revs ${S_NAME[$i]}"; done
  # a second verdict of the same seat on the same commit is a new round too (a review that was sent again). Not a new round: the
  # lead's APPROVE logged again, and a verdict that names its commit after one that named none or another (squad asks for that)
  { cat "$TEAM_DIR/events.log" 2>/dev/null || true; } | awk -v t="$1" -v l="$LEAD" -v revs="$revs " -v devs=" $(dev_seats) " "$LEDGER_AWK"'(K "") != (t "") { next }
    (E == "APPROVE" || E == "CHANGES") && index(revs, " " S " ") { h = arg("head"); again = (S in seen) && hd[S] != "" && hd[S] == h && !(S == l && E == "APPROVE"); hd[S] = h; if (!in_round || again) { n++; split("", seen) } seen[S] = 1; in_round = 1 }
    E == "DONE" && index(devs, " " S " ") { in_round = 0; split("", seen) }
    END { print n + 1 }'
}

# The task lifecycle as data (ticket 039b): <from states> <role:EVENT> <to state> [<guard>]. A '*' is any state or any
# role; '=' keeps the state (a fact the ledger records). An event that is in no row is unknown; one whose row
# does not list the task's state is illegal. Warn mode: both are reported, nothing is refused yet.
# A guard is a function that gets the task and dies when the event may not happen; task_guards runs it.
TASK_TABLE='
new|open|blocked|changes|objected|built  dev:DISPATCH                    open plan_gate
approved                                 dev:DISPATCH                    open plan_gate
open|blocked|changes|objected            dev:DONE                        built rows_gate
built                                    dev:DONE                        built rows_gate
approved                                 dev:DONE                        approved rows_gate
new|open|built|changes|objected|blocked  dev:BLOCKED                     blocked
built|approved|changes|objected          lead:CHANGES                    changes
open                                     lead:CHANGES                    =
built|approved|objected                  reviewer:CHANGES                objected
open|changes                             reviewer:CHANGES                =
built|approved|changes|objected          tester:FAIL                     changes
built|approved|objected                  lead:APPROVE                    approved evidence_gate
approved                                 lead:MERGE                      merged
approved                                 lead:MERGE_CONFLICT             approved
*                                        lead:WITHDRAWN                  =
*                                        lead:REASSIGNED                 =
built|approved|changes|objected          *:SENT_BACK                     changes
open|blocked                             *:SENT_BACK                     =
*                                        tester:DISPATCH                 = plan_gate
*                                        reviewer:DISPATCH               = plan_gate
*                                        lead:DISPATCH                   = plan_gate
*                                        planner:DISPATCH                = plan_gate
*                                        critic:DISPATCH                 = plan_gate
*                                        observer:DISPATCH               = plan_gate
*                                        tester:CONTRACT                 =
*                                        dev:CONTRACT_DEFERRED           =
*                                        tester:PASS                     =
*                                        reviewer:APPROVE                =
*                                        reviewer:BLOCKED                =
*                                        tester:BLOCKED                  =
*                                        *:DISPATCH_QUEUED               =
*                                        *:DISPATCH_FAILED               =
*                                        *:DISPATCH_DROPPED              =
*                                        *:DISPATCH_NOT_STARTED          =
*                                        *:DISPATCH_LOST                 =
*                                        lead:QUEUE_FIRST                =
*                                        tester:PASS_REFUSED             =
*                                        *:ROUND_LIMIT                   =
*                                        *:SEEN                          =
*                                        *:STALLED                       =
*                                        *:HUNG                          =
*                                        *:FLAKE                         =
*                                        *:SEAT_STALLED                  =
*                                        *:SEAT_BLOCKED                  =
*                                        *:SEAT_DEAD                     =
*                                        *:SEAT_LOGIN                    =
*                                        *:SEAT_GONE                     =
*                                        *:SEAT_STOPPED                  =
*                                        *:SEAT_NO_OPTIONS               =
*                                        *:SEAT_RESTART                  =
*                                        *:SEAT_RESTART_FAILED           =
*                                        *:SEAT_RESTART_STOPPED          =
*                                        *:SEAT_CLEARED                  =
*                                        *:HEAVY_START                   =
*                                        *:HEAVY_END                     =
*                                        *:HEAVY_WAIT                    =
*                                        *:HEAVY_STALE                   =
*                                        *:DECISION                      =
*                                        *:DEFECT                        =
*                                        *:ILLEGAL_TRANSITION            =
'
# The fold over TASK_TABLE, for LEDGER_AWK readers: step(task, role) moves st[task] and returns "", "illegal" or
# "unknown". Roles come from -v roles="<seat>=<role> ...".
LEDGER_FOLD='
BEGIN { n = split(ENVIRON["TASK_TABLE"], tl, "\n")
  for (i = 1; i <= n; i++) { if (split(tl[i], c, " ") < 3) continue; ev = c[2]; known[substr(ev, index(ev, ":") + 1)] = 1; rows[ev] = rows[ev] " " c[1] "|" c[3] }
  m = split(roles, rp, " "); for (i = 1; i <= m; i++) { p = index(rp[i], "="); role[substr(rp[i], 1, p - 1)] = substr(rp[i], p + 1) } }
function move(t, to) { st[t] = to; if (E != "DISPATCH") by[t] = "" }
function step(t, r,   cur, k, rs, j, x, nf, from, to, q, first) {
  cur = (t in st) ? st[t] : "new"
  if (!(E in known)) return "unknown"
  # a dispatch that never ran leaves the task as it was; a copy that ended in the queue leaves the dispatch that runs
  # (an older squad wrote DISPATCH_FAILED for that too, with no contract=)
  if (E == "DISPATCH_QUEUED") qd[t, S] = 1
  else if (E == "DISPATCH") { qd[t, S] = 0; if (r == "dev") { was[t] = cur; by[t] = S } }
  else if (qd[t, S] && (E == "DISPATCH_LOST" || (E == "DISPATCH_FAILED" && ckind("") == ""))) qd[t, S] = 0
  else if ((E == "DISPATCH_FAILED" || E == "DISPATCH_NOT_STARTED") && by[t] == S) { st[t] = was[t]; by[t] = "" }
  for (q = 1; q <= 2; q++) { k = (q == 1 ? r : "*") ":" E; if (!(k in rows)) continue
    nf = split(rows[k], rs, " ")
    for (j = 1; j <= nf; j++) { x = rs[j]; to = x; sub(/.*\|/, "", to); from = substr(x, 1, length(x) - length(to) - 1)
      if (from == "*" || index("|" from "|", "|" cur "|")) { if (to != "=") move(t, to); return "" }
      if (j == 1) first = to } }
  if (first != "" && first != "=") move(t, first)   # follow what happened, so one defect is reported once
  return "illegal" }'

task_diagram() { # the moves of TASK_TABLE as a Mermaid diagram (README)
  printf 'stateDiagram-v2\n  [*] --> new\n'
  awk 'NF >= 3 && $3 != "=" { sub(/^\*:/, "any ", $2); sub(/:/, " ", $2); n = split($1, f, "|"); for (i = 1; i <= n; i++) print "  " f[i] " --> " $3 ": " $2 (NF > 3 ? " [" $4 "]" : "") }' <<<"$TASK_TABLE"
  printf '  merged --> [*]\n'
}

task_guards() { # <role> <EVENT> <task>: run the guards the table names for this event
  local g; for g in $(awk -v e="$1:$2" '$2 == e && NF > 3 { print $4 }' <<<"$TASK_TABLE" | sort -u); do "$g" "$3"; done
}

task_roles() { local i n out=""; n=$(seat_count); for ((i = 0; i < n; i++)); do out="$out ${S_NAME[$i]}=${S_ROLE[$i]}"; done; echo "${out# }"; }

task_check() { # [log]: replay the log through TASK_TABLE; one line per illegal or unknown event, then the counts
  TASK_TABLE=$TASK_TABLE awk -v roles="squad=squad $(task_roles)" "$LEDGER_AWK$LEDGER_FOLD"'
    K !~ /^T-/ { next }
    !(K in seen) { seen[K] = 1; old[K] = (D !~ / /) }   # a task that began before dates were logged: its start is not on record
    { before = (K in st) ? st[K] : "new"; r = (S in role) ? role[S] : "?"; v = step(K, r)
      if (v != "") { if (old[K] && v == "illegal") v = "history"; print toupper(v), NR, K, before, r ":" E; c[v " " before " " r ":" E]++ }
      if ((K in st) && st[K] != before) old[K] = 0 }   # from here its state is known
    END { for (x in c) print "COUNT", c[x], x }' "${1:-$TEAM_DIR/events.log}"
}

task_state() { # <task> [<seat> <line of events.log> <1: a contract>] -> one "key value" line per field: the task folded from events.log in one pass
  local log="$TEAM_DIR/events.log"; [ -e "$log" ] || log=/dev/null   # no event yet: the task is new
  if [ "$log" != /dev/null ] && { [ ! -f "$log" ] || [ ! -r "$log" ]; }; then die "cannot read $log."; fi
  # holders: dev seats whose dispatch of the task (sent, or queued) has no DONE or BLOCKED after it
  # lead / reviewer: the newest verdict of the lead / of each reviewer seat, with the commit it covers
  # sent_back: the newest failed candidate that names the task, while no MERGE came after it, and its line
  # open: dispatches with no merge or withdrawal after them; last: the newest event of the task
  # for a dispatch to <seat>: sending: an open intent that excludes it (its own seat, or dev and dev). After <line>: gone: the task
  # was merged, the lead withdrew it or moved it from the seat, or a dev reported it DONE (a contract: the test comes next, 047a); sent: the seat got it
  local i n revs=""; n=$(seat_count); for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = reviewer ] && revs="$revs ${S_NAME[$i]}"; done
  TASK_TABLE=$TASK_TABLE awk -v t="$1" -v devs=" $(dev_seats) " -v revs="$revs " -v l="$LEAD" -v roles="$(task_roles)" -v me="${2:-}" -v n0="${3:-0}" -v con="${4:-0}" "$LEDGER_AWK$LEDGER_INTENTS$LEDGER_FOLD"'
    E == "CANDIDATE_FAIL" && arg("task") == t { sb = K; sbn = NR }
    E == "CANDIDATE" { x = $0; sub(/.*tasks=/, "", x); if (index(" " x " ", " " t " ")) batch = K }
    K == t { step(t, (S in role) ? role[S] : "?") }
    {   a = att[S]; if (E !~ /^(SEAT_|STALLED$|IDLE$|ILLEGAL_TRANSITION$)/) att[S] = "" }
    K != t { next }
    NR > n0 && D ~ / / {
      if (S == l && E == "WITHDRAWN") gone = "withdrawn"; else if (S == l && E == "REASSIGNED" && $A == me) gone = "moved to " $(A + 2)
      else if (S == l && E == "MERGE") gone = "merged"
      else if (con == 1 && E == "DONE" && index(devs, " " S " ")) gone = "its dev reported DONE"
      if (S == me && E ~ /^DISPATCH(_FAILED|_NOT_STARTED)?$/) { if (E == "DISPATCH") sc = ckind(0); if (ckind(sc) == con) sent = (E == "DISPATCH") } }
    E != "ILLEGAL_TRANSITION" { last = E; lastd = D }
    E == "DISPATCH" && arg("round") != "" { round = arg("round") }
    E == "REASSIGNED" { rf = (($A in w) && w[$A]) ? $A : ""; split("", w); split("", q); rt = $(A + 2); next }   # <from> -> <to>; a copy that only waited is dropped
    E == "MERGE" { sb = ""; merged = $A }
    E == "MERGE" || E == "WITHDRAWN" { split("", w); split("", q); rf = ""; open = 0; next }
    E == "SENT_BACK" { sb = arg("from"); sbn = NR }
    E == "DISPATCH" { open++; att[S] = t }
    (E == "DISPATCH_FAILED" || E == "DISPATCH_NOT_STARTED") && a == t && open > 0 { open-- }
    (E == "APPROVE" || E == "CHANGES") && D ~ / / {
      h = arg("head"); if (S == l) lv = E " " h; if (index(revs, " " S " ")) rv[S] = E " head=" h " line=" NR }
    index(devs, " " S " ") {
      if (E == "DISPATCH") { w[S] = 1; q[S] = 0 } else if (E == "DISPATCH_QUEUED") q[S] = 1
      else if (E == "DISPATCH_FAILED") { if (!q[S] || ckind("") != "") w[S] = 0; q[S] = 0 }
      else if (E == "DISPATCH_NOT_STARTED") w[S] = 0
      else if (E == "DISPATCH_LOST") q[S] = 0
      else if (E == "DONE" || E == "BLOCKED") { w[S] = 0; q[S] = 0; if (S == rf) rf = "" }
      if (rf != "" && S == rt) { if (E == "DONE" || E == "BLOCKED") rf = ""; else if (!w[S] && !q[S] && E ~ /^DISPATCH_(FAILED|NOT_STARTED|LOST)$/) { w[rf] = 1; rf = "" } } }
    END {
      hs = ""; for (s in w) if (w[s]) hs = hs " " s; for (s in q) if (q[s] && !w[s]) hs = hs " " s
      print "task " t; print "state " ((t in st) ? st[t] : "new"); print "last " last; print "last_at " lastd; print "open " (open > 0 ? open : 0)
      print "holders" hs; print "lead " lv; for (s in rv) print "reviewer " s " " rv[s]
      if (me != "") {
        for (x in sending) { split(sending[x], sx, " "); if ((sx[2] "") == (t "") && ((sx[1] "") == (me "") || index(devs, " " sx[1] " ") && index(devs, " " me " "))) print "sending " sx[1], x }
        if (gone != "") print "gone " gone; if (sent) print "sent" }
      print "round " round; print "batch " batch; print "sent_back " (sb != "" ? sb " " sbn : ""); print "merged " merged }' "$log"
}

lead_verdict() { # <task> -> "APPROVE <head>" or "CHANGES <head>": the lead's newest verdict and the commit it covers
  awk -v l="$LEAD" -v t="$1" "$LEDGER_AWK"'D ~ / / && S == l && K == t && (E == "APPROVE" || E == "CHANGES") {
      e = E; h = arg("head") } END { if (e != "") print e " " h }' "$TEAM_DIR/events.log" 2>/dev/null || true
}

approval_ended() { # <task> -> "WITHDRAWN", "MERGE" or "FAIL": what ended the lead's newest APPROVE (its own withdrawal, the merge, or a FAIL of a tester); nothing while it holds
  awk -v l="$LEAD" -v t="$1" -v roles=" $(task_roles) " "$LEDGER_AWK"'D ~ / / && K == t {
      if (S == l && E == "APPROVE") { q = arg("seen"); if (x != "FAIL" || q == "" || f <= q + 0) x = "" }   # a FAIL that came while it was made still counts
      else if ((S == l && E == "WITHDRAWN") || E == "MERGE" || (E == "FAIL" && index(roles, " " S "=tester "))) { x = E; f = NR } } END { print x }' "$TEAM_DIR/events.log" 2>/dev/null || true
}

sent_back_from() { # <task> [on] -> "<candidate> <line>": the newest failed candidate that names the task (SENT_BACK, or the tester's
  # CANDIDATE_FAIL task=<task>), while no MERGE of the task came after it; nothing when the task was never sent back. on (test_once): a FAIL is over when its candidate passes
  awk -v t="$1" -v once="${2:-}" "$LEDGER_AWK"'D ~ / / {
      if (K == t && E == "SENT_BACK") { x = $A; sub(/^from=/, "", x); s[x] = NR }
      else if (E == "CANDIDATE_FAIL" && $A == "task=" t) o[K] = NR
      else if (K == t && E == "MERGE") { split("", o); split("", s) }
      else if (once == "on" && E == "PASS") delete o[K] }
    END { for (k in o) if (o[k] > n) { n = o[k]; x = k } for (k in s) if (s[k] > n) { n = s[k]; x = k } if (n && x != "") print x, n }' "$TEAM_DIR/events.log" 2>/dev/null || true
}
task_returned() { # <task>: it went back to its dev after the lead's newest approval: a SENT_BACK, or the FAIL of a candidate that names it and did not pass later
  awk -v l="$LEAD" -v t="$1" "$LEDGER_AWK"'D !~ / / { next } E == "CANDIDATE_FAIL" && $A == "task=" t { c[K] = NR } E == "PASS" { delete c[K] }
    K == t { if (E == "SENT_BACK") b = NR; else if (S == l && E == "APPROVE") { q = arg("seen"); if (q == "" || b <= q + 0) b = 0; for (k in c) if (q == "" || c[k] <= q + 0) delete c[k] } } END { for (k in c) b = 1; exit !b }' "$TEAM_DIR/events.log" 2>/dev/null
}
reviewer_approved() { # <task> <commit> <line>: the newest reviewer verdict on the task after that line is APPROVE of exactly this commit
  local i n revs=""; n=$(seat_count); for ((i = 0; i < n; i++)); do [ "${S_ROLE[$i]}" = reviewer ] && revs="$revs ${S_NAME[$i]}"; done
  awk -v t="$1" -v h="head=$2" -v after="${3:-0}" -v revs="$revs " "$LEDGER_AWK"'NR > after && D ~ / / && K == t && (E == "APPROVE" || E == "CHANGES") && index(revs, " " S " ") {
      f = 0; if (E == "APPROVE") for (i = A; i <= NF; i++) if ($i == h) f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null
}

open_intents() { # -> "<id> <seat> <task>" for each intent with no end
  awk -v l="$LEAD" "$LEDGER_AWK$LEDGER_INTENTS"'END { for (x in sending) print x, sending[x] }' "$TEAM_DIR/events.log" 2>/dev/null || true
}

open_tasks() { # -> "seat task" for each seat whose last dispatch has no answer yet
  awk -v l="$LEAD" "$LEDGER_AWK"'
         E == "DISPATCH" { open[S] = K }
         E ~ /^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT|DISPATCH_FAILED|DISPATCH_NOT_STARTED)$/ && (S in open) && open[S] == K { delete open[S] }
         E == "WITHDRAWN" && S == l { for (s in open) if (open[s] == K) delete open[s] }   # the lead ended it: no seat has it any more
       END { for (s in open) print s, open[s] }' "$TEAM_DIR/events.log" 2>/dev/null || true
}
