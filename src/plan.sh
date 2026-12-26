
# ==== plan: plan, decisions, consult, feedback ========================================================

# ---- squad consult: a second, independent brain for a real issue ---------------
# squad consult [--wait] "<question>" [file...]
# Runs the consult model (default: GPT Sol, medium effort, with web search) read-only
# in the integration worktree. It brainstorms from official sources and writes
# .team/consult/<n>.md. Without --wait it runs in the background and tells the
# lead when the file is there.
# shellcheck disable=SC2178,SC2128  # its "files" is a local text; another function has an array of that name
cmd_consult() {
  find_repo; load_conf
  local wait=0; [ "${1:-}" = --wait ] && { wait=1; shift; }
  [ $# -ge 1 ] && [ -n "$1" ] || die "usage: squad consult [--wait] \"<question>\" [file...]"
  local question=$1; shift
  local dir="$TEAM_DIR/consult" n out log prompt f files=""
  local -a cmdv
  read -r -a cmdv <<<"$CONSULT_CMD"
  [ "${cmdv[0]}" = codex ] || die "consult runs Codex ('consult codex …' in team.conf); '${cmdv[0]}' is not supported yet."
  command -v codex >/dev/null 2>&1 || die "codex is not installed: squad consult needs it (or remove the consult step from the lead role)."
  mkdir -p "$dir"
  # reserve the number: an exclusive create, so two consults started together never share one
  n=$(( $(ls "$dir" 2>/dev/null | sed -n 's/^0*\([0-9]\{1,15\}\)\.md$/\1/p' | sort -n | tail -1 || true) + 1 ))
  until ( set -C; printf '# Consult %s (running)\n' "$n" >"$dir/$n.md" ) 2>/dev/null; do n=$((n + 1)); done
  out="$dir/$n.md"; log="$dir/$n.log"
  for f in "$@"; do files="$files
- $f"; done
  prompt=$(SUBST_N=4 SUBST_F1="{{QUESTION}}" SUBST_T1="$question" \
    SUBST_F2="{{FILES}}" SUBST_T2="${files:-"- (none named; read what you need in the repository)"}" \
    SUBST_F3="{{TEAM_DIR}}" SUBST_T3="$TEAM_DIR" SUBST_F4="{{REPO}}" SUBST_T4="$WT_ROOT/integration" \
    subst "$TEMPLATES/${CONSULT_TEMPLATE:-consult-prompt.md}")
  local cwd="$WT_ROOT/integration"; [ -d "$cwd" ] || cwd=$REPO
  log_event "$LEAD" - CONSULT "n=$n $question"
  run_consult() {
    local rc=0
    ( cd "$cwd" && "${cmdv[@]}" -s read-only --skip-git-repo-check -o "$out.tmp" "$prompt" ) >"$log" 2>&1 || rc=$?
    if [ "$rc" = 0 ] && [ -s "$out.tmp" ]; then
      { printf '# Consult %s\n\n- Question: %s\n- Asked: %s\n- Model: %s\n\n' "$n" "$question" "$(date '+%Y-%m-%d %H:%M')" "$CONSULT_CMD"; cat "$out.tmp"; } >"$out"
      rm -f "$out.tmp"
      log_event "$LEAD" - CONSULT_READY "n=$n"
      [ "$wait" = 1 ] || lead_line "[squad] consult $n is ready: $out. Compare it with your own options, then decide and write the decision block. (Notification: first finish what you were doing.)" || true
    else
      log_event "$LEAD" - CONSULT_FAILED "n=$n rc=$rc"
      [ "$wait" = 1 ] || lead_line "[squad] consult $n failed (exit $rc): $log. Decide without it and write 'GPT: consult failed' in the decision." || true
      return 1
    fi
  }
  if [ "$wait" = 1 ]; then
    run_consult || die "consult $n failed; see $log"
    say "$out"
  else
    run_consult </dev/null >/dev/null 2>&1 &
    say "consult $n started in the background; you get a line when $out is written. Work on other steps meanwhile."
  fi
}

# ---- plan (ticket 012): research and proof before any work ------------------------
# .team/PLAN.md (the project) and .team/plan/F-<n>.md (a feature). A plan passes the check only when
# every claim has an official source and a proof file, no claim is unproven, and every critique item
# has an answer. squad dispatch starts no task before the owner approves its plan.
plan_file() { # [F-<n>] -> the plan's path
  if [ -n "${1:-}" ]; then echo "$TEAM_DIR/plan/$1.md"; else echo "$TEAM_DIR/PLAN.md"; fi
}
plan_critique_file() { if [ -n "${1:-}" ]; then echo "$TEAM_DIR/plan/critique-$1.md"; else echo "$TEAM_DIR/plan/critique.md"; fi; }

plan_rows() { # <plan> -> "id<TAB>claim<TAB>source<TAB>proof<TAB>result" per row of its Feasibility table
  awk '
    /^## Feasibility/ { on = 1; next } /^## / { on = 0 }
    on && /^\|/ {
      line = $0; gsub(/\\\|/, "\001", line)   # an escaped pipe inside a cell is text
      n = split(line, c, "|"); sep = 1
      for (k = 2; k < n; k++) { gsub(/^[ \t]+|[ \t]+$/, "", c[k]); gsub(/\001/, "|", c[k]); if (c[k] !~ /^:?-+:?$/) sep = 0 }
      if (sep || c[2] == "#") next
      if (c[2] == "") c[2] = "(a row without an id)"
      printf "%s\t%s\t%s\t%s\t%s\n", c[2], c[3], c[4], c[5], c[6]
    }' "$1"
}

plan_check() { # <plan file> <critique file> -> the problems, one a line; empty when the plan is complete
  local plan=$1 crit=$2 term=0 id src proof res f rows=0 lres
  [ -f "$plan" ] || { echo "no plan: $plan"; return 0; }
  # a terminal platform: its mockups are captures of a real program, never HTML
  [ -z "$(awk '/^## Platform and versions/ { on = 1; next } /^## / { on = 0 } on' "$plan" | grep -iwE 'terminal|tui|herdr|tmux|cli' || true)" ] || term=1
  while IFS=$'\t' read -r id _ src proof res; do
    [ -n "$id" ] || continue
    rows=$((rows + 1))
    case "$src" in *http://*|*https://*) ;; *) echo "$id: no official source URL" ;; esac
    proof=${proof//\`/}
    if [ -z "$proof" ] || [ "$proof" = "-" ]; then echo "$id: no proof file"
    else
      case "$proof" in /*|*..*) echo "$id: the proof must be a file in .team/plan/proofs/ (no absolute path, no ..): $proof" ;;
        *) f="$TEAM_DIR/plan/proofs/$proof"
           { [ -f "$f" ] && [ -s "$f" ]; } || echo "$id: proof file missing or empty: $proof" ;; esac
      [ "$term" = 0 ] || case "$proof" in *.html|*.htm|*.HTML|*.HTM) echo "$id: a mockup for a terminal must be a capture of a real program, not an HTML page" ;; esac
    fi
    lres=$(printf '%s' "$res" | tr '[:upper:]' '[:lower:]')
    case "$lres" in proven|"proven "*|"proven:"*) ;; *) echo "$id: not proven (${res:-no result})" ;; esac
    [ "$id" != "(a row without an id)" ] || echo "a feasibility row has no id: every claim needs one (F-<n>)"
  done <<<"$(plan_rows "$plan")"
  [ "$rows" -gt 0 ] || echo "the feasibility table has no claim"
  if [ ! -f "$crit" ]; then echo "no critique yet: run squad plan --critique"
  else
    local ci cn; ci=$(grep -E '^ITEMS: *[0-9]+ *$' "$crit" | tail -1 | grep -oE '[0-9]+' || true)
    cn=$(grep -cE '^[[:space:]]*- \[[ x]\]' "$crit" || true)
    if [ -z "$ci" ]; then echo "the critique has no 'ITEMS: <n>' line: it is not complete"
    elif [ "$ci" != "$cn" ]; then echo "the critique says ITEMS: $ci but has $cn item lines"; fi
    grep -nE '^[[:space:]]*- \[x\]' "$crit" | grep -v 'no item: GPT verified' | grep -viE 'answer: *[^ ]' | sed 's/^\([0-9]*\):.*/critique line \1 is marked done but has no "Answer:"/' || true
    grep -nE '^[[:space:]]*- \[ \]' "$crit" | sed 's/^\([0-9]*\):[[:space:]]*- \[ \] */critique line \1 has no answer: /' | cut -c1-160 || true; fi
  return 0
}

# the owner's approval: the plan's sha256, kept outside the team folder (agents write there); any later edit voids it
plan_seal() { echo "$HOME/.config/squad/approvals/$SESSION_NAME-$(basename "$1").sha256"; }   # fixed: not under the team folder, not chosen by a variable

check_lines() { grep -vE '^[[:space:]]*(#|$)' "$1" 2>/dev/null || true; }   # <file>: its commands, one a line (a check list)

plan_hash() { { shasum -a 256 "$1" 2>/dev/null || sha256sum "$1"; } | cut -d' ' -f1; }
plan_approved() { local s; s=$(plan_seal "$1"); [ -f "$1" ] && [ -f "$s" ] && [ "$(cat "$s")" = "$(plan_hash "$1")" ]; }

cmd_plan() {
  find_repo; load_conf
  local mode=start feature="" goal="" a
  for a in "$@"; do
    case "$a" in
      --check) mode=check ;; --approve) mode=approve ;; --critique) mode=critique ;; --feature) feature=new ;;
      -*) die "squad plan: unknown option '$a' (a goal does not start with '-'; squad plan --help)." ;;
      *) if [[ "$a" =~ ^F-[0-9]+$ ]]; then feature=$a; else goal=${goal:+$goal }$a; fi ;;
    esac
  done
  [ "$feature" = new ] && [ "$mode" != start ] && die "--feature goes with a new goal: squad plan \"<goal>\" --feature"
  mkdir -p "$TEAM_DIR/plan/proofs"
  local plan crit problems
  case "$mode" in
    check)
      plan=$(plan_file "$feature"); crit=$(plan_critique_file "$feature")
      problems=$(plan_check "$plan" "$crit")
      if [ -n "$problems" ]; then printf '%s\n' "$problems" | sed 's/^/  ✖ /' >&2; die "the plan is not complete: ${plan#"$REPO"/}"; fi
      say "PLAN OK: ${plan#"$REPO"/}" ;;
    critique)
      plan=$(plan_file "$feature"); crit=$(plan_critique_file "$feature")
      [ -f "$plan" ] || die "no plan: $plan"
      local critic; critic=$(first_role critic)
      if [ -n "$critic" ]; then
        seat_may_type message "$critic" || die "the critic seat ($critic) $(seat_why): nothing was sent. Read its pane, then run squad plan --critique again."
        rm -f "$crit"
        seat_send message "$critic" "[squad] Critique the plan $plan (proofs in $TEAM_DIR/plan/proofs/). Write $crit by your role file ($(role_file critic)): one '- [ ] <id>: <problem>' line per problem, then 'ITEMS: <n>'. Then tell $(first_role planner)." 2>/dev/null \
          || die "the critic seat ($critic) did not take the prompt: is the team up?"
        log_event "$critic" "${feature:--}" PLAN_CRITIQUE "asked"
        say "$critic critiques ${plan#"$REPO"/} in the plan tab; it writes ${crit#"$REPO"/} and tells the planner."
        return 0
      fi
      local out items
      out=$(CONSULT_TEMPLATE=critique-prompt.md cmd_consult --wait "Critique this plan: list every claim you cannot verify, each source that is not official, each proof that does not show its claim." "$plan" "$TEAM_DIR/plan/proofs") || die "the critique failed; see $TEAM_DIR/consult/"
      out=$(printf '%s\n' "$out" | tail -1)
      [ -f "$out" ] || die "the critique gave no answer file: $out"
      items=$(grep -E '^ITEMS: *[0-9]+ *$' "$out" | tail -1 | grep -oE '[0-9]+' || true)
      [ -n "$items" ] || die "the critique did not end with 'ITEMS: <n>': it is not trusted; run squad plan --critique again ($out)"
      [ "$(grep -cE '^[[:space:]]*- \[ \]' "$out" || true)" = "$items" ] || die "the critique counts $items items but lists another number: not trusted ($out)"
      { printf '# Critique of %s (GPT, %s)\n\nThe planner answers each item: change "- [ ]" to "- [x]" and write what changed or why the claim holds, with a source.\n\n' "${plan##*/}" "$(date '+%Y-%m-%d %H:%M')"
        if [ "$items" != 0 ]; then grep -E '^[[:space:]]*- \[ \]' "$out"; fi; echo "ITEMS: $items"; } >"$crit"
      log_event "$(first_role planner)" "${feature:--}" PLAN_CRITIQUE "items=$items"
      say "critique written: ${crit#"$REPO"/}" ;;
    approve)
      [ -z "${TEAM_ROLE:-}" ] || die "only $OWNER_NAME approves a plan (an agent's pane cannot)."
      plan=$(plan_file "$feature"); crit=$(plan_critique_file "$feature")
      # the owner approves one snapshot: the one checked, shown and sealed; any other content gets no seal
      local snap snapc ans="" seal st new
      [ -t 0 ] || die "approve from your own terminal: it asks you to type APPROVE."
      snap=$(mktemp); snapc=$(mktemp); cp "$plan" "$snap"; [ -f "$crit" ] && cp "$crit" "$snapc"
      problems=$(plan_check "$snap" "$snapc"); rm -f "$snapc"
      [ -z "$problems" ] || { rm -f "$snap"; printf '%s\n' "$problems" | sed 's/^/  ✖ /' >&2; die "not approved: the plan does not pass the check."; }
      printf 'Approve %s? It starts the work. Type APPROVE: ' "${plan#"$REPO"/}" >&2
      IFS= read -r ans || true; ans=${ans%$'\r'}
      [ "$ans" = APPROVE ] || { rm -f "$snap"; die "not approved."; }
      [ "$(plan_hash "$plan")" = "$(plan_hash "$snap")" ] || { rm -f "$snap"; die "the plan changed while you were approving it: run squad plan --approve again."; }
      st="Status: approved by $OWNER_NAME $(date '+%Y-%m-%d %H:%M')"; new=$(mktemp)
      if grep -q '^Status:' "$snap"; then awk -v s="$st" '!d && /^Status:/ { print s; d = 1; next } { print }' "$snap" >"$new"
      else awk -v s="$st" 'NR == 1 { print; print ""; print s; next } { print }' "$snap" >"$new"; fi
      cp "$new" "$plan"; rm -f "$snap"
      [ "$(plan_hash "$plan")" = "$(plan_hash "$new")" ] || { rm -f "$new"; die "the plan changed while it was written: not approved."; }
      seal=$(plan_seal "$plan"); mkdir -p "$(dirname "$seal")"; plan_hash "$new" >"$seal"; rm -f "$new"
      log_event "$LEAD" "${feature:--}" PLAN_APPROVED "${plan##*/}"
      say "approved: ${plan#"$REPO"/}" ;;
    start)
      [ -n "$goal" ] || die "usage: squad plan \"<goal>\" [--feature] | --check [F-n] | --critique [F-n] | --approve [F-n]"
      local planner; planner=$(first_role planner)
      [ -n "$planner" ] || die "this team has no planner seat: run 'squad update-conf' (it adds one), then 'squad up'."
      seat_may_type message "$planner" || die "the planner seat ($planner) $(seat_why): nothing was sent. Read its pane, then run squad plan again."
      if [ "$feature" = new ]; then
        local n; n=$(( $(ls "$TEAM_DIR/plan" 2>/dev/null | sed -n 's/^F-0*\([0-9]\{1,15\}\)\.md$/\1/p' | sort -n | tail -1 || true) + 1 ))
        # the number is taken by the file itself (set -C): two plans at once never write the same one
        until ( set -C; : >"$(plan_file "F-$n")" ) 2>/dev/null; do
          [ -e "$(plan_file "F-$n")" ] || die "could not write in $TEAM_DIR/plan."
          n=$((n + 1))
        done
        feature="F-$n"
      fi
      plan=$(plan_file "$feature")
      if [ ! -s "$plan" ] || { grep -q '(the goal: squad plan' "$plan" && grep -qx 'Status: draft' "$plan"; }; then
        SUBST_N=1 SUBST_F1="{{GOAL}}" SUBST_T1="$goal" subst "$TEMPLATES/PLAN.md" >"$plan"   # a new plan, or the draft from init: it gets its goal
      else say "the plan exists: ${plan#"$REPO"/} (the planner goes on with it; an edit voids an approval)"; fi
      log_event "$planner" "${feature:--}" PLAN_START "$goal"
      seat_send message "$planner" "[squad] Plan this: $goal. Write $plan by your role file ($(role_file planner)): official sources, proofs in $TEAM_DIR/plan/proofs/, then 'squad plan --critique${feature:+ $feature}' and 'squad plan --check${feature:+ $feature}'." 2>/dev/null \
        || die "the planner seat did not take the prompt: is the team up? ('squad up')"
      say "the planner works on ${plan#"$REPO"/}; it tells the lead when it passes the check. Then: squad plan --approve${feature:+ $feature}" ;;
  esac
}

