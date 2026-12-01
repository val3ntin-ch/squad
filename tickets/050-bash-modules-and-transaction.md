# 050 · Step A: modules in the shape of step C, and one transaction for each task move
Status: Approved (val3ntin-ch, 1 Dec 2026, "yes to all"); 050a in review, 050b to 050d open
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
      `DISPATCH` and the others refused; a dispatch process killed after its intent and before its send leaves an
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
- 050b: `transact <task> <decide> [args]`: the lock of 031 (`mutex`), the log read once, the decision, the append. It
  takes the place of `.withdraw.lock`. `DISPATCH` stays the line it is; before it the log gets an intent as extra
  fields at the end of an event line (`id=`, `intent=`), and the state `sending` stays inside the program: `squad
  state` prints as today. Old lines stay valid.
- 050b, technical choices (1 Dec 2026):
  - The lock keeps its file `.team/.withdraw.lock`: a waiter that an older squad started takes the same one. `transact` is the only code
    that takes it. A decision returns its reason; it does not end the process while it holds the lock.
  - The claim comes before the first key: `transact` writes `<seat> <task> DISPATCH_SENDING intent=dispatch owner=<pid>:<machine>:<boot> id=<n>`
    before the `/clear`, so a dispatch that loses the race types nothing into the winner's seat. It is refused when another dev holds the
    task or a live claim of it exists (for a tester or a reviewer: a live claim of the same seat and kind).
  - `DISPATCH` gets `id=<n>` at its end; after the prompt is sent, `DISPATCH_SENT id=<n>` closes the claim. Each other way out closes it too.
  - A claim that ends before its `DISPATCH` is `DISPATCH_FAILED <why> id=<n> sent=0` (`sent=0` is the last word). `LEDGER_AWK` gives it to its readers as
    `DISPATCH_UNSENT`, so it never ends an earlier dispatch of the same task that was sent.
    A queued delivery that fails writes the plain form: it ends the copy in the queue, also for a waiter that an older squad started.
  - A process that ends by a signal or a crash leaves its claim open; only a refusal closes it. An old claim whose seat logged something later
    for the task (a newer `DISPATCH`, an answer) is closed with no effect; a seat that works on a task sent later is no proof. A claim of a task that was withdrawn, moved away or merged meanwhile is
    closed and the lead gets no line. A seat that works, with nothing later in the log, keeps the task, and the lead is asked to look.
  - The decision reads the claim from the log under the lock. The line for the lead is on disk before the claim is closed. The watch does
    this first in its tick, before a restarted seat can get an open task typed.
  - A queued request is on disk before its `DISPATCH_QUEUED` line. A dispatch whose line cannot be written types nothing.
  - Right before its `DISPATCH` line a dispatch checks under the lock that its own claim is still open, so a wrong "gone" (a clock step on Linux) never
    sends a task twice.
  - A process number that was given to a later process (more than 60 s younger than the claim) is no owner.
  - Known limit: a claim of another machine is never ended (one log lives on one machine, ADR 0001).
  - Not changed (review): a deferred contract is not asked for while a contract for the task is being sent by someone else: when that send
    fails, its own caller or waiter says so.
  - Known limits after a rollback to an older squad, with these lines in the log: its contract check takes a `DISPATCH_SENDING` for a hand-out, a
    `DISPATCH_FAILED ... sent=0` ends an earlier dispatch of the same seat and task (as a failed look at the seat did before 050b), `DISPATCH_SENT`
    counts as the seat's next event (an attempt that did not start stays open), and its `--check` prints UNKNOWN for the two new events.
  - The watch ends an open claim whose process is gone (the same proof as a left-over lock, `mutex_dead`), in both gaps: before `DISPATCH`
    (`sent=0`) and between `DISPATCH` and `DISPATCH_SENT` (the lead is told to look at the seat first, as with a lost request).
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

## Assumptions & open questions
- Assumed: `bin/squad` stays in the repository as the joined file, because a linked install runs it from a checkout.
- Assumed, not measured: the whole ticket takes 4 to 6 days of agent work (study).

## Verification (050a, fresh verifier, commit b728acb, 1 Dec 2026)
READY apart from CI; CI on that commit: 1494 of 1494 on Ubuntu (bash 5.3), macOS bash 5.3 and macOS bash 3.2. The smoke job against main (ab41948):
Ubuntu -4 %, macOS bash 5 -3 %, macOS bash 3.2 +9 % (one run each). `declare -f` of the 269 functions is equal before and after the move; after it only
`release_fetch` and `release_install` differ (Q22). `squad state --check` gives the same answer on both synthetic logs. Each piece taken out
makes its check fail. After b728acb only a test (a handshake in place of a `sleep`) and tickets changed. Not shown: a red CI run, an install by a person.
