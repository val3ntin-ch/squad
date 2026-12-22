
# ==== git: the repository and its worktrees ===========================================================

# ---- repository --------------------------------------------------------------

REPO="" TEAM_DIR="" WT_ROOT="" GIT_COMMON=""
find_repo() {
  need git ""
  git rev-parse --git-dir >/dev/null 2>&1 || die "not inside a git repository. Use 'squad new <dir>' to start a project."
  # The main checkout, even when called from one of the team's worktrees.
  REPO=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
  [ -n "$REPO" ] || die "could not find the repository root."
  TEAM_DIR="$REPO/.team"
  WT_ROOT="${REPO}-team"
  GIT_COMMON=$(cd "$REPO" && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) \
    || GIT_COMMON="$REPO/.git"  # git < 2.31
  runtime_guard
}

# The program that runs a team (ticket 048, decision 3): .team/.runtime, a symbolic link whose target names it. No link:
# a team of bash. squad-ts: a team of squad-ts, which bash reads (state, status, doctor) and never changes
# (tokens keeps a cache in the team, metrics --csv writes a file). Anything else (another target, a plain file): bash changes nothing either. The link is read, not followed.
runtime_guard() {
  local m="$TEAM_DIR/.runtime" o
  [ -L "$m" ] || [ -e "$m" ] || return 0
  case "${cmd:-}" in state|status|doctor) return 0 ;; esac
  o=$(readlink "$m" 2>/dev/null) || o=""
  [ -L "$m" ] && [ "$o" = squad-ts ] && die "this team runs on squad-ts: run its commands with squad-ts. squad changes only a team that squad started."
  die "this team's mark $m names no program that squad knows: squad changes nothing here."
}

reassign_commit() { # <seat> <task>: log the move that --reassign asked for, once, when the dispatch is accepted
  [ -z "$REASSIGN_FROM" ] || log_event "$LEAD" "$2" REASSIGNED "$REASSIGN_FROM -> $1"
  REASSIGN_FROM=""
}

wt_changes() { # <worktree>: its staged, unstaged and untracked changes; a status git cannot read counts as a change
  local o; o=$(git -C "$1" status --porcelain --untracked-files=all 2>/dev/null) || { echo "(git status failed)"; return 0; }
  printf '%s\n' "$o" | grep -v ' \.agents-verify-off$' | grep . || true
}

# squad git <subcommand> <args> — the git writes a team needs, for Codex seats.
# Codex's workspace-write sandbox keeps .git read-only by design (also the git
# dir a worktree points to), so switch/add/commit/merge fail inside it. This
# command, allowed by one Codex rule, runs only those writes, only inside a
# squad team; it pushes only the integration branch and never forces or deletes.
git_forbids() { # <subcommand> <args...>: true when an option forces, deletes, renames or runs a command, also joined (-Df) or cut (--forc)
  local sub=$1 a c vals="" bad; shift
  case "$sub" in   # vals: the letters whose value can be in the same word (-cfix)
    add) bad=f ;; rebase) bad=fx vals=sXCS ;; switch) bad=fC vals=c ;; branch) bad=fdDmMC vals=u ;; stash) bad="" ;;
    *) return 1 ;;   # commit, merge and restore have no such option (stash clear and export: cmd_git), and a message may start with -f
  esac
  # every word with a - is read as an option, also after a -- and where git takes it as a value: which of them git reads as
  # options depends on all the words before, and a wrong guess lets a forced command through (use --sort=-key, ./-file)
  for a in "$@"; do
    case "$sub:$a" in
      *:--fo|*:--for|*:--forc|*:--force*|rebase:--ex*|rebase:--no-ff|rebase:--u*|switch:--di*|branch:--d|branch:--de*|branch:--mo*|stash:--ou*) return 0 ;;
      *:--*) ;;
      *:-?*) a=${a#-}
        while [ -n "$a" ]; do
          c=${a%"${a#?}"}; a=${a#?}
          case "$bad" in *"$c"*) return 0 ;; esac
          case "$vals" in *"$c"*) break ;; esac
        done ;;
    esac
  done
  return 1
}
cmd_git() {
  find_repo
  [ -f "$TEAM_DIR/team.conf" ] || die "squad git only runs inside a repository with a squad team."
  local here; here=$(pwd -P)
  case "$here/" in "$REPO"/*|"$WT_ROOT"/*) ;; *) die "squad git only runs inside the team's repository or worktrees." ;; esac
  case "${1:-}" in
    switch|add|commit|merge|rebase|restore|stash) ;;
    push) # ticket 022: only the integration branch, only to origin, no arguments
      load_conf
      [ $# -eq 1 ] || die "squad git push takes no arguments: it pushes $TEAM_BASE to origin."
      case "$TEAM_BASE" in main|master|production|prod) die "squad git push: the team's base is $TEAM_BASE; main and production stay the owner's." ;; esac
      [ "$(git symbolic-ref -q --short HEAD)" = "$TEAM_BASE" ] || die "squad git push: only $TEAM_BASE is pushed (run it in the integration worktree). main and production stay the owner's."
      exec git push --no-follow-tags origin "refs/heads/$TEAM_BASE:refs/heads/$TEAM_BASE" ;;
    branch) ! git_forbids "$@" || die "squad git branch: deleting, renaming or forcing branches is not allowed." ;;
    *) die "squad git: '${1:-}' is not allowed. Allowed: switch add commit merge rebase restore stash branch push. Read-only git (status, diff, log, show) runs as plain git." ;;
  esac
  case "$1 ${2:-}" in
    "stash clear") die "squad git: stash clear is not allowed: every worktree of the repository shares the stash." ;;
    "stash export") die "squad git: stash export is not allowed: it can overwrite a branch." ;;
  esac
  ! git_forbids "$@" || die "squad git: forcing is not allowed, nor a rebase that runs a command (--exec) or moves other branches (--update-refs), nor a stash that writes a file (--output)."
  exec git "$@"
}

# The install command a fresh worktree needs, from the lockfile in the repo.
detect_setup() {
  local r=$REPO
  if   [ -f "$r/pnpm-lock.yaml" ]; then echo "pnpm install --frozen-lockfile"
  elif [ -f "$r/yarn.lock" ] && [ -f "$r/.yarnrc.yml" ]; then echo "yarn install --immutable"
  elif [ -f "$r/yarn.lock" ]; then echo "yarn install --frozen-lockfile"
  elif [ -f "$r/package-lock.json" ]; then echo "npm ci"
  elif [ -f "$r/bun.lock" ] || [ -f "$r/bun.lockb" ]; then echo "bun install --frozen-lockfile"
  elif [ -f "$r/uv.lock" ]; then echo "uv sync"
  elif [ -f "$r/poetry.lock" ]; then echo "poetry install"
  elif [ -f "$r/Gemfile.lock" ]; then echo "bundle install"
  fi
}

setup_worktree() {
  [ -n "$SETUP_CMD" ] || return 0
  local m="$TEAM_DIR/.setup/${1##*/}"   # there until the setup has ended well: the next 'squad up' runs it again
  mkdir -p "$TEAM_DIR/.setup"; : >"$m"
  say "  running setup in ${1#"$WT_ROOT"/}"
  ( cd "$1" && eval "$SETUP_CMD" ) || die "the setup command failed in $1: squad up runs it again"
  rm -f "$m"
}
