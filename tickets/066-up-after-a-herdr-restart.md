# 066 · `squad up` repairs the team after herdr's session stopped
Status: In review (found in the trial of 27 Dec 2026)
Size: S

## Goal
After the computer or herdr's session stopped, one `squad up` gives the owner a team that works.

## Now
herdr restores the agents by itself (`resume_agents_on_restore`), each without its role, its settings and its permission mode.
`squad up` then finds a workspace with running seats, says "runs without its squad options" for each and leaves them.
Measured in both programs with 7 seats: 7 of 7 without options, 2 or 3 of them blocked at a prompt. `squad down`, then `squad up`: 7 of 7 right in 41 s
(bash) and 40 s (squad-ts).

## Scope
- In, both programs: when the lead and at least one more seat run, none of them has its squad options and no agent is at work, `squad up` closes the
  workspace and starts each seat again in its conversation, as `squad down` and `squad up` do.
- `squad up` in a pane of that workspace would end itself: it says to run it from a terminal outside herdr, and closes nothing.
- As before: a single seat without its options, a seat at work, and an answer of herdr that says nothing about the options. `squad up` closes nothing.
- Out: `seat_restart` stays off by default. herdr's own setting is the owner's.

## Done when
- [x] `ts/test/up.diff.test.ts`: the restored team, the same from a pane of its workspace, with a seat at work, and with the lead alone; both programs do
      the same, and the first fails without the change.
- [x] The same with bash 3.2.
- [ ] A real team of 7 seats: stop herdr's session, run `squad up` once, 7 of 7 run with their options.
- [ ] The smoke test and the tests of `ts/` pass in CI.