# ---- decisions -----------------------------------------------------------------------
# One block per decision in DECISIONS.md:
#   ## D-001 · <title>
#   - Time: / - Question: / - Options: / - Claude: / - GPT: / - Sources: /
#   - Decision: / - Why: / - Status: provisional — open decision for the owner | final
DECISION_FIELDS="Time Question Options Claude GPT Sources Decision Why Status See"   # See: optional

decisions_tsv() { # DECISIONS.md -> one line per decision: id \t title \t field=value ... (tabs)
  awk -v fields="$DECISION_FIELDS" '
    function flush() { if (id != "") { line = id "\t" title; for (k = 1; k <= nf; k++) line = line "\t" f[k] "=" v[f[k]]; print line } }
    BEGIN { nf = split(fields, f, " ") }
    /<!--/ { incomment = 1 }
    incomment { if ($0 ~ /-->/) incomment = 0; next }
    /^## D-[0-9]+/ { flush(); delete v; id = $2; title = $0; sub(/^## D-[0-9]+ *[·:-]? */, "", title); gsub(/\t/, " ", title); last = ""; next }
    /^## / { flush(); id = ""; next }
    id != "" && /^- [A-Za-z]+:/ { key = $2; sub(/:$/, "", key); val = $0; sub(/^- [A-Za-z]+: */, "", val); gsub(/\t/, " ", val); v[key] = val; last = key; next }
    id != "" && /^  +[^ ]/ && last != "" { t = $0; sub(/^ +/, "", t); v[last] = v[last] " " t; next }
    END { flush() }' "$TEAM_DIR/DECISIONS.md" 2>/dev/null
}

