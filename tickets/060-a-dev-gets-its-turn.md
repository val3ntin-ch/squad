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

## Done when
- [x] `test/smoke.sh`: the dev that has waited 15 minutes runs before the tester; the check fails on `main`. The checks
      of 047a still pass.
- [x] `squad-ts` gives the same order (`ts/test/heavy.diff.test.ts`).
- [ ] On the live team, after the update: no dev run waits more than 15 minutes plus the run in progress and the dev
      runs that are due before it.
