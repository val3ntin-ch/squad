# 047 · The test queues keep their rules, and squad sees the load of the machine
Status: 047a Done — merged (PR 42, 1 Dec 2026); 047b Draft — it waits
Size: L — split: 047a the two queues (M); 047b the dev limit and the machine (M)

## Goal
On a live team the test step was the bottleneck: the rules for the test queues are written in
`PROTOCOL.md`, and the code does something else. After this ticket the tester's runs go before
waiting dev runs, one lost waiter cannot stop a seat's dispatch queue, a run that is stopped at
its limit says what to do, and squad records the load of the machine for each heavy run.

Reason, measured on a live team on 29 Nov 2026, 17:48 to 21:17 (events.log, local only). Numbers
marked * come from the owner's study and were not measured again for this ticket. Other sessions
on the same Mac were active in this time (a squad trial team among them), so the run times and
the load are not the team's alone.
- The heavy lock was held 202 of 209 minutes*; seats waited 347 minutes in total*. Devs held it
  158 minutes, the tester 54*. The tester waited 54 minutes behind dev runs*.
- `cmd_heavy` takes the oldest file in the queue folder (`ls "$q" | head -1`);
  `PROTOCOL.md` says the tester comes first (checked in the code).
- 0 of 65 dev runs used `--sample`; 6 of 65 ended at the 10-minute limit (checked in the log).
- The tester's dispatch queue stood still for 47 minutes* after a pending file was renamed.
  Checked in the code: `queue_pending` knows a waiter only by its file name, so the waiter of a
  renamed file waits for itself, and each later waiter waits for it.
- A candidate waited behind task tests and contracts; a contract was sent 16 minutes after its
  dev reported DONE*.
- A failed candidate step ran again in full (the rule of ticket 026, `flake_rerun 1`): a
  10-minute step ran twice*.
- Swap in use 24.2 of 24.5 GB and load 73 on 10 cores*; one test file took 166 s on 20 Nov and
  585 s on 29 Nov*. squad reads neither memory nor load; `squad timed` runs outside the lock.

## Scope
- In, 047a: the heavy queue order in `cmd_heavy`; the dispatch queue (`dispatch_queue`,
  `queue_pending`), a command for the lead to list and reorder a seat's queue; README,
  `PROTOCOL.md`, role texts that name these rules; smoke tests.
- In, 047b: the message and `HEAVY_END` of a run stopped at its limit; memory, swap and load in
  `HEAVY_START`, a limit in `team.conf`, the same values in `squad watch`; smoke tests.
- Out (not in this ticket): which checks a team runs; a second test lane; the stop of a running
  command; the gates of 038; the seat states of 045; a live team's `team.conf`.
- Kept: a busy seat's dispatch stays queued (024); one number is one commit, step logs and the
  flake rule (026).

## Done when
- [x] 047a: with a dev run in progress and a dev and the tester waiting, the tester's run starts
      next whatever the arrival order; the running command is not stopped.
- [x] 047a: a waiter whose pending file is gone, or renamed so that it no longer names the waiter,
      ends, logs `DISPATCH_LOST` and tells the lead; the waiters behind it are delivered. A rename
      that keeps the waiter's number only changes its place.
- [x] 047a: in the tester's dispatch queue a candidate goes before task tests; a contract request
      whose dev has reported DONE ends as `DISPATCH_DROPPED`. `squad queue <seat>` lists the
      waiting dispatches and `squad queue <seat> first <ID>` moves one to the front.
- [x] 047a (S-77): a refused PASS of the tester logs `PASS_REFUSED` with the reason, and the tester and the
      lead are told.
