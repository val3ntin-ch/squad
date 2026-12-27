#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-MIT
# squad - run a team of coding agents on a repository, inside herdr.
# https://herdr.dev is the terminal runtime; squad sets up the team on top of it.

set -euo pipefail
VERSION="0.9.2"

# ---- locate our own files (follow symlinks; works on macOS bash 3.2) ---------

self=${BASH_SOURCE[0]}
while [ -L "$self" ]; do
  dir=$(cd -P "$(dirname "$self")" && pwd)
  self=$(readlink "$self")
  case "$self" in /*) ;; *) self="$dir/$self" ;; esac
done
SQUAD_HOME=$(cd -P "$(dirname "$self")/.." && pwd)
TEMPLATES="$SQUAD_HOME/templates"
PRESETS="${SQUAD_PRESETS:-$SQUAD_HOME/presets}"  # SQUAD_PRESETS: another preset folder (tests)
# a release (ticket 040): <share>/<tag>/. Every path that squad gives away (seat settings, Codex rules, panes) is
# <share>/current/bin/squad, which stays; a team's own release is its pin, and any release hands the call to it.
RELEASE="" SHARE=""
release_pin() { # <repository> -> the path of its team's pin (outside the repository: a seat cannot write it)
  printf '%s/teams/%s-%s' "$SHARE" "$(basename "$1")" "$(printf '%s' "$1" | cksum | cut -d' ' -f1)"
}
if [ -f "$SQUAD_HOME/.tag" ]; then
  RELEASE=$SQUAD_HOME SHARE="${SQUAD_HOME%/*}"
  pin=$(git worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p' || true)
  if [ -n "$pin" ] && [ "${1:-}" != _load ]; then   # _load: squad upgrade asks a release that is not the pin yet
    pin=$(release_pin "$pin")
    if [ -x "$pin/bin/squad" ] && ! [ "$pin" -ef "$RELEASE" ]; then exec "$pin/bin/squad" "$@"; fi
  fi
  SQUAD_HOME="$SHARE/current"
fi
USER_CONF="${XDG_CONFIG_HOME:-$HOME/.config}/squad/team.conf"

ON_DIE=""   # a function that gets the reason of the next die, once (cmd_done: a refused PASS is an event)
die()  { printf 'squad: %s\n' "$*" >&2; local f=$ON_DIE; ON_DIE=""; [ -z "$f" ] || [ "$BASH_SUBSHELL" != 0 ] || "$f" "$*"; exit 1; }
say()  { printf '%s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required but not installed. $2"; }

usage() {
  cat <<EOF
squad $VERSION - a team of coding agents on your repository, inside herdr

Usage:
  squad new <dir> [--preset NAME]   create a new project with git and a team
  squad init [--preset NAME]        add a team to the current repository
  squad up [--fresh [seat...]]      start or resume the team in this repository's own herdr session
                                    (from any terminal; --fresh: new conversations, no resume;
                                    --fresh <seat>...: only those seats start fresh)
  squad brief                       start the lead again (and brief seats that need it)
  squad status                      show seats, agent states and the task table
  squad down                        stop the team (close its herdr workspace)
  squad clean                       remove the team's worktrees (clean ones only)
  squad config [--preset NAME]      create or show your personal default team
  squad update-conf                 add the settings and seats a new squad version needs to
                                    .team/team.conf (squad up and init do it; 'upgrade off' stops it)
  squad upgrade [<tag>]             run another release (the newest, or the named one: also the way back);
                                    in a repository with a team, its role files are written again
  squad version                     the release that runs
  squad doctor                      check that everything needed is installed
  squad presets                     list the built-in team presets
  squad permissions                 once per machine: Claude's usage status line, Codex's rules for squad's commands
  squad herdr <args>                herdr, bound to this team's session (used by agents)
  squad watch [--observe]           live board: usage, tasks, seats and their trouble (team tab);
                                    --observe also starts the observer's passes (observer tab)
  squad report [--live|--open]      the report page: decisions, observer, timeline, QA, cost
                                    (.team/report.html; --live is the report tab)
  squad usage                       one line of plan usage
  squad tokens                      tokens and model calls per seat and per task, from the agents' session files
  squad statusline                  Claude Code status line: shows and records Claude's usage
  squad done <seat> <task> <status> a worker tells the lead it finished (used by agents)
                                    (the tester, for a failed candidate: FAIL --task <ID> names the task that failed)
  squad git <args>                  git writes for agents (switch/add/commit/merge...; push only the integration branch; no force/delete)
  squad heavy <seat> [task] [--limit min] [--batch file] -- cmd   run a heavy command: one at a time,
                                    first a run that has waited 15 minutes, then the tester's, then first come first served (agents); --batch: a candidate's commands under one lock
  squad dispatch <seat> <task>      clear a seat, give it the task, confirm it started (the lead)
  squad queue <seat> [first <task>] the dispatches that wait for a seat; move one to the front (the lead)
  squad candidate CANDIDATE-<n> <task...>  build a candidate from the lead's approved task commits (the lead)
  squad candidate CANDIDATE-<m> --from CANDIDATE-<n> --without <task>   the tasks of a failed candidate without
                                    the task that failed, as the next candidate (the lead)
  squad merge CANDIDATE-<n>         the tested candidate becomes the integration branch, exactly (the lead)
  squad nightly                     the newest scheduled run of the full suite on GitHub (nightly_workflow in team.conf)
  squad notify "<where>" "<rule>"   tell the seats at work that a rule changed (the lead)
  squad consult "<question>" [f..]  an independent GPT brainstorm from official sources (the lead)
  squad plan "<goal>" [--feature]   the planner researches and proves the plan before any work
  squad timed <seconds> -- <cmd>    run a command and stop it after the seconds (a viewer or screenshot script)
  squad plan --check|--critique|--approve [F-n]   check it, let GPT critique it, approve it (the owner only)
  squad decisions [--check]         list the decisions; --check: every field filled
  squad metrics [--by release]      numbers per period from the event log (--since, --periods, --compare, --csv)
  squad defect <task> "<what>"      a defect found after the task was merged
  squad state <task>                where a task is, read from the event log; --check [log]: the events the table
                                    does not allow; --diagram: the table as a Mermaid diagram;
                                    --seats: each seat's state and for how long
  squad feedback "<text>"           your feedback after testing what can be seen: saved, logged, sent to the lead
  squad wait-owner "<what>"|--done  the team waits for you: you are told now and reminded; --done ends the wait (the lead)
  squad seen <task>                 a task's pending notices need no action: they are not sent again (the lead)

A team is defined in .team/team.conf. 'squad init' copies your personal
default ($USER_CONF) if it exists, otherwise the
'default' preset. Edit the file to change seats, agents or models.
EOF
}

kill_tree() { # <pid> [signal]: the process and everything it started
  local c sig=${2:-TERM}
  for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c" "$sig"; done
  kill "-$sig" "$1" 2>/dev/null || true
}

proc_start() { [ -n "${1:-}" ] || return 0; { LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2>/dev/null || true; } | tr -s ' ' | sed 's/^ //; s/ $//'; }
proc_id() { printf '%s-%s\n' "$1" "$(proc_start "$1" | cksum | cut -d' ' -f1)"; }   # <pid>: its number and its start, for a number that is used again
proc_runs() { # <proc_id>; with no start in one of the two (a sandbox has no ps: the checksum of nothing), the number decides
  local now e; now=$(proc_id "${1%%-*}")
  case "$1 $now" in *-4294967295*) ;; *) [ "$1" = "$now" ]; return ;; esac
  e=$(LC_ALL=C kill -0 "${1%%-*}" 2>&1) || case "$e" in *"No such process"*) return 1 ;; esac
}

# The lock is a symbolic link whose target is "<seat>:<pid>:<epoch>": ln -s
# creates it and names its owner in one atomic step, and fails if it exists.
MACHINE_ID=""
machine_id() { # "<machine> <boot>": not the network name, which changes with the network (macOS)
  if [ -z "$MACHINE_ID" ]; then
    local m b
    m=$(cat /etc/machine-id 2>/dev/null || ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/ { print $4 }') || true
    b=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.bootsessionuuid 2>/dev/null) || true
    MACHINE_ID="${m:-$(uname -n)} ${b:--}"
  fi
  printf '%s\n' "$MACHINE_ID"
}

mutex_dead() { # <path> -> the claim, when it is left over: its process is gone or from before a restart (this machine), or it has no owner (an older squad) and is older than a minute
  local c="" pid machine boot me
  if [ ! -d "$1" ]; then c=$(cat "$1" 2>/dev/null) || return 1; fi
  read -r pid machine boot _ <<<"$c" || true
  if [[ "${pid:-}" =~ ^[0-9]+$ ]] && [ -n "${boot:-}" ]; then
    me=$(machine_id); [ "$machine" = "${me% *}" ] || return 1
    # only "no such process" says gone: a sandbox refuses the look at a process that lives
    # another boot says gone only when both are known: a Codex sandbox on macOS cannot read it ("-")
    case "$boot:${me#* }" in -:*|*:-) false ;; *) [ "$boot" != "${me#* }" ] ;; esac || { ! me=$(LC_ALL=C kill -0 "$pid" 2>&1) && case "$me" in *"No such process"*) true ;; *) false ;; esac; } || return 1
  else [ -n "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ] || return 1; fi
  printf '%s.' "$c"
}

mutex() { # <path>: a short critical section, ended with rm -f <path>
  # bounded (about 2 min): a folder that cannot be written, or an owner that stays, fails, never hangs
  # The claim is a file that bash itself makes in one step (set -C: a new file, or a failure), not mkdir: the mkdir of
  # uutils 0.2.2 to 0.10.0 answers "made" for a folder that another caller made in between, so two callers held the
  # mutex. A folder at the path (the mutex of an older squad on this machine) is a held mutex here too.
  # It names its owner (ticket 031): "<process> <machine> <boot> <a number of its own>". A left-over claim is removed under <path>.break,
  # and only when it is still the claim that was read: a waiter that was slow never removes the next owner's claim.
  local m=$1 tries=0 max=${SQUAD_MUTEX_TRIES:-600} me dead
  me=$(exec sh -c 'echo "$PPID"')   # not $$: in a background subshell that is the shell that started it
  machine_id >/dev/null   # keeps it for the loop
  until ( set -C; printf '%s %s %s\n' "$me" "$MACHINE_ID" "$RANDOM$RANDOM" >"$m" ) 2>/dev/null; do
    if dead=$(mutex_dead "$m") && ( set -C; : >"$m.break" ) 2>/dev/null; then
      [ "$(mutex_dead "$m")" != "$dead" ] || rmdir "$m" 2>/dev/null || rm -f "$m" 2>/dev/null || true
      rm -f "$m.break"
    fi
    tries=$((tries + 1))
    [ "$tries" -lt "$max" ] || die "cannot create the lock $m ($(if [ -e "$m.break" ]; then echo "a removal of it stopped halfway: delete $m.break"; else read -r me dead _ <"$m" && echo "held by process $me; if that process is gone, delete $m"; fi 2>/dev/null || echo "is its folder writable?"))."
    sleep 0.2
  done
}

fmt_hm() { [ "$1" != 0 ] || { echo "?"; return; }; date -r "$1" '+%H:%M' 2>/dev/null || date -d "@$1" '+%H:%M' 2>/dev/null || echo "?"; }

day_epoch() { # <YYYY-MM-DD HH:MM:SS> -> that local time as an epoch
  date -j -f '%Y-%m-%d %H:%M:%S' "$1" +%s 2>/dev/null || date -d "$1" +%s 2>/dev/null
}

open_url() { if command -v open >/dev/null 2>&1; then open "$1"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1"; fi; }

clip() { local LC_ALL=en_US.UTF-8 x=$2; printf '%s' "${x:0:$1}"; }   # <n> <text>: its first n characters (never half a letter)

ago_min() { # <"YYYY-MM-DD HH:MM:SS"> -> minutes since, as "12m" or "3h05"
  local t m; [ -n "$1" ] || return 0
  t=$(date -j -f '%Y-%m-%d %H:%M:%S' "$1" +%s 2>/dev/null || date -d "$1" +%s 2>/dev/null) || return 0
  m=$(( ($(date +%s) - t) / 60 )); [ "$m" -ge 0 ] || m=0
  if [ "$m" -lt 60 ]; then printf '%dm' "$m"; else printf '%dh%02d' $((m / 60)) $((m % 60)); fi
}

# A state file is written whole (a hidden temp file, then mv), so a reader never sees half of it; a number is
# read with a default, so a missing, empty or damaged file never stops the watch on an arithmetic error.
# The temp file has a name that nobody knows before, and perl makes it new (O_EXCL) and renames over a link: what a seat put at either place is not opened or followed.
soon() { # <command...> -> its exit code; it is killed after 2 seconds, for an open of a pipe waits for ever
  ( "$@" & c=$!; ( sleep 2; kill -9 "$c" ) >/dev/null & k=$!; r=0; wait "$c" || r=$?; kill "$k" || true; exit "$r" ) 2>/dev/null
}
put() { # <file> <line...>
  local f=$1 t; shift; t="$(dirname "$f")/.tmp"
  if ! command -v perl >/dev/null 2>&1; then   # the same: mktemp only makes the name, set -C opens it new (but also a pipe or a device: so -f), and mv follows no link (GNU -T, BSD -h)
    { [ ! -d "$f" ] || [ -L "$f" ]; } && t=$(mktemp -u "$t.XXXXXXXX") || return 1
    fresh() { set -C; exec 3>"$t" && [ -f /dev/fd/3 ] || exit 1; printf '%s\n' "$@" >&3 || { rm -f "$t"; exit 1; }; }   # when the open fails, what stands there is not ours
    soon fresh "$@" || { echo "squad: cannot write $f" >&2; return 1; }
    mv -fT "$t" "$f" 2>/dev/null || mv -fh "$t" "$f" 2>/dev/null || { rm -f "$t"; return 1; }; return 0
  fi
  LC_ALL=C perl -MFcntl -e 'my ($h, $f, $t) = (undef, splice @ARGV, 0, 2); $t .= "." . int(rand(1e12));
    sysopen($h, $t, O_WRONLY | O_CREAT | O_EXCL, 0666) && print($h map { "$_\n" } @ARGV) && close($h) && rename($t, $f) or do { print STDERR "squad: cannot write $f: $!\n"; unlink $t; exit 1 }' -- "$f" "$t" "$@"
}
plain() { # <file> -> its text, or nothing when it is no plain file. With perl: one open that follows no link, waits for no pipe and makes no file: a seat can swap it after a look
  if ! command -v perl >/dev/null 2>&1; then   # two steps here, so what comes between them can be a pipe
    [ -f "$1" ] && [ ! -L "$1" ] || return 0
    soon cat "$1" || true; return 0
  fi
  LC_ALL=C perl -MFcntl -e 'my $h; sysopen($h, $ARGV[0], O_RDONLY | O_NONBLOCK | O_NOFOLLOW) && -f $h or exit; print while <$h>' -- "$1"
}
# In $(( )) bash runs a command that stands in an array index, and a sandboxed seat can write the team's folder.
digits() { local _v; for _v; do [[ "${!_v:-}" =~ ^(0|[1-9][0-9]{0,17})$ ]] || printf -v "$_v" 0; done; }   # <variable...>: what is no plain number becomes 0; before each $(( )) with a text from a file
past() { local _t _n; _n=$(($(date +%s) + 60)); digits "$@"; for _t; do [ "${!_t}" -le "$_n" ] || printf -v "$_t" 0; done; }   # <variable...>: digits, for the time of something that was: one ahead of the clock would never be over, so it is 0
num_in() { local x=""; { read -r x _ <"$1"; } 2>/dev/null || true; digits x; echo "$x"; }   # <file> -> the number that starts it, or 0
time_in() { local at; at=$(num_in "$1"); past at; echo "$at"; }   # <file> -> the time that starts it, or 0
sq_quote() { printf "'%s'" "$(printf '%s' "$SQUAD_HOME/bin/squad" | sed "s/'/'\\\\''/g")"; }   # this program as one word of a shell command
squad_cmd() { case "$SQUAD_HOME" in *[!A-Za-z0-9_./@%+,:=-]*) sq_quote ;; *) printf '%s' "$SQUAD_HOME/bin/squad" ;; esac; }   # the same, quoted only when it needs it
str_esc() { sed 's/[\\"]/\\&/g'; }   # stdin as the inside of a "..." of TOML or of a Codex rule
detached() { ( "$@" ) >/dev/null 2>&1 </dev/null & disown $! 2>/dev/null || true; }   # <command...>: started, not waited for (a hook returns at once)
