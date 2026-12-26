
# ==== read: state, report, tokens, usage, sidebar =====================================================

cmd_state() { # squad state <task> | --check [log]: the task as the ledger reads it, or every event the table does not allow
  [ $# -ge 1 ] && [ $# -le 2 ] || die "usage: squad state <task> | squad state --check [log] | squad state --diagram | squad state --seats"
  find_repo; load_conf
  if [ "$1" = --check ]; then task_check "${2:-}"; return; fi
  if [ "$1" = --diagram ]; then task_diagram; return; fi
  if [ "$1" = --seats ]; then seat_list; return; fi
  [ $# -eq 1 ] || die "usage: squad state <task> | squad state --check [log] | squad state --diagram | squad state --seats"
  valid_task "$1"; task_state "$1"
}

# ---- squad report: one page with everything the owner needs to follow the team ---------
# Built only from the team's plain files: events.log, DECISIONS.md, consult/,
# observer/, reports/, LESSONS.md, READY.md. --live: the same, in a terminal,
# refreshed every 20 s ('o' opens the HTML page). Default: write the HTML page.

# per task, from events.log: id state total dev test review wait changes fails blocked stalls cost
# (ids are escaped for HTML here: events.log is written from agents' input)
task_stats() { task_stats_raw | html_escape; }

task_stats_raw() {
  local roles="" i
  for ((i = 0; i < $(seat_count); i++)); do roles="$roles ${S_NAME[$i]}=${S_ROLE[$i]}"; done
  awk -v roles="$roles" "$LEDGER_AWK"'
    function dfc(y, m, d,   era, yoe, doy) { y -= (m <= 2); era = int((y >= 0 ? y : y - 399) / 400); yoe = y - era * 400
      doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1; return era * 146097 + yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy }
    BEGIN { n = split(roles, r, " "); for (k = 1; k <= n; k++) { split(r[k], kv, "="); role[kv[1]] = kv[2] } }
    {
      if (split(D, dt, " ") == 2) { split(dt[1], d, "-"); split(dt[2], t, ":"); day = dfc(d[1] + 0, d[2] + 0, d[3] + 0) }
      else { split(D, t, ":"); if (t[1] * 3600 + t[2] * 60 + t[3] < prevsec) oldday++; day = oldday }
      s = S; id = K; ev = E; f0 = A
      prevsec = t[1] * 3600 + t[2] * 60 + t[3]
      now = day * 86400 + prevsec
      u = ""; cx = ""
      for (k = f0; k <= NF; k++) { if ($k ~ /^u=[0-9]/) { split(substr($k, 3), uu, "/"); u = uu[1] + 0 } else if ($k ~ /^u=\?/) u = "?"
                                   if ($k ~ /^c=[0-9]/) { split(substr($k, 3), uu, "/"); cx = uu[1] + 0 } else if ($k ~ /^c=\?/) cx = "?" }
      if (id == "-" || id == "") next
      if (!(id in first)) { first[id] = now; order[++nt] = id }
      last[id] = now
      key = s SUBSEP id
      if (ev == "DISPATCH") { open[key] = now; ou[key] = u; oc[key] = cx; if (role[s] == "dev") disp[id]++ }
      else if (ev ~ /^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT)$/ && (key in open)) {
        dur = now - open[key]; st = role[s]
        if (st == "dev") dev[id] += dur; else if (st == "tester") tst[id] += dur; else rev[id] += dur
        # a reading that was unknown ("?") or that crossed a quota reset makes the cost of the task unknown, never 0
        if (u == "?" || ou[key] == "?" || (u == "") != (ou[key] == "")) unk[id] = 1; else if (u != "" && ou[key] != "") { if (u >= ou[key]) { cost[id] += u - ou[key]; meas[id] = 1 } else unk[id] = 1 }
        if (cx == "?" || oc[key] == "?" || (cx == "") != (oc[key] == "")) cunk[id] = 1; else if (cx != "" && oc[key] != "") { if (cx >= oc[key]) { ccost[id] += cx - oc[key]; cmeas[id] = 1 } else cunk[id] = 1 }
        delete open[key]
      }
      if (ev == "FAIL") fails[id]++
      if (ev == "BLOCKED") blk[id]++
      if (ev == "CHANGES") chg[id]++
      if (ev ~ /^(SEAT_)?(STALLED|DEAD|LOGIN)$/ || ev == "SEAT_BLOCKED") stl[id]++   # found by the watch (older logs: without SEAT_)
      if (ev == "MERGE" || ev == "CANDIDATE_MERGED") merged[id] = now
    }
    END { for (k = 1; k <= nt; k++) { id = order[k]; end = (id in merged) ? merged[id] : last[id]; tot = end - first[id]
            w = tot - dev[id] - tst[id] - rev[id]; if (w < 0) w = 0
            printf "%s\t%s\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%s\t%s\n", id, (id in merged) ? "merged" : "open", tot / 60, dev[id] / 60, tst[id] / 60, rev[id] / 60, w / 60, chg[id] + 0, fails[id] + 0, blk[id] + 0, stl[id] + 0, ((id in unk) || !(id in meas) ? "?" : cost[id] + 0), ((id in cunk) || !(id in cmeas) ? "?" : ccost[id] + 0) } }' \
    "$TEAM_DIR/events.log" 2>/dev/null || true
}

# ---- squad tokens: what a seat and a task cost, in tokens (027) ----------------------------
# Read from the session files the agents write themselves: numbers only, never a message's text.
# A seat's sessions are the ids squad recorded for it (.team/seats/<seat>.sessions).

token_files() { # <kind> <session id> -> the session's files (Claude: with its subagents' files)
  case "$1" in
    claude) ls "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$2".jsonl "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$2"/subagents/*.jsonl 2>/dev/null || true ;;
    codex) find "${CODEX_HOME:-$HOME/.codex}/sessions" -name "rollout-*$2*.jsonl" -print 2>/dev/null || true ;;
  esac
}

token_extract() { # <kind> <file> -> a line per model call: key, local time, input, cache read, cache write, output (tabs)
  local lt='def lt: try (sub("\\.[0-9]+"; "") | fromdateiso8601 | strflocaltime("%Y-%m-%d %H:%M:%S")) catch "";'
  case "$1" in
    # Claude: a model call can be on several lines with the same message id (the key): the reader counts it once
    claude) jq -rR "$lt"' fromjson? | objects | select(.type == "assistant") | (.timestamp // "" | tostring | lt) as $t | .message | objects
              | select((.usage | type) == "object" and (.id | type) == "string" and .model != "<synthetic>")
              | [.id, $t, (.usage | (.input_tokens // 0), (.cache_read_input_tokens // 0), (.cache_creation_input_tokens // 0), (.output_tokens // 0))] | @tsv' "$2" ;;
    # Codex: a token_count event per call; its input_tokens include the cached part; the same total twice is one call
    codex) jq -rR --arg f "$(basename "$2")" "$lt"' fromjson? | objects | select(.type == "event_msg") | (.timestamp // "" | tostring | lt) as $t | .payload | objects | select(.type == "token_count")
              | .info | objects | select((.last_token_usage | type) == "object")
              | [$f + ":" + (.total_token_usage.total_tokens // 0 | tostring), $t, (.last_token_usage | ((.input_tokens // 0) - (.cached_input_tokens // 0)), (.cached_input_tokens // 0), (.cache_write_input_tokens // 0), (.output_tokens // 0))] | @tsv' "$2" ;;
  esac
}

token_calls() { # <index> -> the model calls of the seat's recorded sessions (token_extract lines); fails when the seat has no session file
  local name=${S_NAME[$1]} kind=${S_KIND[$1]} id f c sz found=1 cache="$TEAM_DIR/seats/tokens"
  while IFS= read -r id; do
    [[ "$id" =~ ^[A-Za-z0-9-]+$ ]] || continue
    while IFS= read -r f; do
      [ -f "$f" ] || continue
      found=0; c="$cache/$name-$(basename "$f").tsv"; sz=$(wc -c <"$f" | tr -d ' ')
      # a session file is read again only after it grew: its size is kept beside the cache
      # (the file times alone lose lines added in the second of the cache write: bash 3.2 compares whole seconds)
      if [ ! -f "$c" ] || [ "$f" -nt "$c" ] || [ "$sz" != "$(cat "$c.size" 2>/dev/null)" ]; then
        mkdir -p "$cache"
        if token_extract "$kind" "$f" >"$c.$$" 2>/dev/null; then mv "$c.$$" "$c"; echo "$sz" >"$c.size"; else rm -f "$c.$$"; continue; fi
      fi
      cat "$c"
    done < <(token_files "$kind" "$id")
  done < <(cat "$TEAM_DIR/seats/$name.sessions" "$TEAM_DIR/seats/$name.session" 2>/dev/null | sort -u)
  return "$found"
}

# task \t seat \t calls \t input \t cache read \t cache write \t output [\t "?" when a part of the total is not measured]
# task "*": everything in the seat's recorded sessions; seat "*": the task's total. A task's part of a seat is
# what the seat's sessions hold between its DISPATCH and its next report. Not measured is "?", never 0 (020).
token_stats_raw() {
  local i n calls seats=""; n=$(seat_count)
  { sed 's/^/E /' "$TEAM_DIR/events.log" 2>/dev/null || true
    for ((i = 0; i < n; i++)); do
      seats="$seats ${S_NAME[$i]}"
      calls=$(token_calls "$i") || continue
      [ -n "$calls" ] || continue   # a session file with no usage records is no measurement
      printf 'S\t%s\n' "${S_NAME[$i]}"
      printf '%s\n' "$calls" | awk -F'\t' -v s="${S_NAME[$i]}" '{ if (!($1 in l)) o[++n] = $1; l[$1] = $0 } END { for (i = 1; i <= n; i++) print "C\t" s "\t" l[o[i]] }'
    done
    printf 'Z\t%s\n' "$seats"
  } | awk "$LEDGER_AWK"'
    function shut(s, end) { nw++; ws[nw] = s; wt[nw] = ot[s]; wa[nw] = os[s]; wb[nw] = end
      if (!(ot[s] in tseen)) { tseen[ot[s]] = 1; tord[++nt] = ot[s] }
      if (!((ot[s], s) in pseen)) { pseen[ot[s], s] = 1; pn[ot[s]]++; ps[ot[s], pn[ot[s]]] = s }
      delete ot[s] }
    function line(task, seat, k, more) { printf "%s\t%s\t%d\t%d\t%d\t%d\t%d%s\n", task, seat, v[k, 1], v[k, 2], v[k, 3], v[k, 4], v[k, 5], more }
    $1 == "E" { sub(/^E /, ""); lp(); if (D !~ / /) next
      s = S; now = D
      if (E == "DISPATCH") { if (s in ot) shut(s, now); ot[s] = K; os[s] = now }
      else if (!(s in ot)) next
      else if (K == ot[s] && (E == "DISPATCH_FAILED" || E == "DISPATCH_NOT_STARTED")) delete ot[s]   # not another task that failed in the queue
      else if (K == ot[s] && E ~ /^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT)$/) shut(s, now)
      next }
    !opened { opened = 1; for (s in ot) shut(s, "9999") }   # a task still open: until now
    { split($0, a, "\t") }
    a[1] == "S" { meas[a[2]] = 1 }
    a[1] == "C" { s = a[2]   # a[3] is the key; the call belongs to the newest task window of the seat that holds its time
      for (k = nw; k >= 1; k--) if (ws[k] == s && a[4] >= wa[k] && a[4] <= wb[k]) break
      v[s, 1]++; for (j = 2; j <= 5; j++) v[s, j] += a[j + 3]
      if (k) { p = wt[k] SUBSEP s; v[p, 1]++; for (j = 2; j <= 5; j++) v[p, j] += a[j + 3] } }
    a[1] == "Z" { m = split(a[2], sn, " ")
      for (i = 1; i <= m; i++) if (sn[i] in meas) line("*", sn[i], sn[i], ""); else printf "*\t%s\t?\t?\t?\t?\t?\n", sn[i]
      for (t = 1; t <= nt; t++) { id = tord[t]; some = 0; miss = 0
        for (j = 1; j <= 5; j++) v["*", j] = 0
        for (i = 1; i <= pn[id]; i++) { s = ps[id, i]; p = id SUBSEP s
          if ((s in meas) && v[p, 1] > 0) { some = 1; line(id, s, p, ""); for (j = 1; j <= 5; j++) v["*", j] += v[p, j] }
          else { miss = 1; printf "%s\t%s\t?\t?\t?\t?\t?\n", id, s } }
        if (some) line(id, "*", "*", (miss ? "\t?" : "")); else printf "%s\t*\t?\t?\t?\t?\t?\n", id } }'
}

cmd_metrics() { # squad metrics [--by release | --since <date> | --periods <file>] [--compare <a> <b>] [--csv <file>] [--no-tokens]
  find_repo; load_conf
  command -v python3 >/dev/null 2>&1 || die "squad metrics needs python3."
  local i n seats=""; n=$(seat_count); for ((i = 0; i < n; i++)); do seats="$seats ${S_NAME[$i]}=${S_ROLE[$i]}=${S_KIND[$i]}"; done
  env TEAM_DIR="$TEAM_DIR" REPO="$REPO" SQUAD_HOME="${RELEASE:-$SQUAD_HOME}" SQUAD_SEATS="$seats" python3 -I "${RELEASE:-$SQUAD_HOME}/bin/squad-metrics.py" "$@"
}

cmd_defect() { # squad defect <task> "<what>": a defect found after the task was merged
  [ $# -ge 2 ] && [ -n "${2// /}" ] || die 'usage: squad defect <task> "<what>"'
  local task=$1; shift; valid_task "$task"; find_repo; load_conf
  case "$task" in T-*) ;; *) die "squad defect takes a task (T-…): squad metrics counts only those." ;; esac
  awk -v t="$task" -v l="$LEAD" "$LEDGER_AWK"'K == t && S == l && E == "MERGE" { f = 1 } END { exit !f }' "$TEAM_DIR/events.log" 2>/dev/null || die "$task is not merged: report it to the lead instead (squad done … CHANGES)."
  log_event "${TEAM_ROLE:-owner}" "$task" DEFECT "$*"
}

cmd_tokens() {
  find_repo; load_conf
  say "Tokens from the seats' session files (numbers only). A task's part of a seat: from its dispatch to its report."
  token_stats_raw | awk -F'\t' '
    function row(a, b) { if ($3 == "?") printf "%-16s %-12s not measured\n", a, b
      else printf "%-16s %-12s %7d %12d %12d %12d %12d%s\n", a, b, $3, $4, $5, $6, $7, ($8 == "?" ? "  + not measured" : "") }
    function head(a, b) { printf "\n%-16s %-12s %7s %12s %12s %12s %12s\n", a, b, "calls", "input", "cache-read", "cache-write", "output" }
    $1 == "*" { if (!h1++) head("seat", ""); row($2, "all"); next }
    { if (!h2++) head("task", "seat"); row($1, ($2 == "*" ? "all" : $2)) }'
}

html_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&#39;/g"; }

# minimal Markdown -> HTML: headings, lists, tables, code, bold, links. md(<escaped line>) for each line, then close_all().
# cap: the output is kept in buf (joined by newlines), and a paragraph is its bare text
MD_AWK='
    function esc(x) { gsub(/&/, "\\&amp;", x); gsub(/</, "\\&lt;", x); gsub(/>/, "\\&gt;", x); gsub(/"/, "\\&quot;", x); gsub(/\047/, "\\&#39;", x); return x }
    function out(x) { if (cap) buf = buf (buf == "" ? "" : "\n") x; else print x }
    function inline(x,   o, u) { gsub(/`[^`]+`/, "<code>&</code>", x); gsub(/<code>`/, "<code>", x); gsub(/`<\/code>/, "</code>", x)
      while (match(x, /\*\*[^*]+\*\*/)) x = substr(x, 1, RSTART - 1) "<b>" substr(x, RSTART + 2, RLENGTH - 4) "</b>" substr(x, RSTART + RLENGTH)
      o = ""; while (match(x, /https?:\/\/[^ )<]+/)) { u = substr(x, RSTART, RLENGTH); o = o substr(x, 1, RSTART - 1) "<a href=\"" u "\">" u "</a>"; x = substr(x, RSTART + RLENGTH) }
      return o x }
    function close_all() { if (inl) out("</ul>"); if (intab) out("</table></div>"); inl = 0; intab = 0 }
    function item(x) { if (intab) close_all(); if (!inl) { out("<ul>"); inl = 1 } out("<li>" inline(x) "</li>") }
    function md(x,   lvl, n, k, row, tag, c) {
      if (x ~ /^#+ /) { close_all(); match(x, /^#+/); lvl = RLENGTH + 1; if (lvl > 6) lvl = 6; out("<h" lvl ">" inline(substr(x, RLENGTH + 2)) "</h" lvl ">") }
      else if (x ~ /^\|/) { if (x ~ /^\|[-: |]+\|$/) return
        if (!intab) { close_all(); out("<div class=tw><table>"); intab = 1; tag = "th" } else tag = "td"
        n = split(x, c, "|"); row = "<tr>"; for (k = 2; k < n; k++) row = row "<" tag ">" inline(c[k]) "</" tag ">"; out(row "</tr>") }
      else if (x ~ /^ *[-*] /) { sub(/^ *[-*] /, "", x); item(x) }
      else if (x ~ /^ *[0-9]+\. /) { sub(/^ *[0-9]+\. /, "", x); item(x) }
      else if (x ~ /^ *$/) close_all()
      else { close_all(); out(cap ? inline(x) : "<p>" inline(x) "</p>") } }'
md_html() { awk "$MD_AWK"'{ md(esc($0)) } END { close_all() }'; }

decision_cards() { # DECISIONS.md as cards, in one awk: a process for each field made the report of 60 decisions take over 20 s. C: a bad byte in one consult file must not end them all
  decisions_tsv | LC_ALL=C awk -F'\t' -v dir="$TEAM_DIR/" "$MD_AWK"'{
      st = ""; gpt = ""; for (i = 3; i <= NF; i++) { if ($i ~ /^Status=/) st = substr($i, 8); if ($i ~ /^GPT=/) gpt = substr($i, 5) }
      k = (st ~ /^final/) ? "final" : "prov"   # provisional and "to test" both wait for the owner
      printf "<div class=\"card dec\" data-k=%s><h3>%s · %s<span class=\"badge %s\">%s</span></h3><dl>\n", k, esc($1), esc($2), k, esc(st == "" ? "no status" : st)
      for (i = 3; i <= NF; i++) { if ($i == "") continue
        p = index($i, "="); cap = 1; buf = ""; md(esc(substr($i, p + 1))); close_all(); cap = 0
        printf "<dt>%s</dt><dd>%s</dd>\n", esc(substr($i, 1, p - 1)), buf }
      print "</dl>"
      while (match(gpt, /consult\/[0-9]+\.md/)) { cf = substr(gpt, RSTART, RLENGTH); gpt = substr(gpt, RSTART + RLENGTH)
        f = dir cf; if ((r = (getline line < f)) < 0) continue
        printf "<details><summary>GPT consult (%s)</summary>", cf
        for (; r > 0; r = (getline line < f)) md(esc(line))
        close_all(); close(f); print "</details>" }
      print "</div>" }'
}

