# squad: rules for an agent that works on this repository

squad is one bash program, `bin/squad`, joined by `./build.sh` from one file per module in `src/` (and `bin/squad-metrics.py`, python3, for `squad metrics` only). `ts/` holds `squad-ts`, the same commands in TypeScript with Effect (ticket 048): it is not released, and its trial with real agents (048f) is open. The templates (`templates/`), presets (`presets/`) and role prompts (`templates/roles/`) are part of the product: a change there changes what live agents do.

## Public repository
Write `val3ntin-ch` for the owner. Keep the logs, data and names of real teams out of the repository: every fixture is synthetic.

## Live teams
A live team can run a checkout of this repository through a link (`install.sh --link`): then a `git pull` or an edit there changes that team at once. Work in a git worktree. Read `ls -l "$(command -v squad)"` before you touch a checkout. A live team's folder (`.team/`, its panes, its settings) is read-only: measure, and report a proposal to val3ntin-ch. Leave a seat's permission, sign-in and billing prompts to val3ntin-ch.

## Work
1. A ticket in `tickets/` with a "Done when" list that val3ntin-ch approved. An open choice goes into the ticket as "Open decision", with options and a recommendation.
2. The test first, in `test/smoke.sh` (for `ts/`: in `ts/test/`); run it and see it fail. Done when the failure names the missing behaviour.
3. The smallest change that passes. Done when the test fails again with your change taken out.
4. One review by a GPT model and one by a Claude model on the full branch diff. Done when every finding is fixed with a test, or answered with the reason.
5. A fresh verifier checks the ticket. Done when its verdict is READY on the final commit.
6. The pull request merges when CI is green and every review thread is answered and resolved.

## Tests
- `test/smoke.sh` takes 13 to 40 minutes and starts many processes: it runs in GitHub CI: on Ubuntu for each pull request; on macOS too (bash 5 and bash 3.2, and `ts/`) in the full run, on the 1st and the 15th for `main`, and by hand. Start the full run on your branch (Actions, CI, "Run workflow"; a branch from before ticket 063 merges `main` first) when a change can behave differently on macOS: `stat`, `date`, `sed`, `ps`, awk, bash 3.2; in `ts/`: locks, processes and signals, files and paths. A red `full run` is fixed before the merge. On a machine with a live team, run only the block you changed: the file's setup, then the block.
- `shellcheck -S warning bin/squad build.sh install.sh test/smoke.sh .github/ci-jobs.sh` is clean.
- `ts/` (Node 24): `cd ts && npm ci --ignore-scripts && npm run verify` (types, bundle, all tests). One file: `npm run build`, then `node --test test/<file>`. The `*.diff.test.ts` files compare squad-ts with `bin/squad`: a change of behaviour in one needs the same change in the other, or a line in ticket 048 that says it is deliberate.
- A stand-in `herdr` at the top of the smoke test records every call. A behaviour of the real herdr, Claude Code or Codex needs a trial with real agents on a throwaway team; the stand-in proves only what squad does.

## Code
- Change `src/<module>.sh`, run `./build.sh`, commit both: CI fails when `bin/squad` is not the join. A module is chosen by the subject of its head line; the list in `build.sh` is the order.
- bash 3.2 is supported (macOS): no associative arrays, no `${x,,}`, no `mapfile`; `"${a[@]}"` of an empty array fails under `set -u`.
- awk runs as BWK awk, mawk and gawk; sed as BSD and GNU. A read of a missing awk array element creates it: test `(k in a)` first.
- `set -euo pipefail` is on: a filter that finds nothing ends the command unless you handle it.
- `events.log` is the record. Read it through `LEDGER_AWK`; write it through `log_event`.

A new release: follow `docs/RELEASE.md`.
