# 051 · Findings of the review of 050a in code that it only moved
Status: Decided (val3ntin-ch, 7 Dec 2026, "a and c"). Not built yet in bash: rows 3 and 10 (their own ticket does not exist)
Size: L if all in bash (split by module)

## Goal
CodeRabbit read the whole program in the pull request of 050a (1 Dec 2026), because every line moved. 19 of its 22 findings are older than that
pull request. Rows 20 to 22 came from the reviews of 050b (1 Dec 2026), in code that 050b did not change. Rows 23 and 24 came from the
review of the typescript branch, rows 25 to 29 from the audit of 22 Dec 2026. Each one was read against the code and is listed here, so none is lost. 050a moves
text only (its "Done when"); its one change of behaviour, the fetch of the releases under the install lock (Q22), is in `release_fetch` and
`release_install`, and none of the 19 is there. The bash program is frozen except step A and the queue defects (val3ntin-ch, 30 Nov 2026).

## The list
Read: the code has the described order or condition. Rows 1 to 26 were not reproduced in bash; the dialog of row 27 was seen in the trial of
22 Dec 2026, and rows 28 and 29 are read only. No live team's log was searched for them.

| # | Where | What goes wrong | Reach |
|---|---|---|---|
| 1 | candidate `cmd_merge` | `read-tree` fails after the branch moved: no `MERGE` is written, and a second `squad merge` is refused | fixed in `squad-ts` (048c); bash keeps it |
| 2 | candidate `--without` | a kept task that shares a commit with a task left out is refused | safe side: a refusal |
| 3 | heavy `heavy_clear_stale` | the lock of a new owner can be removed while an owner over its time is stopped: two heavy runs | only an owner 5 min over its budget |
| 4 | heavy lock budget | the snapshot's setup counts in the lock's age, not in its budget: a run can be stopped early | setup above 5 min |
| 5 | heavy step result | a check that ended in time gets 124 when its left-over processes take it over the limit | last seconds of the limit |
| 6 | heavy receipt | a receipt that cannot be written (disk full) does not fail the run | `squad done ... PASS` refuses later |
| 7 | heavy batch snapshot | `--sample` with a batch leaves a `checks.<pid>` file | one file for each refused call |
| 8 | plan `cmd_consult` | the loop for a free number never ends when the folder takes no file | disk full |
| 9 | plan `run_consult` | a report that cannot be written can be logged as ready | disk full |
| 10 | plan `plan_seal` | two checkouts with the same folder name share an approval seal | an approval of one is valid in the other when the plans are equal |
| 11 | plan `--approve` | an edit of the plan between the last comparison and the copy is lost | milliseconds |
| 12 | plan `--check` of decisions | a status that goes back to an earlier one is not logged again | the ledger says the older status |
| 13 | watch `notices_tick_1` | a new notice of the same task and seat can be deleted with the older one | milliseconds |
| 14 | watch `owner_wait_tick` | a new wait can be deleted by the dispatch that ended the older one | milliseconds |
| 15 | watch stall fold | a task withdrawn after its DONE can still raise the stall alarm | until the next event |
| 16 | watch deep pass | a refused `/model` still counts as a deep pass | one observer pass |
| 17 | read `cmd_statusline` | all seats write one temporary file: a sample can be lost or cut | the usage display |
| 18 | read `task_stats_raw` | a task with one undated and one dated event has a wrong duration | logs before 13 Nov 2026 |
| 19 | read `usage_codex` | a session file with no rate limits ends `squad usage` | the usage display |
| 20 | dispatch `DISPATCH_FAILED` after a send | found in the review of 050b: a send that fails late has no id and frees a newer dispatch of the same task and seat | two dispatches of one task to one seat; squad-ts ends an attempt by its id, and since 22 Dec 2026 the seat's lock lets one dispatch in at a time |
| 21 | dispatch, the holder check (`task_holder` on main, `dispatch_free` after 050b) | found in the review of 050b: a log that cannot be read gives an empty answer, and the dispatch goes on | a log that can be written and not read, with `SQUAD_DISPATCH_SINCE` set (a plain dispatch stops at `events_count`) |
| 22 | dispatch `dispatch_line` | found in the review of 050b: `REASSIGNED` is written and the `DISPATCH` after it fails to append: the task moved with nothing sent | a full disk between two lines |
| 23 | base `mutex` | found in the review of the typescript branch: a cleaner killed while it holds `<lock>.break` leaves it, and every later `mutex` of that lock fails until the owner deletes it | a kill in a window of milliseconds; squad-ts frees a `.break` when the cleaner it names is gone (an unnamed one, as bash's, after a minute) |
| 24 | start `seat_hooks` | found in the review of the typescript branch: the hooks' command puts the install path in single quotes without escaping a quote in it | an install path with `'`: the hook fails, or runs a command written into the path; squad-ts escapes it |
| 25 | watch `cmd_nightly` | found in the audit of 22 Dec 2026: the mark of a failed nightly run is written before the lead is told | a kill between the two: the failure is never told; squad-ts keeps the lead's line first; a kill then can still lose the owner's notification |
| 26 | base `log_event` | found in the audit of 22 Dec 2026: a line that a full disk cut still counts as an event (squad-ts too) | disk full; the next append ends the cut line |
| 27 | agents `start_seat`, templates, `squad git` | found in the audit of 22 Dec 2026: the trust dialog for the folder above the worktrees, role files with bare commands, joined options past the git guard | fixed on `main` by ticket 053 |
| 28 | config `cmd_init` | found in the audit of 22 Dec 2026: team.conf is copied and then edited with no lock | two `init` at the same moment in a new repository; squad-ts makes it under the conf lock |
| 29 | git `cmd_git` | found in the audit of 22 Dec 2026: `squad git stash drop` passes, and all worktrees share the stash (squad-ts too). `rebase --exec`, `rebase --update-refs`, `stash clear` and `stash export` passed as well: refused since ticket 053 | a Codex seat that types it |
| 30 | the defects of ticket 048, "Third and fourth review", that name no program | found on 22 Dec 2026 | fixed in `src/` on the typescript branch; `main` still has them (ticket 054) |
| 31 | agents `seat_hook` | found on 22 Dec 2026, by reading: a late alert of an old dialog can hide the alert of the next one | a dialog that ends and a new one within milliseconds; squad-ts binds the alert to its dialog |
| 32 | the readers of `DISPATCH_FAILED` (`LEDGER_FOLD`, `open_tasks`) | found on 22 Dec 2026 (GPT): a dispatch that fails after the clear leaves the seat's earlier task open: another task's always, the same task's when it came from the queue. Both programs | the lead is told that the dispatch failed; `--reassign` or a WITHDRAWN frees the task |
| 33 | agents: the watch strip's command | found on 22 Dec 2026 (CodeRabbit): squad's own path is not quoted in it. Both programs | a squad installed in a folder whose name has a space: no watch strip |

## Assumptions & open questions
- Decided (val3ntin-ch, 7 Dec 2026, "a and c"): 1 is fixed in 048c (the merge with its intent). 3 and 10 are fixed in
  bash, each with its test (two heavy runs at once; an approval that counts for another checkout), as a ticket of its own
  on `main`. Every row, and every bash defect listed in ticket 048 for 051, is fixed in `squad-ts` (step C) with a test
  that fails without the fix, after parity of its command, one by one.
- Earlier options, for the record: (a) 1 with 048, 3 and 10 in bash, the others acceptance checks in step C; (b) 1 with
  050c and the other 18 in bash; (c) all in step C.
