# 048 · squad in TypeScript with Effect, side by side with bash, on its own branch (step C)
Status: Approved (val3ntin-ch, 1 Dec 2026, "allapproved, typescipt with effect ... create a separata branch"); 048a merged (PR 46); 048b merged (PR 47); 048c merged (PR 49); 048d split: 048d1 (decision 3, the total task table) merged (PR 52), 048d2 (the watch, the hooks) merged (PR 53); 048e (the other commands) merged (PR 54); the review of the merged branch merged (PR 55); the audit merged (PR 57); two more reviews merged (PR 58; bash's half: ticket 054, PR 59). The defects of the final review: ticket 055 (PR 62). The pull request of `typescript-main` brings all of it to `main`. Open: the second half of 048f, the agents of a bash team next to a `squad-ts` team.
val3ntin-ch approved the wording of the Done-when list below on 2 Dec 2026 ("yes").
Size: L — split: 048a core and `state` (M); 048b dispatch, queue and seat (M); 048c merge with its intent (M); 048d watch and hooks (M); 048e up, down, resume, install (M); 048f whole-team trial and the comparison of the two squads (S)

## Goal
The same commands as `bin/squad`, as a typed program: a pure core that decides on the event log, and an
Effect shell for herdr, git, files and time. A task and a seat change state only through two total tables,
and a call to herdr or git for a dispatch or a merge needs a permit that only its own log line makes. The
new program installs next to bash as `squad-ts`, so val3ntin-ch can run one team on each and compare them.

## Scope
- In: the branch `typescript`; `ts/` (source, unit tests, esbuild bundle); `squad-ts` with the commands,
  options, files, events, exit codes and messages of `bin/squad`; the merge intent and repair (050c, moved
  here); the pure core (050d, moved here); CI for `ts/`; `install.sh` for `squad-ts`.
- Out (not in this ticket): a new rule or feature (the rules of open decision 2 come after parity, one by
  one); herdr; a UI; the seat sandbox (044); a change to bash on `main` other than open decision 3.

## Done when  ← val3ntin-ch approved the direction; this list makes it testable
- [x] 048a: `squad-ts state <task>`, `state --check [log]`, `state --diagram` and `state --seats` print the same
      bytes and exit codes as `bin/squad` on `test/fixtures/*.log`, an edge log and 200 generated logs, and refuse a
      wrong call or `team.conf` with the same message (a differential test in CI: 0 differences). Where bash prints
      in awk's hash order (holders, reviewer lines, `COUNT` lines), the lines are compared as sets.
- [x] 048b: 8 processes x 200 dispatches of the same tasks to 2 seats: 0 double `DISPATCH`, 0 lost lines;
      a dispatch killed with -9 at each of its steps leaves an attempt that the watch ends or shows, 0 lost; a
      property test feeds each refusal's next command back and it is accepted.
- [x] 048c: a `squad-ts merge` killed with -9 at each step is repaired: the missing `MERGE` (`repaired=1`)
      when the branch is at the candidate, else the intent ends and the lead is told. (`ts/test/merge.kill.test.ts`: kill -9 at each of 12 git calls, then
      `squad-ts _repair`: 0 open intents; a full merge, or no move (a kill before the intent line leaves nothing to
      repair; after it, the intent ends and a line is kept for the lead); CI on Ubuntu and macOS.)
- [x] 048d: a seat hook takes at most 100 ms, median of 50 runs on a 20,000-line log on the owner's Mac;
      CI fails when a file of the core imports `effect`, `node:fs`, `node:child_process` or reads the clock.
      (`ts/scripts/hook-timing.ts`, 14 Dec 2026, the owner's Mac at load about 22, nice 19: PostToolUse 77.2 ms, Stop
      79.3 ms; bash 102.8 and 315.6 ms. CI on 1ed3da3, Ubuntu (fails over 100 ms): Stop 61.7, PermissionRequest 61.9,
      PostToolUse 61.7 ms with a wait open and 59.6 with none; macOS prints only: 53.4, 52.2, 46.3, 54.6 ms.)
      `ts/test/core-imports.test.ts` runs in `npm run verify`; a wrong import put into core/look.ts fails it.)
- [x] 048d (decision 3, 12 Dec 2026): a team names the program that runs it (`.team/.runtime`, a symbolic link to
      `squad-ts`; no link: bash). `squad-ts dispatch`, `merge`, `_repair` and `_queue` on a team without the `squad-ts`
      link exit 1 and change nothing (log, lock file, git, herdr calls); bash refuses the same way on a `squad-ts` team
      (pull request to `main`); `state` reads every team. A test shows each refusal fails with the guard taken out.
      (`ts/test/runtime.test.ts`: 3 marks x 4 commands, 3 fail with the guard taken out; bash: PR 50, merged as 02465fa,
      smoke block "048 decision 3", 19 of 23 checks fail with the guard taken out; verifiers READY on both halves.)
- [x] 048d: the task table is total: a missing (state, move) pair fails `tsc` (`ts/test/table.types.ts`), and the
      new table gives the same states as bash on 20,000 generated logs (0 differences). (`DIFF_LOGS=20000
      ts/test/state.diff.test.ts`, 13 Dec 2026: 0 differences, 3.9 h; `table.test.ts`: the same as the row fold on 20,000
      random sequences; a removed move fails tsc, a changed cell fails both tests.)
- [ ] 048f: a throwaway team on `squad-ts` (one Claude and one Codex seat) runs a whole task (contract,
      build, test, review, candidate, merge, restart); its log passes `squad state --check` of bash and of
      `squad-ts`, and a bash team runs next to it on the same Mac with no lock or file conflict.
      (23 Dec 2026, run F of ticket 041: the whole task, the restart and both checks pass. The bash team next to it had its watch and 25 heavy runs,
      with the one machine lock: never two runs at once, the squad-ts runs waited 5 to 10 s. Its agents did not start: a new folder asks the owner
      "Trust this repository?", and squad answers no such question. Open: the same with the agents of both teams.)
- [ ] CI is green for `ts/` (unit, differential, race and kill tests) and for `test/smoke.sh` on bash.

## Plan
- Architecture: `reports/048-architecture-2026-12-01.md` (local, not in the repository; ADR 0001 stays). `move(request)` for each
  write, `view(question)` for each read. Core: codec, `evolve`, `decide`, gates, seat `classify` and `may`,
  projections; synchronous and pure. Shell: Effect services for the log, the lock, herdr, git, the clock.
- Lock: a SQLite write transaction (`node:sqlite`, `BEGIN IMMEDIATE`) on `.team/.lock.db`; the kernel frees
  it when a process dies. Prototype numbers below. The heavy lock keeps bash's form.
- State machine: a total table of 8 task states x each event, and one for an attempt (queued, sending,
  sent, started, ended); a missing pair is a type error. A seat reading that failed is `unknown`, and
  `unknown` permits nothing.
- Order: 048a (oracle: bash on the same logs), then 048b, 048c, 048d, 048e, 048f. Each part: tests first,
  one dual review, one fix round, one verifier, its own pull request to `typescript`.
- Runtime: Node (measured below), run by a recorded absolute path; effect and esbuild pinned exactly,
  installed with scripts blocked, signatures checked.

## Plan of 048c (7 Dec 2026)
- Port `cmd_merge` (src/candidate.sh) and `candidate_check` (src/gates.sh) as bash runs them: the same refusals, texts,
  exit codes, lines and git moves. The decisions go into the core (pure: the record, the receipt, the log and the git
  answers in, a refusal or a plan out); the shell runs git through Effect.
