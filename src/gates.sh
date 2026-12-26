
# ==== gates: the proof that a step needs ==============================================================

# Guards of TASK_TABLE: each gets the task and dies when the event may not happen (tickets 038 and 042).
evidence_gate() { # the lead's APPROVE: the tester's PASS and a reviewer's verdict name the task's commit (only for the seats the team has)
  has_role tester || has_role reviewer || return 0
  local head i n tst=" " revs=" " miss
  head=${TASK_HEAD:-}; [ -n "$head" ] || return 0   # no task branch: there is no commit to approve
  n=$(seat_count); for ((i = 0; i < n; i++)); do case "${S_ROLE[$i]}" in tester) tst="$tst${S_NAME[$i]} " ;; reviewer) revs="$revs${S_NAME[$i]} " ;; esac; done
  miss=$({ cat "$TEAM_DIR/events.log" 2>/dev/null || true; } | awk -v t="$1" -v h="$head" -v tst="$tst" -v revs="$revs" "$LEDGER_AWK"'D !~ / / || (K "") != (t "") { next }
    (E == "PASS" || E == "FAIL") && index(tst, " " S " ") { p = (E == "PASS" && arg("head") == h) }
    (E == "APPROVE" || E == "CHANGES") && index(revs, " " S " ") && arg("head") == h { r = 1 }
    END { if (tst != " " && !p) print "the tester\047s PASS"; if (revs != " " && !r) print "a reviewer\047s verdict" }' | paste -sd, - | sed 's/,/ and /')
  [ -z "$miss" ] || die "APPROVE refused: $miss of ${head:0:7}, the commit of task/$1, is not on record. A PASS or a verdict counts for the commit its report names (\"Tested: task/$1 @ <sha>\", \"Reviewed: …\"); one with no commit (an older squad, or no such line) does not: dispatch the tester on it again, then the reviewer."
}
rows_gate() { # a dev's DONE: its brief says what done means
  [ ! -f "$TEAM_DIR/tasks/$1.md" ] || [ -n "$(acceptance_rows "$TEAM_DIR/tasks/$1.md")" ] \
    || die "DONE refused: the brief $TEAM_DIR/tasks/$1.md has no acceptance rows (a heading with the word Acceptance, then table rows '| 1 | ... |'). Ask the lead to add them."
}

candidate_check() { # <CANDIDATE-n>: its record, the runner's receipt and today's brief and check list agree; prints why not
  local c=$1 rec="$TEAM_DIR/candidates/$1" rcp="$TEAM_DIR/receipts/$1/receipt" n k r want
  [ -f "$rec" ] || { echo "$c was not built with 'squad candidate' (no record)."; return 1; }
  [ ! -f "$TEAM_DIR/receipts/$1" ] || { echo "the receipt of $c is a plain file from before squad kept the receipt in a folder: run the checks of $c again."; return 1; }
  [ -f "$rcp" ] || { echo "no receipt for $c: the tester's 'squad heavy <tester> $c --batch .team/tasks/$c.checks' writes it."; return 1; }
  kv() { sed -n "s/^$1=//p" "$2" | head -1; }
  [ "$(kv build "$rcp")" = "$(plan_hash "$rec")" ] || { echo "the receipt is from another build of $c: run it again."; return 1; }
  [ "$(kv sha "$rcp")" = "$(kv sha "$rec")" ] || { echo "the receipt is for another commit than $c."; return 1; }
  [ -f "$TEAM_DIR/tasks/$c.checks" ] && [ "$(kv checks "$rec")" = "$(plan_hash "$TEAM_DIR/tasks/$c.checks")" ] && [ "$(kv checks "$rcp")" = "$(kv checks "$rec")" ] \
    || { echo "the check list of $c changed after it was built or run: build a new candidate with the next free number."; return 1; }
  [ -f "$TEAM_DIR/tasks/$c.md" ] && [ "$(kv brief "$rec")" = "$(plan_hash "$TEAM_DIR/tasks/$c.md")" ] \
    || { echo "the brief of $c changed after it was built: build a new candidate with the next free number."; return 1; }
  while IFS= read -r r; do ! reads_exit "$r" || { echo "a check of $c reads the exit code of a test (\$? or PIPESTATUS), so its pass proves nothing: build a new candidate with a list without that. The check: $r"; return 1; }; done < <(check_lines "$TEAM_DIR/tasks/$c.checks")
  want=$(check_lines "$TEAM_DIR/tasks/$c.checks" | wc -l | tr -d ' ')
  n=$(kv steps "$rcp"); [ "${n:-0}" = "$want" ] || { echo "the receipt has ${n:-0} of $want checks: the run did not finish."; return 1; }
  for ((k = 1; k <= n; k++)); do r=$(kv "step$k" "$rcp"); [ "$r" = 0 ] || { echo "check $k of $c failed (exit ${r:-?})."; return 1; }; done
  return 0
}

