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
- Out: squad-ts (JavaScript runs no text of a file). The test lane's folder (`~/.cache/squad/heavy`): squad gives a Codex seat its
  worktree, the team's folder and the git folder, and Codex's sandbox refuses a write to the lane's (tried with codex-cli 0.180.0 on macOS).
  What else a seat can write into the team's folder: a false time only makes a message early or late.

## Done when
- [x] `ts/test/numbers.test.ts`: each place gets such a text and nothing runs; each gets `08` and no error comes. Both fail on `main`.
- [x] The same with bash 3.2.
- [ ] The smoke test and the tests of `ts/` pass in CI.
