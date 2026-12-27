
# ==== release: install, upgrade =======================================================================

# ---- releases (ticket 040) -----------------------------------------------------------
# <share>/repo.git has the tags, <share>/<tag> is one release and never changes, <share>/current links to the one that runs.

release_fetch() { # <share>: only release tags; an installed release never changes, whatever its tag does later
  mutex "$1/.install.lock"   # two fetches at once in one repository: git refuses the second one when both write a ref
  git -C "$1/repo.git" fetch -q --prune --no-tags origin '+refs/tags/v*:refs/tags/v*' >&2 || { rm -f "$1/.install.lock"; die "could not read the releases (see the message above)."; }
  rm -f "$1/.install.lock"
}

release_install() { # <share> <tag, or empty for the newest> -> the tag, its folder in place; nothing is switched yet
  local share=$1 tag=$2 new
  if [ -z "$tag" ]; then
    release_fetch "$share"
    tag=$(git -C "$share/repo.git" tag -l 'v*' --sort=-v:refname | awk '/^v[0-9]+(\.[0-9]+)*$/ && !n++')
    [ -n "$tag" ] || die "this repository has no release tag (v1.2.3) yet. To run the checkout itself: install.sh --link"
  fi
  [[ "$tag" =~ ^v[0-9][0-9A-Za-z.-]*$ ]] || die "'$tag' is not a release tag (v1.2.3)."
  if [ ! -f "$share/$tag/.tag" ]; then
    git -C "$share/repo.git" rev-parse -q --verify "refs/tags/$tag" >/dev/null || release_fetch "$share"
    git -C "$share/repo.git" rev-parse -q --verify "refs/tags/$tag" >/dev/null || die "there is no release $tag."
    mutex "$share/.install.lock"   # before the folder is made: an install that does not get it leaves nothing
    if [ -f "$share/$tag/.tag" ]; then rm -f "$share/.install.lock"; printf '%s\n' "$tag"; return 0; fi   # another install made it while this one waited
    new=$(mktemp -d "$share/.new.XXXXXX") || { rm -f "$share/.install.lock"; die "could not write in $share."; }
    git -C "$share/repo.git" archive "refs/tags/$tag" | tar -x -C "$new" && bash -n "$new/bin/squad" && chmod 755 "$new" "$new/bin/squad" \
      && printf '%s\n' "$tag" >"$new/.tag" || { rm -rf "$new"; rm -f "$share/.install.lock"; die "release $tag is not complete: nothing is changed."; }
    # BSD mv moves a folder into an existing one: the look and the rename are one step (the lock)
    if [ -e "$share/$tag" ]; then rm -rf "$new"; else mv "$new" "$share/$tag" || rm -rf "$new"; fi   # there already: another install of this tag was first
    rm -f "$share/.install.lock"
    [ -f "$share/$tag/.tag" ] || die "$share/$tag is not a whole release: move it away, then run this again."
  fi
  printf '%s\n' "$tag"
}

release_use() { # <share> <tag> <link>: the link moves in one step (GNU mv -T, BSD mv -h)
  local n="$1/.link.$$"
  ln -s "$1/$2" "$n" && { mv -fT "$n" "$3" 2>/dev/null || mv -fh "$n" "$3" 2>/dev/null; } || { rm -f "$n"; die "could not switch to $2."; }
}

release_pin_here() { # <tag, or empty: the running release, when the team has no pin yet>: this team runs that release from now on
  [ -n "$RELEASE" ] || return 0   # a checkout
  if [ -z "${1:-}" ]; then [ ! -L "$(release_pin "$REPO")" ] || return 0; set -- "$(cat "$RELEASE/.tag")"; fi
  mkdir -p "$SHARE/teams"; release_use "$SHARE" "$1" "$(release_pin "$REPO")"
}

cmd_install_release() { # <share> [<tag>]: install.sh: the release of new teams; a team that has a pin keeps its release
  local tag; tag=$(release_install "$1" "${2:-}"); release_use "$1" "$tag" "$1/current"
}

cmd_upgrade() { # squad upgrade [<tag>]: this team runs that release; its running 'squad watch' starts again on it
  [ $# -le 1 ] || die "usage: squad upgrade [<tag>]"
  [ -z "${TEAM_ROLE:-}" ] || die "only $OWNER_NAME changes the squad that runs (an agent's pane cannot)."
  [ -n "$RELEASE" ] || die "this squad is a checkout, not a release. Install one first: $SQUAD_HOME/install.sh"
  find_repo; [ -f "$TEAM_DIR/team.conf" ] || die "no team here. To change the release of new teams: install.sh [<tag>]"
  local from to; from=$(cat "$RELEASE/.tag"); to=$(release_install "$SHARE" "${1:-}")
  "$SHARE/$to/bin/squad" _load || die "release $to cannot read this team's team.conf (see above): nothing is changed."
  release_pin_here "$to"
  [ "$from" = "$to" ] || log_event squad - UPGRADE "from=$from to=$to"
  say "This team runs squad $to now (before: $from). To go back: squad upgrade $from"
  exec "$SHARE/$to/bin/squad" _render
}

cmd_render() { # the role files of this release, for a running team
  find_repo; load_conf; render_team_files; write_roster
  local i n; n=$(seat_count); for ((i = 0; i < n; i++)); do [ ! -f "$TEAM_DIR/seats/${S_NAME[$i]}.md" ] || write_seat_file "$i" >/dev/null; done
  say "  updated  .team/PROTOCOL.md, .team/roles/, .team/tasks/_TEMPLATE.md and the seats' instruction files"
  codex_note
}
