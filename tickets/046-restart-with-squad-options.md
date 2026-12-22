# 046 · After a herdr restart every seat has its squad options, and a stopped herdr is named as the cause
Status: Done — merged (PR 41, 30 Nov 2026). Approved (val3ntin-ch, 29 Nov 2026: "all leads all to be opus 5.5 not fable anywhere,
1A, 2a also"; changed the same day: "go with C")
Size: S (≤ 2 h)

## Goal
On 29 Nov 2026 a live team was started again after its herdr session had stopped. Three
defects showed. After this ticket one `squad up` brings every seat back with its role, settings and
model when herdr does not restore agents itself, squad names a seat that runs without its
options, a new team starts on the decided models, and squad says "herdr is not running" when
that is the cause.

Causes (29 Nov 2026):
1. **Seats without options.** Measured: herdr restored its saved panes and started 7 Claude
   agents as bare `claude --resume <id>` (`resume_agents_on_restore`, on by default); 5 of
   them had seat names. `squad up` ran 2 s later, found the 5 names, printed "already running"
   and left them (`cmd_up`, the loop under "Starting agents": it checks the name, never the
   options). `SEAT_NO_OPTIONS` was logged for the 5. A bare seat has no role file, no squad
   settings and not its model. The owner ended them by hand; the next `squad up` was correct.
2. **Presets on Fable.** Measured: `default.conf`, `large.conf` and `small.conf` set the lead,
   the planner and `escalate_model` to `claude-fable-5-2`; decided (val3ntin-ch): all seats on
   Opus 5.5 except the tester and the observer (Sonnet low).
3. **False RESUME_FAILED.** Measured: the herdr client ended at 16:11:57.217; squad logged
   `RESUME_FAILED` for dev-a at 16:11:57; the next start resumed the same conversation.
   Probe in a throwaway session (herdr 0.9.5): a server that stops during `herdr agent start`
   makes the call answer `{"error":{"code":"server_not_running",…}}`, exit 1. `start_seat`
   treats each failed start of a resume as a refused conversation. Assumed: the call on
   29 Nov had this same answer (squad did not keep the text).

## Scope
- In: what `squad up` says about a seat that runs without its options; `start_seat`,
  `seat_restart`, `start-seat` when herdr is gone; the presets, README and the smoke tests
  that name the models; the README line for herdr's setting.
- Out (not in this ticket): a repair of a bare seat by squad; a live team's `team.conf`; the
  watch's alerts; the seat state table (045); the pane layout that herdr restores.

## Done when
- [x] `squad up` names a running seat without its squad options, says what to do and names
      herdr's setting; it types nothing into that seat.
- [x] When herdr answers `server_not_running` during a start, squad logs `HERDR_STOPPED` once,
      prints "herdr is not running", stops the run with exit 1 and logs no `RESUME_FAILED`.
      A refused resume still logs `RESUME_FAILED`, as in 036.
- [x] A team made from each preset has `--model claude-opus-5-5` for the lead and the planner and
      `escalate_model claude-opus-5-5`; `grep -ri fable bin presets templates README.md docs test`
      finds nothing, except the test that refuses the word.
- [x] Real trial on a throwaway team with `resume_agents_on_restore = false`: in 20 restarts one
      `squad up` each brings every seat back with its seat file and the same conversation.
      Evidence (30 Nov 2026, 5f41d55, herdr 0.9.5, three Claude Haiku seats): 20 restarts, the server stopped and `squad up`
      0 to 8 s after the new socket: 20 of 20 exit 0 in 12 to 13 s, 60 of 60 seats with their seat file, one conversation per
      seat in all 20, 0 `RESUME_FAILED`, 0 fresh starts, 0 bare seats.
      Not shown: a Codex seat, an observer, 7 to 9 seats, a seat in the middle of a turn, a crash of herdr, `up` from outside herdr.
      Side effect, not new: the watch starts before the seats and logged `SEAT_GONE` for the two seats with an open task
      at nearly every restart (40 in all); nothing is lost, the owner can get a false alert. The watch's alerts are out of scope.
- [x] `test/smoke.sh` passes in CI, with a test for items 1 to 3 that fails before the change.

## Plan
- `cmd_up`: in the "already running" branch ask `seat_options`; on `no` say it.
- `start_seat`: look at herdr's error for `server_not_running`; the call sites stop.
- Presets and README.

## Tests
Smoke tests with the stand-in herdr; the trial.

## Assumptions & open questions
- Decided (val3ntin-ch, 29 Nov 2026): option C. herdr does not restore agents
  (`resume_agents_on_restore = false`, set by the owner; it applies to all herdr sessions), and
  `squad up` starts every seat. Option 1A (squad repairs a bare seat) was built first and removed:
  it had to judge a screen that Claude Code was still drawing. Measured on the throwaway team:
  59 of 60 seats, 23 to 41 s for each `squad up`, +143 lines in `bin/squad`.
- Decided (val3ntin-ch, 29 Nov 2026): 2a, `escalate_model claude-opus-5-5`; no Fable anywhere.
  Measured on the live team: 15 of 584 dispatches are round 4 or later; it already runs with
  this value.
- Found in this ticket, for 045: `wait_for_state` reads a failed `agent list` as `off`; a
  restart may then start a seat whose agent has not ended. An observer pass takes no delivery
  lock. herdr lists a restored seat as idle before its agent runs.

## Verification
Independent verifier on 66ade55 (30 Nov 2026): READY when CI passes on the merged code; no defect found.

| Item | Result |
|---|---|
| In: what `up` says of a bare seat; `start_seat`, `seat_restart`, `start-seat`; presets, README, tests | PASS |
| Out: no repair code, no change to `team.conf`, the watch's alerts, the state table, the layout | PASS |
| 1: a bare seat is named, nothing typed | PASS |
| 2: `HERDR_STOPPED` once, exit 1, no `RESUME_FAILED`; a refused resume keeps it | PASS |
| 3: models; no Fable | PASS |
| 4: the 20-restart trial (raw output, outputs of each `up`, log and transcripts read) | PASS |
| 5: tests | PASS in CI: run 46471931299 on 1d746a2, 1429 of 1429 on three shells |
| The merge with 045 (`seat_restart`): both sides kept, no raw sender | PASS |
| Decisions recorded; no secrets, no personal data, no live team's name | PASS |

Not verified: the stopped-herdr and the bare-seat paths on a real herdr. Detection needs herdr's exact `server_not_running`.