report_section_file() { # <file> <empty text>
  if [ -s "$1" ]; then md_html <"$1"; else printf '<p class=empty>%s</p>\n' "$2"; fi
}

report_html() {
  local out="$TEAM_DIR/report.html" k
  {
    cat <<'HEAD'
<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>squad report</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--mut:#6b6b66;--card:#fff;--line:#e3e2dd;--acc:#2f5bd3;--warn:#b25b00;--ok:#1f7a4a;--bad:#b3261e;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecebe6;--mut:#a3a29b;--card:#1e1e1c;--line:#34332f;--acc:#8fa8ff;--warn:#f0a35a;--ok:#5cc58e;--bad:#ff8a80;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
header{padding:20px 16px 0;max-width:1100px;margin:auto}h1{margin:0 0 4px;font-size:22px}.sub{color:var(--mut);margin:0 0 12px}
nav{display:flex;flex-wrap:wrap;gap:6px;border-bottom:1px solid var(--line);padding-bottom:8px}
nav button,.f button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:999px;padding:6px 14px;cursor:pointer;min-height:36px}
nav button[aria-selected=true],.f button[aria-pressed=true]{background:var(--acc);border-color:var(--acc);color:#fff}
main{max-width:1100px;margin:auto;padding:16px}section[hidden]{display:none}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 0 12px}
.card h3{margin:0 0 8px;font-size:16px}dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:0}dt{color:var(--mut)}dd{margin:0;overflow-wrap:anywhere}
.badge{display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid currentColor;margin-left:6px}
.prov{color:var(--warn)}.final{color:var(--ok)}.empty{color:var(--mut)}
.tw{overflow-x:auto}table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{color:var(--mut);font-weight:600}
td.n{text-align:right;font-variant-numeric:tabular-nums}code{font-size:13px;background:color-mix(in srgb,var(--line) 50%,transparent);padding:1px 4px;border-radius:4px}
details{margin-top:8px}summary{cursor:pointer;color:var(--acc)}.f{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}a{color:var(--acc)}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}
@media (prefers-reduced-motion:no-preference){nav button,.f button{transition:background .15s}}
</style>
HEAD
    printf '<header><h1>squad · %s</h1><p class=sub>Built %s from %s. Open again after <code>squad report</code>; the report tab in herdr refreshes by itself.</p>\n' \
      "$(basename "$REPO" | html_escape)" "$(date '+%Y-%m-%d %H:%M')" "$(echo "$TEAM_DIR" | html_escape)"
    echo '<nav role=tablist>'
    for k in "To test" Decisions Observer Timeline QA Cost Events; do printf '<button role=tab data-t="%s">%s</button>' "${k// /-}" "$k"; done
    echo '</nav></header><main>'

    # To test: what the human looks at, where, and the feedback still open
    echo '<section id=To-test><div class=card><h3>To test</h3><p class=sub>Decisions that change what you see. Look where it says, then answer with <code>squad feedback "…"</code>.</p>'
    local tt; tt=$(decisions_tsv | awk -F'\t' '{ s = ""; see = ""; d = ""; for (i = 3; i <= NF; i++) { if ($i ~ /^Status=/) s = substr($i, 8); if ($i ~ /^See=/) see = substr($i, 5); if ($i ~ /^Decision=/) d = substr($i, 10) }
        if (see == "") see = "-"; if (d == "") d = "-"
        if (s ~ /^(to test|provisional)/) print $1 "\t" $2 "\t" see "\t" d }')
    if [ -n "$tt" ]; then
      echo '<div class=tw><table><tr><th>Decision</th><th>Where to look</th><th>What was decided</th></tr>'
      LC_ALL=C awk -F'\t' "$MD_AWK"'{ printf "<tr><td>%s · %s</td><td>%s</td><td>%s</td></tr>\n", esc($1), esc($2), esc($3), esc($4) }' <<<"$tt"
      echo '</table></div>'
    else
      echo '<p class=empty>Nothing to test right now.</p>'
    fi
    echo '</div><div class=card><h3>Your feedback</h3>'; report_section_file "$TEAM_DIR/FEEDBACK.md" "No feedback yet."
    echo '</div></section>'

    # Decisions
    echo '<section id=Decisions><div class=f><button data-f=all aria-pressed=true>All</button><button data-f=prov aria-pressed=false>Open for the owner</button><button data-f=final aria-pressed=false>Final</button></div>'
    if [ -n "$(decisions_tsv)" ]; then
      decision_cards
    else
      echo '<p class=empty>No decisions recorded yet (DECISIONS.md).</p>'
    fi
    echo '</section>'

    # Observer
    echo '<section id=Observer><div class=card><h3>Now</h3>'; report_section_file "$TEAM_DIR/observer/NOW.md" "The observer has not written a pass yet."
    echo '</div><div class=card><h3>Suggestions</h3>'; report_section_file "$TEAM_DIR/observer/SUGGESTIONS.md" "No suggestions yet."
    echo '</div><div class=card><h3>Lessons for the next run</h3>'; report_section_file "$TEAM_DIR/LESSONS.md" "No lessons yet (written at the end of a run)."
    echo '</div></section>'

    # Timeline and Cost from the same numbers
    echo '<section id=Timeline><div class=card><h3>Minutes per task</h3><p class=sub>From events.log: dispatch to report per seat; wait = the rest (queues, the lead, the human).</p><div class=tw><table><tr><th>Task</th><th>State</th><th>Total</th><th>Dev</th><th>Test</th><th>Review</th><th>Wait</th></tr>'
    task_stats | awk -F'\t' '{ printf "<tr><td>%s</td><td>%s</td><td class=n>%d</td><td class=n>%d</td><td class=n>%d</td><td class=n>%d</td><td class=n>%d</td></tr>\n", $1, $2, $3, $4, $5, $6, $7 }'
    echo '</table></div></div></section>'

    echo '<section id=QA><div class=card><h3>Quality per task</h3><div class=tw><table><tr><th>Task</th><th>Contract</th><th>Review rounds</th><th>Changes asked</th><th>Tester FAIL</th><th>BLOCKED</th><th>Stops</th><th>Rows not verified (latest test)</th></tr>'
    task_stats | while IFS=$'\t' read -r id _ _ _ _ _ _ chg fails blk stl _ _; do
      local nv="" rounds contract
      rounds=$(( $(review_round "$id") - 1 ))
      contract=no; [ -f "$TEAM_DIR/reports/$id-contract.md" ] && contract=yes
      [ -f "$TEAM_DIR/reports/$id-test.md" ] && nv=$(report_rows "$TEAM_DIR/reports/$id-test.md" | awk '$2 != "pass" { printf "%s%s(%s)", (n++ ? ", " : ""), $1, $2 }')
      printf '<tr><td>%s</td><td>%s</td><td class=n>%s</td><td class=n>%s</td><td class=n>%s</td><td class=n>%s</td><td class=n>%s</td><td>%s</td></tr>\n' "$id" "$contract" "$rounds" "$chg" "$fails" "$blk" "$stl" "${nv:-—}"
    done
    echo '</table></div></div></section>'

    echo '<section id=Cost><div class=card><h3>Cost per task</h3><p class=sub>Minutes from events.log. Claude and Codex 5-hour usage in percentage points, measured between dispatch and report when it was recorded; plan windows are shared by all seats, so this is an estimate, not exact tokens. Tokens: input · cache read · cache write · output, from the session files of the seats between dispatch and report (squad tokens); "+ ?": the part of one seat is not measured.</p><div class=tw><table><tr><th>Task</th><th>Seat minutes (dev + test + review)</th><th>Claude 5h points</th><th>Codex 5h points</th><th>Tokens</th></tr>'
    { token_stats_raw | awk -F'\t' '$1 != "*" && $2 == "*" { print "T\t" $1 "\t" ($3 == "?" ? "?" : $4 " · " $5 " · " $6 " · " $7 ($8 == "?" ? " + ?" : "")) }' | html_escape; task_stats; } \
      | awk -F'\t' '$1 == "T" && NF == 3 && !body { tok[$2] = $3; next } { body = 1; printf "<tr><td>%s</td><td class=n>%d</td><td class=n>%s</td><td class=n>%s</td><td class=n>%s</td></tr>\n", $1, $4 + $5 + $6, ($12 == "?" ? "?" : ($12 > 0 ? $12 : "—")), ($13 == "?" ? "?" : ($13 > 0 ? $13 : "—")), ($1 in tok ? tok[$1] : "?") }'
    echo '</table></div></div></section>'

    echo '<section id=Events><div class=card><h3>Last 200 events</h3><pre>'
    { tail -200 "$TEAM_DIR/events.log" 2>/dev/null || true; } | html_escape
    echo '</pre></div></section></main>'
    cat <<'FOOT'
