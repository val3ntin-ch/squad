#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-MIT
# Install squad for the current user, from a clone of the repository:
#   ./install.sh [<tag>]   a release (the newest, or the named tag) into its own folder; ~/.local/bin/squad runs it
#   ./install.sh --link    ~/.local/bin/squad runs this checkout: every change of it at once (for work on squad itself)
# A team moves to another release with 'squad upgrade [<tag>]'.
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
  mkdir -p "$share"
  if [ -d "$share/repo.git" ]; then git -C "$share/repo.git" remote set-url origin "$url"
  else git clone -q --bare "$url" "$share/repo.git"; fi
  "$here/bin/squad" _install-release "$share" "${1:-}"
  ln -sf "$share/current/bin/squad" "$bindir/squad"
  echo "Linked $bindir/squad -> $share/current/bin/squad ($("$bindir/squad" version))"
fi

case ":$PATH:" in
  *":$bindir:"*) ;;
  *) echo "Add $bindir to your PATH, for example:"
     echo "  echo 'export PATH=\"$bindir:\$PATH\"' >> ~/.zshrc" ;;
esac

echo "Next: 'squad doctor' to check requirements, 'squad config' to set your default team."
