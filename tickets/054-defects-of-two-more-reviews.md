# 054 · Defects in bash's squad that two more reviews found
Status: Done, merged on 22 Dec 2026 (PR 59, 5cf62b0). Requested by val3ntin-ch, 22 Dec 2026: "continue, reiterate, review, brutal code review, improvements until all is done and fixed"
Size: M

## Goal
The third and fourth review of the whole program (ticket 048, 22 Dec 2026) compared `squad-ts` with bash's squad and found defects that
bash's squad has too. This ticket brings their fixes to `main`, so that a team of bash's squad gets them.

## Scope
- In, by what goes wrong on `main` today:
  - **Work lost or sent twice**
    - Two dispatches to one seat at the same time both clear it and both type their task. Now the seat has a lock from the clear to the send; the second dispatch waits in the queue.
    - Two callers that find the lock of a dead process can both take it. Now one caller at a time clears it.
    - The line that ends a dispatch did not say whether it was the task's contract or its test. A contract that timed out right after the test was sent made squad send that test again. Now every such line ends with `contract=1` or `contract=0`, and every reader takes the kind from it.
    - A contract that gave up in the queue was logged as a failed send, and that closed the tester's running test: the next dispatch cleared the seat in the middle of its work. Now a request that ends in the queue is logged as `DISPATCH_LOST` or `DISPATCH_DROPPED`, and the seat's work goes on; `DISPATCH_FAILED` and `DISPATCH_NOT_STARTED` mean that the send itself failed, after the clear: the task is free again, also when a second request of it waited.
    - A dispatch to a busy seat says "queued" also when its waiter cannot start (the queue's log cannot be written): nothing would ever send it. Now the call fails and says so.
    - A dispatch goes out for a task that was merged while the seat was cleared.
    - `squad git stash show --output=<file>` overwrites any file. It is refused; reads such as `stash list --oneline` still work.
  - **A wrong candidate**
    - `merge` reads the verdicts, runs its git checks and then moves the branch. A FAIL or a CHANGES that comes between is ignored. Now the verdicts are read again just before the move.
    - A candidate can name a task twice, be taken apart after it was merged, or hold a conflict that git's rerere resolved with no review.
    - When a git hook stops the merge of a candidate, squad blames a conflict and sends the task back. Now it gives git's reason.
  - **A gate that opens**
    - A heavy run under a task's id counts as the start of the task, so the plan gate lets it through.
    - `squad feedback` records an agent's words as the owner's when an agent runs it.
  - **The owner is not told, or is told wrongly**
    - A dispatch that was queued before `wait-owner`, or a contract that squad itself had deferred, ends the wait. When squad's own contract is refused before its send, the lead's next one ends it.
    - A dispatch that was queued before a seat's DONE counts as the lead's answer to that DONE, so the lead is not reminded.
    - A task with the status `stopped` is not counted as waiting for the owner.
    - `squad up` does not put a missing watch strip back, so no alert is sent.
    - A decision's title can carry HTML into the report.
  - **The start of a seat**
    - A setup command that failed is not run again by the next `up`.
    - A repository path with a quote breaks the exports of the pane.
    - `up --fresh` keeps the old session of a Codex seat, and from outside herdr it stays on for every later start in that session.
    - When a seat refuses `/model`, squad forgets that it still runs the escalation model, and logs the wrong model.
- Out: `squad-ts` (branch `typescript`, it has these fixes); row 31 of ticket 051 (a late alert of the hook).

## Done when
- [x] Each defect above has a check "054: …" in `test/smoke.sh`. 33 checks: 28 fail on `main` (85c417c). The other five are the test's own setup and four counter-checks.
- [x] The 33 checks pass with bash 5 and bash 3.2.
- [x] `./build.sh --check`, shellcheck and `test/smoke.sh` pass in CI (Ubuntu; macOS with bash 5 and bash 3.2): 1,627 checks, 0 failed, on each.
- [x] One GPT and four Claude reviewers read the full diff (22 Dec 2026): 9 findings, none critical or major, 0 lost or doubled tasks. All are fixed, each one of the program with a check.
- [x] A fresh verifier says READY on the final commit (e047b22).

## Assumptions
- The stopped row, the seat lock and the second read of the verdicts change what a running team sees only in the cases above. No setting changes. In `events.log` only the event name and the `contract=` ending of the lines above change; lines of an older squad are still read.
- Of two dispatches of one task to one seat at once, each call for the same seat can now wait in the queue: the task goes out once, and the other calls are dropped. The older checks of 050b and 047a now wait for that.
