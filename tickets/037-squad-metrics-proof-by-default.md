# 037 · `squad metrics`: before/after proof for every squad release
Status: Done — merged (PR 38, 30 Nov 2026). Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: M (≤ 1 day)

## Goal
The owner wants real proof that each squad change improves the factory (23 Nov 2026). The
study of 23 Nov showed that an earlier claimed gain came from the live team's own gate, not from
squad. This ticket turns that study's scripts into a squad command, so every later ticket
shows its numbers before and after, with sample sizes and confounders.

## Scope
- In: `squad metrics [--by release|--since <date>]`; periods cut at each squad install
  (git reflog of the squad checkout) and at team decisions marked in DECISIONS.md;
  metrics; a CSV export; README.
- Out (not in this ticket): dashboards; changes to what squad logs (except the two events
  below).

## Done when
- [x] `squad metrics --by release` prints, per period: active hours, tasks merged, merged per
      active hour, changed lines merged per active hour, dispatch-to-merge median and p90,
      review rounds per merged task, share sent back, failed batches, batch PASS median,
      tester FAILs per task, alarms per 10 tasks, tokens per merged task; each with n.
- [x] On the live team's log it reproduces the study's main table of 23 Nov (P2 to P7) within
      rounding.
- [x] A comparison between two periods prints the p-value of each median difference and
      says "too few" when n < 5.
- [x] A defect found after a merge is countable: `squad defect <task> "<what>"` logs
      `DEFECT task=<ID>`, and the metrics show defects per merged task per period.
- [ ] `test/smoke.sh` passes in CI, with tests on a fixture log.

## Plan
- Port `research_notes/Squad foundations/measure/*.py` logic into one script shipped with
  squad (python3 is already used by tests; or awk if the owner prefers bash only).
- Fixture event logs in `test/fixtures/` with known answers.

## Tests
Fixture logs with hand-counted results; the reproduction on the live team's log (item 2) run once by hand.

## Assumptions & open questions
- Python 3 becomes a runtime dependency of `squad metrics` only (not of the team's work).
- Measured, 29 and 30 Nov 2026 (local, a live team's log up to 22 Nov): the study's main table P2, P4 to
  P7 is reproduced: active hours, merges, dispatch to merge, rounds, sent back, batches, the lead's
  answer, approve to merge are equal; the p-values of P4 against P5 are equal. Changed lines per
  active hour differ by at most 3 of 3,554: a commit that names another valid id (`T-12-b`) counts
  for that id only, the study counted it for `T-12` too. P3 is not in the study's main table; its
  flow rows are equal too.
- Tokens: the study read every session file of the dev and tester worktrees, because squad recorded
  a seat's sessions only from 22 Nov on; `squad metrics` reads them the same way since 30 Nov.
  Run on 30 Nov, P2, P4, P5, P6: 102.7, 238.7, 27.9 and 51.6 M per merged task (study: 102.8, 238.8,
  28.0, 51.7; the difference of 0.1 is the rule for a model call with several records: squad counts the
  last one, the study the first, and with the first the numbers are equal); per active hour 124, 104, 90 and 122 M (equal). P7 was still open when the
  study was made, so its numbers grew with the log.
- Chosen: `python3 -I`, standard library only, in `bin/squad-metrics.py`; a decision cuts a period
  with a `- Period: <name>` line. `squad defect` logs `<seat> <ID> DEFECT <what>`, the form of every event.
- Review, 29 Nov 2026: the alarm STALLED is named SEAT_STALLED since 21 Nov; both count as one
  alarm, so the alarm rows differ from the study's after that date.

## Verification
Independent verifier on 4b059d8 (30 Nov 2026), the second round: READY except CI, which is checked on the
pull request before the merge. Its notes (a test for n = 4, the token sentence) are in since then.

| Item | Result |
|---|---|
| Scope: `--by release`, `--since`, cuts at installs and at `Period:` decisions, CSV, README | PASS |
| Out: no dashboards; the only new event is DEFECT | PASS |
| 1: every metric per period, each with n | PASS |
| 2: the study's main table, P2, P4 to P7 (numbers above); P1 and P3 flow rows too | PASS |
| 3: p-value per median difference (equal to the study's, one pair differs by 0.036), "too few" under 5 | PASS |
| 4: `squad defect` and defects per merged task | PASS |
| Tests fail without each rule (10 mutations) | PASS |
| No secrets, no personal data; synthetic fixtures | PASS |

The CodeRabbit fixes after that commit are verified on the combined pull request #38, which holds this branch.
