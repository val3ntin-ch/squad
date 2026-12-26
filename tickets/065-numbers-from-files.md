# 065 · A number that squad reads from a file is a number
Status: In review (security; found by the security review of #71 on 26 Dec 2026)
Size: S

## Goal
A text that stands where squad keeps a number in the team's folder never runs as a command, and never stops the function that reads it.

## Now
In `$(( ))` bash runs a command that stands in an array index: `$((now - x))` runs `touch f` when `x` holds
`BASH_VERSINFO[$(touch f)]`. squad calculates with numbers from files in the team's folder, and a sandboxed Codex seat can write
that folder. The watch, a dispatch or the owner's own `squad watch` then runs the seat's command without the sandbox.
Measured on `main` with one test per place (23): the command runs in 9. A number with a zero in front (`08`) ends the function with an
octal error in 20, also behind `|| true`: the watch stops.

## Scope
- In: `digits <variable...>` makes 0 of what is no plain number, before each `$(( ))` with a text from such a file; `num_in` uses it.
- In, both programs: `past <variable...>` (`pastTime`) also makes 0 of a time more than 60 s ahead of the clock: it kept a seat busy, held the lead or
  silenced an alert until that time came.
  `time_in <file>` (`timeIn`) reads each time that the watch keeps in a file. A message shows `?` for a time that is not known.
  When the clock is set back by more than a minute, what was open just before is reported once, early: before this change the alert waited until
  the clock came to that time again.
- In, both programs: a file name, a heading or a queue entry with such a number does not count when squad looks for the next number,
  and no feedback id repeats. `squad queue <seat> first` stops when the name in front is not one that squad writes.
  `squad state --seats` shows no time for one with a zero in front (bash read it as octal) or ahead of the clock.
- Out: other changes in squad-ts (JavaScript runs no text of a file). The test lane's folder (`~/.cache/squad/heavy`): squad gives a Codex seat its
  worktree, the team's folder and the git folder, and Codex's sandbox refuses a write to the lane's (tried with codex-cli 0.180.0 on macOS).
  What else a seat can write into the team's folder: a true time that is written again and again can hold a seat busy
  or silence a reminder. A check of the number does not change that; who may write the folder does.

## Done when
- [x] `ts/test/numbers.test.ts`: 19 places get such a text and nothing runs, then `08` and no error comes; with `digits` switched off each of
      them fails. Names, headings and the queue have their own test, for both programs.
- [x] The same with bash 3.2.
- [ ] The smoke test and the tests of `ts/` pass in CI.
