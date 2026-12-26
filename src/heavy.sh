
# ==== heavy: one heavy run at a time on this machine ==================================================

# ---- squad heavy: one heavy run at a time on this machine --------------------
# squad heavy <seat> [<task>] [--sample] [--limit <minutes>] [--batch <file>] -- <command...>
# A run that has waited 15 minutes (060), then the tester, then arrival order (a queue file per waiter); the lock
# names its owner; a run over heavy_timeout minutes is stopped; a lock or queue
# entry whose process is gone is cleared by the next caller.
HEAVY_POLL=${SQUAD_HEAVY_POLL:-5}
# at most 10 s, so that every program can judge a waiter by the same limit; what is no number of seconds is 5
if [[ "$HEAVY_POLL" =~ ^[1-9][0-9]+(\.[0-9]*)?$ ]]; then HEAVY_POLL=10; elif ! [[ "$HEAVY_POLL" =~ ^([0-9]|[0-9]\.[0-9]*|\.[0-9]+)$ ]]; then HEAVY_POLL=5; fi
HEAVY_QUIET=${SQUAD_HEAVY_QUIET:-120}   # seconds: a waiter that has not polled for this long gets no turn
[[ "$HEAVY_QUIET" =~ ^[1-9][0-9]*$ ]] && [ "$HEAVY_QUIET" -gt 20 ] || [ "$HEAVY_QUIET:${HEAVY_POLL%%.*}" = 3:1 ] || HEAVY_QUIET=120   # 3 with a poll of 1: the tests
HEAVY_WOKE=$((HEAVY_QUIET > 20 ? HEAVY_QUIET - 15 : HEAVY_QUIET))   # a gap this long between two polls is a sleep of the machine: more than the longest poll before another waiter looks quiet
# One lock for the whole machine: every team on this computer shares it (two teams' full
# suites at once make both slow and turn slow tests into false failures).
HEAVY_DIR=${SQUAD_HEAVY_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/squad/heavy}

group_alive() { pgrep -g "$1" >/dev/null 2>&1; }

stop_tree() { # <pid>: the run's process group (and any child that left it): TERM, up to 10 s, then KILL
  local k=0
  kill -TERM -- "-$1" 2>/dev/null || true
  kill_tree "$1" TERM
  while { kill -0 "$1" 2>/dev/null || group_alive "$1"; } && [ "$k" -lt "${SQUAD_STOP_GRACE:-10}" ]; do sleep 1; k=$((k + 1)); done
  if kill -0 "$1" 2>/dev/null || group_alive "$1"; then kill -KILL -- "-$1" 2>/dev/null || true; kill_tree "$1" KILL; fi
  wait "$1" 2>/dev/null || true
}