- The intent (decided 30 Nov): before `git update-ref`, a line on the candidate's key, `lead CANDIDATE-<n> MERGE_INTENT
  id=<id> base=<b> sha=<s>`, in the lock. Only that line makes the `Permit` that the update-ref call needs (the
  architecture's keyed effect). `CANDIDATE_MERGED ... id=<id>` ends it; so does `MERGE_INTENT_ENDED id=<id> why=...`.
  `state --check` of bash replays only `T-` keys, so a candidate key's line is no event of a task for it.
- The repair (`squad-ts _repair`, called by the TypeScript watch in 048d; the kill test calls it), for an intent with no
  end whose process is gone, holding the candidate lock and waiting while git holds the branch's lock: when the team
  branch contains its `sha` (at it, or moved on after it), the missing `MERGE` lines and `CANDIDATE_MERGED` with
  `repaired=1` (the log says what git did, as the Done-when list asks), after the worktree's files follow
  (`read-tree -m -u`); when they cannot, the lead is told to fix that worktree. A candidate merged again meanwhile ends
  the intent (`why=merged_by_another_merge`). Else the intent ends and the lead is told. The line for the lead is kept
  before the event (bash's `lead_keep`). This is 051 row 1. git gets `commit` only after its `prepare: ok`, so git
  never moves the branch after its merge is gone unless it holds the branch's lock.
- Dispatch gets the same `Permit` (its herdr prompt needs the permit of its `DISPATCH` line) and the table of an attempt,
  so the architecture's points 4 and 5 hold for both moves. Known limit: bash's log names an attempt by id only from its
  intent to its `DISPATCH`, so the table has the states sending, sent and ended; queued and started carry no id in the log
  and stay read from the task's events. An id on those lines is a change of the log format: after parity, with the courier
  of the flow (architecture point 7).
- Tests: `merge.e2e.test.ts` against `bin/squad` (a team with a candidate built by bash's `squad candidate`, fixed git
  dates, the receipt written by the test: no `squad heavy`, whose lock is machine-wide); `ts/test/merge.kill.test.ts`: a git
  stand-in kills `squad-ts merge` at its call K, then `_repair` runs; pass: the branch is at the candidate with every
  `MERGE`, or it did not move and, when its intent was written, the lead was told, and no intent is open.

## Plan of 048d (12 Dec 2026)
- Measured first (12 Dec 2026, this Mac, throwaway teams with the smoke test's herdr stand-in; scripts become tests):
  | Test | Calls | Result |
  |---|---|---|
  | bash holds its lock (`.withdraw.lock`), `squad-ts dispatch` runs | 1 | not waited: dispatched in 366 ms |
  | `squad-ts` holds its lock (`.lock.db`), bash `dispatch` runs | 1 | not waited: dispatched in 896 ms |
  | race, 8 processes, half bash, half `squad-ts` | 4,800 | 0 tasks sent twice |
  | one bash and one `squad-ts` dispatch per task, gaps 0 to 1.5 s, logs of 0 and 12,000 lines | 720 | 0 |
  | bash stopped (SIGSTOP) 0 to 117 ms after it takes its lock, `squad-ts` dispatches the task | 620 | 0 |
  | a withdrawal while herdr types the task, bash and `squad-ts` | 6 | same order in both: DISPATCH, WITHDRAWN |
  The two locks do not see each other (proven). The intent line that each program writes in its own lock stopped
  every double (bash stopped up to 15 ms: `squad-ts` wins and bash refuses; from 19 ms: bash wins and `squad-ts`
  refuses). By the code, a window of a few ms is left between bash's read and its intent line; no test hit it.
  The mark enforces architecture point 8 (one program per team from `up` to `down`) and closes that window.
- The mark: `.team/.runtime`, a symbolic link made in one step (`ln -s`, fails when it exists), read with `readlink`.
  Target `squad-ts`: a team of `squad-ts`. No link: a team of bash (every team made before). Anything else (another
  target, a plain file, a link that cannot be read): both refuse every change. `squad-ts up` makes it (048e); the
  tests make it by hand until then.
- `squad-ts`: `dispatch`, `merge`, `_repair`, `_queue` check the mark before any change, lock or herdr call (only the
  git reads that find the team, and the read of `team.conf`, come first, as in bash). A command that is not in
  `squad-ts` yet names bash only on a bash team (not on a team of `squad-ts`, nor with an unknown mark).
- bash (pull request to `main`, then merged into `typescript`): `find_repo` refuses on a `squad-ts` team or a bad
  mark, except for the reading commands `state`, `status`, `doctor` (`tokens` keeps a cache in the team and
  `metrics --csv` writes a file: the dual review of 12 Dec found both, so they are refused; `usage` reads no team).
  Known limit (CodeRabbit, PR 50): the guard is no migration barrier. A mark is made only when `squad-ts` starts a
  team; a mark added to a team that bash runs leaves bash's running watch and waiters writing. Moving a team between
  the programs is not in 048 (option C was not chosen) and needs its own ticket.
- The task table: one total map, state x (role, event), built from today's rows; `Fold` reads it. A missing pair
  fails `tsc`. Proof: 0 differences from bash on 20,000 generated logs.
- Then the watch (it calls `_repair`), the seat hooks (100 ms) and the import check of the core: 048d2 below.

## Plan of 048d2 (14 Dec 2026)
Study first (reports/factory-study-watch-2026-12-14.md, local): Kubernetes controllers, client-go leader election,
Erlang/OTP, systemd, Temporal, Gas Town and Gas City, OpenHands, Copilot, Claude Code and Codex hooks, Effect
TestClock, FoundationDB and TigerBeetle simulation testing. Taken here, all with bash's behaviour (parity):
- One tick is a pure function of what it reads: the log, the seats' states and screens, herdr's agent list, the marks
  in `observer/` and the clock. It returns the effects (lines, notices, restarts, files); the shell runs them. It keeps
  nothing in memory between ticks (a controller's level-triggered reconcile).
- Every effect that a second watch could repeat (a notice to the lead or the owner, a restart, a kept line) has a key,
  named as bash's mark file, claimed in the lock before it is sent. Two watches, as bash allows, send it once.
- `squad-ts watch`: a tick, then 20 s after it ends (`SQUAD_WATCH_POLL`, as bash's sleep); a time limit on every outside
  call. At start it runs `_repair` and takes the seats as they are: a seat that runs is never restarted at start.
- The ticks of bash in the order of `cmd_watch`, one step at a time, each with its differential test against bash on
  the same throwaway team (output, log lines, herdr calls, files): `intents_tick` with `_repair`, `lead_lines_tick`,
  `notices_tick`, `watch_once` (seat states, trouble, idle devs, restarts, the screen), `watchdog_tick`, `ui_sync`,
  `report_lost_requests`, `owner_wait_tick`, `nightly_tick`, `observe_tick`; `--once` and `--observe`.
- The hooks (`seat-hook`, `session-id`): one small entry that writes its line and exits; the command line that the
  agents' settings hold stays the same (Codex trusts a hook by the hash of its command).
- Proof: a tick simulator (TestClock, seeded faults: two watches, a watch killed between the claim and the send, a hook
  during a tick, herdr that hangs): each effect key goes out at most once, a dead seat is restarted or reported within
  a bound. Recorded synthetic runs of bash replayed into the TypeScript tick: 0 differences but the listed bash
  defects (ticket 051). The hook timing script (100 ms, median of 50 runs, 20,000-line log). The import check of the core.
- Kill test: the watch killed at each outside call; the next tick ends in the same state as an unkilled one.
- **After parity (decided 14 Dec 2026, see "Decided by Claude under val3ntin-ch's delegation"):**
  W6b a 5 s time limit on every hook (the default is 600 s); W7 the agents' own signals (Claude Code `StopFailure`,
  `idle_prompt`, Codex model errors) before the screen. W5 (a growing wait between restarts) and W10 (a hook that
  tells the owner when the watch stopped): no, and not now.

### Done in 048d2 (14 Dec 2026, branch ts-048d2, PR 53)
Each tick has a differential test against bash on copies of one team (exit, screen, herdr calls, events, files):
intents 8 cases, lead-lines 6, notices 22, the look at the seats (`watch_once`) 23, the per-seat tick
(`seats_tick`) 35, watchdog parts 1-3 26, ui_sync 7, report_lost_requests 15, owner_wait_tick 12, nightly_tick 14,
observe_tick 22, one look of the whole watch (`squad watch --once`, 3 teams), the hooks 25 (real hook JSON): 0
differences. Every test fails with a rule of its tick taken out.
- `watch-kill.sh`: `squad-ts watch --once` killed with -9 at each of its herdr calls (34 to 41: the count depends on the run), then one look: 0 lost, none
  sent three times. It found 2 orders that lose a message (bash has them too: ticket 051): a seat's trouble mark
  before the line to the lead, a notice's owner mark before the notification. Fixed: the mark says untold until the
  send, and the owner mark comes after the notification.
- `watch-twice.sh`: two watches at once. bash sent 4 lines twice in 3 rounds; squad-ts 0 in 5 rounds: each look takes
  `observer/.watch.lock` (one minute at most), so the second reads the first's marks (plan W2).
- A herdr call has a time limit (SQUAD_HERDR_LIMIT, 60 s; a start: its own --timeout and 30 s); bash has none.
  `herdr-limit.test.ts`: a herdr that hangs ends the look in 3.4 s with a 1 s limit.
- Found by the whole-watch test: the stall check and team_has_work counted dispatch-intent lines, which LEDGER_AWK
  skips. Fixed.
- Built since in 048e (PR 54): with `seat_restart on`, the start itself (`start_seat`), which is `squad up`'s. In 048d2 every path up
  to it is ported and tested; at the start the owner is told that the seat needs a restart.
- Not done, against the plan: the time limit covers herdr, the herdr socket and gh (nightly); the repair's git
  calls in the watch, osascript, ps and date have none yet (bash has none on any of them).
- Not done, against the plan: `watch-kill.sh` kills at each herdr call, not at each outside call, and compares the
  messages and the lock, not the whole state. The git calls of the merge repair have their own kill test
  (`merge.kill.test.ts`, 048c: a kill at each git call, then the repair).
- Not done, against the plan: the tick simulator (TestClock, seeded faults) and the replay of recorded bash runs. Two
  of its faults have their own tests instead: two watches at once (`watch-twice.sh`) and a herdr that hangs
  (`herdr-limit.test.ts`); a hook during a tick and "a dead seat restarted or reported within a bound" have no test
  yet. They move to 048f, where the trial gives the recorded runs.
- Design, against the plan: the core holds the ticks' pure rules and texts (`core/watch*.ts`, `core/look.ts`); the
  ticks themselves read and act in the shell, in bash's order, because each is checked call by call against bash's.
  One look lock (`observer/.watch.lock`) takes the place of a claim per effect key, and a mark is written after its
  send: a kill gives a message at most twice, never not at all.
- Before parity, decided under val3ntin-ch's delegation of 14 Dec 2026 ("I don't want to hear what I decide, it's on
  your side to provide the best solution"): the herdr time limit, the look lock, the mark after the send and the
  intent lines in the stall check. Each fixes a lost or doubled message that a test measured; the 7 Dec decision
  (bash defects after parity) holds for every other defect, listed for ticket 051.

### Done in 048e (15 Dec 2026, branch ts-048e-pr)
Every command of bin/squad is in squad-ts but `_install-release` (only install.sh calls it, and it runs bash's
bin/squad; squad-ts gets one when a release carries its build, at the cutover; `upgrade` refuses as on a checkout). Each has a differential test against bash on copies of one team (exit, output, herdr
calls, codex, gh and open stand-ins, events, files), 0 differences, and fails with a rule of it taken out:
- The seats' commands: `done` (the acceptance gate, done_check runs, the kept notice) 38 cases, `candidate`
  (`--from`, `--without`, branches and worktrees compared) 22, `seen`, `wait-owner`, `notify` 17, `nightly` 12,
  `feedback`, `decisions` 12, `queue` 14 (live waiters), `consult` and `plan` (`--check`, `--critique`, `--approve`;
  a codex stand-in records each call) 32.
- Tests and reading: `heavy` (the lock and queue, the time limit, hung runs, a dead waiter, the tester first,
  `--sample`, batches with the flake rule, a dev's snapshot, a candidate's receipt, non-ASCII text and paths) 35, `git`, `herdr` 18,
  `status`, `usage`, `statusline`, `herdr-line`, `defect`, `tokens`, `metrics` (bash's squad-metrics.py) 20,
  `report` (the page, `--open`, one `--live` frame, C and UTF-8 locales) 9.
- The internal commands of the smoke test: `_machine` (the machine's identity, not its network name) and
  `_owner-filter` (a template's owner sections and their errors) 10.
- The team: starting a seat and the watch's restart (048d2's "Not yet": done) 41, `start-seat` and the team files
  from the templates 10, `init`, `new`, `update-conf`, `config`, `presets`, `_render` 21, `up`, `brief`, `down`,
  `clean`, `timed`, a non-ASCII repository, `--help` 22 (and `timed` under TERM, INT, HUP), `doctor`, `permissions`, `ui-setup` 11.
- Deliberate differences: the hooks, role files, helper panes, Codex rules and herdr's status line name squad-ts's
  program; `up` and `init` write the `.team/.runtime` link to squad-ts and refuse a team of bash or an unknown mark.
- Not tested then: `plan --approve` typed by the owner (tested since 22 Dec 2026, `plan-approve.test.ts`); a consult with no codex installed; the brief
  of a seat that is neither Claude nor Codex; `report --live` once its input ended; the coloured frames.
- Bash defects found while porting (squad-ts keeps them; ticket 051): `candidate` prints "CHANGESCHANGES";
  `decisions` with no DECISIONS.md exits 2 silently; a decision title keeps a stray byte of its "·" in the C locale;
  a reviewer's `done` with no report prints a shell error; `heavy_clear_stale` prints a shell error with no
  lock.pgid; `heavy --batch` leaves its snapshot file after a refusal; `up` refuses an agent with no workspace_id;
  `timed` prints "Killed: 9" (on Linux: "Killed" with the subshell's text); `tokens` lists the tasks still open in awk's
  hash order, which differs between awks (the test compares those rows by task); bash 5.2's `init` shows the full home path; `report --live` redraws in a busy loop on
  EOF; the watch shows a "**merged**" TASKS.md row as todo; the deep-pass key is recorded before the message is sent;
  a signal during `heavy`'s snapshot setup leaves the setup running; a consult folder that takes no file makes
  `consult` try numbers forever;
  plus the kill orders fixed in 048d2 (trouble mark, notice owner mark, owner_alert mark, lost-request claims).
- Review (GPT and Claude Opus, 15 Dec): fixed, each with a test that fails without the fix:
  - `help`, `-h`, `--help`, `version` and an unknown command were missing. A command's `-h` or `--help` now prints
    the help and changes nothing, as in bash; `herdr` passes it on.
  - `timed` stopped by TERM, INT or HUP now stops the command's group and exits 130.
  - `candidate` stops with git's error when git cannot make `candidate/<name>`.
  - The dev check of `done` writes both streams straight to its log, in order and of any size; the tail on
    stderr is `tail -15`.
  - Text and paths reach child processes as their UTF-8 bytes, also for a repository or a home under a non-ASCII
    path (`heavy`, `timed`, `up`, `clean`, `init`, `start`; the paths from the environment); the heavy lock's
    target is written as bytes.
  - Without a test: `heavy` called the stale-lock mutex twice; `plan --approve` took a folder as a proof (it needs a
    terminal, so it shares the `--check` proof function, which its tests cover).
- CodeRabbit (PR 54): fixed, each with a test that fails without the fix:
  - `git` and `herdr` read the team's mark by the folder's bytes: under a non-ASCII path they ran on bash's team.
  - The stale cleanup of `heavy` stops the run's group again: the leader's start time kept a trailing space and lost
    its words after the first, so a living leader looked like a reused pid.
  - A signal during a dev's snapshot setup stops the setup before the lock is free.
  - A consult folder that takes no file ends the consult with the error; only a taken number moves on.
  - Installed under a non-ASCII path: the templates, presets and the program's path in the team files are its bytes.
  - `tokens` on a session of 5,000 calls: the text-to-bytes helpers take any length (no spread into one call).
  - Without a test (it needs a terminal and a race): `plan --approve` seals the digest of the text it checked and wrote.
- CodeRabbit (PR 54, second pass on the fixes): fixed, each with a test that fails without the fix:
  - `brief` keeps a non-ASCII `HERDR_SOCKET_PATH` as its bytes in `herdr.sock` (and `up` compares it as bytes).
  - `up` from outside herdr starts the team under an install path with a quote or non-ASCII text.
  - A run cancelled during a setup that ends well on TERM does not start the heavy command.
  - `decisions` drops the whole "·" of a title in a UTF-8 locale, as bash does there (one byte in the C locale).
  - Help under a non-ASCII home names the user team file by its bytes (it was encoded twice).
  - A cancelled run never records a pass, also when its command ends well on TERM: no receipt follows it.
  - squad-ts reads "·" as one character in a UTF-8 locale, as BWK awk and gawk do; on a host whose awk reads bytes
    (mawk) bash keeps one byte, and the UTF-8 cases of the decisions and report tests are skipped there.

### Review of the merged branch (20 Dec 2026, branch ts-048-review)
After 048e, the whole `typescript` branch (048a to 048e, +16,242 lines) had one more review: four Claude Opus reviewers,
one for each part (the core; the moves; the watch, hooks and heavy; the commands, install and CI), and one GPT reviewer
on all of it. 35 findings, 7 major. Each fix has a test that fails without it, except where noted.
- Major:
  - squad-ts run through a symbolic link found no templates or presets: one `squadHome`, from the program's real path,
    as bash's; in a release folder it names `<share>/current`, as bash does (a second review found the real path
    alone would give away the release's own folder).
  - `install.sh` did not install `squad-ts` (in this ticket's scope): `install.sh --link` now builds `ts/` and writes
    `squad-ts`, a launcher that runs the bundle with the real path of the node that built it; no Node 24: bash's squad
    alone, said. Not from a release (known limit, CodeRabbit on PR 55): squad-ts has no team pin (ticket 040) and its
    `upgrade` refuses, so a team's hooks would follow each new release; a release install removes an old launcher (no
    test: it needs a tagged release).
  - `tokens` and `report` ended with V8's "invalid array length" on a session file over 128 MiB (real ones: 150-170 MB).
  - A heavy run stopped by a signal logged `HEAVY_END` and a candidate receipt, and a setup that ended well on TERM was
    recorded as done; bash's trap exits 130 with none of these.
  - The merge repair: a git that committed the move and then ended badly ended the intent as "nothing moved"; a log
    append that stopped halfway made the repair write a task's MERGE twice; an unreadable candidate record closed the
    intent with no task MERGE. Now: the intent stays open for the repair, only missing lines are written, the record
    is waited for and the lead told once.
  - A `.break` left by a killed cleaner blocked a lock for ever (bash too: ticket 051), and the watch's look lock with a
    reused process number was never broken: a `.break` is freed when the cleaner it names is gone, and the look lock
    when its holder's process started after the claim (the final rules; the first fix used ages, see the second
    review and CodeRabbit below).
  - The hooks' command put the install path in single quotes without escaping one in it, so a path could run a
    command at each hook (bash too: ticket 051).
- Minor, as bash: an empty environment variable is unset (`${VAR:-default}`); the watch reads HOME and the heavy
  folder as bytes, from the same helper as `heavy` (no test of the bytes); `squad ""` is help; `init` checks its options first; `down` reads no
  team.conf; `doctor` prints its tool lines before a team.conf error; `timed` with a missing command prints perl's
  line and exits 2; `up.log` has one descriptor for stdout and stderr (no test); an empty `base` line keeps the base; a
  report row `01` is row 1; a `Tested:` line that ends in CR names its commit; `done_check` lines come from the one
  team.conf reader; a dangling review link does not crash `done`.
- Minor, squad-ts's own: `leadLine` writes through `leadKeep` (no test: a race); a system error in a command is one
  `squad:` line, not a stack trace; the Codex usage is read from the file's end (same line as before; 120 MB file:
  322 MB to 162 MB at most, and one 1 MiB step when the newest line is at the end); a queued dispatch writes its request
  file before the call returns, as bash's subshell; one copy of `candidate_check`, `check_lines`, `lead_verdict`,
  `report_rows`, `subst` and of the UTF-8 helper.
- Tests made stronger: `up.diff` compares the locks a run leaves; the hook timing measures PermissionRequest's write
  (median 66.7 ms on the owner's Mac at load 6, each run's detached alert ended first, limit 100; bash 205 ms); `watch-twice.sh` fails when a needed line is
  not sent; the watch-restart test fails with the restart taken out; `install-path` ends the detached `up` it starts;
  `heavy-signal` asserts no `HEAVY_END` at all and no recorded setup.
- Kept: the `readWords` copies (each follows its caller's word split); the program path in `pane run` and in herdr's
  TOML is quoted for the shell (and escaped for TOML since 22 Dec 2026). Known limit: the newest review file is chosen by its target's time when it is a link
  (BSD ls -t, macOS); GNU ls -t takes the link's own time, so bash on Linux can choose another one.
- A second review of these fixes (the same five reviewers, new agents) found 25 more, fixed, each with a test that
  fails without it unless noted:
  - the Codex usage reader looped for ever when a 1 MiB step started with a newline; empty queue variables gave 0;
  - two request files of one waiter (the call and the waiter both wrote one): the call is now the one writer;
  - in a release folder squad-ts named `<share>/<tag>`; it names `<share>/current`, as bash;
  - a line cut by an append that stopped had the next line glued onto it: the append ends a cut line first;
  - the look lock: taken by its holder's start time (a live holder that started after the claim is another
    process), never by age, and removed only by its own holder; a `.break` names its cleaner (the race of four
    cleaners: no test);
  - the repair takes a candidate's tasks from its CANDIDATE line when its record is gone, and ignores a record of
    another build;
  - every system error, also in `init` and the other `io` commands, is one `squad: cannot ...` line; `down` in a
    repository with no team says no workspace is open;
  - `timed` and `heavy` run a file with no `#!` line in sh and give perl's line and errno when a command cannot run;
  - `install.sh` removes a stale launcher, runs `npm ci` after a lockfile change, and says to run it again after a
    change of Node (a release folder is no longer built at all: see the install item in the Major list);
