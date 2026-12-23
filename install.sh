#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-MIT
# Install squad for the current user, from a clone of the repository:
#   ./install.sh [<tag>]   a release (the newest, or the named tag) into its own folder: the release of new teams
#   ./install.sh --link    ~/.local/bin/squad runs this checkout: every change of it at once (for work on squad itself);
#                          squad-ts runs what was built here last: after a pull, run this again
# A running team keeps its release; it moves to another one with 'squad upgrade [<tag>]'.
set -euo pipefail

here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
bindir="${SQUAD_BIN_DIR:-$HOME/.local/bin}"
share="${XDG_DATA_HOME:-$HOME/.local/share}/squad"
mkdir -p "$bindir"

# squad-ts (ticket 048): the TypeScript squad next to bash's, from a checkout (--link), built in <root>/ts and run by the
# node that built it (its real path: a node on PATH can be a shell's temporary folder); built again when its
# package-lock.json changed. A root with no ts/ has none; no Node 24: bash's alone. Not from a release: squad-ts has no
# team pin yet (ticket 040), so a team's hooks would follow each new release.
install_ts() { # <root>
  local root=$1 node
  quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
  no_ts() { # a launcher of this checkout that still runs stays; another one goes
    if grep -qF "$(quote "$root/ts/dist/squad-ts.mjs")" "$bindir/squad-ts" 2>/dev/null && "$bindir/squad-ts" version >/dev/null 2>&1; then echo "Kept $bindir/squad-ts: it runs this checkout as it was built last." >&2; return 0; fi
    [ ! -e "$bindir/squad-ts" ] || { rm -f "$bindir/squad-ts"; echo "Removed $bindir/squad-ts (it would run another squad-ts)." >&2; }; return 0; }
  [ -f "$root/ts/package.json" ] || { no_ts; return 0; }
  if ! node=$(node -p process.execPath 2>/dev/null) || [ "$("$node" -p 'Number(process.versions.node.split(".")[0]) >= 24' 2>/dev/null)" != true ] || ! command -v npm >/dev/null; then
    echo "squad-ts is not installed: it needs Node 24 or newer, and npm." >&2; no_ts; return 0
  fi
  if ! ( cd "$root/ts" &&
         { { [ -f node_modules/.package-lock.json ] && [ -x node_modules/.bin/esbuild ] && ! [ package-lock.json -nt node_modules/.package-lock.json ]; } || npm ci --include=dev --ignore-scripts --no-audit --no-fund >&2; } &&
         npm run -s build >&2 ); then
    echo "install.sh: squad-ts did not build (above); bash's squad is installed." >&2; no_ts; return 0
  fi
  printf '#!/bin/sh\nexec %s %s "$@"\n' "$(quote "$node")" "$(quote "$root/ts/dist/squad-ts.mjs")" >"$bindir/squad-ts.tmp"
  chmod +x "$bindir/squad-ts.tmp" && mv -f "$bindir/squad-ts.tmp" "$bindir/squad-ts"
  echo "Installed $bindir/squad-ts: $root/ts/dist/squad-ts.mjs, run by $node. Once per machine: 'squad-ts permissions' (Codex rules for its own path) (after a change of Node: run install.sh again, then 'squad-ts permissions', then 'squad-ts down' and 'squad-ts up' in each team)"
}

if [ "${1:-}" = --link ]; then
  chmod +x "$here/bin/squad"
  ln -sf "$here/bin/squad" "$bindir/squad"
  echo "Linked $bindir/squad -> $here/bin/squad"
  install_ts "$here"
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
  [ ! -e "$bindir/squad-ts" ] || { rm -f "$bindir/squad-ts"; echo "Removed $bindir/squad-ts: squad-ts is installed from a checkout only (install.sh --link), until it has team pins." >&2; }
  echo "A team keeps its release until 'squad upgrade' in its repository. If squad ran from a checkout before: run 'squad permissions'"
  echo "(and 'squad ui-setup' if you use it), then 'squad down' and 'squad up' in each team: their paths name the checkout."
fi

case ":$PATH:" in
  *":$bindir:"*) ;;
  *) echo "Add $bindir to your PATH, for example:"
     echo "  echo 'export PATH=\"$bindir:\$PATH\"' >> ~/.zshrc" ;;
esac

echo "Next: 'squad doctor' to check requirements, 'squad config' to set your default team."