cmd_decisions() {
  find_repo; load_conf
  [ -f "$TEAM_DIR/DECISIONS.md" ] || die "there is no $TEAM_DIR/DECISIONS.md."
  [ "${1:-}" = --check ] || { decisions_tsv | awk -F'\t' '{ s = ""; for (i = 3; i <= NF; i++) if ($i ~ /^Status=/) s = substr($i, 8); printf "%-6s %-14s %s\n", $1, substr(s, 1, 13), $2 }'; return 0; }
  local bad
  bad=$(decisions_tsv | awk -F'\t' '{ for (i = 3; i <= NF; i++) { split($i, kv, "="); val = substr($i, length(kv[1]) + 2)
           if (val ~ /^ *$/ && kv[1] != "See") print $1 ": no " kv[1]
           if (kv[1] == "Status" && val !~ /^(provisional|final|to test)/) print $1 ": Status must start with provisional, final or to test"
           if (kv[1] == "Status" && val ~ /^to test/) need_see = 1
           if (kv[1] == "See") see = val }
         if (need_see && see ~ /^ *$/) print $1 ": a decision to test needs a See line (where to look)"
         need_see = 0; see = "" }')
  [ -z "$bad" ] || { printf '%s\n' "$bad" >&2; die "DECISIONS.md: fill every field of each decision (fields: $DECISION_FIELDS)."; }
  # every decision, and every change of its status, goes into the ledger once
  local id st have; have=$(grep -F " - DECISION " "$TEAM_DIR/events.log" 2>/dev/null) || have=""
  while IFS=$'\t' read -r id st; do
    [ -n "$id" ] || continue
    case "$have" in *" - DECISION $id $st"*) ;; *) log_event "$LEAD" - DECISION "$id $st"; have="$have - DECISION $id $st" ;; esac
  done < <(decisions_tsv | awk -F'\t' '{ s = ""; for (i = 3; i <= NF; i++) if ($i ~ /^Status=/) { s = substr($i, 8); if (s ~ /^to test/) s = "to-test"; else sub(/ .*/, "", s) } print $1 "\t" s }')
  say "DECISIONS.md: $(decisions_tsv | grep -c . || true) decision(s), every field filled."
}