<script>
const tabs=[...document.querySelectorAll('nav button')],secs=[...document.querySelectorAll('main section')];
function show(t){tabs.forEach(b=>b.setAttribute('aria-selected',b.dataset.t===t));secs.forEach(s=>s.hidden=s.id!==t);try{localStorage.setItem('squad-tab',t)}catch(e){}}
tabs.forEach(b=>b.onclick=()=>show(b.dataset.t));let t='To-test';try{t=localStorage.getItem('squad-tab')||t}catch(e){}show(t);
document.querySelectorAll('.f button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.f button').forEach(x=>x.setAttribute('aria-pressed',x===b));
document.querySelectorAll('.dec').forEach(c=>c.hidden=!(b.dataset.f==='all'||c.dataset.k===b.dataset.f))});
</script>
FOOT
  } >"$out.tmp.$$" && mv "$out.tmp.$$" "$out"
  echo "$out"
}

report_text() { # the live view: what each seat does now, what waits for the owner, then the history
  local w=${COLUMNS:-$([ -t 1 ] && tput cols 2>/dev/null || echo 100)} e=$'\033' agents i name role st tp task phase when title icon ic pc rc line n
  rgb() { printf '%s[38;2;%d;%d;%dm' "$e" "$((16#${1:1:2}))" "$((16#${1:3:2}))" "$((16#${1:5:2}))"; }
  local R="${e}[0m" B="${e}[1m" D="${e}[2m" GRN RED YEL BLU MAU PNK PCH TXT SUB SURF
  if [ -n "${NO_COLOR:-}" ] || [ ! -t 1 ]; then rgb() { :; }; R=""; B=""; D=""; fi   # no colour: the same lines, plain
  GRN=$(rgb '#a6e3a1'); RED=$(rgb '#f38ba8'); YEL=$(rgb '#f9e2af'); BLU=$(rgb '#89b4fa'); MAU=$(rgb '#cba6f7')
  PNK=$(rgb '#f5c2e7'); PCH=$(rgb '#fab387'); TXT=$(rgb '#cdd6f4'); SUB=$(rgb '#7f849c'); SURF=""; [ -z "$R" ] || SURF="${e}[48;2;49;50;68m"
  role_c() { case "$1" in lead) printf '%s' "$MAU" ;; dev) printf '%s' "$BLU" ;; tester) printf '%s' "$GRN" ;; reviewer) printf '%s' "$YEL" ;;
    observer) printf '%s' "$PNK" ;; planner) rgb '#b4befe' ;; critic) printf '%s' "$PCH" ;; *) printf '%s' "$TXT" ;; esac; }
  phase_c() { case "$1" in *PASSED|MERGED|APPROVED|"PLAN APPROVED") printf '%s' "$GRN" ;; *FAILED|"CHANGES ASKED"|BLOCKED|"NEEDS YOU") printf '%s' "$RED" ;;
    WAITS*|"CONTRACT WRITTEN"|"IN CRITIQUE") printf '%s' "$YEL" ;; idle|WATCHING|DONE) printf '%s' "$SUB" ;; *) printf '%s' "$BLU" ;; esac; }
  fit() { local LC_ALL=en_US.UTF-8 n=$1 x=$2; [ "$n" -gt 1 ] || n=1   # <n> <text>: at most n characters, the last one "…" when cut
    if [ "${#x}" -le "$n" ]; then printf '%s' "$x"; else printf '%s…' "${x:0:$((n - 1))}"; fi; }
  ev_phase() { case "$1" in PASS) echo "TEST PASSED" ;; FAIL) echo "TEST FAILED" ;; MERGE) echo MERGED ;; APPROVE) echo APPROVED ;; CHANGES) echo "CHANGES ASKED" ;; BLOCKED) echo BLOCKED ;; *) echo x ;; esac; }
  head_() { printf '\n %s▍%s%s%s %s%s%s\n' "$2" "$R$B" "$1" "$R" "$D" "${3:-}" "$R"; }
  # the header band: the team in one line
  local merged total own since lock needs=0
  merged=$(grep -cE '^\| *T-[^|]*\|[^|]*\|[^|]*\| *\**merged' "$TEAM_DIR/TASKS.md" 2>/dev/null || true)
  total=$(grep -cE '^\| *T-[0-9]' "$TEAM_DIR/TASKS.md" 2>/dev/null || true)
  own=$(heavy_owner | cut -d: -f1,3); since=${own##*:}; digits since; lock="lock free"; [ -z "$own" ] || lock="lock: ${own%%@*} $(( ($(date +%s) - since) / 60 ))m"
  agents=$(herdr_team agent list 2>/dev/null) || agents=""
  jq -e '.result.agents | type == "array"' <<<"$agents" >/dev/null 2>&1 || agents='{"result":{"agents":[]}}'   # herdr away or an error: every seat shows off
  needs=$(jq --arg s " ${S_NAME[*]} " '[.result.agents[] | select(.agent_status == "blocked" and (.name as $n | $s | contains(" " + $n + " ")))] | length' <<<"$agents" 2>/dev/null || echo 0)
  [ -z "$R" ] || printf '%s[H%s[2J' "$e" "$e"
  line=" squad · $(basename "$REPO")   ${merged:-0}/${total:-0} merged   $lock   $([ "${needs:-0}" -gt 0 ] && echo "$needs need you" || echo "nobody waits")"
  printf '%s%s%s%s' "$SURF" "$B$TXT" "$line" "$R$SURF"
  printf '%*s' $(( w - ${#line} - 26 > 0 ? w - ${#line} - 26 : 1 )) ''
  printf '%s%s o: HTML page · q: quit  %s\n' "$D" "$SUB" "$R"
  # 1. each seat: what it does now
  head_ "NOW" "$BLU" "$(date +%H:%M)"
  for ((i = 0; i < $(seat_count); i++)); do
    name=${S_NAME[$i]}; role=${S_ROLE[$i]}
    st=$(jq -r --arg n "$name" '[.result.agents[] | select(.name == $n) | .agent_status][0] // "off"' <<<"$agents" 2>/dev/null) || st=off
    tp=$(seat_phase "$name" "$role" || true); [ -n "$tp" ] || tp="|||"; task=${tp%%|*}; tp=${tp#*|}; phase=${tp%%|*}; tp=${tp#*|}; when=$(ago_min "${tp%%|*}")
    phase=$(seat_follow "$task" "$phase" "$role" "${tp#*|}")
    title=""; case "$task" in T-*) title=$(task_title "$task") ;; esac
    case "$st" in working) icon="●"; ic=$GRN ;; blocked) icon="◆"; ic=$RED; phase="NEEDS YOU" ;; idle|done) icon="○"; ic=$SUB ;; *) icon="·"; ic=$SUB; phase=off ;; esac
    if [ "$role" = observer ]; then task=""; title=""; when=""; case "$phase" in "NEEDS YOU"|off) ;; *) phase=WATCHING ;; esac; fi
    if [ "$role" = planner ] && [ -n "$(plan_state)" ]; then local pl; pl=$(plan_state); task=${pl%%|*}; pl=${pl#*|}; case "$phase" in "NEEDS YOU"|off) ;; *) phase=${pl%%|*} ;; esac; pl=${pl#*|}; when=${pl%%|*}; title=${pl#*|}; fi
    [ -n "$phase" ] || phase=idle
    rc=$(role_c "$role"); pc=$(phase_c "$phase")
    printf '  %s%s%s %s%-9s%s %s%-8s%s %s%-15s%s %s%-14s%s %s%s%s %s%s%s\n' "$ic" "$icon" "$R" "$B$rc" "$name" "$R" "$rc$D" "$role" "$R" "$pc$B" "$phase" "$R" \
      "$TXT" "${task:-}" "$R" "$TXT" "$([ $((w - 76)) -lt 8 ] || fit $((w - 76)) "$title")" "$R" "$SUB" "$when" "$R"
  done
  # 2. what waits for the owner
  local tt fb; fb=$(grep -c '^- Status: open' "$TEAM_DIR/FEEDBACK.md" 2>/dev/null || true); [ "${fb:-0}" != 0 ] || fb=""
  tt=$(decisions_tsv | awk -F'\t' '{ s = ""; see = ""; for (i = 3; i <= NF; i++) { if ($i ~ /^Status=/) s = substr($i, 8); if ($i ~ /^See=/) see = substr($i, 5) } if (s !~ /^final/) print $1 "\t" $2 "\t" see }' | head -8 || true)
  n=$(printf '%s' "$tt" | grep -c . || true)
  head_ "WAITS FOR $(printf '%s' "$OWNER_NAME" | tr '[:lower:]' '[:upper:]')" "$YEL" "$n to test · then: squad feedback \"…\"${fb:+ · your feedback open: $fb}"
  if [ -z "$tt" ]; then printf '  %snothing to test%s\n' "$SUB" "$R"; else
    while IFS=$'\t' read -r id what see; do
      printf '  %s%s%s  %s%s%s\n' "$YEL$B" "$id" "$R" "$TXT" "$(fit $((w - 10)) "$what")" "$R"
      printf '         %slook:%s %s%s%s\n' "$SUB" "$R" "$D" "$(fit $((w - 16)) "${see:-?}")" "$R"
    done <<<"$tt"
  fi
  # 3. the observer: the newest pass; repeated passes fold into one line
  head_ "OBSERVER" "$PNK" "every 20 min"
  if [ -s "$TEAM_DIR/observer/NOW.md" ]; then
    awk -v w="$w" -v sub_="$SUB" -v t="$TXT" -v r="$R" '
      /^# / { h[++np] = $0; next } /^Largest loss:/ && np { l[np] = $0 }
      END { if (!np) exit; same = 1; while (same < np && l[same + 1] == l[1]) same++
        x = h[1]; sub(/^# */, "", x); print sub_ "\t" x
        y = l[1]; sub(/^Largest loss: */, "", y); print t "\tLargest loss: " y
        if (same > 1) { z = h[same]; sub(/^# */, "", z); print sub_ "\tthe same for " same " passes (since " z ")" } }' "$TEAM_DIR/observer/NOW.md" | while IFS=$'\t' read -r c x; do printf '  %s%s%s\n' "$c" "$(fit $((w - 4)) "$x")" "$R"; done
  else printf '  %sno pass yet%s\n' "$SUB" "$R"; fi
  local open_s; open_s=$(awk '/^## / { t = $0 } tolower($0) ~ /^- status: *open/ && t != "" { sub(/^#+ */, "", t); print t; t = "" }' "$TEAM_DIR/observer/SUGGESTIONS.md" 2>/dev/null | head -4 || true)
  [ -z "$open_s" ] || printf '%s\n' "$open_s" | while IFS= read -r s; do printf '  %s→%s %s\n' "$PNK" "$R" "$(fit $((w - 6)) "$s")"; done
  # 4. tasks: the status in colour; a long wait for the lead stands out
  head_ "TASKS" "$GRN" "minutes: total · dev · test · review · wait │ changes · fails │ cost: Claude · Codex 5h points"
  task_stats_raw | tail -12 | while IFS=$'\t' read -r id stt tot dv te rv wt ch fl _ _ cc cx _; do
    case "$stt" in merged) pc=$GRN ;; open) pc=$BLU ;; *) pc=$SUB ;; esac
    local wc=$TXT fc=$TXT; [ "${wt:-0}" -ge 60 ] && wc=$PCH; [ "${fl:-0}" -gt 0 ] && fc=$RED
    printf '  %s%-15s%s %s%-7s%s %s%5s · %4s · %4s · %4s · %s%5s%s │ %s · %s%s%s │ %s%s · %s%s\n' "$B$TXT" "$id" "$R" "$pc" "$stt" "$R" "$TXT" "$tot" "$dv" "$te" "$rv" "$wc" "$wt" "$TXT" "$ch" "$fc" "$fl" "$R" "$SUB" "${cc:-0}" "${cx:-0}" "$R"
  done
  # 5. the newest events, without the observer's routine passes
  head_ "EVENTS" "$MAU" "newest last"
  { awk "$LEDGER_AWK"'E != "OBSERVE" && E != "" { x = $0; for (i = 1; i < A; i++) sub(/^[ \t]*[^ \t]+[ \t]*/, "", x); tm = D; sub(/.* /, "", tm); print tm, S, K, E, x }' "$TEAM_DIR/events.log" 2>/dev/null || true; } | tail -6 | while read -r tm seat tk ev rest; do   # an older log has no date
    pc=$(phase_c "$(ev_phase "$ev")")
    rc=$TXT; for ((i = 0; i < $(seat_count); i++)); do [ "${S_NAME[$i]}" != "$seat" ] || rc=$(role_c "${S_ROLE[$i]}"); done
    printf '  %s%s%s  %s%-10s%s %-15s %s%s%s %s%s%s\n' "$SUB" "${tm%:*}" "$R" "$rc" "$seat" "$R" "$tk" "$pc$B" "$ev" "$R" "$D" "$([ $((w - 50)) -lt 8 ] || fit $((w - 50)) "$rest")" "$R"
  done
}

cmd_report() {
  find_repo; load_conf
  case "${1:-}" in
    --live)
      local key=""
      while :; do
        report_text
        report_html >/dev/null
        key=""; read -rsn1 -t 20 key || true
        case "$key" in o|O) open_url "$TEAM_DIR/report.html" ;; q|Q) return 0 ;; esac
      done ;;
    --open) open_url "$(report_html)" ;;
    *) report_html ;;
  esac
}

