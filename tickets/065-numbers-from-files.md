# 065 · A number that squad reads from a file is a number
Status: In review (security; found by the security review of #71 on 26 Dec 2026)
Size: S

## Goal
A seat cannot make squad run a command, or empty a file, outside the seat's sandbox.

## Now
In `$(( ))` bash runs a command that stands in an array index: `$((now - x))` runs `touch f` when `x` holds
`BASH_VERSINFO[$(touch f)]`. squad calculates with numbers from files in the team's folder and in the test lane's folder, and a
sandboxed seat can write both. The watch, a dispatch or the owner's own `squad watch` then runs the seat's command without the
sandbox. Measured on `main` with one test per place: it runs in 14 of 17.
A test lane lock with a path in place of its process empties the file that the path names, in both programs.

## Scope
- In: `digits <variable...>` makes 0 of what is no plain number, at each place where a text from a file reaches `$(( ))`;
  `num_in` uses it, so a number such as `08` no longer stops a function. The process in the lane's lock is a number, in both
  programs.
- Out: what else a seat can write into these files (a false time only makes a message early or late). A seat that shares the
  owner's user without a sandbox can run anything already.

## Done when
- [x] `ts/test/numbers.test.ts`: each place gets such a text and nothing runs; the lock empties no file. Both fail on `main`.
- [x] The same with bash 3.2.
- [ ] The smoke test and the tests of `ts/` pass in CI.