plan_gate() { # <task>: dies when the task's plan is not approved (in a team with a planner, or with 'plan required')
  [ "$PLAN_MODE" = required ] || [ -n "$(first_role planner)" ] || return 0
  local f="$TEAM_DIR/PLAN.md" fp
  [ "$PLAN_MODE" != required ] || [ -f "$f" ] || die "no task starts without an approved plan ('plan required' in team.conf) and there is no PLAN.md: $(if [ -n "$(first_role planner)" ]; then echo "start it with squad plan \"<goal>\", then ${OWNER_NAME}: squad plan --approve"; else echo "this team has no planner seat. Add one to .team/team.conf ('seat planner claude planner -') and run squad up, or write 'plan optional' there"; fi)."
  # a team that started before the planner has no PLAN.md: its work goes on, and only new features need a plan;
  # a new team gets a draft PLAN.md at init, so nothing starts there before the owner approves it
  [ ! -f "$f" ] || plan_approved "$f" || die "no task starts before $OWNER_NAME approves the plan: ${f#"$REPO"/} (the planner: squad plan \"<goal>\"; ${OWNER_NAME}: squad plan --approve)."
  fp=$(grep -m1 -E '^- Plan: F-[0-9]+' "$TEAM_DIR/tasks/$1.md" 2>/dev/null | grep -oE 'F-[0-9]+' || true)
  [ -z "$fp" ] || plan_approved "$TEAM_DIR/plan/$fp.md" || die "$1 belongs to feature plan $fp, which $OWNER_NAME has not approved yet (squad plan --approve $fp)."
  return 0
}

# DONE and PASS go through a gate: a report row for every acceptance row of the
# brief, none of them failed, and for a dev the brief's "Dev check" passing.

acceptance_rows() { # <brief> -> the row numbers of its acceptance table
  awk '/^#+ .*[Aa]cceptance/ { on = 1; next } on && /^#/ { exit }
       on && /^\| *[0-9]+ *\|/ { split($0, a, "|"); n = a[2]; gsub(/ /, "", n); print n }' "$1"
}

