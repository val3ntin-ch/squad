
# ==== gates: the proof that a step needs ==============================================================

# Guards of TASK_TABLE: each gets the task and dies when the event may not happen (tickets 038 and 042).
evidence_gate() { # the lead's APPROVE: the tester's PASS and a reviewer's verdict name the task's commit (only for the seats the team has). test_once: no PASS, but a FAIL counts until the dev reports again or this commit passes
  has_role tester || has_role reviewer || return 0
  local head i n tst=" " revs=" " dvs=" " miss
  head=${TASK_HEAD:-}; [ -n "$head" ] || return 0   # no task branch: there is no commit to approve
  n=$(seat_count); for ((i = 0; i < n; i++)); do case "${S_ROLE[$i]}" in tester) tst="$tst${S_NAME[$i]} " ;; reviewer) revs="$revs${S_NAME[$i]} " ;; dev) dvs="$dvs${S_NAME[$i]} " ;; esac; done
  miss=$({ cat "$TEAM_DIR/events.log" 2>/dev/null || true; } | awk -v t="$1" -v h="$head" -v tst="$tst" -v revs="$revs" -v devs="$dvs" -v l="$LEAD" -v once="$TEST_ONCE" "$LEDGER_AWK"'D !~ / / { next }
    # a candidate that failed on the task: a FAIL too. Its first SENT_BACK is the same FAIL, whichever of the two comes first, also when the dev has reported again between them; the review comes after both, as for squad candidate
    once == "on" && E == "CANDIDATE_FAIL" && $A == "task=" t { if (K in b) { delete b[K]; r = 0 } else f = c[K] = 1 }
    E == "PASS" && index(tst, " " S " ") { delete c[K]; delete b[K] }
    (K "") != (t "") { next }
    once == "on" && E == "SENT_BACK" { x = arg("from"); if (x in c) { delete c[x]; r = 0 } else f = b[x] = 1 }
    S == l && E == "APPROVE" { split("", b) }
    (E == "PASS" || E == "FAIL") && index(tst, " " S " ") { p = (E == "PASS" && arg("head") == h); if (E == "FAIL" || p) f = !p }
    E == "DONE" && index(devs, " " S " ") { if (f && once == "on") r = 0; f = 0 }   # the verdict from before the FAIL did not see it
    (E == "APPROVE" || E == "CHANGES") && index(revs, " " S " ") && arg("head") == h { r = 1 }
    END { if (once == "on") p = !f; if (tst != " " && !p) print (once == "on" ? "the dev\047s DONE after the tester\047s FAIL or the send-back" : "the tester\047s PASS"); if (revs != " " && !r) print "a reviewer\047s verdict" }' | paste -sd, - | sed 's/,/ and /')
  [ -n "$miss" ] || return 0
  local next="the tester on it again, then the reviewer"
  [ "$TEST_ONCE" != on ] || case "$miss" in *FAIL*) next="the dev, then $([ "$revs" != " " ] && echo the reviewer on || echo review) its new commit" ;; *) next="the reviewer on it again" ;; esac
  die "APPROVE refused: $miss of ${head:0:7}, the commit of task/$1, is not on record. A PASS or a verdict counts for the commit its report names (\"Tested: task/$1 @ <sha>\", \"Reviewed: …\"); one with no commit (an older squad, or no such line) does not: dispatch $next."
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