- CodeRabbit (PR 55), fixed, each with a test that fails without it unless noted: a waiter matches its request file
  by its number and its task apart (the waiter 123 of T-1 took the file of task T-123-T-1); a request file never
  written is logged (DISPATCH_LOST) and told to the lead; a cleaner's `.break` is freed only when its process is gone
  (a live cleaner paused for a minute lost it); the start-time check reads the clock before `ps` (no test: a pause);
  SQLite's "unable to open database file" is one `squad:` line; `lastLineWith` scans each step once (a 64 MB last
  line: 1267 ms to 40 ms; no test of the speed); the tests take a path with a space, a quote or `#`.
  - tests: the CRLF case names a real commit; the queued-request test waits for the waiter; `lastLineWith` has a
    memory bound (under 150 MB on a 200 MB file; a whole read: 472 MB); the hook timing lets each alert end.

### Audit of the whole branch (22 Dec 2026, branch ts-048-audit)
Four Claude Opus reviewers (core and moves; watch, hooks, heavy and team; tests, CI and real tools; documents) and one GPT reviewer read
the program at 219b49c. A throwaway team with real agents ran it for the first time (048f). Each fix has a test that fails on the old program, unless noted.
- Critical: `plan --approve` ended at once on a real terminal, so a team that needs a plan could start no work. `process.stdin.isTTY`
  opened the terminal without blocking. A test types the word on a pseudo-terminal, in bash and in squad-ts.