- [x] 047a (S-71): a task that moves to another dev (`REASSIGNED`) drops its copy in the first dev's queue.
- [x] 047a (S-70): background work of a task that the lead withdrew does not keep the seat busy; a dispatch that
      gives up logs what kept the seat busy. (Since ticket 061 it does not give up then: it stays, and the lead's reminder says why.)
- [x] 047a (Q18): while `squad up` starts the seats, the watch logs no seat as gone or dead; after it, it does.
- [ ] 047b: a run stopped at its limit has `stopped=limit` in `HEAVY_END`, and its message names
      `--sample` and a test filter.
- [ ] 047b: `HEAVY_START` has free memory, swap in use and load; over a limit set in `team.conf`
      squad logs `MACHINE_LOAD` (off with no limit set); `squad watch` shows the same values.
- [ ] `test/smoke.sh` passes in CI, with a test for each item above that fails before the change.

## Plan
- `cmd_heavy`: the queue file's name carries a rank before the arrival time, so the order stays
  one sorted folder; `heavy_clear_stale` and `seat_busy` read the same names.
- `dispatch_queue`: in its loop, a waiter that does not find its own file ends; the rank of a
  candidate is in the name too. `squad queue` renames files under the seat's delivery lock, and
  a waiter finds its file by its pid, not by its whole name.
- `report_lost_requests` tells the lead, as today for a waiter that is gone.
- One function reads memory, swap and load (macOS `sysctl` and `vm_stat`, Linux `/proc`); a value
  that cannot be read is left out, and the run starts.
- After 039b: both parts read the event log only through the ledger.

## Tests
- Smoke: two waiters in both arrival orders; a renamed and a removed pending file with a live
  waiter behind each; candidate and contract order; a stopped run; stand-ins for `sysctl` and
  `/proc` under and over the limit and unreadable.
- Trial team (only while no live team works on the machine): a dev
  holds the lock, a dev and then the tester ask for it, the tester's `HEAVY_START` comes first;
  a pending file is renamed and the next dispatch is delivered; a 1-minute limit stops a run; the
  values in `HEAVY_START` agree with `sysctl` and `uptime` read by hand at the same time.
- Proof on a live team after the merge, with `squad metrics` (037): the tester's wait behind dev
  runs before and after.

## Decided (val3ntin-ch, 30 Nov 2026)
- 047a goes before step A, with S-77, S-71, the proven causes of S-70 and the false `SEAT_GONE` at `squad up`. The
  tester's heavy run goes first always (decision 1a). 047b waits (decisions 2 to 5 and 6).

## The cause of the idle tester (S-70), from a live team's log and conversations, 30 Nov 2026
- 29 Nov, 47 min: a pending file was renamed by hand; its waiter waited for itself.
- 30 Nov, 56 min: a PASS was refused and nobody was told, so the task stayed open; five background shells of
  earlier tasks then counted as work of the open task for 60 min. The lead's `WITHDRAWN` did not end it, because
  `open_tasks` did not read that event.
- 30 Nov, 62 min, a dev seat: not proven (its task was closed; a 14 hours old wait loop ran in the background). The
  new `DISPATCH_FAILED` text names the reason the next time.

## Assumptions & open questions
- **Open decision for val3ntin-ch 1 (tester first):** (a, recommended) always, as `PROTOCOL.md`
  says; (b) only for candidate runs. With (a) a dev can wait longer on a day with many tests.
- **Open decision for val3ntin-ch 2 (dev runs):** (a, recommended) only the message now, and a
  decision on a gate after one week of data; (b) also refuse a dev run that is neither a sample
  nor a filter. squad cannot tell a filter from a whole run for every test runner, so (b) needs a
  list in `team.conf` or it refuses good runs.
- **Open decision for val3ntin-ch 3 (machine over the limit):** (a, recommended) warn only;
  (b) hold the start of a heavy run. With (b) a Mac that stays over the limit stops the team.
- **Open decision for val3ntin-ch 4 (a failed candidate step):** (a, recommended) the whole step
  again, as today; (b) only the failed tests. With (b) a test that fails only together with
  others can pass, and squad needs each runner's way to name failed tests.
- **Open decision for val3ntin-ch 5 (`squad timed`):** (a, recommended) it waits for the lock
  while a heavy run is on; (b) it stays outside. Not in "Done when" until decided: with (a) one
  item is added to 047b.
- **Open decision for val3ntin-ch 6 (shape):** (a, recommended) two tickets, 047 for the queues
  and 048 for the limit and the machine: each is M and is proven alone; (b) one ticket in two
  parts.
- **Open decision for val3ntin-ch 7 (order):** (a, recommended) after 039b, which moves the
  readers in the same dispatch code; (b) before it.
- Assumed: the study's numbers marked * are right.

## Trial with real agents (30 Nov 2026, 23:13, throwaway team: lead, dev, tester on Claude Haiku)
Shown: no `SEAT_GONE` or `SEAT_DEAD` while `squad up` started three seats with open tasks; a tester's heavy run started
before a dev's that waited longer, and the running command ended with rc=0; with five dispatches for one tester, the order
was the moved one, the candidate, then the one whose file was renamed by hand; the one whose file was removed logged
`DISPATCH_LOST`, and the lead's pane showed it; a refused PASS logged `PASS_REFUSED` and the lead's pane showed it.
Not shown: a Codex lead that runs `squad queue`; a waiter of an older squad that really runs; background work of a
withdrawn task (smoke test only); the first task of the queue trial ended after 4 s (Claude Code blocked its `sleep 75`),
so the seat was busy with short turns only; the waiting times on a live team.

## Verification (047a, fresh verifier, commit 8dc7135, 1 Dec 2026)
READY apart from CI. Each 047a item PASS; no part of 047b in the change. The block: 50 of 50 on bash 5.3 and 3.2; with the old
program 36 of the 50 fail; with each piece of the change taken out, its checks fail. CI on that commit: 1479 of 1479 on Ubuntu and on
macOS (that run, named "bash 5", ran on bash 3.2: found after it, fixed in ee9bee9); the second macOS run was stopped by the 45 min limit of the job, so macOS now runs both shells at the same time.
The final commit of the pull request (a77fb5f, merged as ab41948): the order of the heavy queue is `heavy_next`; the block has 51 checks; CI 1480 of
1480 on Ubuntu (bash 5), macOS bash 5.3 and macOS bash 3.2. On ee9bee9 one check of 040 (three installs at once) failed once on macOS bash 3.2; its
cause is not proven (ticket 050 puts the fetch under the install lock).
Not shown: a candidate's refused PASS (the same code path as a task's), `SEAT_DEAD` after `squad up`, the numbers on a live team.
