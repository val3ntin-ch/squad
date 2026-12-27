
# ==== candidate: the batch under test, and the merge ==================================================

# ---- squad merge: the tested candidate becomes the integration branch ----------
merge_passed() { # <candidate> <record> <testers>: the tester's newest verdict is PASS for this build
  awk -v c="$1" -v ts=" $3 " -v b="$(plan_hash "$2")" "$LEDGER_AWK"'D ~ / / && K == c && index(ts, " " S " ") {
      if (E == "PASS") p = (index($0, " build=" b) > 0); else if (E == "FAIL") p = 0 } END { exit !p }' "$TEAM_DIR/events.log" 2>/dev/null \
    || die "merge refused: the tester has not logged PASS for this build of $1."
}
merge_approved() { # <candidate> <task>:<commit>: the lead's newest verdict approves that commit
  [ "$(lead_verdict "${2%%:*}")" = "APPROVE ${2#*:}" ] || die "merge refused: the lead's newest verdict on ${2%%:*} does not approve the commit in $1."
  local e; e=$(approval_ended "${2%%:*}"); [ "$e" != MERGE ] || die "merge refused: ${2%%:*} is merged already. Build a candidate without it, or approve its new commit first."; [ -z "$e" ] || die "merge refused: ${2%%:*} has a $e after the lead's approval. Build a candidate without it, or approve it again."
  # its approval still names this commit, also when it was sent back later
  ! grep -qx once=on "$TEAM_DIR/candidates/$1" || ! task_returned "${2%%:*}" \
    || die "merge refused: ${2%%:*} was sent back to its dev, or failed in a candidate, after the lead's approval. Build a candidate without it, or with its fix; when it needs no fix, its dev reports DONE again, or the tester passes its commit alone; then it is reviewed again and you approve it again."
}
cmd_merge() { # squad merge CANDIDATE-<n>: the tested candidate becomes the integration branch, exactly (ticket 018)
  find_repo; load_conf
  local cand=${1:-} rec base sha line t h why
  case "$cand" in
    CANDIDATE-[0-9]*) ;;
    "") die "usage: squad merge CANDIDATE-<n>" ;;
    *) die "a task reaches $TEAM_BASE only in a tested candidate: squad candidate CANDIDATE-<n> $cand …, the tester's PASS, then squad merge CANDIDATE-<n>." ;;
  esac
  valid_task "$cand"
  mutex "$TEAM_DIR/.candidate.lock"; trap 'rm -f "$TEAM_DIR/.candidate.lock" 2>/dev/null || true' EXIT   # builds and promotions one at a time
  why=$(candidate_check "$cand") || die "merge refused: $why"
  rec="$TEAM_DIR/candidates/$cand"
  # with test_once the approval comes before the test: the lead sees the rows that the tester left open only now
  ! grep -qx once=on "$rec" || [ -z "${TEAM_ROLE:-}" ] || [ "$TEAM_ROLE" = "$LEAD" ] || die "merge refused: only $LEAD merges $cand, after a look at each row that the tester left open."
  local testers=""; for ((t = 0; t < $(seat_count); t++)); do [ "${S_ROLE[$t]}" = tester ] && testers="$testers ${S_NAME[$t]}"; done
  merge_passed "$cand" "$rec" "$testers"
  base=$(sed -n 's/^base=//p' "$rec"); sha=$(sed -n 's/^sha=//p' "$rec")
  while IFS= read -r line; do
    t=${line%%:*}; h=${line#*:}
    [ "$(git -C "$WT_ROOT/integration" rev-parse -q --verify "task/$t" 2>/dev/null)" = "$h" ] || die "merge refused: task/$t changed after $cand was built: build a new candidate."
    merge_approved "$cand" "$line"
    git -C "$WT_ROOT/integration" merge-base --is-ancestor "$h" "$sha" || die "merge refused: $cand does not contain the approved commit of $t."
  done < <(sed -n 's/^task=//p' "$rec")
  local I="$WT_ROOT/integration"
  git -C "$I" merge-base --is-ancestor "$base" "$sha" || die "merge refused: $cand is not built on ${base:0:12}."
  [ "$(git -C "$I" symbolic-ref -q HEAD)" = "refs/heads/$TEAM_BASE" ] || die "merge refused: the integration worktree ($I) is not on $TEAM_BASE (switch it back first)."
  [ "$(git -C "$I" rev-parse HEAD)" = "$base" ] || die "merge refused: $TEAM_BASE moved since $cand was built (it is not at ${base:0:12} any more): build a new candidate."
  git -C "$I" update-index -q --refresh >/dev/null 2>&1 || true   # a file written again with the same content is no change
  git -C "$I" read-tree -n -m -u "$base" "$sha" || die "merge refused: the integration worktree ($I) has changes in the way (above); nothing moved."
  # both again: a FAIL or a CHANGES can have come during the checks
  merge_passed "$cand" "$rec" "$testers"
  while IFS= read -r line; do merge_approved "$cand" "$line"; done < <(sed -n 's/^task=//p' "$rec")
  # compare and swap: the branch moves only if it is still at the base the candidate was built on
  # one transaction: the branch moves only if it is still at the base and every task is still at its approved commit
  { printf 'start\n'; sed -n 's/^task=\([^:]*\):\(.*\)/verify refs\/heads\/task\/\1 \2/p' "$rec"
    printf 'update refs/heads/%s %s %s\nprepare\ncommit\n' "$TEAM_BASE" "$sha" "$base"; } | git -C "$I" update-ref --stdin 2>/dev/null \
    || die "merge refused: $TEAM_BASE or a task branch moved since $cand was built: build a new candidate."
  git -C "$I" read-tree -m -u "$base" "$sha" || die "$TEAM_BASE is now ${sha:0:12}, but the integration worktree files could not follow (above): fix that worktree by hand; nothing is logged as merged."
  while IFS= read -r line; do log_event "$LEAD" "${line%%:*}" MERGE "$sha"; done < <(sed -n 's/^task=//p' "$rec")
  log_event "$LEAD" "$cand" CANDIDATE_MERGED "$sha"
  say "$TEAM_BASE is now $cand (${sha:0:12}), the commit the tester passed."
}

