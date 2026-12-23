# 041 · Skills in the seats: context reset for the lead and observer, typed skills, test rules
Status: Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: L — split: 041a reset; 041b typed skills; 041c test rules and trial

## Goal
Measured on hive (13 to 22 Nov): the lead re-read a mean of 518,885 tokens on each of 5,459
calls and was never cleared; the observer 512,963 on 4,296 calls. Seats ran a skill 5 times
in 676 sessions: a skill must be typed or written into the role. 16 of 351 important review
findings were tests that cannot fail.

## Scope
- In: 041a: after a merge, when the lead's last model call held more than `lead_clear_tokens` (200000 in the presets;
  0 or no line: off) and the lead is free with no report open, squad asks it to write `.team/HANDOFF.md`, types `/clear` and one line
  that names the files to read (`SEAT_CLEARED` in events.log); the observer starts each pass cleared and gets the first
  new line of events.log. (Built 23 Dec 2026. The approved text said a `/handoff` skill and a `.team/handoff/` folder.)
  041b: a `team.conf` setting `seat_skill <role> <case> /<skill>` (off by default) that
  prefixes the task line; pinned copies of the chosen skills (commit `abeeaf9`) in the
  owner's private agents repo; `/diagnosing-bugs` on a dev's fix after a FAIL.
  041c: three test rules in `roles/dev.md`; `/tdd` on the trial team only.
  041d (27 Nov 2026): antislop (MIT, github.com/miqdadbadjuber/anti-slop), pinned copies:
  `antislop-code` for every dev and reviewer seat; `antislop`, `-ui`, `-copywriting`,
  `-human`, `-layoutmobile` only for projects with a UI, through 041b's setting; squad
  writes `~/.config/antislop/settings.json` with `{"mode":"during"}` only when the file
  is missing, so no seat stops on antislop's mode question.
- Out (not in this ticket): skills for the tester, reviewer, planner, consult (rejected in
  the study); `/retro` (run by the owner).

## Done when
- [ ] 041a: on the trial team the lead's mean context per call after a merge is below
      200,000 tokens, and no task is dispatched twice and no notice is lost across a reset
      (events.log and `squad metrics`).
- [ ] 041b: a typed skill line passes `squad dispatch`'s start check on a real seat; a seat
      without the skill installed gets the plain line and a warning, not a failed dispatch.
- [ ] 041c: after a fixed number of tasks on the trial team (set by the owner), `squad
      metrics` compares tests-that-cannot-fail findings and review rounds with hive's
      baseline (16 of 351; 95 of 151 tasks with more than one round); `/tdd` stays only if
      both improve.
- [ ] 041d: a dev seat with antislop installed starts a task without a mode question (real
      trial); a reviewer's report on the trial team names antislop-code findings.
- [ ] `test/smoke.sh` passes in CI, with tests for each code item.

## Plan
- 041a first (largest measured number), then 041b, then 041c.

## Tests
Smoke tests for the setting and the reset sequence; real trials for each item.

## Assumptions & open questions
- Assumed: the saving of 041a; measured only after the trial.