# ---- usage ---------------------------------------------------------------------
# Plan usage per vendor, as JSON {p5,r5,p7,r7}: percent used and reset time
# (epoch seconds) of the 5-hour and 7-day windows. Codex writes rate_limits into
# its session files; Claude passes them to its status line, which 'squad
# statusline' saves. Missing data prints nothing.
CLAUDE_USAGE="${XDG_CACHE_HOME:-$HOME/.cache}/squad/claude-usage.json"

usage_codex() {
  local dir="${CODEX_HOME:-$HOME/.codex}/sessions" f
  [ -d "$dir" ] || return 0
  f=$(find "$dir" -name 'rollout-*.jsonl' -mtime -7 -print0 2>/dev/null | xargs -0 ls -t 2>/dev/null | head -1)
  [ -n "$f" ] || return 0
  grep '"rate_limits"' "$f" | tail -1 \
    | jq -c '[.. | objects | select(.rate_limits? and (.rate_limits | type) == "object") | .rate_limits][0] // empty
             | {p5: .primary.used_percent, r5: .primary.resets_at, p7: .secondary.used_percent, r7: .secondary.resets_at}' 2>/dev/null
}

usage_claude() { [ -f "$CLAUDE_USAGE" ] && jq -c '{p5, r5, p7, r7}' "$CLAUDE_USAGE" 2>/dev/null; return 0; }