- Critical, found by the trial, also in bash: the lead and the observer got `--add-dir` for the folder above the worktrees. Claude Code
  2.1.326 and later asks for trust there, so both seats stopped at a dialog. They get each worktree now: the repository's trust covers those.
- Major:
  - the role files named bare squad commands where the team's program must stand, and `squad <path> herdr agent` where herdr itself is meant;
  - the git guard passed joined and cut options (`branch -Df`, `--forc`), and `switch -C`;
  - a failed nightly run was lost when squad was killed after its mark;
  - `heavy ... | head` ended squad and left the machine's lock, with the command running and no limit on it;
  - a hook and a look that saw the same dialog told the owner twice. One claim per alert now; the end of a dialog takes the claim away,
    so a new dialog is always told.
- Minor: a signal left the child of `squad git` or `squad herdr` running; feedback was cut inside a character
  (squad-ts cuts at a character on every system; bash on Linux, with GNU cut, still cuts bytes); a reader that left early got a
  stack trace; `candidate --from` left copies after a kill; `report --live` did not end on Ctrl-C; `up` printed nothing until its end; two
  `init` at once failed; `clean` skipped a folder with a non-ASCII name; a child's output was cut at 1 MB; a consult that could not
  write its answer told nobody; the test of a cleaner that lost its `.break` could not fail.
