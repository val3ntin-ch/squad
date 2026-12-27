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
  1. When the next task waits for a seat that has no open task and still counts as busy, the lead is told after 2 minutes, once each time.
     The log shows that the rule of squad for background work did not hold the seat: its task was reported. What did (herdr's
     own state of the seat?) needs a trial with real agents, so squad does not guess.
  2. The lead pushes outside the lane, for at most 90 seconds (`squad timed`); a push that needs longer goes through the lane.
     Most pushes end in seconds, because their checks are in the cache. Some run real tests for long, so no push skips
     the lane without a limit. A Codex lead has a rule for exactly this command; `squad candidate`, `squad plan`, `squad nightly` and any other `squad timed` ask on purpose.
  3. `squad heavy` refuses a command (also a step of a batch; `squad candidate` refuses a check list with one) that
     reads `$?` or `PIPESTATUS`: squad records the exit code, so no command needs it. A test that may fail: `<test> || true`. Limits: honest commands are refused too (`rc=$?; ...; exit $rc`; write
     the test alone: squad shows its output and records its exit code), and a test that hides its failure without reading the code (`test; echo done`), or reads `$status` of zsh or fish, is not
     seen. The first version read the shell syntax and accepted the honest forms: each of five reviews found one more hole in it.
  4. A DONE or PASS is refused when a run of the seat for the task was stopped (rc=124), none for the task passed after it, and no row says
     `inconclusive` (another open row says nothing about the run). Any later run of the seat for the task that passes ends it; a new round does not. Limit: squad does not judge what that run proves.
     A failed run (another code than 0 and 124) is not refused by this rule: a test can be meant to fail first, and the log shows the code.
     A candidate's PASS has its receipt instead. With no brief, or no rows in it, the whole gate is off, as before. A run that was killed before it could write its end
     (`HEAVY_START` with no `HEAVY_END`) is not seen. `HEAVY_END`
     names the time limit: `stopped=limit` (047b).
  5. A queued task has no time limit any more. It ends when it is sent or withdrawn, when its place in the queue is removed, or when its seat was
     gone (not listed by herdr, or herdr fails) for a whole wait of 2 hours: then `DISPATCH_LOST`, and the lead is told. A sleep of the machine
     does not count as gone. After each wait of 2 hours the lead gets a reminder for the first task of the queue, with what holds the seat: the lead decides, not a timer. The next task has its reminder after 4 hours, the one behind it after 6, and so on, because the first one can hang; the time starts again when the queue moves. The time at a usage limit and a sleep of the machine do not count. When the seat is free and the first request does not move for 2 minutes, the next one tells the lead how to go first; when a delivery hangs, or two earlier requests do not move, the lead is told after 2 hours; then every 2 hours by one more task, so never by all at once. It also ends, and the lead is told, when its delivery is refused (a gate, the round limit) or its waiter stops (a restart), as before.
     Until 26 Dec 2026 the rule was a limit with exceptions (a run, an open task, one more wait for six other states): each of ten reviews found one more state in which
     a task was lost. A copy that went to another seat is removed at once. A task that was queued before the update keeps the old limit.
     At most 20 requests wait for one seat: each is a process with no time limit, so one more is refused; dispatches of the same moment count again when they start to wait, and the lead is told of one too many.
     A task that the lead moved away stays an open task of its first seat until that seat reports or gets another one, as before: following each move through its failures needed a rule for every order of events.
     Known limits (final review): a step of more than 5 minutes over the poll between two looks counts as a sleep, a shorter one as time; in bash a call of herdr has no time limit, as before, so one that hangs holds its waiter; a run or background work of the seat hides its
     usage limit, so the reminder comes early. Lines of two tasks can come together: the second reminder of the first one and the first of the next one, both after 4 hours; or when the lead could not be told for hours, or a direct dispatch hangs. None of these loses a task.
  6. `squad notify` reaches seats with queued or running tests, and a seat in a turn on a task it reported BLOCKED, and names the seats it left out. A seat with an open task that left `team.conf` is told, as before.
  7. The report heading accepts `Acceptance (...)`, and the refusal names the expected heading.
  8. `untested=2` becomes `untested_rows=2`.
  9. The tester's text: a long matrix runs as separate `squad heavy` runs that each fit the limit.
  10. The status line and `HEAVY_WAIT` list the queue in run order.
  11. The clock of the `usage` test is fixed in one reading shared by both programs.
  12. When the lead has approved work and no candidate is in test for 10 minutes, squad tells the lead, then every 30 minutes, 3
     times for one list of tasks. An approved task that the last candidate left out was left out on purpose; the tasks of a candidate that
     failed or was withdrawn wait again. Only the newest candidate counts: a FAIL of an older one after a newer build is not seen,
     and a candidate that was built and never sent to the tester counts as in test. A task that waits in its dev's queue is not named.
     Limits: a failed candidate that is queued again for more than 10 minutes can give one reminder too many; a seat that can write the team's folder can forge an APPROVE;
     a task approved again while its old candidate still fails on it is named, also when `squad candidate` first asks for a new review of it.
- Out: a second test lane; refusing wrong moves of the state machine (039c); a change to the 15 minutes of ticket 060.

## Pull requests
Three, so that a reviewer can read each one whole: the queue (items 1, 5, 6, 11), the results (3, 4, 7, 8, 9), the reminder and the push (2, 12).

## Decided (design choices are delegated)
Item 4: such a report is refused, not marked. A run that the limit stopped has not
proved the task, and a mark is read less often than a refusal.

## Done when
- [ ] For each item, a test in `test/smoke.sh` or in `ts/test/` (those run `bin/squad` and `squad-ts` side by side) that fails without the fix.
  Done for items 1, 5, 6 and 11 (the first pull request) and 3, 4, 7, 8 and 9 (the second), 2 and 12 (the third). A copy of a task that moved to another seat (item 5) was already removed on `main` (`REASSIGNED`, read at each look), and
  item 10 came with ticket 060.
- [ ] The reviews of the dual-review rule on the final diff: every finding fixed with a test or answered.
- [ ] On a live team after the update, for one day: no item of the table seen again in its event log.
