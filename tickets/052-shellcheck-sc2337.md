# 052 · No grep -q at the end of a pipe (shellcheck 0.12, SC2337)
Status: Done — merged (PR 51, 13 Dec 2026). Approved by val3ntin-ch, 13 Dec 2026: "Fix the 16 lines"; the count was wrong: 15 warnings
Size: S

## Goal
CI's macOS jobs install shellcheck 0.12.0 from Homebrew. Its new check SC2337 gives 15 warnings where `grep -q` (or
`-m`) reads from a pipe under `set -o pipefail`: when grep stops early, the command before it can get SIGPIPE, and the
whole test reads false. Every pull request to `main` and to `typescript` fails CI on macOS until this is fixed
(found on PR 50, run 49028642707).

## Scope
- In: the 15 warnings of shellcheck 0.12.0: 8 on 7 lines of `bin/squad` (src/seat.sh `wait_started`, src/dispatch.sh
  `--task`, src/watch.sh `seat_restart`) and 7 in `test/smoke.sh`. Each `printf … | grep -q` becomes
  `grep -q … <<<"…"`; each `cmd | grep -q` becomes `grep -q … < <(cmd)`.
- Out: any other change of behaviour; the CI workflow; the other pipes that shellcheck does not name.

## Done when
- [ ] `shellcheck -S warning bin/squad build.sh install.sh test/smoke.sh` passes on CI's macOS jobs (shellcheck
      0.12.0) and on Ubuntu.
- [ ] `test/smoke.sh` passes on Ubuntu and on macOS with bash 5 and bash 3.2, with no check changed or removed.
- [ ] `./build.sh --check` passes.

## Plan
The 7 program lines in `src/` (then `./build.sh`) and the 7 lines of `test/smoke.sh`, the same matching (a here-string
adds one newline: `grep -F` on one line of text matches the same). From the dual review: the two `030: seat_mcp none`
checks copy `mcp30` into a shell, so they run in `bash -c` (dash and POSIX-mode bash have no `< <(…)`); `stall24`
keeps the watch's output and greps it, so the watch ends before the next check, and a failed watch still fails it.

## Tests
The smoke test already runs every changed line (`wait_started` in every dispatch, `done … FAIL --task`, the seat
restart, and the test helpers). CI's shellcheck 0.12.0 is the check of the rule.

## Assumptions & open questions
- shellcheck 0.12.0 could not be run on this Mac (0.11.0 is installed); CI runs it.

## Verification (fresh verifier, commit 07fb35d, 13 Dec 2026): READY
| Item | Result | Evidence |
|---|---|---|
| Done when: 3 testable items | PASS | each is a command with a pass/fail result |
| In: the 15 warnings fixed | PASS | run 49028642707 lines (bin/squad offset 13) all changed; smoke lines 667, 1395, 1653, 1965, 2869, 3348, 3671 |
| In: the two forms only | PASS | `<<<` and `< <()`; same matches (one added newline, non-empty key) |
| Out: no other behaviour change | PASS | `bash -c` for the two 030 checks (same assertions); `stall24` keeps the watch's failure |
| Out: CI workflow, unflagged pipes | PASS | no `.github/` file; other pipes unchanged |
| shellcheck 0.12.0 on macOS, Ubuntu | PASS | run 49087820310: the step passes on all three jobs |
| smoke on Ubuntu, macOS bash 5 and 3.2, no check changed | PASS | 1548 passed, 0 failed on all three (same count as main); 1471 check lines on both. The bash 3.2 job failed once on "a run that keeps printing is not hung" (test/smoke.sh:1237, timing; it also failed on 2 Dec in run 46823163344 before this change) and passed on the re-run |
| `./build.sh --check` | PASS | exit 0 |
| Hard rules | PASS | synthetic names only |