- 116 wrong or old statements in the documents, templates, presets and comments are corrected.
- Second round: four new Claude Opus reviewers and GPT read the fixes. No critical defect. Fixed, each with a test that fails on 7075ee2:
  - the git guard, also in bash: `switch --discard-changes` threw uncommitted work away; an option after a value `--` was not looked at;
    (`branch --sort -committerdate` is refused on purpose now: `--sort=-committerdate` works);
  - `merge ... | head` ended squad after the branch moved and before the merge was recorded;
  - `heavy` on a terminal that closed left the lock and the running command;
  - `init` twice at once could write a broken team.conf: one process makes it now, under the conf lock;
  - a caller that waited for the alert's claim could tell an old dialog in the place of a new one: nobody waits for the claim now;
  - a failed nightly run could be told twice (by squad and by a watch); a waiter that Node could not start (ENOMEM) left its task queued
    for ever; a consult that broke had no `CONSULT_FAILED` line; Ctrl-C reached herdr twice; `squad herdr ... | head` gave exit 141;
    a signal to `up` outside herdr left the attached session; `squad report` in the lead's role had no full path.
- A command in a line that squad writes to a seat ("send it again: ... dispatch ...") names the program's full path, quoted when it has to be;
  before, a team of squad-ts was told to run a bare `squad`, which is bash's program and refuses that team. The words of the lead or the owner
  in a dispatch, a rule or feedback are typed as they are. An agent without a name (herdr 0.9.5 leaves the key out) is adopted again.
  `squad git` refuses `rebase --exec`, `rebase --no-ff`, `rebase --update-refs`, `stash clear` and `stash export`, and reads every word with a `-` as an option in `add`, `rebase`,
  `switch` and `branch` (a value hid the options after it); 10,000 random commands against git 2.56 found no hole, and both programs agreed on
  each. The verifier then found `stash export` and `rebase --update-refs`, which those commands did not contain; both are refused now. `squad notify` names a seat when herdr refuses the message. Both are in bash's program too (ticket 053). The tests run in an empty home folder with no herdr, team or settings variable of the
  person who runs them, so none can reach a real herdr. New tests: the socket of every herdr call of `dispatch`, `notify` and the watch's lead
  lines, and nine `up` cases (resumes, a failed resume, `--fresh <seat>`, a pane in use, a name taken, a Gemini seat).
- Known limits of the audit: what a command prints (its refusals and hints) still names `squad`, not the program's path. A dev or tester seat added
  to a running team is not in the lead's and the observer's folder list until they start again. A resumed Claude seat keeps the role text
  that its conversation started with (Claude Code records it, see `--system-prompt-snapshot`): `squad up --fresh <seat>` gives it the new text.
  An interrupt sent only to `squad-ts up` (`kill -INT <pid>`) while a terminal is attached does nothing: Ctrl-C there reaches herdr itself;
  `kill <pid>` works. When a dialog ends in the same moment in which the next one starts, the owner can be told of the new one twice.
- The trial so far: 7 real seats (5 Claude, 2 Codex) started in 33 s; `down` left no process; the second `up` briefed the lead, which wrote the
  specification, the decisions and the briefs; the planner and its critic wrote the plan, and `plan --check` accepts it. The steps after the
  owner's approval (contract, build, review, candidate, merge, restart) are not proven yet.

### Third and fourth review of the whole program (22 Dec 2026, branch ts-048-merge-main)
Round 3 divided the program by scenario, not by file: messages to seats; code that reaches the main branch and security; a team's life; the
proof (tests, CI, documents). Four Claude Opus reviewers and one GPT reviewer read 54fcb58. Round 4, five new reviewers, read the fixes of
round 3. No critical defect in either. Most were in bash's program too; both are fixed, each with a test that fails without the fix. Round 5, five new reviewers, read the fixes of round 4 and their
part for `main` (ticket 054): 9 minor findings, no lost or doubled task, all fixed.
- Messages to seats:
  - two direct dispatches of two tasks to one seat at once typed both into it; a dispatch now holds the seat's delivery lock, and the second one
    waits in the queue. A lock whose owner is gone is cleared by one caller at a time (three callers at once, 100 tries: two owners in 31 before, in 0 now);
  - a queued dispatch of a task that was merged meanwhile is dropped (`DISPATCH_DROPPED merged`);
  - a refused `/model` after an escalated round no longer loses the mark, and the log no longer names a model the seat does not run;
  - herdr that answers too late: the pane decides whether the task started; it was logged as failed and sent twice (squad-ts only);
  - a dispatch that waited in the queue since before a notice or `wait-owner` is no answer to it, nor is a contract that squad sends itself. Every
    line that ends a dispatch now says `contract=1` or `contract=0`: without it, a contract that timed out right after the test of its task
    was sent made squad send that test again (found by the verifier of ticket 054).
  - a contract that gave up in the queue closed the tester's running test, and the next dispatch cleared the seat in the middle of its work. A
    request that ends in the queue is now logged as `DISPATCH_LOST` or `DISPATCH_DROPPED`, and the seat's work goes on; `DISPATCH_FAILED` and
    `DISPATCH_NOT_STARTED` mean that the send itself failed, after the clear (found by the second verifier of ticket 054).
- Code that reaches the main branch:
  - `merge` reads the tester's and the lead's verdicts again right before the branch moves (squad-ts: in the lock that gives the permit; bash:
    a FAIL in the last milliseconds can still be missed);
  - `candidate --from` a merged candidate is refused, also when the merge happens while the call waits for the lock; before, a merged task was
    sent back to its dev. A task named twice is refused. A merge that fails without a conflict shows git's reason;
  - a heavy run under a task's id no longer opens that task before its plan is approved;
  - `squad git stash` refuses `--output`: it writes any file.
- A team's life: a setup command that failed in a worktree runs again at the next `up`; a watch strip that is gone comes back; `up --fresh` for a
  Codex seat does not resume its old conversation, and the attached session does not inherit the word; the pane's exports are quoted; a late
  alert is told only for its own dialog (squad-ts only; bash: ticket 051, row 31); `feedback` is the owner's word (refused in an agent's pane); a `stopped` task waits for the owner in
  the idle notice.
- Proof: 21 guards were taken out of squad-ts one at a time, each with the test files nearest to it. Every guard that no test caught has a test
  now. `done` had a copy of the plan-seal check that nothing used: removed. The compiler refuses unused names (`noUnusedLocals`).
- `race.sh` waits until each task has left the queue: since the seat's lock, a call that loses the race is queued, not refused.
- CodeRabbit's review (7 inline and architecture findings on PR 58): fixed, each with a check: a git hook that writes more than 1 MB stopped a clean merge
  (squad-ts only); a queue log that cannot be opened said "queued" and nothing would send the task; squad's own contract that was refused
  before its send kept `wait-owner` open.
- Known limits: a contract asked for after its own test was sent, whose send fails after the clear, leaves that test marked as sent (the lead is told
  that the contract failed); two callers can both clear a dead seat lock when a third one was killed while it cleared that lock and one of the two then stops
  for longer than the other's whole clean-up; `up` runs a stopped setup again also when only squad was killed and the setup command still runs;
  bash's watch strip does not start when squad's own path holds a space (squad-ts quotes it); a process killed in the milliseconds between an event and its follow-up (a deferred contract, the notice, the waiter) leaves the
  stall alarm as the net; a kept line can be typed twice while herdr hangs; a waiter's process number used again after a reboot; WITHDRAWN
  does not stop a merge; the lead is not told when a merge drops a queued dispatch of that task (`squad state <task>` and events.log show it);
  a dispatch sent directly after its waiter died, before the next look of the watch, does not end `wait-owner`; the order of the COUNT
  lines of `state --check` differs (awk has no order); the herdr session name of a repository with a non-ASCII name differs from bash's on macOS.

### The last review of the whole branch (23 Dec 2026)
Four new Claude Opus reviewers and GPT read the branch at 7dd4830. GPT's first pass (2.5 min) said "no findings"; asked again in two parts, file by
file, it found 7. No task was lost or sent twice in any run, and no reachable security hole was found. A fresh verifier took each fix out: the tests fail
without it, except for the installer's text, the lock's age check when `up`, `candidate`, `feedback` and the merge repair take their lock (one shared function, tested through
`merge`), and `new` when `git init` itself fails.
- squad-ts, fixed: a hook of another program named `... seat-hook` was removed from a worktree's settings; `timed` forgot its deadline while the
  command's children ended, and gave the command squad's stdin; a setup command that failed inside a pipe counted as done, and `$REPO` was empty in it;
  an undated queue line hid the dispatch that ends `wait-owner`; `report --open` hid the opener's exit code; `new` made the folder before it missed
  git; a signal left a seat's, the candidate's or `up`'s lock, and a younger process with the same number then held it; `plan --check` cut a letter in
  half; the owner's name with a letter that is not ASCII was not matched in the other case; a no-break space after the prompt mark was no space.
