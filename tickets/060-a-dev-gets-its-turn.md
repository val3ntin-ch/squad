# 060 · A dev gets its turn on the test lane
Status: In review (val3ntin-ch, 24 Dec 2026: the new squad has to test faster; design choices are delegated)
Size: S

## Goal
A tester with many runs in a row does not keep the devs waiting without end.

## Now
Since ticket 047a the tester's run always goes first. A task test with many long runs in a row, each its own `squad heavy`,
takes the lane again each time it is free, and every dev waits until the whole test ends, also for a run of a minute.

## Scope
- In: a run that has waited 15 minutes goes next, in arrival order and whoever asked; then the tester; then arrival
  order. Both programs, `PROTOCOL.md`, the README.
- Out: a second test lane; more than one run at a time; a setting for the 15 minutes.
- A candidate can wait for such a run too, but not without end: after 15 minutes only the runs that arrived before it go first.

- A run that waits with an older squad does not know this rule and lets the tester go first. Its queue file is empty, and
  such a run never counts as late: otherwise it and a new tester would each wait for the other.
- A queue file of this ticket holds `060` and its arrival, and each poll of its run touches it. A file that nobody has touched
  for 2 minutes gets no turn: its run was killed or is suspended. When that run goes on, it has its place again. After a sleep of
  the machine each run waits 15 seconds, so that the others are seen again. `squad heavy --status` lists the runs in the order
  they start, and names those that get no turn.
- Known limit while two versions share the lane: a run of an older squad waits, as before, for a killed or suspended run that is
  first in the old order, and every run waits for a suspended run of an older squad; a new run for at most 15 minutes.
- Known limit after a sleep of the machine: a run that is started in the first seconds after it can go before a run that is due.
  To hold every new run back while a suspended one stands in the queue would cost more.
- The cost on a lane that is always full (a review's simulation, not a measurement): the tester's mean wait grows from 9
  to 29 minutes, the devs' falls from 30 to 22.

## Done when
- [x] `test/smoke.sh`: the dev that has waited 15 minutes runs before the tester; the check fails on `main`. The checks
      of 047a still pass.
- [x] `squad-ts` gives the same order (`ts/test/heavy.diff.test.ts`).
- [x] A waiter of an older squad does not hold the tester back (`test/smoke.sh`, `ts/test/heavy.diff.test.ts`).
- [x] A run that no longer polls does not hold the lane, although a process with its pid lives (`test/smoke.sh`, `ts/test/heavy.diff.test.ts`).
- [ ] On the live team, after the update: no dev run waits more than 15 minutes plus the run in progress and the
      runs that are due before it. The tester's waits are measured too.