# bar <percent> <resets_at> -> "▓▓░░░ 41%" (a window past its reset shows 0%)
bar() {
  local pct=${1:-} reset=${2:-} now cells i out=""
  [ -n "$pct" ] && [ "$pct" != null ] || { printf '%s' "  —  "; return; }
  now=$(date +%s)
  if [ -n "$reset" ] && [ "$reset" != null ] && [ "${reset%.*}" -le "$now" ]; then pct=0; fi
  pct=${pct%.*}; digits pct
  cells=$(( (pct + 10) / 20 )); [ "$cells" -gt 5 ] && cells=5
  for ((i = 0; i < 5; i++)); do if [ "$i" -lt "$cells" ]; then out="${out}▓"; else out="${out}░"; fi; done
  printf '%s %3s%%' "$out" "$pct"
}

usage_line() { # one line: Claude always, another vendor only when it has data
  local name json line="" r5 when
  for name in Claude Codex; do
    if [ "$name" = Claude ]; then json=$(usage_claude); else json=$(usage_codex); fi
    if [ -z "$json" ]; then
      [ "$name" = Claude ] && line="$line$name —   "
      continue
    fi
    line="$line$name 5h $(bar "$(jq -r .p5 <<<"$json")" "$(jq -r .r5 <<<"$json")") 7d $(bar "$(jq -r .p7 <<<"$json")" "$(jq -r .r7 <<<"$json")")"
    # nearly used up: when does it come back?
    r5=$(jq -r --argjson now "$(date +%s)" 'if (.p5 // 0) >= 80 and (.r5 // 0) > $now then .r5 else empty end' <<<"$json")
    if [ -n "$r5" ] && [ "$r5" != null ]; then
      when=$(date -r "${r5%.*}" '+%H:%M' 2>/dev/null || date -d "@${r5%.*}" '+%H:%M' 2>/dev/null)
      line="$line (5h back $when)"
    fi
    line="$line   "
  done
  printf '%s\n' "${line%   }"
}