- Installer, fixed: `NODE_ENV=production` left an install with no build tools that no later run repaired; `squad-ts permissions` was not named.
- Both programs, found by the trial: an idle dev was reported to the lead after the work was done (READY.md, no open row in TASKS.md): a turn of the
  lead for nothing. A later goal whose rows are not written yet, with the old READY.md still there, gets no such reminder; the idle time
  counts from its first open row.
- Known limit: a clock that is set back or forward by more than 2 s while a lock is held can make its owner look younger than the lock, and the lock is freed.
- Not changed: bash expands `*` in a seat's arguments (by accident: the result depends on the folder `up` runs in); jq writes `1E-7` where squad-ts
  writes `1e-7` in a hook's checksum, which only the same program reads.

### Trial with real agents, run A (23 Dec 2026, squad-ts at 7dd4830, Opus 5.6)
7 seats (5 Claude, 2 Codex), two small tasks, from the approved plan. First dispatch to merge: 9 min 57 s; to the final check: 10 min 32 s. Two review
rounds for T-002 (GPT found a wrong error type), one for T-001. 28 of 28 tests pass on the merged commit. Nothing lost, nothing doubled, no illegal
transition. The same plan, once per setting, on the same machine:

| Run | Program | Claude seats' tools | First dispatch to merge | Review rounds | Model calls | Tokens (Claude seats) | Mean context per call: dev / tester / lead |
|---|---|---|---|---|---|---|---|
| A | squad-ts | all | 9 min 57 s | T-001 1, T-002 2 | 107 | 10.67 M | 88k / 83k / 124k |
| B | squad-ts | no MCP server (`seat_mcp none`) | 6 min 0 s | 1, 1 | 86 | 7.82 M | 75k / 70k / 117k |
| C | bash squad | all | 6 min 4 s | 1, 1 | 95 | 9.59 M | 88k / 82k / 127k |

One run each: the second review round of A is chance, so compare the context per call, not the totals. squad-ts and bash cost the same per call;
`seat_mcp none` takes 13k tokens from each seat's start (15 % less per call for a dev and a tester, 6 % for the lead). The devs' tests passed
(A 28, B 28, C 29); in A and C the final check passed; in B the lead left it out, because the candidate's full
run had passed on the same commit. In all three runs no task was lost or sent twice.

## Tests
048a: the differential test (fixture, edge and generated logs; team.conf and usage errors) and the table test. 048b:
the property test of refusals. 048b and 048c: the race and kill scripts in CI on Ubuntu and macOS.
048d: the hook timing script, and the import check with one wrong import put in to see it fail. 048f: the
trial, judged by the seats' transcripts.