once_check() { # <CANDIDATE-n> <tester>: a candidate built with test_once: each of its tasks has a report for its commit, and no row failed; prints why not, or the rows that the tester left open (<task>:<row>(<result>))
  local c=$1 rec="$TEAM_DIR/candidates/$1" sha t r at named rows results n v o no open=""
  export LC_ALL=C   # in a subshell: macOS's tr and awk stop at a byte that is no UTF-8, and a failed row below it would not be seen
  sha=$(sed -n 's/^sha=//p' "$rec" | head -1)
  while IFS= read -r t; do
    t=${t%%:*}; r="$TEAM_DIR/reports/$t-test.md"
    no="in $r: a candidate passes only when each row of its tasks has a result, once, and none failed. Write each result as pass, fail, pending, unavailable or inconclusive, in one column with the heading Result: a table without it that says failed or open is refused too. A task whose row fails goes back: report FAIL with --task $t."
    [ -f "$r" ] || { echo "$t is tested in $c, and its report is missing: write $r."; return 1; }
    # the newest line has to name this candidate and commit; its rows are read from the first line that does, so a partial retest hides no failed row
    at=$(tr -d '*`\r' <"$r" | grep -nE 'Tested: *[^ ]+ *(@|at) *[0-9a-f]{7,40}([^0-9a-f]|$)' | tail -1 || true)
    named=$(sed -nE "s/^.*Tested: *(candidate\/)?$c *(@|at) *([0-9a-f]{7,40})([^0-9a-f].*)?\$/\3/p" <<<"$at")
    [ -n "$named" ] && [ "${sha#"$named"}" != "$sha" ] || { echo "$r does not say that it tested this candidate: test every row on this commit and write the report new, with the line 'Tested: $c @ ${sha:0:12}'."; return 1; }
    at=$(tr -d '*`\r' <"$r" | grep -nE "Tested: *(candidate/)?$c *(@|at) *${sha:0:7}" | sed -n '1s/:.*//p')
    v=$(tr -d ' *`\r#>_-' <"$r" | tr '[:lower:]' '[:upper:]' | grep '^RESULT:' | tail -1 || true)
    case "$v" in RESULT:PASS|"RESULT:PASS("*) ;; *) echo "the last RESULT line of $r is not 'RESULT: PASS': a candidate passes only when each of its tasks does. A task that fails goes back: report FAIL with --task $t."; return 1 ;; esac
    o=""; rows=$(acceptance_rows "$TEAM_DIR/tasks/$t.md" 2>/dev/null || true); results=$(task_rows "$r" "$at")
    [ -n "$rows" ] || { echo "the brief $TEAM_DIR/tasks/$t.md has no acceptance rows, so nothing says that $t was tested: ask the lead to add them."; return 1; }
    for n in $(printf '%s\n' "$rows" "$results" | awk 'NF && $1 != "x" { print $1 + 0 }' | sort -un); do   # the rows of the report too: the contract can add one
      v=$(awk -v n="$n" '$1 == n { v = v (c++ ? ", " : "") $2 } END { print (c > 1 ? "listed " c " times (" v ")" : v) }' <<<"$results")
      # as in the PASS of a single task: the lead looks at a row that the tester could not prove
      case "$v" in pass) continue ;; pending|unavailable|inconclusive) o="$o $t:$n($v)"; continue ;; esac
      { echo "row $n of $t is ${v:-without a result} $no"; return 1; }
    done
    v=$(awk '$1 == "x" && $2 !~ /^(pass|pending|unavailable|inconclusive)$/ { print $2; exit }' <<<"$results")
    [ -z "$v" ] || { echo "row with no number of $t is $v $no"; return 1; }
    o="$o$(awk -v t="$t" '$1 == "x" && $2 != "pass" && !($2 in s) { s[$2]; printf " %s:other(%s)", t, $2 }' <<<"$results")"
    # a command of a row that is not in the check list ran under the task's own ID, so no receipt proves it
    case "$o" in *"(inconclusive)"*) ;; *) ! run_stopped "$2" "$t" "$c" || { echo "a run for $t was stopped before it ended, and no run of $2 for $t passed after it: run it again with 'squad heavy $2 $t', or report FAIL and name the run."; return 1; } ;; esac
    open="$open$o"
  done < <(sed -n 's/^task=//p' "$rec")
  echo "${open# }"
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

