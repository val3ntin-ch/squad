#!/usr/bin/env bash
# ci-jobs.sh <event>: the jobs of a CI run as lines for GITHUB_OUTPUT. The full run (schedule, by hand) has macOS; the others are Linux only.
# ci-jobs.sh --check: each event gets its jobs. Ticket 063.
set -euo pipefail
jobs_of() {
  # the branch protection asks for "test (ubuntu-latest)": only a pull request and a push use that name, so a full run on the same commit does not replace it
  local rest='"os":"ubuntu-latest","bash":"/usr/bin/bash","version":5}' linux full
  linux='{"name":"test (ubuntu-latest)",'$rest; full='{"name":"linux (bash 5)",'$rest
  # the whole suite once for each bash, at the same time: one after the other took over 45 min. macOS ships bash 3.2: squad must work with it
  local mac5='{"name":"macos (bash 5)","os":"macos-latest","bash":"/opt/homebrew/bin/bash","version":5}'
  local mac3='{"name":"macos (bash 3.2)","os":"macos-latest","bash":"/bin/bash","version":3}'
  case "$1" in
    schedule|workflow_dispatch) printf '%s\n' "test=[$full,$mac5,$mac3]" 'ts=["ubuntu-latest","macos-latest"]' ;;
    pull_request|push) printf '%s\n' "test=[$linux]" 'ts=["ubuntu-latest"]' ;;
    *) echo "ci-jobs.sh: no jobs for the event '$1'" >&2; return 1 ;;
  esac
}
if [ "${1:-}" = --check ]; then
  # every field counts: a "macos" job on a Linux machine, or with another bash, proves nothing about macOS
  rows() { jobs_of "$1" | sed -n 's/^test=//p' | jq -r '.[] | "\(.name) \(.os) \(.bash) \(.version)"' && jobs_of "$1" | sed -n 's/^ts=//p' | jq -r '.[] | "ts \(.)"'; }
  for e in schedule workflow_dispatch; do
    got=$(rows "$e")   # on its own line: inside [ ] a failure of jq would be lost
    [ "$got" = $'linux (bash 5) ubuntu-latest /usr/bin/bash 5\nmacos (bash 5) macos-latest /opt/homebrew/bin/bash 5\nmacos (bash 3.2) macos-latest /bin/bash 3\nts ubuntu-latest\nts macos-latest' ]
  done
  for e in pull_request push; do got=$(rows "$e"); [ "$got" = $'test (ubuntu-latest) ubuntu-latest /usr/bin/bash 5\nts ubuntu-latest' ]; done
  ! jobs_of other 2>/dev/null || exit 1
  echo "each event has its jobs"
else
  jobs_of "${1:?usage: ci-jobs.sh <event> | --check}"
fi