cmd_usage() { usage_line; }

# squad statusline — Claude Code status line: saves the plan usage Claude
# passes on stdin (for 'squad watch') and prints a compact line.
cmd_statusline() {
  local input model use tmp="$CLAUDE_USAGE.$$"   # each seat runs this: a name of its own
  input=$(cat)
  mkdir -p "$(dirname "$CLAUDE_USAGE")"
  # the file is there for a moment only: Claude Code ends a status line that is still at work, and what it leaves stays
  use=$(jq -c '.rate_limits // empty | {p5: .five_hour.used_percentage, r5: .five_hour.resets_at, p7: .seven_day.used_percentage, r7: .seven_day.resets_at}' <<<"$input" 2>/dev/null) || use=""
  [ -z "$use" ] || { printf '%s\n' "$use" >"$tmp" && mv "$tmp" "$CLAUDE_USAGE"; } || rm -f "$tmp"
  model=$(jq -r '.model.display_name // empty' <<<"$input" 2>/dev/null)
  local json; json=$(usage_claude)
  if [ -n "$json" ]; then
    printf '%s  5h %s  7d %s\n' "$model" "$(bar "$(jq -r .p5 <<<"$json")" "$(jq -r .r5 <<<"$json")")" "$(bar "$(jq -r .p7 <<<"$json")" "$(jq -r .r7 <<<"$json")")"
  else
    printf '%s\n' "$model"
  fi
}

