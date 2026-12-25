# 062 · The defects of the old review threads that are still on main
Status: Open (val3ntin-ch, 25 Dec 2026: fix what is still real, answer and resolve the threads; ask before the merge)
Size: M

## Goal
The old review threads of PR 9, PR 40 and PR 44 are closed: each defect that is still on `main` is fixed or accepted with a
reason, and each thread gets an answer.

## Now
Twenty threads were never closed. Each was judged against `main` on 25 Dec 2026 (the old line numbers are stale; the code was found by content).
- Fixed on `main` or not a defect: 4 of PR 9 (heavy-run coordination, the lead's write rule, the missing tester seat, the event loop that skipped the reviewer); 1 of PR 9 (old inline briefs: only teams made before the v2 change are affected); 1 of PR 40 (fixed in 8d86825); 5 of PR 44 (its claim code never reached `main`).
- Still real, 9:

| # | Where | Defect | Failing case |
|---|---|---|---|
| A | PR 9, `templates/roles/lead.md`, `src/agents.sh` | The untouched GOAL.md placeholder counts as a goal | `squad init`, `squad up`, no edit: spec and planner work starts on `<your goal>` |
| B | PR 9, `src/task.sh`, `src/dispatch.sh` | Repeated tester FAILs never reach the round limit | DONE, FAIL, DONE, FAIL ...: 8 FAILs leave `review_round` at 1 with a limit of 5 |
| C | PR 9, `templates/roles/lead.md`, `tester.md` | The final run has no task ID, brief or next step | the lead invents an ID; the PASS gate is skipped (no brief) |
| D | PR 9, `templates/roles/tester.md` | The tester installs dependencies only when the task's own diff changed them | task 2, branched from an older base, runs with the packages of task 1: a false PASS or FAIL |
| E | PR 9, `templates/PROTOCOL.md` | Viewer ports can collide | two seats start the same viewer command: the second shows the first one's code |
| F | PR 44, `src/dispatch.sh` (`dispatch_accept`) | REASSIGNED is written before DISPATCH_QUEUED; a failed second append loses the holder | `--reassign` with a full disk: the task has no holder (bash only) |
| G | PR 44, `src/dispatch.sh`, `ts/src/shell/queue.ts` (`request_kind`) | Only one `--escalate` is skipped, `cmd_dispatch` accepts several | `squad dispatch tester T-1 --escalate --escalate --contract` is queued as a normal test |
| H | PR 44, `src/dispatch.sh` (`report_lost_requests`) | A log read error is taken as "not sent" and the request file is deleted | events.log not readable: a delivered task is reported lost (bash only; small reach) |
| I | PR 44, `src/watch.sh`, `ts/src/shell/seats.ts` | The restart note types a task withdrawn during the restart | `seat_restart on`: "Your open task: T-1" for a withdrawn T-1 |

The eleven threads that need no fix were answered and resolved on 25 Dec 2026.

## Scope
- In: A to I, with the test first, in both programs where the behaviour exists in both; then an answer on each thread, naming the commit.
- Out: anything else in those threads.

## Open decision for val3ntin-ch
B: how to bound a loop of tester FAILs. Option 1: a tester FAIL counts as a round in `review_round` (code, both programs; it moves the review file numbers and the escalation point). Option 2: a rule in `lead.md`: after the third FAIL treat it as a real issue; at `$REVIEW_ROUNDS` FAILs stop. Recommendation: option 1, because a rule in a role file is read by a model and a count in code is not.
F: fix with one append of both lines, or accept it as a known limit of ticket 050 (row 22 of ticket 051). Recommendation: one append, a small change.

## Done when
- [ ] A test for each of A to I that fails without its fix.
- [ ] Each of the 20 threads has an answer and is resolved; an answer names a commit, or the reason for "not a defect" or "moot".
