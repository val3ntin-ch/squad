#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-MIT
# Install squad for the current user, from a clone of the repository:
#   ./install.sh [<tag>]   a release (the newest, or the named tag) into its own folder: the release of new teams
#   ./install.sh --link    ~/.local/bin/squad runs this checkout: every change of it at once (for work on squad itself)
# A running team keeps its release; it moves to another one with 'squad upgrade [<tag>]'.
set -euo pipefail

here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
bindir="${SQUAD_BIN_DIR:-$HOME/.local/bin}"
share="${XDG_DATA_HOME:-$HOME/.local/share}/squad"
mkdir -p "$bindir"

if [ "${1:-}" = --link ]; then
  chmod +x "$here/bin/squad"
  ln -sf "$here/bin/squad" "$bindir/squad"
  echo "Linked $bindir/squad -> $here/bin/squad"
else
  url=$(git -C "$here" remote get-url origin 2>/dev/null) || url=$here
  case "$url" in /*|*:*) ;; *) url=$(cd "$here" && cd "$url" && pwd) ;; esac
  if [ -e "$share/.git" ]; then echo "install.sh: $share is a clone of a repository, not squad's folder of releases. If nothing uses it, move it away; then run this again." >&2; exit 1; fi
  mkdir -p "$share"
  # one folder of releases has one origin: a tag of another repository with the same name is another program
  if [ -d "$share/repo.git" ]; then
    old=$(git -C "$share/repo.git" remote get-url origin 2>/dev/null || true)
    if [ "$old" != "$url" ]; then echo "install.sh: the releases in $share come from $old, and this checkout from $url. Install from a checkout of $old, or move $share away." >&2; exit 1; fi
  else git clone -q --bare "$url" "$share/repo.git"; fi
  "$here/bin/squad" _install-release "$share" "${1:-}"
  ln -sf "$share/current/bin/squad" "$bindir/squad"
  echo "Linked $bindir/squad -> $share/current/bin/squad (release for new teams: $(cat "$share/current/.tag"))"
  echo "A team keeps its release until 'squad upgrade' in its repository. If squad ran from a checkout before: run 'squad permissions'"
  echo "(and 'squad ui-setup' if you use it), then 'squad down' and 'squad up' in each team: their paths name the checkout."
fi

case ":$PATH:" in
  *":$bindir:"*) ;;
  *) echo "Add $bindir to your PATH, for example:"
     echo "  echo 'export PATH=\"$bindir:\$PATH\"' >> ~/.zshrc" ;;
esac

echo "Next: 'squad doctor' to check requirements, 'squad config' to set your default team."
