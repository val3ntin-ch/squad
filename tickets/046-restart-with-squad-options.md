# 046 · After a herdr restart every seat has its squad options, and a stopped herdr is named as the cause
Status: Approved (val3ntin-ch, 29 Nov 2026: "all leads all to be opus 5.5 not fable anywhere,
1A, 2a also")
Size: M (≤ 1 day)

## Goal
On 29 Nov 2026 a live team was started again after its herdr session had stopped. Three
defects showed. After this ticket one `squad up` brings every idle seat back with its role,
settings and model, a new team starts on the decided models, and squad says "herdr is not
running" when that is the cause.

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
- In: `squad up` for a seat that runs without its options; `start_seat`, `seat_restart` when
  herdr is gone; the three presets, README and the smoke tests that name the models.
- Out (not in this ticket): the owner's herdr config; a live team's `team.conf`; the watch
  (with `seat_restart off` it still starts no seat); the seat state table (045); the pane
  layout that herdr restores (a review seat in the team tab: the saved layout was of 13 Nov).

## Done when
- [x] `squad up` ends a named seat that runs without its squad options and is idle, and starts
      it in the same pane with its options and its own conversation (`--resume <its id>`).
      Evidence: smoke "046: up ends an idle seat…", "and starts it in its pane…", "046 (review): the
      conversation the bare seat runs…", "an adopted agent without options…"; the trial below.
- [x] `squad up` sends no key to a bare seat that works, shows a dialog or cannot be checked:
      it prints the seat and what the owner must do.
      Evidence: smoke "046: a bare seat at work / on a dialog / that shows a menu / cannot be checked",
      "046 (review): a draft / an empty screen / a run / a dispatch / no conversation", "a lead that
      cannot be checked is not briefed"; "046 (CodeRabbit)" and "046 (trial)" tests.
- [x] When herdr answers `server_not_running` during a start, squad logs `HERDR_STOPPED` once,
      prints "herdr is not running", stops the run with exit 1 and logs no `RESUME_FAILED`.
      A refused resume still logs `RESUME_FAILED`, as in 036.
      Evidence: smoke "046: herdr stops during a resume…", "the same for a fresh start / when the server
      is gone before the start", "from outside herdr too", "the watch's restart…"; 036's tests; real
      herdr 0.9.5, 29 Nov: `squad up` with the server stopped after the first seat gave one
      `HERDR_STOPPED`, no `RESUME_FAILED`, exit 1.
- [x] A team made from each preset has `--model claude-opus-5-5` for the lead and the planner and
      `escalate_model claude-opus-5-5`; `grep -ri fable bin presets templates README.md docs test`
      finds nothing, except the test that refuses the word.
      Evidence: smoke "046: every preset runs…", "046: no file squad ships names Fable".
- [x] Real trial on a throwaway herdr session: stop the server, attach again with the restore
      on, run `squad up` once: every seat's process shows its seat file.
      Evidence: 29 Nov, throwaway team (3 Claude seats, herdr 0.9.5, Claude Code 2.1.323). main,
      `squad up` 2 s after the restore: 0 of 3 seats have their options ("already running").
      Final code, `squad up` 0, 0.5, 1, 2 and 5 s after the server answers: 15 of 15 seats have
      their seat file and the same conversation, 20 to 33 s each, exit 0, no `RESUME_FAILED`.
      Found by this trial on earlier commits and fixed: at 0 to 1 s the pane still holds only a
      shell (0 of 9 repaired); herdr does not list a loading agent for some seconds. Once, at
      2 s, squad left dev-a as "not at an empty prompt"; its screen was not kept, and it did not
      happen again in the 15.
- [ ] `test/smoke.sh` passes in CI, with a test for each item above, except the trial, that
      fails before the change.

## Plan
- `cmd_up`: in the "already running" branch ask `seat_options`. On `no`: wait a short time for
  idle (2 s after a restore the agents still load), check `seat_dialog`, end the agent as
  `seat_restart` does, then `start_seat` in its pane. Reuse `seat_restart`'s "end it" part.
- `start_seat`: look at `START_ERR` for `server_not_running` before the resume branch; the
  call sites stop the run.
- Presets, README and the comments that call Fable the lead's model.

## Tests
Smoke tests with the stand-in herdr: `process-info` without the seat file (idle, working,
menu, no answer); an `agent start` that answers `server_not_running`; each preset. The trial.

## Assumptions & open questions
- Decided (val3ntin-ch, 29 Nov 2026): 1A, `squad up` repairs the seats (not a herdr config of
  squad's own, not a change of the owner's herdr config).
- Decided (val3ntin-ch, 29 Nov 2026): 2a, `escalate_model claude-opus-5-5`; no Fable anywhere in
  the presets, README, code or tests. `--escalate` then selects the model the devs already run.
  Measured on the live team: 15 of 584 dispatches are round 4 or later; it already runs with
  this value.