task_rows() { # <report> <line> -> as report_rows, from every table below the line: a numbered row however its number is written, and as row x a row with another label: each one of a table with numbered rows or a Result column, else one that failed or is open
  awk -v from="$2" '
    function trim(x) { x = tolower(x); sub(/^[ \t*_`]*/, "", x); return x }
    function flush(  i, k, all, head, rc, q, c, n, r, h, x, two, named, row, lab, word) {   # a table as a whole: its first line is a heading when a line of dashes follows
      head = (m > 1 && T[2] ~ dash); rc = 1
      if (head) { k = split(T[1], h, "|"); for (q = 2; q <= k; q++) if (trim(h[q]) ~ res) { if (all) two = 1; else { all = 1; rc = q - 1 } }
        if (!all && trim(h[1]) ~ res && trim(h[2]) !~ /^(pass|passed)[ \t*_`]*([(,.:;]|$)/) { all = 1; rc = 0 } }   # not a table of facts: Result | PASS
      named = all; k = 0
      for (i = head + 1; i <= m; i++) {
        if (T[i] ~ dash) continue
        x = 0; q = split(T[i], h, "|"); if (!named && (bar || head)) for (; q; q--) if (trim(h[q]) ~ says && (q > 1 || trim(h[2]) !~ /^(0([^0-9]|$)|none|-*[ \t*_`]*$)/)) x = 1   # Failed | 0 is a count
        if (!rc) T[i] = h[2] "|" h[1] "|"   # the label is the second cell
        q = index(T[i], "|"); if (!q) continue
        n = substr(T[i], 1, q - 1); r = substr(T[i], q); gsub(/[ \t*_`#()]/, "", n); sub(/[.:]$/, "", n)
        for (q = 1; q < rc; q++) sub(/^\|[^|]*/, "", r)
        if (r == "") r = "|"   # the row ends before that column
        c = tolower(r); sub(/^[ \t|*_`]*/, "", c); q = (c ~ bad)
        if (two || x && (head || !q && c !~ /^(met|pass|passed)([^a-z]|$)/)) { r = "| ? |"; c = ""; q = 1 }   # two Result columns; or none, and a cell says failed or open
        if (n ~ /^[0-9]+$/) { if (bar || head || q || c ~ /^(met|pass|passed)[ \t*_`]*(\||$)/) { row[++k] = "| 1" n " " r; lab[k] = 0; if (bar || head) all = 1 } }   # a line of code can start with its number and a pipe
        else if (!bar && !head) continue
        else if (c ~ /^results?[ \t*_`]*(\||$)/) all = 1
        else { row[++k] = "| 2 " r; lab[k] = 1; word[k] = q ? 1 : n == "" ? 0 : 2 } }
      for (i = 1; i <= k; i++) if (!lab[i] || word[i] == 1 || (all && word[i])) print row[i]
      m = 0 }
    BEGIN { print "## Acceptance"; dash = "^[ \t|:-]*-[ \t|:-]*$"; res = "^results?([^a-z]|$)"; bad = "(not met|not-met|fail|failed|pending|unavailable|inconclusive|blocked)([^a-z]|$)"; says = "^[^a-z0-9]*([1-9][0-9]* )?(open[ \t*_`]*$|(error|skipped|todo|not (run|tested|done|passed)|" substr(bad, 2) ")"; bad = "^" bad } NR < from { next }
    { gsub(/\r/, ""); gsub(/\\\|/, "/"); sub(/^[ \t>]*/, ""); i = sub(/^\|/, ""); if (i > bar || (!i && !index($0, "|"))) { flush(); bar = i }   # a line with no pipe at its start, right below a row, is a row of that table
      if (i || index($0, "|")) T[++m] = $0 }
    END { flush() }' "$1" | report_rows - | sed -e 's/^2 /x /' -e 's/^1//'   # report_rows takes numbers only: 1<number>, or 2 for a label
}

run_stopped() { # <seat> <task> [<candidate>]: the seat's last run for the task was stopped (rc=124), and none passed after it; with a candidate: since it was built
  [ -n "$(awk -v s="$1" -v t="$2" -v c="${3:-}" "$LEDGER_AWK"'
      c != "" && (K "") == (c "") && E == "CANDIDATE" { stopped = ""; next }
      D ~ / / && (S "") == (s "") && (K "") == (t "") && E == "HEAVY_END" { x = arg("rc"); ok = x == "0"; y = arg("step")
        if (y != "") {   # a batch passes as a whole; a step that ran again counts with its last result
          split(y, p, "/"); if (p[1] == 1) before = 1; else if (p[1] != k) before = before && last
          k = p[1]; last = ok; ok = ok && before && p[1] == p[2] }
        if (x == "124") stopped = 1; if (ok) stopped = "" }
      END { print stopped }' "$TEAM_DIR/events.log" 2>/dev/null)" ]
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
      # as it was built: the setting can have changed since
      if grep -qx once=on "$TEAM_DIR/candidates/$task"; then
        why=$(once_check "$task" "${S_NAME[$i]}") || die "PASS refused: $why"
        [ -z "$why" ] || { DONE_NOTE="the tester left open: $why. Look at each of them yourself before the merge"; DONE_UNTESTED=$(sed 's/([a-z]*)//g; s/ /,/g' <<<"$why"); }
      fi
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
  if case "$task:$status:$open" in CANDIDATE-*:PASS:*|*"(inconclusive)"*) false ;; esac && run_stopped "${S_NAME[$i]}" "$task"; then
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
