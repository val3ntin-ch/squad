# 038 · Every gate in code: an APPROVE needs evidence, rounds count verdicts, a brief needs rows
Status: items 1 to 3: Done — merged (PR 38, 30 Nov 2026); items 4 and 5 wait (open decisions); item 6, the proof, is not done (037, which it needed, merged in PR 38). Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: M (≤ 1 day)

## Goal
The architecture study and the comparison with 14 factories (23 Nov 2026) found one main gap:
the review and the test of a task are only rules in prompts. `squad done lead <ID> APPROVE`
needs no tester PASS and no reviewer verdict, a brief with no acceptance rows switches the
DONE gate off, and review rounds are counted by report files. Spotify, OpenAI Symphony and
GitHub's agent enforce this in code. After this ticket squad does too.

## Scope
- In: `cmd_done` for the lead's APPROVE; `review_round`; `done_gate`; the dev check run;
  a per-task budget alarm; role files; README; smoke tests.
- Out (not in this ticket): the event-log reader (039); the plan gate (042).
- Order (27 Nov 2026): starts after 039b; each gate is a guard on a transition in 039's table,
  not a separate check.

## Done when
- [x] The lead's APPROVE of a task is refused unless the tester's PASS and, in a team with a
      reviewer seat, a reviewer verdict name the same commit; the message names what is
      missing. A team with no tester or reviewer seat keeps today's rule.
- [x] The round limit counts reviewer and lead verdicts, not report files.
- [x] A dev's DONE on a brief with no acceptance rows is refused (the lead must add rows).
- [ ] The brief's dev check runs under `squad heavy` with a time limit.
- [ ] A task whose tokens or elapsed time pass `task_budget` in team.conf (off by default)
      logs `OVER_BUDGET` once and tells the lead and the owner.
- [ ] Proof: `squad metrics` (037) on the trial team before and after shows the share of
      tasks approved without a reviewer verdict go to 0.

## Plan
- One helper "evidence on commit <sha>" used by APPROVE and by `squad candidate`.
- Tests with the stand-in herdr; one real trial on the throwaway team.

## Tests
One smoke test per item, each failing before the change; the trial for item 6.

## Assumptions & open questions
- Default for `task_budget`: off. Open decision for val3ntin-ch: a default value after one
  week of `squad metrics` data.
- Built, 29 Nov 2026: items 1 to 3 as guards in `TASK_TABLE` (`evidence_gate`, `rows_gate`). A task
  with no `task/<ID>` branch has no commit to approve and keeps the rule of before.
- **Open decision for val3ntin-ch, item 4 (the dev check under `squad heavy`):** the heavy lock is
  the busiest resource of a live team (the owner's study of 29 Nov 2026). (a, recommended) build the time limit only (`squad timed`), outside the lock,
  until 047 is merged and measured; (b) as approved, under the lock.
- **Open decision for val3ntin-ch, item 5 (`task_budget`):** the form of the setting. (a,
  recommended) `task_budget <minutes>` first, tokens after 037, which reads them once for
  `squad metrics`; reading every seat's session files in the watch is expensive. (b) both now.
- **Open decision for val3ntin-ch (a reviewer that is down):** `roles/lead.md` lets the lead review a
  task itself when the reviewer is down; with item 1 its APPROVE is refused then. (a, recommended)
  refused, and the owner is told to bring the reviewer back or take its seat out of team.conf;
  (b) an explicit `--no-review "<why>"` that is logged.
- Item 6 (the proof) needs 037.
- Differs from the plan: `squad candidate` does not run the helper again. It takes the lead's APPROVE
  of the exact commit, and that APPROVE is logged only with the evidence. A tester's FAIL after the
  APPROVE moves the task to `changes` in 039's table; 039c refuses a candidate of such a task.

## Verification
Independent verifier on b33f4e4 (30 Nov 2026), the third round: items 1 to 3 READY except CI, which is
checked on the pull request before the merge.

| Item | Result |
|---|---|
| 1: APPROVE needs the tester's PASS and a reviewer's verdict that name the same commit; the message names what is missing; a team with no tester or reviewer keeps the old rule | PASS |
| 1: a report that names no commit, an old one or a commit that does not exist is evidence for none, and squad says so | PASS |
| 2: rounds count verdicts; a corrected verdict and the lead's APPROVE logged again are no new round; no review file is written over | PASS |
| 3: a dev's DONE on a brief with no acceptance rows is refused, with the form | PASS |
| Legal flows: a fix after a failed candidate, a rerun of the tester, a reassigned task, the lead overrules a CHANGES | PASS |
| Guards are rows of `TASK_TABLE`; the README diagram is equal | PASS |
| Tests fail without each rule (mutations; one survivor is equivalent) | PASS |
| 4, 5 and a reviewer that is down | open decisions for val3ntin-ch |
| 6: proof on the trial team | not done |
| No secrets, no personal data, no data of a live team | PASS |

The CodeRabbit fixes after that commit are verified on the combined pull request #38, which holds this branch.