# ---- squad feedback: the human's answer after testing what can be seen ---------------
# squad feedback "<text>" | squad feedback --file <path>
cmd_feedback() {
  find_repo; load_conf
  local text n
  case "${1:-}" in
    --file) [ -f "${2:-}" ] || die "usage: squad feedback --file <path>"; text=$(cat "$2") ;;
    "") die "usage: squad feedback \"<what you saw and what you want>\"  (or --file <path>)" ;;
    *) text="$*" ;;
  esac
  [ -n "${text//[[:space:]]/}" ] || die "the feedback is empty."
  [ -z "${TEAM_ROLE:-}" ] || die "only $OWNER_NAME gives feedback (an agent's pane cannot)."
  mutex "$TEAM_DIR/.feedback.lock"   # create, number and append under one lock
  [ -f "$TEAM_DIR/FEEDBACK.md" ] || cp "$TEMPLATES/FEEDBACK.md" "$TEAM_DIR/FEEDBACK.md"
  # the highest F-number + 1: a pasted note with its own headings, or a deleted entry, never repeats an id
  n=$(( $(sed -n 's/^## F-0*\([0-9]\{1,15\}\) · .*/\1/p' "$TEAM_DIR/FEEDBACK.md" | sort -n | tail -1 || true) + 1 ))
  while grep -q "^## F-$n · " "$TEAM_DIR/FEEDBACK.md"; do n=$((n + 1)); done   # after a number too long to count from
  printf '\n## F-%s · %s\n\n%s\n\n- Status: open\n' "$n" "$(date '+%Y-%m-%d %H:%M')" "$text" >>"$TEAM_DIR/FEEDBACK.md"
  rm -f "$TEAM_DIR/.feedback.lock"
  log_event owner - FEEDBACK "F-$n $(printf '%s' "$text" | head -1 | cut -c1-80)"
  if lead_line "[squad] Feedback F-$n from $OWNER_NAME in $TEAM_DIR/FEEDBACK.md: $(printf '%s' "$text" | head -1 | cut -c1-120). Turn it into a brief or a decision, then mark F-$n done with its id. (Notification: first finish what you were doing.)"; then
    say "F-$n saved and sent to $LEAD."
  else
    say "F-$n saved in .team/FEEDBACK.md and held: $LEAD shows a dialog or its usage limit, or cannot be reached now ($SEAT_NOW). squad watch sends it when $LEAD is free."
  fi
}
