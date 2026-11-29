# 037 · `squad metrics`: before/after proof for every squad release
Status: Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: M (≤ 1 day)

## Goal
The owner wants real proof that each squad change improves the factory (23 Nov 2026). The
study of 23 Nov showed that an earlier claimed gain came from hive's own gate, not from
squad. This ticket turns that study's scripts into a squad command, so every later ticket
shows its numbers before and after, with sample sizes and confounders.

## Scope
- In: `squad metrics [--by release|--since <date>]`; periods cut at each squad install
  (git reflog of the squad checkout) and at team decisions marked in DECISIONS.md;
  metrics; a CSV export; README.
- Out (not in this ticket): dashboards; changes to what squad logs (except the two events
  below).

## Done when
- [ ] `squad metrics --by release` prints, per period: active hours, tasks merged, merged per
      active hour, changed lines merged per active hour, dispatch-to-merge median and p90,
      review rounds per merged task, share sent back, failed batches, batch PASS median,
      tester FAILs per task, alarms per 10 tasks, tokens per merged task; each with n.
- [ ] On hive's log it reproduces the study's main table of 23 Nov (P2 to P7) within
      rounding.
- [ ] A comparison between two periods prints the p-value of each median difference and
      says "too few" when n < 5.
- [ ] A defect found after a merge is countable: `squad defect <task> "<what>"` logs
      `DEFECT task=<ID>`, and the metrics show defects per merged task per period.
- [ ] `test/smoke.sh` passes in CI, with tests on a fixture log.

## Plan
- Port `research_notes/Squad foundations/measure/*.py` logic into one script shipped with
  squad (python3 is already used by tests; or awk if the owner prefers bash only).
- Fixture event logs in `test/fixtures/` with known answers.

## Tests
Fixture logs with hand-counted results; the hive reproduction (item 2) run once by hand.

## Assumptions & open questions
- Python 3 becomes a runtime dependency of `squad metrics` only (not of the team's work).
- Measured, 29 Nov 2026 (local, a live team's log up to 22 Nov): the study's main table P2, P4 to P7
  is reproduced: active hours, merges, dispatch to merge, rounds, sent back, batches, approve to
  merge are equal; changed lines per active hour differ by at most 2 of 3,500 (rounding of the
  hours); the p-values of P4 against P5 are equal (0.000, 0.030, 0.029). The tokens row is not
  checked yet (it reads all session files; the machine was in use). P3 is not in the study's main
  table.
- Chosen: `python3 -I`, standard library only, in `bin/squad-metrics.py`; a decision cuts a period
  with a `- Period: <name>` line. `squad defect` logs `<seat> <ID> DEFECT <what>`, the form of every event.
- Review, 29 Nov 2026: the alarm STALLED is named SEAT_STALLED since 21 Nov; both count as one
  alarm, so the alarm rows differ from the study's after that date.