candidate_next() { # -> the first number above every candidate record, receipt and candidate branch
  local all n
  all=$({ ls "$TEAM_DIR/candidates" "$TEAM_DIR/receipts" 2>/dev/null || true; git -C "$REPO" for-each-ref --format='%(refname:short)' refs/heads/candidate/ 2>/dev/null || true; } | sed -n 's/^\(candidate\/\)\{0,1\}CANDIDATE-0*\([0-9]\{1,\}\)$/\2/p')
  [ -n "$all" ] || return 0
  n=$(sed -n '/^[0-9]\{1,15\}$/p' <<<"$all" | sort -n | tail -1)
  n=$((${n:-0} + 1)); while grep -qx "$n" <<<"$all"; do n=$((n + 1)); done   # a longer number does not count, but it is taken
  echo "$n"
}

failed_logs() { # <candidate> -> the log of each failed step of its run (the receipt's failed= lines): full paths, joined by a comma
  local l out=""
  while IFS= read -r l; do out="$out${out:+,}$TEAM_DIR/receipts/$1/$l"; done < <(sed -n 's/^failed=.* log=//p' "$TEAM_DIR/receipts/$1/receipt" 2>/dev/null)
  printf '%s' "$out"
}

candidate_sent_back() { # <failed candidate> <tasks, joined by a comma> <why>: each task is open for its dev again, once for one failed candidate; with test_once once more when that candidate passed after it, or the lead approved the same commit again (after a FAIL: once it fails again)
  local t flog once="" what="The log of the step that failed"
  ! grep -qx once=on "$TEAM_DIR/candidates/$1" 2>/dev/null || once=on
  flog=$(failed_logs "$1"); case "$flog" in *,/*) what="The logs of the steps that failed" ;; esac
  for t in ${2//,/ }; do
    awk -v t="$t" -v f="from=$1" -v once="$once" -v l="$LEAD" -v h="$(awk -v p="task=$t:" 'index($0, p) == 1 { print substr($0, length(p) + 1); exit }' "$TEAM_DIR/candidates/$1" 2>/dev/null)" "$LEDGER_AWK"'D ~ / / && K == t && E == "SENT_BACK" && $A == f { n = 1 }
        once == "on" && D ~ / / { if ("from=" K == f && E ~ /^(PASS|FAIL)$/) { p = E == "PASS"; if (p || again) n = again = 0 } if (K == t && S == l && E == "APPROVE" && arg("head") == h) { if (p) n = 0; else if (n) again = 1 } }
        END { exit !n }' "$TEAM_DIR/events.log" 2>/dev/null \
      || log_event "$LEAD" "$t" SENT_BACK "from=$1${flog:+ log=$flog}"
    if [ -n "$flog" ]; then say "$t is sent back to its dev: $3. $what in $1: ${flog//,\//, /}. Dispatch it at once: squad dispatch <dev> $t \"<what failed, and the log>\""
    else say "$t is sent back to its dev: $3; no failed step is on record for $1 (no step log). Dispatch it at once: squad dispatch <dev> $t \"<what failed>\""; fi
  done
}
CAND_COPY_B="" CAND_COPY_C=""   # the brief and the check list that --from copied: a refused rebuild removes them (globals: the trap runs after the locals are gone)
merged_since() { # <candidate> <task>: the task was merged after that candidate was built (in another one)
  awk -v c="$1" -v t="$2" "$LEDGER_AWK"'D ~ / / { if (K == c && E == "CANDIDATE") m = 0; if (K == t && E == "MERGE") m = 1 } END { exit !m }' "$TEAM_DIR/events.log"
}
cmd_candidate() { # squad candidate CANDIDATE-<n> <task...>: one commit from the base and the lead's approved task commits
  find_repo; load_conf
  local cand=${1:-} t h v tmp base sha brief checks I="$WT_ROOT/integration" from="" without="" tasks="" rec="" r lo excl n norec=""
  local usage="usage: squad candidate CANDIDATE-<n> <task> [<task>...] | squad candidate CANDIDATE-<m> --from CANDIDATE-<n> --without <task>"
  [[ "$cand" =~ ^CANDIDATE-[0-9]+$ ]] && [ $# -ge 2 ] || die "$usage"
  shift
  # ticket 028: --from CANDIDATE-<n> --without <task>: the tasks of the earlier candidate (its CANDIDATE event), minus the task that failed
  while [ $# -gt 0 ]; do
    case "$1" in
      --from) [[ "${2:-}" =~ ^CANDIDATE-[0-9]+$ ]] || die "$usage"; from=$2; shift ;;
      --without) [ -n "${2:-}" ] || die "$usage"; valid_task "$2"; without="$without${without:+,}$2"; shift ;;
      -*) die "$usage" ;;
      *) tasks="$tasks $1" ;;
    esac
    shift
  done
  mutex "$TEAM_DIR/.candidate.lock"   # builds and promotions one at a time; before --from is read: a merge meanwhile changes the answer
  trap '[ -z "$CAND_COPY_B" ] || rm -f "$CAND_COPY_B"; [ -z "$CAND_COPY_C" ] || rm -f "$CAND_COPY_C"; rm -f "$TEAM_DIR/.candidate.lock" 2>/dev/null || true' EXIT
  if [ -n "$from" ] || [ -n "$without" ]; then
    [ -n "$from" ] && [ -n "$without" ] && [ -z "$tasks" ] || die "$usage"
    tasks=$(awk -v c="$from" "$LEDGER_AWK"'D ~ / / && K == c && E == "CANDIDATE" && sub(/.*tasks=/, "") { x = $0 } END { print x }' "$TEAM_DIR/events.log" 2>/dev/null)
    [ -n "$tasks" ] || die "$from was not built with 'squad candidate' (no CANDIDATE event with its tasks)."
    ! awk -v c="$from" "$LEDGER_AWK"'D ~ / / && K == c && E == "CANDIDATE_MERGED" { m = 1 } END { exit !m }' "$TEAM_DIR/events.log" || die "$from is merged: none of its tasks can be left out any more."
    for t in ${without//,/ }; do
      case " $tasks " in *" $t "*) ;; *) die "$t is not a task of $from (its tasks: $tasks)." ;; esac
      ! merged_since "$from" "$t" || die "$t is merged since $from was built (in another candidate): it cannot go back to its dev. Build a plain new candidate from the other tasks: squad candidate $cand <task> [<task>...]"
      v=""; for h in $tasks; do [ "$h" = "$t" ] || v="$v $h"; done; tasks=${v# }
    done
    v=""; for t in $tasks; do if merged_since "$from" "$t"; then say "$t is merged since $from was built: left out."; else v="$v $t"; fi; done; tasks=${v# }
    if [ -z "$tasks" ]; then   # every task of $from goes back: nothing is built and no number is used
      candidate_sent_back "$from" "$without" "$from has no task left, so $cand is not built and its number stays free"
      say "When the lead has approved the fixes, build a plain new candidate: squad candidate $cand <task> [<task>...]"
      return 0
    fi
  fi
  # shellcheck disable=SC2086  # the task list is split into its IDs; each is checked by valid_task below
  set -- $tasks
  v=" "; for t in "$@"; do case "$v" in *" $t "*) die "$t is named twice." ;; esac; v="$v$t "; done
  # a task that was approved without a test of its own is tested here, also when the setting is off by now
  local once=$TEST_ONCE
  [ "$once" = on ] || once=$(awk -v l="$LEAD" -v ts=" $* " "$LEDGER_AWK"'D ~ / / && S == l && E == "APPROVE" { o[K] = arg("once") }
    END { for (k in o) if (o[k] == "on" && index(ts, " " k " ")) { print "on"; exit } }' "$TEAM_DIR/events.log" 2>/dev/null || true)
  # one number is one commit (ticket 026): a number with a record, a receipt or a branch is used; checked before any git change
  if [ -e "$TEAM_DIR/candidates/$cand" ] || [ -e "$TEAM_DIR/receipts/$cand" ] || git -C "$REPO" rev-parse -q --verify "refs/heads/candidate/$cand" >/dev/null; then
    die "$cand is used already (one number is one commit): the next free number is CANDIDATE-$(candidate_next)."
  fi
  brief="$TEAM_DIR/tasks/$cand.md"; checks="$TEAM_DIR/tasks/$cand.checks"
  if [ -n "$from" ]; then   # one command: a brief or a check list that is not written yet is the earlier candidate's (the brief with the new name)
    # a copy lives only with its candidate: a rebuild that is refused removes it (the trap), so the number has no brief again
    [ -e "$brief" ] || [ ! -f "$TEAM_DIR/tasks/$from.md" ] || { CAND_COPY_B=$brief; sed -e "s/$from\$/$cand/" -e "s/$from\([^0-9]\)/$cand\1/g" "$TEAM_DIR/tasks/$from.md" >"$brief"; }
    [ -e "$checks" ] || [ ! -f "$TEAM_DIR/tasks/$from.checks" ] || { CAND_COPY_C=$checks; cp "$TEAM_DIR/tasks/$from.checks" "$checks"; }
    rec="$TEAM_DIR/candidates/$from"
  fi
  [ -n "$(acceptance_rows "$brief" 2>/dev/null)" ] || die "write the candidate's brief first, with its acceptance rows: $brief"
  grep -qvE '^[[:space:]]*(#|$)' "$checks" 2>/dev/null || die "write the candidate's check list first: $checks (one command a line)."
  local check   # refused here, before the candidate exists: 'squad heavy --batch' runs the list only as it is now
  while IFS= read -r check; do ! reads_exit "$check" || die "a check of $checks reads the exit code of a test (\$? or PIPESTATUS), so it can end with another code and a failed test would count as passed. Leave that out${CAND_COPY_C:+ (the list comes from $from.checks: write a list for $cand: $checks)}. The check: $check"; done < <(check_lines "$checks")
  base=$(git -C "$I" rev-parse "$TEAM_BASE") || die "no branch $TEAM_BASE."
  local -a heads=()
  for t in "$@"; do
    valid_task "$t"
    h=$(git -C "$I" rev-parse -q --verify "task/$t") || die "no branch task/$t."
    v=$(lead_verdict "$t")
    [ "${v%% *}" = APPROVE ] || die "$t is not approved by the lead (newest verdict: ${v:-none})."
    r=$(approval_ended "$t"); [ "$r" != MERGE ] || die "$t is merged already: leave it out, or approve its new commit first."; [ -z "$r" ] || die "$t has a $r after the lead's approval: leave it out, or approve it again (squad done $LEAD $t APPROVE)."
    # ticket 033: the fix of a task that failed in a candidate is reviewed before the next candidate (a live team, 22 Nov 2026: a fix
    # approved against the review of the old commit failed the next candidate too). A team with no reviewer seat: the lead's review.
    r=$(sent_back_from "$t")
    if [ -n "$r" ] && has_role reviewer && ! reviewer_approved "$t" "$h" "${r#* }"; then
      die "$t was sent back from ${r%% *}, and no reviewer has approved its commit ${h:0:12}: $([ "$TEST_ONCE" = on ] && echo "wait for its dev's DONE, dispatch the reviewer" || echo "dispatch the tester, then the reviewer first") (squad dispatch $(first_role reviewer) $t),$([ "$TEST_ONCE" != on ] || echo " approve it again,") then build the candidate. A reviewer seat that is down: the task waits for it. (A team with no reviewer seat: the lead's APPROVE is enough.)"
    fi
    if [ -n "$from" ]; then   # the same approved commits as the earlier candidate: its record names each task's commit
      r=$(awk -v t="$t" 'index($0, "task=" t ":") == 1 { print substr($0, length(t) + 7); exit }' "$rec" 2>/dev/null || true)
      if [ -z "$r" ]; then norec=1
      elif [ "${v#* }" != "$r" ]; then
        die "$t is not the commit that $from carried: $from has $r, the lead's approval is now for ${v#* }. $cand is not built. Build a plain new candidate from today's approved commits: squad candidate $cand <task> [<task>...]"
      fi
    fi
    [ "${v#* }" = "$h" ] || die "$t changed after the lead approved it: review the new commit first."
    [ "$once" != on ] || ! task_returned "$t" || die "$t was sent back to its dev, or failed in a candidate, after the lead's approval: leave it out, or approve it again after its dev's DONE."
    heads+=("$t:$h")
  done
  [ -z "$norec" ] || say "$from has no record of its tasks' commits (it is from an older squad): $cand is built from today's approved commits."
  # a kept task that was branched from a task left out carries that task's commits: the candidate would still hold its code
  for t in ${without//,/ }; do
    lo=$(awk -v t="$t" 'index($0, "task=" t ":") == 1 { print substr($0, length(t) + 7); exit }' "$rec" 2>/dev/null || true)
    [ -n "$lo" ] || lo=$(git -C "$I" rev-parse -q --verify "task/$t" || true)
    [ -n "$lo" ] || continue
    excl=""   # the commits of $t itself: not the base's, and not those of a kept task that $t was branched from
    for h in "${heads[@]}"; do ! git -C "$I" merge-base --is-ancestor "${h#*:}" "$lo" 2>/dev/null || excl="$excl ^${h#*:}"; done
    # shellcheck disable=SC2086  # the list of commits to leave out is split into its words
    n=$(git -C "$I" rev-list --count "$lo" "^$base" $excl)
    for h in "${heads[@]}"; do
      # shellcheck disable=SC2086
      [ "$(git -C "$I" rev-list --count "$lo" "^$base" $excl "^${h#*:}")" = "$n" ] \
        || die "${h%%:*} was branched from $t and carries its commits: $cand would still hold the code of $t. ${h%%:*} must go back too: add --without ${h%%:*}."
    done
  done
  tmp="$WT_ROOT/.build-$cand"; git -C "$REPO" worktree remove --force "$tmp" >/dev/null 2>&1 || true; rm -rf "$tmp"
  git -C "$REPO" worktree add -q --detach "$tmp" "$base" || die "git could not prepare $tmp."
  for h in "${heads[@]}"; do   # the approved commits themselves: a branch that moves meanwhile changes nothing
    t=${h%%:*}
    # without the user's rerere: it stages an old resolution, and a conflict would look like none
    if ! r=$(git -c rerere.enabled=false -C "$tmp" merge -q --no-ff "${h#*:}" -m "Merge $t into $cand" 2>&1 >/dev/null); then
      v=$(git -C "$tmp" ls-files -u 2>/dev/null) || true
      git -C "$REPO" worktree remove --force "$tmp" >/dev/null 2>&1 || true
      [ -n "$v" ] || die "git could not merge $t into $cand, and there is no conflict: $r"
      die "$t does not merge cleanly into $cand: send it back to its dev to bring $TEAM_BASE in."
    fi
  done
  sha=$(git -C "$tmp" rev-parse HEAD); git -C "$REPO" worktree remove --force "$tmp" >/dev/null 2>&1 || true
  git -C "$REPO" branch -f "candidate/$cand" "$sha" >/dev/null
  mkdir -p "$TEAM_DIR/candidates"
  { echo "base=$base"; echo "sha=$sha"; echo "brief=$(plan_hash "$brief")"; echo "checks=$(plan_hash "$checks")"; [ "$once" != on ] || echo once=on; printf 'task=%s\n' "${heads[@]}"; } >"$TEAM_DIR/candidates/$cand"
  CAND_COPY_B=""; CAND_COPY_C=""   # the candidate is built: its brief and its check list stay
  log_event "$LEAD" "$cand" CANDIDATE "sha=$sha base=$base${from:+ from=$from without=$without} tasks=$*"
  say "$cand is ${sha:0:12} (candidate/$cand)${from:+, with $*}. The tester runs: squad heavy <tester> $cand --batch .team/tasks/$cand.checks"
  # the task that was left out is open for its dev again: its state is "sent back" (the lead's APPROVE of the other tasks stays)
  [ -n "$from" ] || return 0
  candidate_sent_back "$from" "$without" "it is not in $cand"
}