# ---- herdr's own sidebar shows the squad (ticket 016) -------------------------------
# Each seat's Agents entry: its role, ticket, task and phase (display-only metadata; herdr keeps
# owning the agent's state). The workspace entry: the team's progress. The Agents list shows only
# squad's seats, the ones that need the owner first. Sent when something changed, and again after
# a herdr restart (it forgets metadata and views).
task_title() { awk -F'|' -v id="$1" '{ t = $2; gsub(/^ +| +$/, "", t) } t == id { x = $3; gsub(/^ +| +$/, "", x); gsub(/`/, "", x); sub(/ \[.*/, "", x); print x; exit }' "$TEAM_DIR/TASKS.md" 2>/dev/null || true; }   # <ID> -> its title in TASKS.md

seat_phase() { # <seat> <role> -> "TASK|PHASE|EPOCH" from its newest event, the phase in plain words
  awk -v s="$1" -v r="$2" "$LEDGER_AWK"'{ a = S; k = K; v = E; ww = (D ~ / / ? D : "") }   # an older log has no date
    a == s && k != "-" && v ~ /^(DISPATCH_FAILED|DISPATCH_NOT_STARTED)$/ && k == t && e == "DISPATCH" { e = v; d = $0; w = ww; at = NR; next }   # only the attempt it ends: a queued task that times out leaves the running one
    a == s && k != "-" && v ~ /^(DISPATCH|DONE|PASS|FAIL|APPROVE|CHANGES|BLOCKED|HEAVY_START|HEAVY_END|MERGE|CONTRACT)$/ { t = k; e = v; d = $0; w = ww; at = NR }
    END { if (t == "") { print "|||"; exit }
      if (e == "DISPATCH") {
        if (r == "dev") p = "CODING"
        else if (r == "tester") p = (index(d, "contract=1") ? "WRITING CONTRACT" : (t ~ /^CANDIDATE-/ ? "TESTING CANDIDATE" : "TESTING"))
        else if (r == "reviewer") p = "REVIEWING"
        else if (r == "planner") p = "PLANNING"
        else p = "WORKING" }
      else if (e == "DISPATCH_FAILED" || e == "DISPATCH_NOT_STARTED") p = "NOT STARTED"
      else if (e == "HEAVY_START") p = "RUNNING CHECKS"
      else if (e == "HEAVY_END") p = (index(d, "rc=0 ") ? "CHECKS PASSED" : "CHECKS FAILED")
      else if (e == "DONE") p = (r == "dev" ? "WAITS FOR TEST" : "DONE")
      else if (e == "PASS") p = "TEST PASSED"
      else if (e == "FAIL") p = "TEST FAILED"
      else if (e == "APPROVE") p = "APPROVED"
      else if (e == "CHANGES") p = "CHANGES ASKED"
      else if (e == "MERGE") p = "MERGED"
      else if (e == "CONTRACT") p = "CONTRACT WRITTEN"
      else if (e == "BLOCKED") p = "BLOCKED"
      print t "|" p "|" w "|" at }' "$TEAM_DIR/events.log" 2>/dev/null
}

seat_follow() { # <task> <phase> <role> <line of the seat's step>: a finished seat follows what happened to its task later
  local later; case "$2" in WAITS*|DONE|"TEST PASSED"|"TEST FAILED"|APPROVED|"CHANGES ASKED"|"CHECKS PASSED"|"CHECKS FAILED"|"CONTRACT WRITTEN") ;; *) printf '%s' "$2"; return 0 ;; esac   # an active step (TESTING…) stays
  later=$(awk -v t="$1" -v at="${4:-0}" "$LEDGER_AWK"'NR > at && K == t && E ~ /^(MERGE|PASS|FAIL|APPROVE|CHANGES|SENT_BACK|DISPATCH)$/ { e = E } END { print e }' "$TEAM_DIR/events.log" 2>/dev/null)
  case "$later" in MERGE) printf MERGED ;; SENT_BACK) printf 'SENT BACK' ;; PASS) [ "$3" = tester ] && printf '%s' "$2" || printf 'TEST PASSED' ;; FAIL) [ "$3" = tester ] && printf '%s' "$2" || printf 'TEST FAILED' ;;
    APPROVE) [ "$3" = reviewer ] && printf '%s' "$2" || printf APPROVED ;; CHANGES) [ "$3" = reviewer ] && printf '%s' "$2" || printf 'CHANGES ASKED' ;; *) printf '%s' "$2" ;; esac
}

plan_state() { # -> "TASK|PHASE|WHEN|GOAL" of the newest plan (its own steps only), or nothing
  local pl; pl=$(awk "$LEDGER_AWK"'D !~ / / { next }
    E == "PLAN_START" { p = K; g = substr($0, index($0, " PLAN_START ") + 12); last = E; w = D; next }
    E ~ /^PLAN_/ && p != "" && K == p { last = E; w = D }
    END { print p "|" last "|" w "|" g }' "$TEAM_DIR/events.log" 2>/dev/null || true)
  [ -n "${pl%%|*}" ] || return 0
  local t=${pl%%|*} ph; [ "$t" != - ] || t=PLAN; pl=${pl#*|}
  case "${pl%%|*}" in PLAN_APPROVED) ph="PLAN APPROVED" ;; PLAN_CRITIQUE) ph="IN CRITIQUE" ;; *) ph=PLANNING ;; esac
  pl=${pl#*|}; printf '%s|%s|%s|%s' "$t" "$ph" "$(ago_min "${pl%%|*}")" "${pl#*|}"
}

