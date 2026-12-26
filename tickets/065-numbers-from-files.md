# 065 · A number that squad reads from a file is a number, and the test lane writes only its own files
Status: In review (security; found by the security review of #71 on 26 Dec 2026)
Size: S

## Goal
- A text that stands where squad keeps a number never runs as a command, and never stops the function that reads it.
- squad's writes in the test lane's folder change no file outside that folder.

## Now
In `$(( ))` bash runs a command that stands in an array index: `$((now - x))` runs `touch f` when `x` holds
`BASH_VERSINFO[$(touch f)]`. squad calculates with numbers from files in the team's folder and in the test lane's folder, and a
sandboxed seat can write both. The watch, a dispatch or the owner's own `squad watch` then runs the seat's command without the
sandbox. Measured on `main` with one test per place (27): it runs in 14. In the other 13 a guard or a comparison comes first;
they stay as tests.
- A number with a zero in front (`08`) ends the function with an octal error, also behind `|| true`: the watch stops.
- The test lane writes its files (`stopped.<process>`, `seq`, `lock.cmd`, `lock.pgid`, `run.<process>.log`) through a link that stands
  there, and a path in place of the lock's process names a file elsewhere: the file it names loses its content. Both programs.
- The queue's folder as a link: files in the folder that it names are deleted. Both programs.
- `lock.pgid` with 0 or 1 as the group: squad signals its caller's own group, or every process of the user.

## Scope
- In: `digits <variable...>` makes 0 of what is no plain number, before each `$(( ))` with a text from a file; `num_in` uses it. The
  process in the lane's lock is a number. Each file of the lane is made new (`lane_put`: remove, then create only if nothing is
  there). A link in place of the queue's folder is removed. A group to stop is a number above 1. Both programs.
- Out: what else a seat can write into these files (a false time only makes a message early or late; another group's number in
  `lock.pgid`), and the files of the team's folder. A seat that shares the owner's user without a sandbox can run anything already.

## Done when
- [x] `ts/test/numbers.test.ts`: each of the 27 places gets such a text and nothing runs; each gets `08` and no error comes.
- [x] The same file: each lane file, and the queue's folder, as a link: the file it names stays as it was, in both programs.
- [x] The tests fail on `main`; the four that pass there hold what must stay true.
- [x] The same with bash 3.2.
- [ ] The smoke test and the tests of `ts/` pass in CI.
