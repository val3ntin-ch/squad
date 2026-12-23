# 041 · Skills in the seats: context reset for the lead and observer, typed skills, test rules
Status: Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one"); merged (PR 61). Open: the comparison of 041c and the second half of 041d, both need a longer trial
Size: L — split: 041a reset; 041b typed skills; 041c test rules and trial

## Goal
Measured on a live team (its numbers stay in the owner's local report): the lead read its whole long
conversation again on each call and was never cleared, and so did the observer. Seats almost never
ran a skill by themselves: a skill must be typed or written into the role. Some important review
findings were tests that cannot fail.

## Scope
- In: 041a: after a merge, when the lead's last model call held more than `lead_clear_tokens` (200000 in the presets;
  0 or no line: off) and the lead is free with no report open, squad asks it to write `.team/HANDOFF.md`, types `/clear` and one line
  that names the files to read (`SEAT_CLEARED` in events.log); the presets give each Claude seat only the tools of its role and no MCP server; the observer starts each pass cleared and gets the first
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
  (Built 23 Dec 2026, 041b to 041d: `seat_skill` in team.conf, for `dev task`, `dev fix` and `reviewer task`, off by default; the test rules in
  `roles/dev.md`. squad does not write antislop's settings file: it is another tool's file, and a seat with the presets' tools has no tool to ask with. A team that keeps its older seat lines, with all tools, sets the mode first: README. One skill for each case.)
- Out (not in this ticket; 041d brought the reviewer's in later): skills for the tester, reviewer, planner, consult (rejected in
  the study); `/retro` (run by the owner).

## Done when
- [x] 041a: on the trial team the lead's mean context per call after a merge is below
      200,000 tokens, and no task is dispatched twice and no notice is lost across a reset
      (events.log and `squad metrics`). (No reset is needed for the number on this small trial: without one the lead's largest call held
      150,665. The resets ran at lower limits. A run that passes 200,000 is not measured.)
- [x] 041b: a typed skill line passes `squad dispatch`'s start check on a real seat; a seat
      without the skill installed gets the plain line and a warning, not a failed dispatch.
      (Run G: Claude Code twice, Codex once. The missing skill: `ts/test/skill.diff.test.ts`.)
- [ ] 041c (the three rules are in `roles/dev.md`; the comparison is open: it needs a long run and the owner's number of tasks): after a fixed number of tasks on the trial team (set by the owner), `squad
      metrics` compares tests-that-cannot-fail findings and review rounds with that team's
      baseline (in the owner's local report); `/tdd` stays only if
      both improve.
- [ ] 041d: a dev seat with antislop installed starts a task without a mode question (real
      trial); a reviewer's report on the trial team names antislop-code findings. (Run G: no mode question. The second half is open: the reviewer
      had no finding.)
- [x] `test/smoke.sh` passes in CI, with tests for each code item. (PR 62, 23 Dec 2026: Ubuntu, macOS with bash 5 and bash 3.2.)

## Plan
- 041a first (largest measured number), then 041b, then 041c.

## Tests
Smoke tests for the setting and the reset sequence; real trials for each item.

## Assumptions & open questions
- Assumed: the saving of 041a; measured only after the trial.

## Measured on the trial team (23 Dec 2026, squad-ts, one run each)
Two small tasks, seven seats, Opus 5.6 for the lead and the dev, Sonnet 5.5 for the tester and the observer. A, B and C: ticket 048.
D and E merge the two tasks one after the other, so that work follows a merge.

| Run | Setting | Calls | Tokens (Claude seats) | Context at the start: dev / tester / lead | Mean context per call: dev / tester / lead |
|---|---|---|---|---|---|
| A | all tools, MCP servers | 107 | 10.67 M | 79k / 80k / 89k | 88k / 83k / 124k |
| C | the same, bash squad | 95 | 9.59 M | 77k / 78k / 86k | 88k / 82k / 127k |
| B | no MCP server | 86 | 7.82 M | 66k / 67k / 76k | 75k / 70k / 117k |
| D | B + four tools for dev, tester, observer; the lead cleared | 99 | 5.58 M | 21k / 22k / 76k | 28k / 24k / 101k |
| E | D + the lead's own tool list | 105 | 3.98 M | 21k / 22k / 32k | 27k / 25k / 56k |

- E takes 59 % fewer tokens than C and 63 % fewer than A. First dispatch to last merge: A 9 min 57 s (one more review round), B 6 min 0 s, C 6 min 4 s,
  D 5 min 59 s, E 6 min 14 s.
- Most of the lead's gain is its tool list: its mean call held 58k before the clear and 52k after it in E, 106k and 94k in D. The dev and the tester ran
  without WebFetch; the presets give it to them.
- D and E: one review round per task, all tests of the merged commit pass (30 and 27, written by the devs), 0 lost, failed or illegal events, no task sent twice.
- The lead was cleared once per run, after the first merge (at 118k and 68k tokens; the trial's limits were 90000 and 50000). What it was told by word
  ("the first line of READY.md must be: blue heron") was there at the end; the lead had also put it in SPEC.md, as the question asks. D ran an earlier
  build of the clear; E ran the one with the confirmed steps. In E a report came between the handoff and the clear: the lead
  corrected HANDOFF.md first, and was cleared after that.
- Run F, the final build of 041a: the team stopped with `squad-ts down` in the middle of T-002 and started again 40 s later; five of five conversations
  resumed; the lead was cleared at 75k tokens while a review was open and went on with it; two review rounds for T-002; 153 calls, 6.56 M tokens;
  15 of 15 tests pass; `state --check` of both programs passes.
- Run G, with `seat_skill dev task /antislop-code`: 5 min 26 s, 102 calls, 4.46 M tokens; the dev's mean call held 34k (30k in F): the skill, and the
  parts of the antislop core that the dev read. A typed skill needs no `Skill` tool: 0.1k for a small one, where the tool adds 11.6k.
- What a tool adds to each call (one `claude -p` call with each tool list, the input tokens of its usage; Opus 5.6, this machine): WebFetch 0.4k, WebSearch and WebFetch 0.7k, Agent 4.8k, Skill 11.6k (many skills installed).
- Review of the whole pull request (23 Dec 2026, four Claude agents and GPT). Fixed, each with a test: a lead that got a message after its handoff was cleared
  with the old handoff; an observer pass that failed took its log lines with it; the command for a task's last events did not find its candidate; a blank text got
  a skill and looked started; a `CHANGES` after a `FAIL` hid the fix skill; the token count from before a compaction. Not changed: on bash 3.2 a handoff
  written in the same second as its question is seen only at the next question; no model answers that fast.
- Known limits: a message that a queued dispatch types in the 2 seconds before `/clear` can go with the old conversation (its event is in
  events.log, which the lead reads first); when a watch was killed, two other watches that clean its lock in the same instant can both run the tick (as for
  the notices before); squad killed between the new conversation's first line and its mark sends that line twice. Only a lead on Claude Code is
  cleared: when Codex's new session id shows is not measured.
- Not measured: a long run near the 200000 limit of the presets, a Codex lead, a project with a user interface.