ui_sync() { # tell herdr what each seat does; quiet, best effort, only what changed
  local agents i name role pane kind tp task phase when title sig dir="$TEAM_DIR/observer/.ui" merged total ws rnd needs lock own since at
  mkdir -p "$dir"
  agents=$(herdr_team agent list 2>/dev/null) || return 0
  needs=$(jq --arg s " ${S_NAME[*]} " '[.result.agents[] | select(.agent_status == "blocked" and (.name as $n | $s | contains(" " + $n + " ")))] | length' <<<"$agents" 2>/dev/null || echo 0)   # squad's seats only
  for ((i = 0; i < $(seat_count); i++)); do
    name=${S_NAME[$i]}; role=${S_ROLE[$i]}
    pane=$(jq -r --arg n "$name" '[.result.agents[] | select(.name == $n) | .pane_id][0] // empty' <<<"$agents" 2>/dev/null)
    kind=$(jq -r --arg n "$name" '[.result.agents[] | select(.name == $n) | .agent][0] // empty' <<<"$agents" 2>/dev/null)
    [ -n "$pane" ] && [ -n "$kind" ] || continue
    tp=$(seat_phase "$name" "$role"); task=${tp%%|*}; tp=${tp#*|}; phase=${tp%%|*}; tp=${tp#*|}; when=$(ago_min "${tp%%|*}"); at=${tp#*|}
    title=""; rnd=""
    phase=$(seat_follow "$task" "$phase" "$role" "$at")
    case "$task" in
      CANDIDATE-*) title="tests $(grep -m1 -- '- Branch:' "$TEAM_DIR/tasks/$task.md" 2>/dev/null | grep -oE 'task/T-[0-9A-Za-z._-]*[0-9A-Za-z]' | cut -d/ -f2 | tr '\n' ' ' || true)" ;;
      T-*) title=$(clip 60 "$(task_title "$task")")
           rnd=$(awk -v t="$task" "$LEDGER_AWK"'D ~ / / && K == t && E == "DISPATCH" && $0 ~ /round=/ { n = $0; sub(/.*round=/, "", n); sub(/ .*/, "", n) } END { print n }' "$TEAM_DIR/events.log" 2>/dev/null) ;;
      F-*|"") ;;
    esac
    case "$role" in
      observer) phase=WATCHING; task="loss"; when=""
                title=$(clip 60 "$(grep -m1 '^Largest loss:' "$TEAM_DIR/observer/NOW.md" 2>/dev/null | sed 's/^Largest loss: *//' || true)") ;;
      planner) local pl; pl=$(plan_state)
               if [ -n "$pl" ]; then task=${pl%%|*}; pl=${pl#*|}; phase=${pl%%|*}; pl=${pl#*|}; when=${pl%%|*}; title=$(clip 60 "${pl#*|}"); fi ;;
    esac
    [ -n "$phase" ] || phase=idle
    local meta="${rnd:+r$rnd · }${when}"
    sig="$pane|$kind|$task|$phase|$title|$meta"
    [ "$(cat "$dir/$name" 2>/dev/null)" = "$sig" ] && continue
    if herdr_team pane report-metadata "$pane" --source squad:seat --agent "$kind" --display-agent "$name" \
         ${task:+--title "$task${title:+ · $title}"} --state-label "working=$phase" --state-label "idle=$phase" --state-label "done=$phase" --state-label "blocked=NEEDS YOU" \
         --token "role=$role" --token "ticket=${task:--}" --token "task=${title:- }" --token "phase=$phase" --token "when=${meta:- }" >/dev/null 2>&1; then
      printf '%s' "$sig" >"$dir/$name"
    fi
  done
  # the team's header under its workspace: progress, the lock, and how many seats need the owner
  merged=$(grep -cE '^\| *T-[^|]*\|[^|]*\|[^|]*\| *\**merged' "$TEAM_DIR/TASKS.md" 2>/dev/null || true)
  total=$(grep -cE '^\| *T-[0-9]' "$TEAM_DIR/TASKS.md" 2>/dev/null || true)
  own=$(heavy_owner | cut -d: -f1,3); since=${own##*:}; digits since; lock="free"
  [ -z "$own" ] || lock="${own%%@*} $(( ($(date +%s) - since) / 60 ))m"
  ws=$(herdr_team workspace list 2>/dev/null | jq -r --arg l "$(basename "$REPO") team" '.result.workspaces[] | select(.label == $l) | .workspace_id' 2>/dev/null | head -1)
  sig="$ws|${merged:-0}/${total:-0}|$lock|$needs"
  if [ -n "$ws" ] && [ "$(cat "$dir/.team" 2>/dev/null)" != "$sig" ]; then
    herdr_team workspace report-metadata "$ws" --source squad:team --token "team=${merged:-0}/${total:-0} merged" --token "lock=lock $lock" \
      --token "needs=$([ "${needs:-0}" -gt 0 ] && echo "$needs need you" || echo "nobody waits")" >/dev/null 2>&1 && printf '%s' "$sig" >"$dir/.team"
  fi
  # the Agents list: squad's seats, the ones that need the owner first (one view per herdr server)
  [ -e "$dir/.view" ] || { herdr_socket_call agent.view.set '{"source":"squad:view","label":"squad","filter":{"op":"exists","field":{"token":"role"}},"sort":[{"field":"attention","order":"desc"},{"field":"state_change_seq","order":"desc"}]}' >/dev/null 2>&1 && : >"$dir/.view"; }
  mkdir -p "$HOME/.config/squad/teams" && printf '%s\n' "$TEAM_DIR" >"$HOME/.config/squad/teams/$SESSION_NAME" 2>/dev/null || true
  return 0
}
ui_reset() { rm -rf "$TEAM_DIR/observer/.ui"; }   # after a herdr restart or a squad up: send everything again

# herdr's top-right status line: every running squad team on this machine in one short line
cmd_herdr_line() {
  local f td sock agents nb nw out="" n left end; end=$(( $(perl -MTime::HiRes=time -e 'printf "%d", time * 1000') + 2000 ))
  for f in "$HOME/.config/squad/teams"/*; do
    [ -f "$f" ] || continue
    left=$(( end - $(perl -MTime::HiRes=time -e 'printf "%d", time * 1000') )); [ "$left" -gt 50 ] || break   # herdr stops the command after 3 s: print what we have
    [ "$left" -le 1000 ] || left=1000
    td=$(cat "$f"); [ -d "$td" ] || { rm -f "$f"; continue; }   # a team that is gone leaves the list
    sock=$(cat "$td/herdr.sock" 2>/dev/null || true); [ -n "$sock" ] || continue
    agents=$(HERDR_SOCKET_PATH=$sock perl -MTime::HiRes=ualarm -e 'ualarm(shift(@ARGV) * 1000); exec @ARGV' "$left" herdr agent list 2>/dev/null) || continue
    n=$(basename "$(dirname "$td")")
    # squad's seats only (they carry the role token), not the owner's own agents in the same session
    nb=$(jq '[.result.agents[] | select(.tokens.role != null and .agent_status == "blocked")] | length' <<<"$agents" 2>/dev/null || echo 0)
    nw=$(jq '[.result.agents[] | select(.tokens.role != null and .agent_status == "working")] | length' <<<"$agents" 2>/dev/null || echo 0)
    [ "${nb:-0}${nw:-0}" != 00 ] || continue   # a team at rest stays out of the line
    if [ "${nb:-0}" -gt 0 ]; then out="${out:+$out   }$n: $nb need you · $nw working"; else out="${out:+$out   }$n: $nw working"; fi
  done
  printf '%s\n' "${out:-squad: nobody needs you}"
}

# ---- status ------------------------------------------------------------------

cmd_status() {
  find_repo; load_conf
  local i n; n=$(seat_count)
  say "Team ($n seats) for $REPO"
  for ((i = 0; i < n; i++)); do
    printf '  %-12s %-9s %-9s %s\n' "${S_NAME[$i]}" "${S_ROLE[$i]}" "${S_KIND[$i]}" "${S_ARGS[$i]}"
  done
  if [ -f "$TEAM_DIR/SPEC.md" ]; then say ""; say "Spec: $(grep -m1 '^Status:' "$TEAM_DIR/SPEC.md" | sed 's/^Status: *//; s/ *<!--.*//' || echo unknown)"; fi
  if [ -f "$TEAM_DIR/TASKS.md" ]; then
    say ""; say "Tasks:"
    # The first table in the file is the status table.
    awk '/^\|/ {print "  " $0; seen=1; next} seen {exit}' "$TEAM_DIR/TASKS.md"
  fi
  if [ "${HERDR_ENV:-}" = 1 ] && command -v herdr >/dev/null 2>&1; then
    local agents_json state
    agents_json=$(herdr agent list 2>/dev/null) || agents_json='{"result":{"agents":[]}}'
    say ""; say "Agents:"
    for ((i = 0; i < n; i++)); do
      state=$(jq -r --arg n "${S_NAME[$i]}" '[.result.agents[] | select(.name == $n) | .agent_status][0] // "not running"' <<<"$agents_json")
      printf '  %-12s %s\n' "${S_NAME[$i]}" "$state"
    done
  fi
}