## Prototype (2 Dec 2026, this Mac, Node v24.21.0, load about 4.5, swap about 93 % used)
| Question | Pass mark | Result |
|---|---|---|
| Lock: races | 8 x 200, 0 doubles | 0 doubles in 3 runs on a 20,000-line log; with the lock taken out, 198 doubles |
| Lock: wait | p95 <= 200 ms, 9 seats and 2 watches | 11 processes x 50 moves with gaps of 0-200 ms: p95 1.3-3.6 ms, max 42 ms. With no gaps: few waits, but up to 1.1 s each (SQLite's back-off) |
| Lock: kill -9 | 0 stuck | 50 rounds, 0 stuck, next take p95 0.3 ms; a live holder blocks (control) |
| Lock: Codex sandbox | works | Free lock, blocked by an outside holder, freed by kill -9 of a holder inside; a write outside the workspace is denied (control) |
| Hook | median <= 100 ms | Effect bundle (92 KB): median 49.3, p95 53.4 ms; without Effect 45.3; bash `squad version` 26.3 |
| Runtime | Node unless it fails the hook | Node passes; Bun and Deno are not needed |

## Decided (val3ntin-ch)
- 23 Nov 2026: TypeScript with Effect; step A (modules) before step C.
- 29 Nov 2026: the TypeScript work gets its own branch.
- 30 Nov 2026 ("yes to all", "yes all"): architecture 1 (ADR 0001); extra `k=v` fields; merge intent and repair
  by the watch; an internal `sending` state; hand-written events found by `--check` only.
- 1 Dec 2026: 050c and 050d move here (no bash version); no Go prototype; Node, measured against Bun and Deno;
  installed side by side, so two squads can be compared; the architecture of the report.
- 3 Dec 2026: commits carry the author name val3ntin-ch; PR 46 merged without a CodeRabbit review, so when all of 048 is
  done CodeRabbit reviews the whole `typescript` branch once, before it goes to `main`.
- 7 Dec 2026 (ticket 051, "a and c"): 051 row 1 is fixed in 048c; every 051 row and every bash defect listed below is
  fixed in `squad-ts` after parity, one by one, each with a test.
- 12 Dec 2026 ("A sounds good", "go"): decision 3 is option A: one mark per team names its program; bash and
  `squad-ts` each refuse to change a team of the other, and refuse an unknown mark; both read every team. A pinned
  older release has no guard (a known limit). The task table becomes total in 048d. CodeRabbit runs until 31 Dec 2026.
- Moved here from 031 (30 Nov 2026): squad types nothing while the lead holds a text it has not sent; a waiting
  line older than 10 minutes tells the owner; `seat_mcp only <server>[,...] <seat>...`. Each needs a real trial.

## Decided by Claude under val3ntin-ch's delegation (14 Dec 2026)
val3ntin-ch, 14 Dec 2026: the open questions are decided by the agent, from real data. The data is a live team's
events.log, read only; its numbers stay in the owner's local report (AGENTS.md: no data of a real team here). Every rule
below comes after parity, one at a time, each with a test that fails without it, and ships in observe mode first (P5).
- P3 batch size: yes, at most 2 tasks per candidate (the failure rate rises sharply from 3 tasks on); a task in two
  failed candidates goes alone.
- P4 culprit: option (c): rebuild without the suspect, test the suspect alone before its dev is told (most tasks of
  failed multi-task candidates later merged unchanged).
- P5 modes: yes, off / observe / enforce for every new rule; enforce after a week of observe with under 5 % false
  refusals.
- P6 own check: yes, observe only: the reviewer gets a required point when a task edits a test or check the candidate
  runs.
- P7 scope: no scope rule now. First a refused build writes a `CANDIDATE_REFUSED` event, so its rate can be measured
  (today a refusal writes no event).
- P8 review numbers: yes, the comment rate and the resolution rate in `squad metrics`, read-only.
- W5 restart backoff: no; the watch's restarts were not the problem (the bursts were whole-team resumes).
- W6b hook limit: yes, 5 s on every hook squad installs (the hook takes well under 100 ms).
- W7 the agents' own signals: yes, first, the screen as fallback; pass mark in the trial: under 5 % of SEAT_BLOCKED
  followed by the seat's own progress within 2 minutes.
- W10 watch watchdog: not now; bash records no stop of its watch, so the 048f trial measures stops first.
- Open decision 1: no confirmation line (a prompt that did not arrive was rare, and squad-ts ends a dispatch that dies
  before its send).
- Open decision 2: batch size as P3; no candidate n+1 on n (one heavy lane); a test before DONE and a limit on dev
  full runs are measured in the 048f trial, then decided.

## Assumptions & open questions
- Assumed: the log format of `main` after 050b is the contract; `squad-ts` reads and writes it unchanged.
- Known limits of 048a (GPT review, 2 Dec 2026): a NUL byte inside a log line has no one answer in bash (BWK awk ends
  the line there, mawk keeps it); `squad-ts` keeps it, as mawk does. `state --check name=value` reads standard input as
  awk does, but does not set the awk variable. `squad state -h` prints the usage in bash; `squad-ts` does too
  since 048e. An unreadable team.conf: both exit 1, with different text (bash's names its script
  line). In a UTF-8 locale, BWK awk (macOS) stops with exit 2 at a log byte that is not UTF-8, so bash's `squad state`
  fails on such a log there; `squad-ts` reads it (Claude review, 2 Dec 2026).
- Known limit of 048b: when two other dev seats hold a task (a team with three devs or more), bash's refusal names
  the first holder in awk's hash order, which differs between BWK awk, mawk and gawk; `squad-ts` names the first in
  the log's order. The same holds when two dispatches of the task run at once: bash names one process in hash order.
  The refusal itself is the same.
- Known limits of 048b (seat rules): squad-ts reads a screen as bytes (the C locale); bash in a UTF-8 locale matches
  whole characters in `input_line`, so a stray byte before the prompt mark can give a different input line. An epoch
  with a leading 0 in a seat's `.limit`, `.owner-wait`, `.free` or `.background` file is octal in bash and decimal in
  squad-ts (hooks write `date +%s`, which has none). jq edge cases that herdr never sends (several JSON documents in
  one answer, `nan`, a lone surrogate escape) end as "no status" in squad-ts.
- Known limits of 048b (guards and texts): the usage tag reads one JSON value per line, as `usage_claude` and
  `usage_codex` print it, and writes numbers as jq 1.8 does; another jq version can write a number another way. Briefs
  and review files with NUL bytes are not modelled.
- Known limit of 048b: `squad-ts dispatch` does not run `ui_sync` after the start (the seat's herdr sidebar entry);
  the watch does it at its next tick, the TypeScript watch has `ui_sync` since 048d2.
- Known limit of 048b: where bash prints a shell error of its own (its script name and line, e.g. a failed write of
  `seats/<seat>.review`) or the error of a tool it runs (`rm`, `grep` on a folder or an unreadable file, worded by BSD
  or GNU), squad-ts prints nothing; the outcome (lines, prompts, exit code) is the same.
- Known limit of 048b: one team uses one squad for all its moves. squad-ts dispatch takes the SQLite lock, and bash's
  moves (`squad done ... WITHDRAWN`, the watch) take `.withdraw.lock`, so a team that mixes the two can interleave a
  withdrawal with a dispatch (CodeRabbit, PR 47). Every move is in squad-ts by 048e; decision 3 (`.team/.runtime`) is the guard.
- Bash defects found while porting 048b (with CodeRabbit's parity findings on PR 47: review_file chosen before the lock, review_file called twice (once for the task text, once for the .review file, so the two can name different reports), the stale queue-lock cleanup, the contract-queued check, seat_busy with an empty task, request_kind with a doubled --escalate, a queued copy's failure in open_tasks, a waiter killed with SIGKILL while its delivery runs: the delivery goes on, the lock names a dead process and the next waiter can send too, a queue log that cannot be opened: DISPATCH_QUEUED stays with no waiter and no pending file, so report_lost_requests never tells the lead) (squad-ts keeps them for parity; for ticket 051, val3ntin-ch decides):
  `squad dispatch <dev> <task> --contract` is refused with "--contract goes to the tester", which names no seat (and
  in a team with no tester there is none); a dev sent back from a candidate with several failed step logs gets a line that names the
  candidate twice ("its candidate C-1 failed. Read the logs of the steps that failed, C-1 /a/1.log, /b/2.log").
- **Decision 1 (decided 14 Dec 2026: no, see "Decided by Claude under val3ntin-ch's delegation"):** a confirmation line after the prompt in `squad-ts`, so that a kill between
  `DISPATCH` and the prompt is found (bash keeps the decision of 1 Dec). Recommended: yes.
- **Decision 2 (decided 14 Dec 2026, see "Decided by Claude under val3ntin-ch's delegation"):** the new flow rules after parity (test dispatched before DONE; batch size by
  queue; candidate n+1 on n; a limit on dev full runs). Recommended: one by one, each with its measurement.
- Decision 3: decided 12 Dec 2026 (see Decided).

## Verification (048a, fresh verifier, commit 8d809d6, 2 Dec 2026)
| Item | Result | Evidence |
|---|---|---|
| In: branch `typescript`, PR 46 into it | PASS | 17 files changed, all under `ts/`, plus this ticket and `.github/workflows/ci.yml` |
| In: `ts/` source, unit tests, esbuild bundle | PASS | exact pins (effect 4.1.4, esbuild 0.28.2, typescript 7.0.2); 51 lockfile entries from registry.npmjs.org |
| In: CI for `ts/` | PASS | job `ts` on Ubuntu and macOS: `npm ci --ignore-scripts`, `npm audit signatures`, `npm run verify`, race and kill prototypes with strict counts; the required gate needs `ts` |
| Out: no new rule, no herdr, UI or sandbox, no bash change | PASS | the core copies `task_check`, `task_state`, `task_diagram`, `seat_list`, `load_conf`; `TASK_TABLE` equals `src/task.sh` row for row; no diff in `bin`, `src`, `install.sh`, `test`, `templates`, `presets` |
| Done when 048a | PASS | `npm run verify`: 5 of 5 tests (200 generated logs in 146 s); the verifier's own team (7 seats, 28 lines) gives the same exit code, stdout and stderr for `<task>`, `--diagram`, `--seats` and 14 refusals; `--check` differs only in the order of the COUNT lines |
| Verifier's take-out | PASS | without the `history` rule in `project.ts`, the fixture and generated-log tests fail (`ILLEGAL` against bash's `HISTORY`) |
| Known limits written | PASS | 5 limits in "Assumptions" |
| Done-when list: 2-6 testable items | PASS | 6 items, each with a measured pass mark; wording approved by val3ntin-ch on 2 Dec 2026 |
| Hard rules | PASS | no secrets, no personal data, no real team, `val3ntin-ch` only |
| CI | PASS | run 46836734988 on 148f6d9 (same code) green; `ts` jobs green on 8d809d6 |

Note (not a FAIL): `state --check /nonexistent` exits 2 in both, but bash prints awk's message and squad-ts prints
`squad: cannot read /nonexistent.`. The test compares stderr only on exit 1. This is a sixth known limit of 048a.

## Verification (048b, fresh verifier, commit 4999499, 2 Dec 2026)
| Item | Result | Evidence |
|---|---|---|
| In: branch `typescript`, PR 47 into it | PASS | 30 files, only `ts/`, this ticket and `.github/workflows/ci.yml` |
| In: `ts/` source, tests, bundle | PASS | `npm ci --ignore-scripts`: 0 vulnerabilities; `npm audit signatures`: verified; typecheck and build clean |
| In: CI for `ts/` | PASS | the `ts` job runs `race.sh 200 8` and `kill.sh` on Ubuntu and macOS; jq for the bash oracle |
| 048b: 8 x 200, 0 doubles, 0 lost | PASS | local: lines=200 tasks=200 doubles=0 open_intents=0 torn=0 typed=200 unmatched_pairs=0, 38 s; CI: same counts on Ubuntu and macOS |
| 048b: kill -9 at each step | PASS | 11 kill points (agent list, read, clear, task prompt, start wait); lost=0 and open_intents=0 at each; the run with no kill dispatches once; failures=0 locally and in CI |
| 048b: property test of refusals | PASS | `refusals.test.ts`, 40 random states; two refusals name no next step by design: "sent meanwhile", and the bash defect "--contract goes to the tester" (ticket 051) |
| Tests | PASS | local (macOS): 68 tests, 67 pass, 1 skipped (a folder name that is not UTF-8: APFS refuses it); CI Ubuntu: 68 of 68, that test included |
| CI | PASS | run 46939632925 on 4999499: all jobs green |
| Review threads | PASS | 12 of 12 resolved, each with an answer; each claimed fix has a named test; each "same as bash" answer matches `src/*.sh`; the 14 findings in CodeRabbit's review body are answered in one PR comment |
| Known limits and bash defects written | PASS | every point deferred in an answer is in the lists above |
| Dual review of the final diff | PASS | GPT (Codex) and Claude Opus on `origin/typescript...4999499`, with the fix commits after 3abc09c: no findings |
| Out: no bash change, no rule beyond parity | PASS | no diff in `bin`, `src`, `install.sh`, `test`, `templates`, `presets`, `docs` |
| Hard rules | PASS | no secrets, personal data or real team names; the owner is named val3ntin-ch |

Notes (not FAILs): the verifier on f82957a made a take-out (without "one dev per task" in the core the race gives
doubles=13 and 2 e2e scenarios fail); the verifier on 4999499 made none. The kill test kills at herdr calls; the watch in
it is bash's `intents_tick` until the TypeScript watch (048d). Not verified: a trial with real herdr and agents (048f).

## Verification (048c, fresh verifier, commit 52dc8c1, 9 Dec 2026)
| Item | Result | Evidence |
|---|---|---|
| In: PR 49 into `typescript`; Out: no bash change | PASS | 16 files, only `ts/` and tickets 048, 051; nothing in `bin`, `src`, `install.sh`, `test`, `templates`, `presets`, `.github` |
| 048c: kill -9 at each step is repaired | PASS | `merge.kill.test.ts` in CI on Ubuntu and macOS: 12 kill points; K=1..10 nothing moved, a new merge works; K=11 (branch move) the intent ends, a line is kept for the lead; K=12 (files) merged by the repair with `repaired=1`; 0 open intents |
| Plan: intent, Permit, repair, `commit` after `prepare: ok` | PASS | the code matches the plan; 12 kill-file tests (git paused at prepare, a second merge, a refused move, files in the way, a stale git lock, a log that cannot be written) |
| 051 row 1 | PASS | a failed `read-tree` after the move leaves the intent open; the repair logs the merge |
| Same as bash | PASS | `merge.e2e.test.ts`: 19 scenarios against `bin/squad` (exit, stdout, stderr, lines, refs, files, the lock) |
| Architecture points 4 and 5 | PASS | `permit.types.ts` (4 moves that must not compile); `core/attempt.ts` total table: 20,000 random logs, 0 differences from the two old folds (verifier of 763b60f) |
| Core is pure | PASS | `ts/src/core` imports only core modules; no fs, process, clock |
| CI | PASS | run 47875799593 on 52dc8c1: all jobs green; tests Ubuntu 100/100, macOS 99 + 1 skipped (non-UTF-8 path, APFS); race 200x8 doubles=0; dispatch kill 11 points, failures=0 |
| Review | PASS | dual review (GPT, Claude Opus): 7 findings fixed with tests; CodeRabbit: 10 threads, all fixed or answered and resolved |
| Hard rules | PASS | no secrets, personal data or real team names; author val3ntin-ch |

Not verified: a trial with real herdr and agents (048f); `_repair` runs only when called until the TypeScript watch calls it (048d).

## Verification (048d1, fresh verifier, commit fda4559, 14 Dec 2026): READY
| Item | Result | Evidence |
|---|---|---|
| squad-ts guard | PASS | `owner()` reads `.team/.runtime` without following it; dispatch, merge, `_repair`, `_queue` run only after `mine(teamDir)`; `state` never calls it; the bash hint only when `owner === 'bash'` |
| Guard tests, and with the guard taken out | PASS | `runtime.test.ts` 5/5; without `mine`: 3 fail, and each of the 4 commands alone fails all 3 marks |
| Bash half (PR 50) | PASS | 02465fa is an ancestor of HEAD; `runtime_guard` in src/git.sh; no other bash change than main's |
| Total table | PASS | `MOVES` 53 x 8, `{ [M in Move]: Cells }`; the fold reads it; `table.types.ts`: the 3 expected errors stay errors |
| `table.test.ts`, and with a change | PASS | 3/3; a changed cell fails 2 of 3; a removed move fails tsc (TS2741) |
| 0 differences from bash on 20,000 logs | PASS (indirect) | not run again (3.9 h at load ~200): the new fold equals the row fold on 20,000 sequences, and the row fold matches bash in CI |
| Scope Out, 048d2 left out | PASS | only the guard, the table, tests; no herdr, UI, sandbox; no watch or hook code |
| Core purity | PASS | no effect, node:fs, node:child_process or clock in ts/src/core |
| CI (run 49252259373), threads | PASS | 7 jobs green; 1 CodeRabbit thread, fixed and resolved |
| Hard rules | PASS | synthetic names only |

## Verification (048d2, fresh verifier, commit 0240f40, 15 Dec 2026): READY
| Item | Result | Evidence |
|---|---|---|
| Ticks ported in bash's order, each with a differential test | PASS | `look()` in `shell/loop.ts`; `_tick <name>` per tick in `main.ts` |
| Watch timing, `_repair` at start, `--once`, `--observe` | PASS | `SQUAD_WATCH_POLL ?? 20` after each look; `repairMerges` at start and per look |
| Time limits that exist; those not built listed | PASS | herdr 60 s (a start: its --timeout + 30 s), herdr socket 6 s, gh 30 s; the rest listed under Not done |
| One look lock and marks after the send (Design) | PASS | `observer/.watch.lock`, 1 min; `.untold` before the send, owner marks after the notification |
| Not yet / Not done entries | PASS | listed honestly (start_seat in 048e; kill test at herdr calls; no simulator or replay) |
| Before parity fixes, each with a failing test without it | PASS | intent skip in teamHasWork: observe.diff fails without it |
| Decided-by-Claude rules not built before parity | PASS | no CANDIDATE_REFUSED, modes, batch, culprit or 5 s hook limit in the diff |
| Done-when 048d: import check | PASS | core-imports 2/2 in verify; a dynamic import, Date.now() and a node: import each fail it |
| Done-when 048d: hook at most 100 ms, CI fails over it | PASS | CI Ubuntu on 0240f40: Stop 52.1, PermissionRequest 51.0, PostToolUse 51.0 / 48.9 ms (bash 160.2, 147.7, 132.2, 30.3) |
| Case counts | PASS | intents 8, lead-lines 6, notices 22, watch_once 23, seats_tick 35, watchdog 26, ui_sync 7, lost 15, owner_wait 12, nightly 14, observe 22, whole watch 3, hooks 25 |
| Out of scope and hard rules | PASS | only ci.yml, the ticket and ts/; no secrets, personal or real-team data |
| Review threads | PASS | 16 of 16 resolved, each answered |
| CI on 0240f40 | PASS | all jobs green; 129/129 tests; watch-kill 41 kill points, 0 failures; watch-twice 10 rounds, 0 duplicates |

## Verification (048e, fresh verifier, commit 88778a6, 15 Dec 2026): READY once CI is green
| Item | Result | Evidence |
|---|---|---|
| Every bin/squad command in main.ts but `_install-release` | PASS | each dispatch name searched in main.ts; `_install-release` refuses; `upgrade` refuses as on a checkout |
| Build and types | PASS | `npm run build`, `tsc --noEmit`: no errors |
| Differential tests and case counts | PASS | 24 related files, 0 failures; counts match (feedback/decisions 12: corrected in this commit) |
| Review and CodeRabbit fixes with their tests | PASS | consult-dir, heavy-signal (3), install-path, timed-signal (3), runtime non-ASCII path, read.diff long session |
| Take-out checks | PASS | 4 at 88778a6 (timed traps, consult EEXIST, mark by bytes, tokens Buffer) and 6 at 14577b0 (herdr.sock bytes, launch quoting, toOs, cancel before a step, cancelled run 124, UTF-8 title, help path): each test fails without its fix |
| Out scope and decided rules | PASS | only `ts/` and the ticket change; `mine` before each team command; `.runtime` link made once, a bash team or unknown mark refused |
| Hard rules | PASS | no secrets, real names or team data; the fixture owner is the synthetic "Maria" |
| Review threads | PASS | 19 of 19 resolved, each answered |
| CI | see PR 54 | 14577b0: all 7 checks green; this commit: its run on PR 54 |

## Verification (review of the merged branch, PR 55, fresh verifiers, commit eeb4860, 20 Dec 2026): READY
| Item | Result | Evidence |
|---|---|---|
| Each fix of the section "Review of the merged branch" is in the code | PASS | the full diff of ts/src and install.sh read (bb82546) |
| A test fails with its fix taken out (except where the section says "no test") | PASS | 17 fixes taken out in a copy at bb82546, 3 at 603392b, 1 at eeb4860: each failed its test |
| The section and ticket 051 rows 23-24 say what the code does | PASS | 603392b (the lock rules corrected after an earlier NOT READY) |
| Scope Out: bin/squad and src/*.sh unchanged; no new rule or feature | PASS | `git diff origin/typescript...HEAD -- bin src` is empty |
| 048 Done-when items this PR touches still hold | PASS | merge.kill 16/16, core-imports 2/2, runtime 6/6, tsc clean |
| No secrets, no real personal data | PASS | the added lines; owner val3ntin-ch |
| CI | PASS | run 50653487761 on eeb4860: every job green (Ubuntu; macOS with bash 5 and 3.2) |
| Review threads | PASS | 7 CodeRabbit threads, all answered and resolved |
Not verified: the measured numbers (hook timing, memory, speed) by a verifier; Linux-only behaviour by hand; the full
suite and smoke.sh locally (CI ran them).

