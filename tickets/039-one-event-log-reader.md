# 039 · The task state machine: one reader, one transition table (architecture step B)
Status: 039a and 039b: Done — merged (PR 33, 30 Nov 2026); 039c waits (warn mode on a live team first). Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one"; rescoped
27 Nov 2026: "add best solution for our squad based on the findings ... begin")
Size: L — split: 039a reader; 039b table, replay test, warn mode; 039c enforce

## Goal
37 places in `bin/squad` parse `events.log` each on their own, with at least six meanings of
"open"; several defects fixed on 23 Nov were readers that disagreed. The task lifecycle is a
state machine that is written nowhere: the live team's log (8,804 lines, 158 tasks, 27 Nov) shows 60
different transitions between task events, agent-made event names (`DONE-FOR-SWITCH`, 3
times) and transitions that may be defects (7 MERGE directly after DONE, 1 MERGE after FAIL,
5 tasks that went back to work after MERGE). After this ticket one module owns the task
lifecycle: a transition table as data and one function that folds the log into each task's
state. Every caller asks that module.

## Scope
- In: 039a: one log reader (dated and undated lines in one place) and `squad state <task>`.
  039b: the transition table (states, events, guards) as data in one place; the fold;
  `squad state --check` that replays a log and lists every transition the table does not
  allow; warn mode: a disallowed event is written and also logged as `ILLEGAL_TRANSITION`;
  a Mermaid diagram generated from the table into the README; the 37 readers moved to the
  module in groups. 039c: squad's own commands (dispatch, candidate, merge, done) refuse an
  event the table does not allow; `squad ev` accepts only event names the table knows.
- Out (not in this ticket): the file split (A); a rewrite (C); the seat state machine (045);
  the gates of 038 and 042 (they become guards in this table, in their own tickets).

## Done when
- [x] 039a: `squad state <task>` prints state, holder, round, verdicts by commit, batch and
      merge; on the live team's full log it gives the same answer as each old reader for every task
      (a differential test), or each difference is listed with its cause.
- [x] 039b: `squad state --check` on the live team's log classifies all 60 observed transitions as
      allowed or as a named defect; the run output is committed as the proof.
- [x] 039b: no function outside the module parses event fields by position (a grep check in
      CI); in warn mode a disallowed event logs `ILLEGAL_TRANSITION` and blocks nothing.
- [ ] 039c: a disallowed dispatch, candidate, merge or done is refused with the current state
      and the allowed events in the message; an unknown event name to `squad ev` is refused.
- [ ] `test/smoke.sh` passes in CI; run time does not grow by more than 10 %.

## Plan
- The table is plain data (`state event -> next-state [guard]`), read by one awk program;
  no library. The same table ports as-is to step C (TS with Effect or Go).
- Reader and differential harness first; then the table from the live team's 60 transitions; then
  move readers in groups of 5 to 8, one commit each, each with the full suite.
- Warn mode runs on the live team for at least 3 days before 039c; the `ILLEGAL_TRANSITION` count is
  the evidence for enforce.

## Tests
The differential test and the replay of the live team's log, run locally; in the repo and in CI a
synthetic log that covers every transition type seen on the live team (val3ntin-ch, 28 Nov 2026: the
repo is public, the live team's log stays out of it; the PR gives the local run's counts only);
one smoke test per guard and per refusal; the existing suite after each group.

## Assumptions & open questions
- Library choice (27 Nov): XState 5 and effect-machine were compared; squad only folds a log,
  so a data table with no library was chosen. Revisit at step C.
- Some of the suspect transitions may be batch approvals logged on the batch id; 039b checks
  each one before it is called a defect.
- Measured, 29 Nov 2026 (local, a live team's log of 9,320 lines; only counts are kept here): old
  readers against new, 24 readers: 4,774 comparisons, 0 differences (the log, and the log with its
  first 400 lines undated); the verifier's later run on 9,558 lines: 5,584, 2 listed: the report's
  EVENTS reader prints named fields on purpose (the shown lines are the same); the queue's `sent`: 960, 0; the token report: 630 lines, same.
  `squad state --check`: 17 illegal events: 5 after a MERGE, 3 DONE with no dispatch, 2 APPROVE over
  changes, 4 + 2 MERGE that skips an approval (from built, from changes), 1 tester FAIL on a blocked
  task; 3 unknown names; 30 history (their start was logged before dates). Warn mode: 49 ms for one
  event on that log (load average 13).
- Review, 29 Nov 2026: a reviewer's CHANGES is the state `objected`; the lead may overrule it
  (`roles/lead.md`), so it is not one of the illegal classes any more. An APPROVE over a tester's
  FAIL, a send-back or the lead's own CHANGES stays illegal.
- **Open decision for val3ntin-ch (039c), merge after a send-back:** today squad merges a task that
  was sent back and came back with the same approved commit and a new reviewer APPROVE. The table
  warns (`changes lead:MERGE`). (a, recommended) 039c asks for a new lead APPROVE after SENT_BACK;
  (b) the table allows it.
- **Open decision for val3ntin-ch (039c), WITHDRAWN:** `PROTOCOL.md` says it ends a task; on the live
  team it was used 3 times for a withdrawn contract dispatch, and a DISPATCH followed each time.
  Today it keeps the state. (a, recommended) a state `withdrawn`, left by a new dispatch; (b) as
  today.
- **Open decision for val3ntin-ch (039c), a FAIL that passes on a rerun:** tester FAIL, then PASS on
  the same commit, then MERGE with the lead's APPROVE from before. The FAIL moves the task to
  `changes` and the PASS keeps it there, so the table warns on the MERGE. (a, recommended) a PASS
  after a FAIL, with no new DONE, gives back the state from before the FAIL; (b) the lead approves
  again.

## Verification
Independent verifier on 4fe4f30 (30 Nov 2026), the fifth round: READY except CI, which is checked on the
pull request before the merge. Earlier rounds found 13 + 3 points; all are fixed with a test.

| Item | Result |
|---|---|
| 039a: `squad state` prints state, holder, round, verdicts by commit, batch, merge; differential with the old readers (counts above) | PASS |
| 039b: `state --check` classifies every transition; counts by class above, the log stays out of the repository | PASS |
| 039b: one parser, the grep checks in CI find planted readers; warn mode writes the line and refuses nothing | PASS |
| 039b: an event is judged at its own place in the log; a late warning is no action of the lead | PASS |
| No other reader takes an ILLEGAL_TRANSITION line as activity (307 output lines equal with and without) | PASS |
| Each fix of the last rounds fails its test when it is taken out (mutations) | PASS |
| 039c | waits |
| Run time: Ubuntu +5.7 % to +7.9 % against the last two runs of main (limit 10 %) | PASS |
| Review threads | all resolved |
| No secrets, no personal data, no log line of a live team | PASS |
