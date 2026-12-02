# 050 · Step A: modules in the shape of step C, and one transaction for each task move
Status: Approved (val3ntin-ch, 1 Dec 2026, "yes to all"); 050a merged, 050b in review; 050c and 050d move to 048
Size: L — split: 050a modules (M); 050b transaction and dispatch (M); 050c merge repair (S); 050d pure core (M)

## Goal
`bin/squad` is one file of about 5,300 lines. After this ticket its source is one file per module of step C
(048), joined into the one installed program, and a task moves only in one short step: take the lock, read the
log, decide, write. Two dispatches of one task cannot both pass the check, and a crash in a dispatch or a merge
is found and repaired from the log. This removes most of the race class (10 of 70 defects in the study of
30 Nov 2026) without waiting for TypeScript.

## Scope
- In: `bin/squad` (moved into `src/`, joined by a build script), `squad dispatch`, the dispatch queue, `squad merge`,
  the watch's repair of an open intent, the event log's extra fields, `test/smoke.sh`, CI, README, AGENTS.md.
- Out (not in this ticket): TypeScript; a rule or a message that no item below names; the enforce mode (039c);
  a change of a lock's form (a seat or another team may still run the bash lock); seat states (045); heavy lock.

## Done when  ← the owner approves exactly this list
- [ ] 050a: the source is in `src/*.sh`, one file per module below; `bin/squad` is the joined file, in the
      repository as today; CI fails when it is not the join of `src/`. No function changes its text in this part.
- [ ] 050b: 8 processes that dispatch the same task to 2 seats at the same moment, 25 times: each time one
      `DISPATCH` and the others refused; a dispatch process killed after its intent and before its `DISPATCH` line leaves an
      open intent that the watch ends with `DISPATCH_FAILED`, and the lead is told.
- [ ] 050b: the lock of a task move is never held during a call of herdr or git, or a sleep (a test with a
      stand-in that takes 5 s: another task's move is not delayed by it).
- [ ] 050c: a `squad merge` killed between the branch move and `MERGE` is repaired: the watch writes the missing
      `MERGE` (`repaired=1`) when the branch is at the candidate, and ends the intent when it is not.
- [ ] 050d: the files of the core (`ledger`, `task`, `seat`, `gates`) call no herdr, git, date or file write; CI
      checks it; each has its fact records (`key value` lines) described at its head.
- [ ] `test/smoke.sh` passes in CI (Ubuntu; macOS bash 5 and 3.2), each new item with a test that fails before the
      change; CI takes at most 10 % longer than on main; `squad state --check` gives the same answer on the
      synthetic logs before and after.

## Plan
- Modules (files of `src/`, joined in this order): `base`, `config`, `herdr`, `git`, `ledger`, `task`, `seat`, `agents`,
  `gates`, `dispatch`, `heavy`, `candidate`, `plan`, `watch`, `read`, `release`, `main`.
- 050a only moves text (the proof: the sorted function bodies of the old and the new file are equal).
- 050b: `transact <decide> [args]`: the lock of 031 (`mutex`, one for the team, at its path `.withdraw.lock`), the decision
  on the log as it is then, the append. the `DISPATCH` of a direct dispatch gets `id=` at its end; before it the log gets an intent (`DISPATCH_QUEUED
  sending id=… intent=dispatch`), which `LEDGER_AWK` hides from each of its readers (`squad metrics` and the raw log show it): `squad state` prints as today. An intent
  ends by its own id, or when the lead withdraws the task. Old lines stay valid.
- 050c: `squad merge` writes its intent (candidate, commit) before it moves the branch.
- 050d: what crosses a seam becomes text records; the nested functions `held`, `sent` and `kv` move out first.
- Each part: test first, one dual review, one fix round, one verifier (val3ntin-ch, 30 Nov 2026). Each part is its
  own pull request to `main`.

## Tests
- 050a: the CI check of the join, and the comparison of the function bodies. 050b: the race, the kill and the slow
  stand-in. 050c: a kill at each step of the merge. 050d: the CI check, with one wrong call put in to see it fail.
- A trial with real agents on the throwaway team after 050b and after 050c, while no live team works.

## Decided (val3ntin-ch, 30 Nov 2026, "yes to all" and "yes all")
- Architecture 1 (ADR 0001); step A in the shape of step C; one joined file per release (Q12); extra `k=v` fields at
  the line end (Q13); merge intent and repair by the watch (Q14); an internal `sending` state (Q15); events written by
  hand are found by `--check` only (Q16).
- 1 Dec 2026 ("yes to all"): the "Done when" list; the order is 050a, 050b, 050c, 050d; a dispatch whose process died between
  its intent and its send: the watch ends it and tells the lead, and squad sends nothing again by itself; the `git fetch`
  of `release_install` goes under the install lock with 050a (a check of 040 failed once on macOS; the cause is not proven,
  but two fetches at once in one repository is a proven weak point). This is the one change of behaviour in 050a.
  Known limit: a fetch that hangs for more than 2 minutes makes another install wait, then fail with the lock's holder named (nothing is left
  behind); a rollback to an installed release takes no lock.
- 1 Dec 2026, evening ("all approved"): pull request 44 (the first 050b, +243 source lines) is closed and 050b comes from a new, smaller
  branch; a dispatch killed between its `DISPATCH` line and its prompt stays as on main (the task looks sent until the stall alarm),
  so the second item of "Done when" says "before its `DISPATCH` line"; it said "before its send".
- 1 Dec 2026, late evening ("allapproved"): 050c and 050d are not built in bash; they are built in TypeScript (048), which starts
  after 050b merges. Until then a `squad merge` killed halfway is repaired by hand, as on main.
- Known limits of 050b: a line that a full disk cuts (the decision says no, the cut line can still hold the task); a killed dispatch that its
  parent has not collected counts as running; a dispatch that fails late can end a newer one of the same task and seat, as on main; a log that cannot be read lets a dispatch go on, as
  on main; the lead's line is repeated while the log refuses a write that `.lead-lines` (on another disk) takes; when the
  append that ends a direct dispatch's intent fails after its `DISPATCH_QUEUED` line, the task is held with no waiter, as on main after a
  kill at that place; `REASSIGNED` can be written without the `DISPATCH` after it, as on main (ticket 051, row 22).

## Assumptions & open questions
- Assumed: `bin/squad` stays in the repository as the joined file, because a linked install runs it from a checkout.
- Assumed, not measured: the whole ticket takes 4 to 6 days of agent work (study).

## Verification (050a, fresh verifier, commit b728acb, 1 Dec 2026)
READY apart from CI; CI on that commit: 1494 of 1494 on Ubuntu (bash 5.3), macOS bash 5.3 and macOS bash 3.2. The smoke job against main (ab41948):
Ubuntu -4 %, macOS bash 5 -3 %, macOS bash 3.2 +9 % (one run each). `declare -f` of the 269 functions is equal before and after the move; after it only
`release_fetch` and `release_install` differ (Q22). `squad state --check` gives the same answer on both synthetic logs. Each piece taken out
makes its check fail. After b728acb only a test (a handshake in place of a `sleep`) and tickets changed. Not shown: a red CI run, an install by a person.
