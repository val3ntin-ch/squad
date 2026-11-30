# 031 · A withdrawn task is not dispatched; a short lock has an owner
Status: Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: M (≤ 1 day)

## Goal
Remove two defects seen on a live team and in the reviews of ticket 030 (val3ntin-ch, 22 Nov 2026: "do all
of them"):
- The lead withdrew batch 85, and squad still sent its queued dispatch to the tester (21 Nov).
- A short lock older than 1 minute is taken as abandoned. This can remove a lock that is in
  use (`squad candidate` and `squad merge` hold theirs for more than a minute), and two
  waiters can both remove a stale lock and both go on (review of ticket 030, known limit d).

## Scope
- In: the dispatch queue (`squad dispatch`, the withdrawal, the waiter, the lost requests after a
  restart); `mutex()` and the places that release a short lock; the smoke tests; `PROTOCOL.md`.
- Moved to the TypeScript rewrite (val3ntin-ch, 30 Nov 2026; each needs a real Claude Code trial): squad
  types nothing while the lead holds a text it has not sent, with the notification after a wait; `seat_mcp only`.
- Out: the heavy test lock (it has an owner already); what a dev or the lead does after a
  withdrawal; any change to review, test or merge rules; the heavy lock's identity per
  repository; a trial script with real agents per release; ticket 021.

## Done when
- [ ] After a task or a candidate is withdrawn, its queued dispatch is removed: no later tick
      sends it, and an event line says so.
- [ ] A short lock records its owner (the process, the machine and its boot). A waiter removes the lock
      only when that owner is no longer alive; a lock whose owner is alive is never removed,
      also after more than 1 minute. A lock folder of an older squad (no owner) keeps the
      1-minute rule.
- [ ] Two waiters that find the same abandoned lock at the same moment: exactly one takes it.
- [ ] `test/smoke.sh` passes in CI (Ubuntu, macOS with bash 5 and bash 3.2), with a test for
      each item above that fails before the change.

## Plan
- Find where a withdrawal is recorded and where the queue keeps a dispatch; remove the queue
  entry in the same step, under the queue's lock.
- `mutex()`: the claim names process, machine and boot; the stale rule tests the process (`kill -0`) on
  the same machine and boot; a left-over claim is removed under `<lock>.break`, so one waiter removes it.
- Tests with the stand-in herdr of `test/smoke.sh`.

## Tests
One smoke test per "Done when" item, each failing before the change.

## Assumptions & open questions
- The owner of a lock is its process, machine and boot. The network name is not used: it changes with the network.
- Known limits, safe (a lock stays, the message names the file to delete): a process number used again in the same
  boot; a crash between the two lines of a removal (`<lock>.break` stays); a claim that cannot be read.
- Known limit: two lost requests of one seat and task, kept by an older squad (no place in the log), around one withdrawal: the
  lead is asked about the first too; squad sends nothing.
- The DISPATCH line decides: a withdrawal after it, also before the prompt, comes after the dispatch.
- A withdrawal and the DISPATCH or DISPATCH_QUEUED line exclude each other (one short lock): a withdrawal is before the line and stops the send,
  or after it, and the task was sent. A withdrawal written by hand in the log does not take the lock.
- A boot that cannot be read (a Codex sandbox on macOS) is unknown, not another boot: the process decides.