# A command hides its result when it reads the exit code of a test ($?, PIPESTATUS) and can only end with 0: its last command
# always succeeds, or it exits with the code of a command that always succeeds. A last "true" says: only a report.
only_succeeds() { # <statement> <pipefail or empty>: 0 yes, 1 it may fail, 2 it closes a group, an if, a loop or a case: the statement before it decides
  local c=${1##*'||'} p sep=$'\001' first=1 r=0 re closes exits
  closes='^[[:space:]]*(\}|fi|done|esac)?([[:space:]]*(&|[0-9]*)[<>]+&?[[:space:]]*[^[:space:];&|<>]+)*[[:space:]]*$'
  exits='^[[:space:]]*exit[[:space:]]+_?\$\?'
  re='^[[:space:]]*((else|then|do|[{(])[[:space:]]*|[0-9]*>&?[^[:space:]]+[[:space:]]+|(ba|z)?sh[[:space:]]+(-[^[:space:]]+[[:space:]]+(pipefail[[:space:]]+)?)*-[a-z]*c[[:space:]]+)*((echo|printf|cat|head|tail|tee|sed|wc|date|uptime|rm|kill)([^[:alnum:]_.-]|$)|[A-Za-z_][A-Za-z0-9_]*=([^=[:space:]][^[:space:]]*)?[[:space:]]*$)'
  c=${c//'&&'/$sep}
  [ -z "$2" ] || c=${c//|/$sep}   # then each part of a pipeline decides, else only its last one
  while :; do   # each part of the && list
    p=${c%%"$sep"*}
    if [[ "${p##*|}" =~ $closes ]]; then r=2
    elif ! [[ "${p##*|}" =~ $re ]]; then [ "$first" = 0 ] && [[ "${p##*|}" =~ $exits ]] || return 1; fi   # after a && the code is 0
    [ "$p" != "$c" ] || return "$r"
    c=${c#*"$sep"}; first=0
  done
}
reads_exit() { case "$1" in *'$?P'*) printf '$?P' ;; *'$?'*) printf '$?' ;; esac; }   # <text> -> its read of an exit code
hides_exit() { # <command> [pipefail: it runs with it]
  local c=$1 pf=${2:-} re out="" t a b cased="" ends=- r prev rd='$?' rp='$?P'
  case "$c" in *pipefail*) pf=1 ;; esac
  # one spelling of a read: $?, or $?P for PIPESTATUS
  re=$'^(.*exit[[:space:]]+)"(\\$[{]?[A-Za-z_][A-Za-z0-9_]*[}]?)"(.*)$'
  while [[ "$c" =~ $re ]]; do c="${BASH_REMATCH[1]}${BASH_REMATCH[2]}${BASH_REMATCH[3]}"; done
  t='${?'; c=${c//"$t"/$rd}; t='${PIPESTATUS'; c=${c//"$t"/$rp}; t='$PIPESTATUS'; c=${c//"$t"/$rp}; c=${c//PIPESTATUS/$rp}
  case "$c" in *'$?'*) ;; *) return 1 ;; esac
  # a ; or | or exit inside a $( ) or a quoted text is no command; that it reads the code is kept. The text of a -c is a command
  re=$'^(.*)\\$\\(([^()]*)\\)(.*)$'
  while [[ "$c" =~ $re ]]; do
    a=${BASH_REMATCH[1]}; t=${BASH_REMATCH[2]}; b=${BASH_REMATCH[3]}
    if hides_exit "$t" "$pf"; then c="${a}__$(reads_exit "$t")$b"; else c="${a}_ _$(reads_exit "$t")$b"; fi   # "_ _": a $( ) can fail; "__": it only prints the code
  done
  re=$'^([^"\']*)("([^"\\\\]|\\\\.)*"|\'[^\']*\')(.*)$'
  while [[ "$c" =~ $re ]]; do
    out="$out${BASH_REMATCH[1]}"; t=${BASH_REMATCH[2]}; c=${BASH_REMATCH[4]}
    if [[ "$out" =~ (^|[[:space:]])-[a-z]*c[[:space:]]+$ ]]; then case "$t" in \"*) t=${t//\\\"/\"} ;; esac; c="${t:1:${#t}-2}$c"
    else out="${out}_$(reads_exit "$t")"; fi
  done
  c=$out$c
  # "test || exit $?" passes the code on: that read hides nothing
  re='^(.*\|\|[[:space:]]*exit[[:space:]]+)_?\$\?(([^P].*)?)$'
  while [[ "$c" =~ $re ]]; do c="${BASH_REMATCH[1]}1${BASH_REMATCH[2]}"; done
  case "$c" in *'$?'*) ;; *) return 1 ;; esac
  c=${c//$'\n'/;}
  # a code in a name counts only when the command can end with that name: not with a last true or 0, or with another code of its own
  re='(^|;)[[:space:]]*(true|exit[[:space:]]+(0|\$[{]?([A-Za-z_][A-Za-z0-9_]*)[}]?))[[:space:];]*$'
  if [[ "$c" =~ $re ]]; then ends=${BASH_REMATCH[4]}; case "$c" in *"$ends="'$?'*|*"$ends="_'$?'*) ;; *) [ -z "$ends" ] || ends=- ;; esac; fi
  re='^[[:space:]]*(exit[[:space:]]+|[A-Za-z_][A-Za-z0-9_]*=)_?\$\?(P?)'
  t=$c; prev=${t%%;*}
  while [ "$prev" != "$t" ]; do
    t=${t#*;}; b=${t%%;*}
    if [[ "$b" =~ $re ]] && case "$ends:${BASH_REMATCH[1]}" in -:*|*:exit*|"$ends:$ends=") true ;; *) false ;; esac && only_succeeds "$prev" "$pf${BASH_REMATCH[2]}"; then return 0; fi
    [ "$b" != "$t" ] || break
    prev=$b
  done
  re='\$\?.*([;&|{]|then|else)[[:space:]]*exit[[:space:]]+(_([^$]|$)|\$[^?]|["1-9])'
  ! [[ "$c" =~ $re ]] || return 1
  while :; do
    b=${c##*;}; r=0; t=$b; [ -z "$cased" ] || t=${t#*)}   # the last branch of a case, without its pattern
    only_succeeds "$t" "$pf" || r=$?
    [ "$r" = 2 ] || return "$r"
    [ "$b" != "$c" ] || return 1
    ! [[ "$b" =~ ^[[:space:]]*esac ]] || cased=1
    c=${c%;*}
  done
}

# run_in_group <dir> <command...> &: the command in its own process group (pgid = its pid),
# so a stop reaches every process it started (Bazel: the runner owns the group).
# macOS has no setsid; perl ships with it. Without perl: no group, the tree stop still works.
run_in_group() {
  local dir=$1; shift
  cd "$dir" || exit 1
  if command -v perl >/dev/null 2>&1; then
    exec perl -e 'setpgrp(0, 0) or die "setpgrp: $!\n"; exec { $ARGV[0] } @ARGV or die "squad heavy: cannot run $ARGV[0]: $!\n"' -- "$@"
  fi
  exec "$@"
}

heavy_me() { local r; r=$(basename "$REPO"); printf '%s@%s\n' "$1" "${r//:/_}"; }   # <seat> -> its name in the lock and the queue; ":" separates the fields of the lock
heavy_owner() { readlink "$HEAVY_DIR/lock" 2>/dev/null || true; }

