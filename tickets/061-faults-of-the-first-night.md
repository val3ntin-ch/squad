# 061 · The faults of the first night on a live team
Status: In progress (val3ntin-ch, 25 Dec 2026: write and build it; ask before the merge)
Size: M

## Goal
The faults that cost the most lane time and trust in the first night of the new squad on a live team are removed, each with a
test that fails without its fix.

## Now
Seen on a live team on 25 Dec 2026 (its figures stay out of this repository):

| # | Fault | Cost |
|---|---|---|
| 1 | A seat that has reported its task still counts as busy (it had left a background shell); squad says nothing | a merge group waits for an idle tester |
| 2 | A push of a commit that a merge group already passed waits in the test lane | a push of a few seconds waits as long as a full test |
| 3 | `; echo EXIT=$?` and similar endings hide the exit code of a failed test | a failed run counted as passed |
| 4 | A result row "pass" whose run was stopped by the time limit is accepted | a false pass |
| 5 | A queued task is dropped at the end of its wait while its seat works; a copy that went to another seat stays | a lost task |
| 6 | `squad notify` misses a seat that has queued or running tests, and does not say so | a silent miss |
| 7 | A report is refused for its heading (`Acceptance (...)` is not accepted) and the refusal does not name the heading | a lost round |
| 8 | `untested=2` reads as two rows, and it means row 2 | a wrong reading |
| 9 | The tester's text lets one matrix run longer than the limit | a run stopped by the limit |
| 10 | `squad heavy --status` and `HEAVY_WAIT` list the queue in file-name order, not in run order | a wrong picture of who goes next (ticket 060) |
| 12 | Approved work waits while no candidate is in test, and nothing tells the lead | a merge that starts late |
| 11 | `read.diff.test.ts` ("usage") compares two clock readings and fails when they straddle a minute | a red CI run with no defect |

## Scope
- In: one fix each, in `src/` and `ts/` where the behaviour exists in both, with the test first.
  1. When the next task waits for a seat that has no open task and still counts as busy, the lead is told after 2 minutes, once.
     The log shows that the rule of squad for background work did not hold the seat: its task was reported. What did (herdr's
     own state of the seat?) needs a trial with real agents, so squad does not guess.
  2. The lead pushes outside the lane, for at most 90 seconds (`squad timed`); a push that needs longer goes through the lane.
     Most pushes end in seconds, because their checks are in the cache. Some run real tests for long, so no push skips
     the lane without a limit.
  3. `squad heavy` refuses a command (also a step of a batch; `squad candidate` refuses a check list with one) that
     reads `$?` or `PIPESTATUS` and whose last command can only succeed (`echo`, `tail`, an assignment...); a last `; true` says on purpose that the run is only a report. A last command that
     decides the result (`[`, `grep`, `diff`) is accepted, and so is an `exit` with a code after `$?` was read. Limits: the rule reads
     text, not shell syntax, so an unusual form can pass (a last command that is not in the list, an `exit` with a code of its own
     after another command, `; exit 0`, which says the same as `; true`, a `bash -c` in a batch step, a
     group with a pipe behind it under `pipefail`); `set -e; ...; echo $?`, `... || exit 1; echo $?` and
     `[ $rc = 0 ] && { echo a; echo b; }` at the end are refused although they are honest (leave the echo out, or end with `exit $rc`).
  4. A DONE or PASS is refused when a run of the seat for the task was stopped (rc=124), none passed after it and every row says
     pass. Limit: squad cannot tell which part a later run repeats, so any run that passes ends it; a run that was killed before it could write its end
     (`HEAVY_START` with no `HEAVY_END`) is not seen. `HEAVY_END`
     names the time limit: `stopped=limit` (047b).
  5. A queued task is not dropped while its seat does real work (a run, a place in the lane, or herdr
     shows it at work on its open task); the lead gets a reminder; a seat that is free when the wait ends gets the task, and a task behind it waits on; a copy that went to another seat is removed at once.
  6. `squad notify` reaches seats with queued or running tests and names the seats it left out.
  7. The report heading accepts `Acceptance (...)`, and the refusal names the expected heading.
  8. `untested=2` becomes `untested_rows=2`.
  9. The tester's text: a long matrix runs as separate `squad heavy` runs that each fit the limit.
  10. The status line and `HEAVY_WAIT` list the queue in run order.
  11. The clock of the `usage` test is fixed in one reading shared by both programs.
  12. When the lead has approved work and no candidate is in test for 10 minutes, squad tells the lead, then every 30 minutes, 3
     times for one list of tasks. An approved task that the last candidate left out was left out on purpose; the tasks of a candidate that
     failed or was withdrawn wait again. Only the newest candidate counts: a FAIL of an older one after a newer build is not seen,
     and a candidate that was built and never sent to the tester counts as in test.
- Out: a second test lane; refusing wrong moves of the state machine (039c); a change to the 15 minutes of ticket 060.

## Pull requests
Three, so that a reviewer can read each one whole: the queue (items 1, 5, 6, 11), the results (3, 4, 7, 8), the reminder and the texts (2, 9, 12).

## Decided (design choices are delegated)
Item 4: such a report is refused, not marked. A run that the limit stopped has not
proved the task, and a mark is read less often than a refusal.

## Done when
- [ ] For each item, a test in `test/smoke.sh` or in `ts/test/` (those run `bin/squad` and `squad-ts` side by side) that fails without the fix.
  Done for items 1, 5, 6 and 11 (the first pull request). A copy of a task that moved to another seat (item 5) was already removed on `main` (`REASSIGNED`, read at each look), and
  item 10 came with ticket 060.
- [ ] The reviews of the dual-review rule on the final diff: every finding fixed with a test or answered.
- [ ] On a live team after the update, for one day: no item of the table seen again in its event log.
