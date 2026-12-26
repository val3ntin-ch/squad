#!/usr/bin/env bash
# build.sh: join src/*.sh into bin/squad, the one installed program. build.sh --check: is bin/squad that join?
# Change a file in src/, run ./build.sh, commit both.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
modules="base config herdr git ledger task seat agents gates dispatch queue answer heavy candidate plan watch read release main"

for m in $modules; do [ -f "src/$m.sh" ] || { echo "build.sh: src/$m.sh is missing" >&2; exit 1; }; done
for f in src/*; do
  m=${f#src/}; m=${m%.sh}
  case " $modules " in *" $m "*) ;; *) echo "build.sh: $f is not in the list of modules" >&2; exit 1 ;; esac
done

new=$(mktemp bin/.squad.XXXXXX); trap 'rm -f "$new"' EXIT   # beside the program: the last step is one rename, and a running team never reads half a file
for m in $modules; do cat "src/$m.sh"; done >"$new"
if [ "${1:-}" = --check ]; then
  cmp -s "$new" bin/squad || { echo "build.sh: bin/squad is not the join of src/: change src/, then run ./build.sh" >&2; exit 1; }
  [ -x bin/squad ] || { echo "build.sh: bin/squad is not executable" >&2; exit 1; }
else
  bash -n "$new"
  chmod 755 "$new"; mv -f "$new" bin/squad
fi