heavy_clear_stale() {
  local q="$HEAVY_DIR/queue" f pid val seat since
  for f in "$q"/*; do
    [ -f "$f" ] || continue
    pid=$(basename "$f" | cut -d- -f2)
    kill -0 "$pid" 2>/dev/null || rm -f "$f"
  done
  val=$(heavy_owner)
  [ -n "$val" ] || return 0
  local lim
  IFS=: read -r seat pid since lim <<<"$val"
  [ -n "$lim" ] || lim=$((HEAVY_TIMEOUT * 60))
  if ! kill -0 "$pid" 2>/dev/null || [ $(( $(date +%s) - ${since:-0} )) -gt $(( lim + 300 )) ]; then
    mutex "$HEAVY_DIR/clean"
    # still the same stale owner? (another caller may have cleared it and a new run taken the lock)
    if [ "$(heavy_owner)" = "$val" ]; then
      # the owner is gone, its run may not be: end the run's group before the lock is free
      # the group, only if its leader is the same process (a pid can be reused after a reboot or a long time)
      local pg="" pgstart=""
      read -r pg pgstart <"$HEAVY_DIR/lock.pgid" 2>/dev/null || true
      # a leader that is gone leaves its group id reserved while members live; a living leader
      # with another start time is a reused pid
      local st; st=$(proc_start "$pg")
      [ -z "$pg" ] || [ -z "$st" ] || [ "$st" = "$pgstart" ] || [ "$(ps -o lstart= -p "$pg" 2>/dev/null | tr -s ' ' | sed 's/^ //; s/ $//')" = "$pgstart" ] || pg=""   # an older squad wrote the local time
      # an owner that is still alive learns that its run was stopped: it never reports a pass
      : >"$HEAVY_DIR/stopped.$pid"
      if [ -n "$pg" ] && group_alive "$pg"; then stop_group "$pg"; fi
      rm -f "$HEAVY_DIR/lock" "$HEAVY_DIR/lock.cmd" "$HEAVY_DIR/lock.pgid"
      log_event "$seat" - HEAVY_STALE "lock cleared: owner process gone or over time"
    fi
    rm -f "$HEAVY_DIR/clean" 2>/dev/null || true
  fi
}

heavy_status() {
  local val seat pid since f names=""
  val=$(heavy_owner)
  if [ -n "$val" ]; then
    IFS=: read -r seat pid since _ <<<"$val"
    echo "lock: $seat since $(fmt_hm "$since"): $(cat "$HEAVY_DIR/lock.cmd" 2>/dev/null || true)"
  else
    echo "lock: free"
  fi
  local order quiet="" files; files=$(cd "$HEAVY_DIR/queue" 2>/dev/null && ls) || true   # first: a run that joins after this is not judged
  order=$(heavy_order)
  while IFS= read -r f; do [ -z "$f" ] || names="$names $(cut -d- -f3- <<<"$f")"; done <<<"$order"
  [ -z "$names" ] || echo "queue:$names"
  while IFS= read -r f; do [ -n "$f" ] && [ -f "$HEAVY_DIR/queue/$f" ] || continue; grep -qxF -- "$f" <<<"$order" || quiet="$quiet $(cut -d- -f3- <<<"$f")"; done <<<"$files"
  [ -z "$quiet" ] || echo "no turn, it no longer polls:$quiet"
}

heavy_ticket() { # -> the next arrival number (a counter under a mutex: callers in the same second keep their order)
  local n
  mutex "$HEAVY_DIR/seq.lock"
  n=$(( $(cat "$HEAVY_DIR/seq" 2>/dev/null || echo 0) + 1 ))
  echo "$n" >"$HEAVY_DIR/seq"
  rm -f "$HEAVY_DIR/seq.lock"
  printf '%012d' "$n"
}

heavy_order() { # -> the queue files in the order their runs start: those that have waited 15 minutes, then the tester's (13 digits: its 0, then the arrival), then the others; each by arrival
  local now beat n mark at rank; now=$(date +%s)
  { cd "$HEAVY_DIR/queue" 2>/dev/null && { stat -c '%Y %n' [0-9]* 2>/dev/null || stat -f '%m %N' [0-9]* 2>/dev/null; } || true; } | while read -r beat n; do
    case "$beat" in ''|*[!0-9]*) continue ;; esac
    rank=2; [ "$(printf '%s' "${n%%-*}" | wc -c)" -ne 13 ] || rank=1
    mark=""; at=""; { read -r mark at <"$HEAVY_DIR/queue/$n"; } 2>/dev/null || true
    if [ "$mark" = 060 ]; then   # an older squad leaves its file empty: it keeps the old order and is never late
      [ $((now - beat)) -le "$HEAVY_QUIET" ] || continue   # it no longer polls (killed, suspended): it would never take its turn
      case "$at" in ''|*[!0-9]*|?????????????*) ;; *) [ $((now - 10#$at)) -lt 900 ] || rank=0 ;; esac   # a damaged file is not late
    fi
    printf '%s %s %s\n' "$rank" "${n%%-*}" "$n"
  done | sort -k1,1n -k2,2n | cut -d' ' -f3-
}

heavy_next() { heavy_order | awk 'NR == 1'; }   # -> the queue file whose run starts next

cmd_heavy() {
  find_repo; load_conf
  [ "${1:-}" = --status ] && { heavy_status; return 0; }
  local usage="usage: squad heavy <seat> [<task>] [--sample] [--limit <minutes>] [--batch <file>] -- <command...>"
  local seat=${1:-} task=- sample=0 limit_opt="" batch=""; [ $# -gt 0 ] && shift
  [ -n "$seat" ] && [ "$seat" != -- ] || die "$usage"
  while [ $# -gt 0 ] && [ "$1" != -- ]; do
    case "$1" in
      --sample) sample=1 ;;
      --limit) shift; [[ "${1:-}" =~ ^[1-9][0-9]?$ ]] || die "--limit takes minutes (1 to 99)."; limit_opt=$1 ;;
      --batch) shift; [ -f "${1:-}" ] || die "--batch takes a file of commands, one a line."; batch=$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1") ;;
      -*) die "$usage" ;;
      *) [ "$task" = - ] || die "$usage"; valid_task "$1"; task=$1 ;;
    esac
    shift
  done
  # a batch: the commands of one candidate under one lock, one after the other (observer S-44)
  local -a batchv=(); local bsnap=""
  if [ -n "$batch" ]; then
    bsnap="$TEAM_DIR/heavy/checks.$$"; mkdir -p "$TEAM_DIR/heavy"; cp "$batch" "$bsnap" || die "cannot read $batch."   # one snapshot: what runs is what is hashed
    local bl; while IFS= read -r bl; do batchv+=("$bl"); done < <(check_lines "$bsnap")
    [ "${#batchv[@]}" -gt 0 ] || die "--batch: $batch has no command."
    [ "$sample" = 0 ] || die "--sample and --batch do not go together: a candidate runs everything."
    [ "${1:-}" != -- ] || die "--batch takes its commands from the file, not after --."
    set -- bash -o pipefail -c "${batchv[0]}"   # a command that fails in "test | tee log" fails its step
  else
    [ "${1:-}" = -- ] || die "$usage"
    shift; [ $# -gt 0 ] || die "squad heavy: no command after --"
  fi
  local si hid fixed="" crec=""
  si=$(seat_index "$seat") || { [ -z "$bsnap" ] || rm -f "$bsnap"; die "no seat named '$seat' in this team."; }
  if [ "${S_ROLE[$si]}" = tester ]; then
    case "$task" in CANDIDATE-*) [ -f "$TEAM_DIR/candidates/$task" ] && crec="$TEAM_DIR/candidates/$task" ;; esac
  fi
  [ -z "$crec" ] || fixed=" $task was built with this list, so a changed list is refused too: build a new candidate with a corrected list."
  for hid in ${batchv[@]+"${batchv[@]}"} "$*"; do
    ! hides_exit "$hid" "${batch:+pipefail}" || { [ -z "$bsnap" ] || rm -f "$bsnap"; die "the command reads the exit code of a test and then ends with a command that always succeeds (echo, tail, ...), so a failed test would count as passed. Leave that out: squad records the exit code of the run. Join several commands with &&; for a pipe use bash -o pipefail -c; or end with exit and the code. A last \"; true\" says that the run is only a report and may fail.$fixed The command: $hid"; }
  done
  local wt sha dirty minutes run_dir="" shard="" a
  local -a cmdv=()
  minutes=$HEAVY_TIMEOUT
  wt=$(seat_cwd "$si")
  if [ "${S_ROLE[$si]}" = dev ]; then
    [ -z "$HEAVY_TIMEOUT_DEV" ] || minutes=$HEAVY_TIMEOUT_DEV
    [ -z "$limit_opt" ] || die "--limit is for the tester's candidate runs; a dev's run keeps heavy_timeout_dev."
    # a run proves a commit: nothing uncommitted (a killed run must not leave an edit behind)
    git -C "$wt" rev-parse --verify -q HEAD >/dev/null 2>&1 || die "$seat's worktree ($wt) is missing or has no commit: run 'squad up' first."
    dirty=$(git -C "$wt" status --porcelain | grep -v ' \.agents-verify-off$' || true)
    if [ -n "$dirty" ]; then
      printf '%s\n' "$dirty" | head -10 >&2
      die "commit first: $seat's worktree has uncommitted changes (above). A WIP commit is fine; a diagnostic variant is a commit or a separate test file, never an edit inside the run."
    fi
  fi
  local full
  local cbuild="" cchecks="" csha=""
  if [ -n "$crec" ]; then   # a built candidate: its own commit and check list, as recorded now (checked out under the lock)
    cbuild=$(plan_hash "$crec"); csha=$(sed -n 's/^sha=//p' "$crec"); cchecks=$(plan_hash "$bsnap" 2>/dev/null || true)
    [ -n "$batch" ] && [ "$cchecks" = "$(sed -n 's/^checks=//p' "$crec")" ] \
      || die "$task runs its check list: --batch $TEAM_DIR/tasks/$task.checks (unchanged since 'squad candidate')."
    run_dir=$(cd "$wt" && pwd -P)
  fi
  full=$(git -C "$wt" rev-parse HEAD 2>/dev/null || echo "?"); sha=${full:0:7}   # one lookup: the snapshot and the event name the same commit

  # --sample: one deterministic share of the tests (Anthropic's --fast: "deterministic per-agent");
  # {shard} goes where the runner takes it, e.g. vitest run --shard={shard}
  if [ "$sample" = 1 ]; then
    # ceiling: one shard is never more than sample_percent of the tests
    local n=$(( (100 + SAMPLE_PERCENT - 1) / SAMPLE_PERCENT )) k
    [ "$n" -ge 1 ] || n=1
    k=$(( $(printf '%s:%s' "$seat" "$task" | cksum | cut -d' ' -f1) % n + 1 ))
    shard="$k/$n"
  fi
  for a in "$@"; do
    case "$a" in *"{shard}"*) [ -n "$shard" ] || die "{shard} is only for --sample runs."; a=${a//"{shard}"/$shard} ;; esac
    cmdv+=("$a")
  done
  if [ -n "$shard" ] && [ "${cmdv[*]}" = "$*" ]; then
    die "--sample needs {shard} where the test runner takes its shard, e.g. -- npx vitest run --shard={shard} (vitest, jest and playwright take --shard=k/n)."
  fi

  [ -z "$limit_opt" ] || minutes=$limit_opt   # a longer step of a candidate (observer S-31)
  [ -n "$crec" ] || run_dir=$(pwd -P)
  # the log names the commit the command really sees: the folder it runs in (a dev's snapshot is made from its own worktree)

  local snap_name="" limit=${SQUAD_HEAVY_LIMIT_SECONDS:-$((minutes * 60))}  # seconds override: tests
  local nsteps=1; [ -z "$batch" ] || nsteps=${#batchv[@]}
  # the lock's time budget (heavy_clear_stale): with the flake rule each batch step can run twice
  local budget=$((limit * nsteps)); [ -z "$batch" ] || [ "$FLAKE_RERUN" != 1 ] || budget=$((budget * 2))

  local q="$HEAVY_DIR/queue" waited=0 start rc wait0 wsecs=""
  wait0=$(date +%s)
  mkdir -p "$q" "$TEAM_DIR/heavy"
  HV_LOCK="$HEAVY_DIR/lock"
  # a run that has waited 15 minutes, then the tester's, then arrival order (PROTOCOL.md, heavy_next); the pid in the name lets the next caller clear a dead waiter
  local rank=""; [ "${S_ROLE[$si]}" != tester ] || rank=0   # no rank for the others: they keep arrival order with the runs of an older squad
  HV_ME="$q/$rank$(heavy_ticket)-$$-$(heavy_me "$seat")"
  local first woke grace=0 polled; polled=$(date +%s)
  printf '060 %s\n' "$polled" >"$HV_ME"   # its arrival; each poll touches the file (heavy_order)
  trap 'heavy_release' EXIT
  trap 'heavy_release; exit 130' INT TERM HUP
  HV_VAL="$(heavy_me "$seat"):$$:$(date +%s):$budget"
  while :; do
    heavy_clear_stale
    # a waiter whose queue entry is gone would wait forever (a live team's observer, pass 64): stop and say so
    [ -e "$HV_ME" ] || { HV_ME=""; die "your place in the heavy queue was removed (by a stale-lock cleanup or by hand); nothing ran. Run the command again."; }
    touch -c "$HV_ME" 2>/dev/null || true
    # after a sleep of the machine every waiter looks quiet: 15 s, more than the longest poll, for the others to be seen again. The time is read after the order
    first=$(heavy_next); woke=$(($(date +%s) - polled)); polled=$((polled + woke))
    [ "$woke" -le "$HEAVY_WOKE" ] && [ "$grace" -le $((polled + 15)) ] || grace=$((polled + 15))   # never more than 15 s away, also when the clock goes back
    if [ "$polled" -ge "$grace" ] && [ "$first" = "$(basename "$HV_ME")" ] && ln -s "$HV_VAL" "$HV_LOCK" 2>/dev/null; then break; fi
    [ "$waited" = 1 ] || { say "squad heavy: waiting ($(heavy_status | tr '\n' ' '))"; waited=1; log_event "$seat" "$task" HEAVY_WAIT "$(heavy_status | tr '\n' ' ')"; }
    sleep "$HEAVY_POLL"
    HV_VAL="$(heavy_me "$seat"):$$:$(date +%s):$budget"
  done
  rm -f "$HV_ME"; HV_ME=""
  [ "$waited" = 0 ] || wsecs=$(( $(date +%s) - wait0 ))   # the wait is on record (ticket 026)
  if [ "${S_ROLE[$si]}" != dev ] && [ -z "$crec" ]; then   # the commit the command really sees, read after the wait
    full=$(git -C "$run_dir" rev-parse HEAD 2>/dev/null || echo "?"); sha=${full:0:7}
  fi
  if [ -n "$crec" ]; then   # under the lock: a second candidate run cannot change these files mid-run
    dirty=$(wt_changes "$wt")
    [ -z "$dirty" ] || { printf '%s\n' "$dirty" | head -10 >&2; die "the tester's worktree ($wt) has uncommitted changes (above): commit or clean it before a candidate run."; }
    git -C "$wt" checkout -q --detach "$csha" || die "git could not check out $task in $wt."
    sha=$(git -C "$wt" rev-parse --short HEAD); full=$(git -C "$wt" rev-parse HEAD)
  fi
  # a dev's run happens in a snapshot of the commit, so the dev can keep working while it runs;
  # prepared under the lock, so a second run of the same seat cannot reset it mid-run
  if [ "${S_ROLE[$si]}" = dev ]; then
    local snap rel
    snap=$(HV_LIMIT=$limit prepare_snapshot "$seat" "$sha") || die "could not prepare the snapshot of $sha for $seat (log: .team/heavy/$seat.setup.log)."
    # a setup that took the whole limit may have lost the lock to the stale cleanup: never run without it
    [ "$(heavy_owner)" = "$HV_VAL" ] || die "the heavy lock was taken from this run during the snapshot setup; nothing ran."
    rel=""
    case "$run_dir/" in "$(cd "$wt" && pwd -P)"/*) rel=${run_dir#"$(cd "$wt" && pwd -P)"} ;; esac
    run_dir="$snap$rel"
    [ -d "$run_dir" ] || run_dir=$snap
    snap_name=${snap#"$WT_ROOT"/}
  fi
  local stopped="" step=0 worst=0 rcs="" changed=0 retried=0 flakes="" ldir="" failed=""
  if [ -n "$crec" ]; then   # a candidate keeps each step's output beside its receipt (ticket 026); a new run starts clean
    ldir="$TEAM_DIR/receipts/$task"; [ -d "$ldir" ] || rm -f "$ldir"
    mkdir -p "$ldir"; rm -f "$ldir"/step-*.log "$ldir/receipt"
  fi
  while :; do
    printf '@%s (%s min): %s\n' "$sha" "$minutes" "${cmdv[*]}" >"$HEAVY_DIR/lock.cmd"
    start=$(date +%s)
    log_event "$seat" "$task" HEAVY_START "sha=$full limit=${minutes}m${wsecs:+ waited=${wsecs}s}${shard:+ sample=$shard}${snap_name:+ in=$snap_name}${batch:+ step=$((step + 1))/$nsteps} ${cmdv[*]}"
    wsecs=""   # the wait belongs to the first start of the run
    rm -f "$HEAVY_DIR/stopped.$$"
    HV_LOG="$HEAVY_DIR/run.$$.log"; : >"$HV_LOG"; HV_POS=0
    ( export SQUAD_SHARD="$shard"; run_in_group "$run_dir" "${cmdv[@]}" ) >"$HV_LOG" 2>&1 & HV_CPID=$!
    HV_PGID=$HV_CPID
    printf '%s %s\n' "$HV_CPID" "$(proc_start "$HV_CPID")" >"$HEAVY_DIR/lock.pgid"
    ( sleep "$limit"; : >"$HEAVY_DIR/stopped.$$"
      echo "squad heavy: stopped after $minutes min (heavy_timeout${HEAVY_TIMEOUT_DEV:+ / heavy_timeout_dev} in team.conf, or --limit)" >&2
      stop_tree "$HV_CPID" ) &
    HV_WPID=$!
    disown "$HV_WPID" 2>/dev/null || true   # no "Killed" job notice in the caller's output when it is stopped
    heavy_watch "$seat" "$task" "$HV_LOG"
    rc=0; wait "$HV_CPID" || rc=$?
    HV_CPID=""
    kill_tree "$HV_WPID" KILL; HV_WPID=""   # this step's limit timer ends with it (its sleep too: it holds the output open)
    # the leader ended; anything left in its group (a child that ignored TERM, a stray background job)
    # ends too, and only then the last output is read, so nothing it writes on the way out is lost
    if group_alive "$HV_PGID"; then stop_group "$HV_PGID"; fi
    heavy_stream "$HV_LOG" || true
    if [ -n "$ldir" ]; then mv "$HV_LOG" "$ldir/step-$((step + 1)).log"; HV_LOG=""; else rm -f "$HV_LOG"; fi
    # a run that was stopped never counts as passed, whatever its exit code
    stopped=""; [ $(( $(date +%s) - start )) -lt "$limit" ] || stopped=" stopped=limit"
    if [ -f "$HEAVY_DIR/stopped.$$" ] || [ -n "$stopped" ]; then rc=124; fi
    rm -f "$HEAVY_DIR/stopped.$$"
    log_event "$seat" "$task" HEAVY_END "rc=$rc $(( ($(date +%s) - start + 30) / 60 ))m${batch:+ step=$((step + 1))/$nsteps}$stopped"
    # a candidate step leaves its commit as it found it: a check that edits a tracked file proves nothing
    if [ -n "$crec" ] && { [ "$(git -C "$wt" rev-parse HEAD)" != "$full" ] || [ -n "$(wt_changes "$wt")" ]; }; then changed=1; fi
    # the flake rule (ticket 026): a failed batch step runs once more alone; a pass then is a flake, on record.
    # A stopped step (124) is not run again: it ends the batch.
    if [ -n "$batch" ] && [ "$FLAKE_RERUN" = 1 ] && [ "$retried" = 0 ] && [ "$rc" != 0 ] && [ "$rc" != 124 ]; then
      retried=$rc
      [ -z "$ldir" ] || mv "$ldir/step-$((step + 1)).log" "$ldir/step-$((step + 1)).first.log"
      say "squad heavy: step $((step + 1))/$nsteps failed (exit $rc); it runs once more alone (flake_rerun)."
      continue
    fi
    if [ "$retried" != 0 ] && [ "$rc" = 0 ]; then
      flakes="$flakes $((step + 1))"
      log_event "$seat" "$task" FLAKE "step=$((step + 1))/$nsteps rc=$retried then rc=0: ${batchv[$step]}"
      printf '%s %s %s step=%s/%s sha=%s rc=%s then rc=0: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$seat" "$task" "$((step + 1))" "$nsteps" "$full" "$retried" "${batchv[$step]}" >>"$TEAM_DIR/flakes.log"
    fi
    retried=0
    [ "$rc" = 0 ] || [ "$worst" != 0 ] || worst=$rc
    step=$((step + 1)); rcs="$rcs step$step=$rc"
    [ "$rc" = 0 ] || failed="$failed${failed:+$'\n'}failed=step$step rc=$rc log=step-$step.log"   # ticket 028: the receipt names each failed step
    [ -n "$batch" ] && [ "$step" -lt "$nsteps" ] || break
    [ "$rc" != 124 ] || break   # a hung or timed-out step ends the batch: the lock goes to the next in line
    cmdv=(bash -o pipefail -c "${batchv[$step]}")
  done
  if [ -n "$crec" ]; then   # the runner's receipt: written by this run, never by the seat that reports PASS
    if [ "$changed" = 0 ] && [ "$(git -C "$wt" rev-parse HEAD)" = "$full" ] && [ -z "$(wt_changes "$wt")" ] && [ "$(plan_hash "$crec" 2>/dev/null)" = "$cbuild" ]; then
      { echo "build=$cbuild"; echo "sha=$full"; echo "checks=$cchecks"; echo "steps=$step"; printf '%s\n' $rcs; echo "flakes=${flakes# }"; [ -z "$failed" ] || printf '%s\n' "$failed"; } >"$ldir/receipt.tmp" \
        && mv "$ldir/receipt.tmp" "$ldir/receipt"
    else
      say "squad heavy: the tester's worktree or $task's build changed during the run; no receipt for $task." >&2; [ "$worst" != 0 ] || worst=1
    fi
  fi
  rm -f "$bsnap"
  heavy_release
  return "$worst"
}

HV_ME="" HV_LOCK="" HV_VAL="" HV_CPID="" HV_WPID="" HV_PGID="" HV_LOG="" HV_POS=0

heavy_stream() { # <log>: print what the run wrote since the last call
  local size
  size=$(wc -c <"$1" 2>/dev/null | tr -d ' ') || return 0
  if [ "${size:-0}" -gt "$HV_POS" ]; then tail -c +$((HV_POS + 1)) "$1" | head -c $((size - HV_POS)); HV_POS=$size; return 0; fi
  return 1
}

tree_cpu() { # <pgid> <root pid> -> summed CPU seconds of the group and of every descendant of the root,
  # also those that moved to their own process group (a runner's workers): a quiet suite that computes is not hung
  local p
  p=$( { pgrep -g "$1" 2>/dev/null || true
         ps -A -o pid= -o ppid= 2>/dev/null | awk -v r="$2" '{ par[$1] = $2 } END { for (q in par) { x = q; d = 0; while (x in par && d < 64) { if (par[x] == r) { print q; break } x = par[x]; d++ } } }'
       } | sort -u | tr '\n' ',' | sed 's/,$//')
  [ -n "$p" ] || { echo 0; return 0; }
  { ps -o time= -p "$p" 2>/dev/null || true; } | awk '{ n = split($1, t, /[:-]/); s = 0; for (i = 1; i <= n; i++) s = s * 60 + t[i]; sum += s } END { printf "%.2f\n", sum }'
}

# While the run lives: stream its output, refresh the seat's heartbeat (a seat with a live run is
# busy, not stalled: Gas Town's Witness), and stop a run with no new output and no CPU time for
# heavy_silent_minutes as hung (CircleCI no_output_timeout, Travis: 10 min without output).
heavy_watch() { # <seat> <task> <log>
  local seat=$1 task=$2 log=$3 last tick=0 cpu prev="" silent
  silent=${SQUAD_SILENT_SECONDS:-$((HEAVY_SILENT_MINUTES * 60))}
  last=$(date +%s)
  mkdir -p "$TEAM_DIR/seats"
  while kill -0 "$HV_CPID" 2>/dev/null; do
    sleep "${SQUAD_WATCH_TICK:-1}"
    heavy_stream "$log" && last=$(date +%s)
    tick=$((tick + 1))
    if [ $((tick % 10)) = 1 ]; then
      date +%s >"$TEAM_DIR/seats/$seat.heartbeat"
      cpu=$(tree_cpu "$HV_PGID" "$HV_CPID" || echo "?")
      [ "$cpu" = "$prev" ] || { prev=$cpu; last=$(date +%s); }
    fi
    if [ "$silent" -gt 0 ] && [ $(( $(date +%s) - last )) -ge "$silent" ]; then
      echo "squad heavy: no output and no CPU time for $(( silent / 60 )) min $(( silent % 60 )) s: stopped as hung (heavy_silent_minutes)." >&2
      : >"$HEAVY_DIR/stopped.$$"
      log_event "$seat" "$task" HUNG "no output and no CPU for ${silent}s"
      stop_group "$HV_PGID"; stop_tree "$HV_CPID"
      break
    fi
  done
  rm -f "$TEAM_DIR/seats/$seat.heartbeat"
}

run_limited() { # <seconds> <dir> <command...>: in its own group, recorded for the stale cleanup, stopped at the limit
  local secs=$1 dir=$2 p k=0; shift 2
  ( run_in_group "$dir" "$@" ) & p=$!
  printf '%s %s\n' "$p" "$(proc_start "$p")" >"$HEAVY_DIR/lock.pgid"
  while kill -0 "$p" 2>/dev/null; do
    if [ "$k" -ge "$secs" ]; then stop_group "$p"; stop_tree "$p"; return 124; fi
    sleep 1; k=$((k + 1))
  done
  wait "$p"
}

stop_group() { # <pgid>: TERM, up to the grace, then KILL; returns once the group is empty
  local k=0
  kill -TERM -- "-$1" 2>/dev/null || true
  while group_alive "$1" && [ "$k" -lt "${SQUAD_STOP_GRACE:-10}" ]; do sleep 1; k=$((k + 1)); done
  group_alive "$1" && kill -KILL -- "-$1" 2>/dev/null
  return 0
}

# A dev's snapshot: <repo>-team/.runs/<seat>, a detached worktree moved to the commit under test
# (a dot folder: no seat name can collide with it).
# Ignored files (node_modules, caches) stay; the setup runs again only when a lockfile changed.
prepare_snapshot() { # <seat> <sha> -> path
  local seat=$1 sha=$2 snap="$WT_ROOT/.runs/$1" h old
  mkdir -p "$TEAM_DIR/heavy"
  if [ ! -d "$snap" ]; then
    mkdir -p "$WT_ROOT/.runs"
    git -C "$REPO" worktree add -q --detach "$snap" "$sha" >&2 || return 1
    rm -f "$TEAM_DIR/heavy/$seat.setup"   # a new snapshot has no dependencies yet
  else
    git -C "$snap" checkout -q --detach -f "$sha" >&2 && git -C "$snap" clean -qfd >&2 || return 1
  fi
  [ "$VERIFY_HOOK" = off ] && : >"$snap/.agents-verify-off"
  if [ -n "$SETUP_CMD" ]; then
    h=$( (cd "$snap" && cat package-lock.json pnpm-lock.yaml yarn.lock bun.lock bun.lockb uv.lock poetry.lock Gemfile.lock 2>/dev/null || true) | cksum)
    old=$(cat "$TEAM_DIR/heavy/$seat.setup" 2>/dev/null || true)
    if [ "$h" != "$old" ]; then
      say "squad heavy: running setup in ${snap#"$WT_ROOT"/} (log: .team/heavy/$seat.setup.log)" >&2
      run_limited "${HV_LIMIT:-1200}" "$snap" bash -c "$SETUP_CMD" >"$TEAM_DIR/heavy/$seat.setup.log" 2>&1 || return 1
      echo "$h" >"$TEAM_DIR/heavy/$seat.setup"
    fi
  fi
  echo "$snap"
}
heavy_release() { # globals: the trap runs after cmd_heavy's locals are gone
  [ -z "$HV_ME" ] || rm -f "$HV_ME"
  # stop the command and its children first: the lock is free only once nothing of the run is left
  [ -z "$HV_CPID" ] || stop_tree "$HV_CPID"
  [ -z "$HV_PGID" ] || ! group_alive "$HV_PGID" || stop_group "$HV_PGID"
  [ -z "$HV_WPID" ] || kill_tree "$HV_WPID" KILL
  if [ -n "$HV_LOCK" ] && [ "$(heavy_owner)" = "$HV_VAL" ]; then rm -f "$HV_LOCK" "$HEAVY_DIR/lock.cmd" "$HEAVY_DIR/lock.pgid"; fi
  HV_CPID="" HV_WPID="" HV_ME="" HV_PGID=""
  [ -z "$HV_LOG" ] || rm -f "$HV_LOG"
}