report_rows() { # <report> -> "<number> <result>" from its acceptance table; result is one word
  awk '/^#+ .*[Aa]cceptance/ || /^\**[Aa]cceptance( +\([^)]*\))?:?\**:? *$/ { on = 1; next }
       on && /^\| *[0-9]+ *\|/ { split($0, a, "|"); n = a[2]; r = tolower(a[3]); gsub(/ /, "", n); gsub(/[*`_]/, "", r); gsub(/^ +| +$/, "", r)
         if (r ~ /^(not met|not-met|fail|failed)( |$)/) r = "fail"
         else if (r ~ /^(met|pass|passed)( |$)/) r = "pass"
         else if (r ~ /^pending( |$)/) r = "pending"
         else if (r ~ /^unavailable( |$)/) r = "unavailable"
         else if (r ~ /^inconclusive( |$)/) r = "inconclusive"
         else r = "unknown"
         print n, r; next }
       on && seen_table && !/^\|/ { exit }
       on && /^\|/ { seen_table = 1 }' "$1"
}

dev_check_cmd() { # <brief> -> the first `command` under "## Dev check", or nothing
  awk '/^#+ +Dev check/ { on = 1; next } on && /^#/ { exit }
       on && /`[^`]+`/ { match($0, /`[^`]+`/); print substr($0, RSTART + 1, RLENGTH - 2); exit }' "$1"
}

DONE_NOTE=""; DONE_UNTESTED=""
done_gate() { # <index> <task> <status> <report>: refuse what is not proven
  local i=$1 task=$2 status=$3 report=$4 brief="$TEAM_DIR/tasks/$2.md" rows results missing="" failed="" open="" n r cmd log
  case "$task" in CANDIDATE-*)
    if [ "$status" = PASS ]; then
      [ -f "$brief" ] || die "PASS refused: $task has no brief ($brief)."
      [ -f "$report" ] || die "PASS refused: write $report first."
      [ "$(grep -m1 '^RESULT:' "$report" | tr -d ' ')" = "RESULT:PASS" ] || die "PASS refused: $report does not say RESULT: PASS."
      local why; why=$(candidate_check "$task") || die "PASS refused: $why"
    fi ;;
  esac
  [ -f "$brief" ] || { DONE_NOTE="no brief $brief: gate skipped"; return 0; }
  rows=$(acceptance_rows "$brief")
  [ -n "$rows" ] || { DONE_NOTE="the brief has no acceptance rows: gate skipped"; return 0; }
  [ -f "$report" ] || die "write $report first (it needs a row for each acceptance row: $(echo $rows))."
  results=$(report_rows "$report")
  for n in $rows; do
    r=$(awk -v n="$n" '$1 == n { print $2; exit }' <<<"$results")
    case "$r" in
      "") missing="$missing $n" ;;
      fail) failed="$failed $n" ;;
      unknown) die "$status refused: acceptance row $n has no valid result. Write one of: pass, fail, pending, unavailable, inconclusive." ;;
      pass) ;;
      *) open="$open $n($r)" ;;
    esac
  done
  [ -z "$missing" ] || die "$status refused: the report has no row for acceptance row(s)$missing. Add each row with its result and evidence, in a table under the heading \"## Acceptance\"."
  [ -z "$failed" ] || die "$status refused: acceptance row(s)$failed failed. Fix them, or report BLOCKED (dev) / FAIL (tester)."
  # a run that was stopped (rc=124) proves nothing: a later one has to pass, or a row of the report says so.
  # squad does not judge what a run proves; a candidate's PASS has its receipt (candidate_check).
  if case "$task:$status:$open" in CANDIDATE-*:PASS:*|*"(inconclusive)"*) false ;; esac && [ -n "$(awk -v s="${S_NAME[$i]}" -v t="$task" "$LEDGER_AWK"'
      D ~ / / && (S "") == (s "") && (K "") == (t "") && E == "HEAVY_END" { x = arg("rc"); ok = x == "0"; y = arg("step")
        if (y != "") {   # a batch passes as a whole; a step that ran again counts with its last result
          split(y, p, "/"); if (p[1] == 1) before = 1; else if (p[1] != k) before = before && last
          k = p[1]; last = ok; ok = ok && before && p[1] == p[2] }
        if (x == "124") stopped = 1; if (ok) stopped = "" }
      END { print stopped }' "$TEAM_DIR/events.log" 2>/dev/null)" ]; then
    die "$status refused: a run for $task was stopped before it ended, no run of ${S_NAME[$i]} for $task passed after it, and no row says inconclusive. Run it again with 'squad heavy ${S_NAME[$i]} $task', whole or in parts that each fit the time limit, or $([ "$status" = PASS ] && echo "report FAIL and name the run" || echo "give the row that it should prove the result inconclusive")."
  fi
  if [ "${S_ROLE[$i]}" = dev ]; then
    cmd=$(dev_check_cmd "$brief")
    if [ -n "$cmd" ] && [ "$cmd" != "-" ]; then
      ! reads_exit "$cmd" || die "$status refused: the dev check of $brief reads the exit code of a test (\$? or PIPESTATUS), so a failed test would count as passed. Ask the lead to write it without that: $cmd"
      log="$TEAM_DIR/reports/$task-devcheck.log"
      say "squad done: running the dev check: $cmd"
      if ! ( cd "$(seat_cwd "$i")" && bash -c "$cmd" ) >"$log" 2>&1; then
        tail -15 "$log" >&2
        die "$status refused: the dev check failed ($cmd). Full output: $log"
      fi
    fi
  fi
  case "$task:$status" in CANDIDATE-*:PASS)
    [ -z "$(awk '$2 != "pass"' <<<"$results")" ] || die "PASS refused: the report has a row that is not pass (a candidate passes only when every row passes)."
    [ -z "$(awk '{ print $1 }' <<<"$results" | sort | uniq -d)" ] || die "PASS refused: the report lists a row twice."
    [ -z "$open" ] || die "PASS refused: row(s)$open are not tested; a candidate passes only when every row passes." ;; esac
  [ -z "$open" ] || { DONE_NOTE="not verified: rows$open"; DONE_UNTESTED=$(printf '%s' "$open" | sed 's/([a-z]*)//g; s/^ //; s/ /,/g'); }
}

done_checks() { # <index> <task>: a dev's DONE needs, for each done_check of team.conf, a 'squad heavy' run of this seat for
  # this task on the task's commit now (the head of the seat's worktree, as 'squad heavy' reads it), whose command is the
  # check's command, whole (as written, or as a batch step with its step= field: bash -o pipefail -c <command>; bash -c in a log of an older squad), not a --sample run, and which
  # ended with exit 0 (ticket 030). No done_check line: nothing is asked.
  [ -n "$DONE_CHECKS" ] || return 0
  local seat=${S_NAME[$1]} task=$2 full c missing="" n=0
  full=$(git -C "$(seat_cwd "$1")" rev-parse HEAD 2>/dev/null || echo "?")
  while IFS= read -r c; do
    [ -n "$c" ] || continue
    # a run is its HEAVY_START and the HEAVY_END that follows it. The start's text after the first " HEAVY_START " (a
    # command can hold those words too): squad's own fields in their fixed order, then the command.
    DONE_CHECK=$c awk -v s="$seat" -v t="$task" -v sha="sha=$full" "$LEDGER_AWK"'
      D !~ / / || S != s || K != t { next }
      E == "HEAVY_START" { ok = 0
        if ($A == sha) { x = substr($0, index($0, " HEAVY_START ") + 13); c = ENVIRON["DONE_CHECK"]
          sub(/^sha=[^ ]* limit=[^ ]*/, "", x); sub(/^ waited=[^ ]*/, "", x); part = sub(/^ sample=[^ ]*/, "", x)
          sub(/^ in=[^ ]*/, "", x); st = sub(/^ step=[^ ]*/, "", x); sub(/^ /, "", x)
          ok = !part && (x == c || (st && (x == "bash -o pipefail -c " c || x == "bash -c " c))) } }
      E == "HEAVY_END" { if (ok && $A == "rc=0") pass = 1; ok = 0 }
      END { exit !pass }' "$TEAM_DIR/events.log" 2>/dev/null && continue
    missing="$missing"$'\n'"  squad heavy $seat $task -- $c"; n=$((n + 1))
  done <<<"$DONE_CHECKS"
  [ "$n" = 0 ] || die "DONE refused: $n check(s) of team.conf (done_check) have no passed run of $seat for $task on its commit ${full:0:7}. Commit, run each one as written (the whole command, no --sample), then report DONE again:$missing"
}
