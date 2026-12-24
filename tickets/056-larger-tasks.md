# 056 · Larger tasks: the lead splits only for a reason
Status: Done; merged 24 Dec 2026 (PR 64)
Size: S

## Goal
The lead's role file told it to split every task that it would describe with "and". Each task costs a contract, a test run, a review, a
candidate and new conversations, whatever its size. A goal of six small parts became four tasks for one dev, one after the other.

## Measured (23 and 24 Dec 2026, a throwaway team: lead, one dev, tester, GPT reviewer, observer)
The goal: a Node library of six parts, 1,000 to 1,400 added lines with tests. Prices are the list prices of the models.

| Run | Tasks | Fix rounds | Tokens | Cost | Time |
|---|---|---|---|---|---|
| `main` | 4 | 0 | 11.0 M | $7.44 | 32 min |
| `main`, the goal asks for one task | 1 | 0 | 3.2 M | $3.20 | 21 min |
| the same again | 1 | 1 | 6.0 M | $4.39 | 21 min |
| this ticket's rule, first text, the goal as it was | 1 | 0 | 4.5 M | $4.03 | 32 min |
| with ticket 057's rules too, first text | 1 | 1 | 7.0 M | $5.27 | 29 min |
| both tickets, text after the first review | 1 | 1 | 6.7 M | $5.82 | 24 min |

All six results pass the same 52 hidden checks of the goal. Of 26 more checks of edge cases, the first and the last two runs pass 26 and the others
25: they refuse a line break in a category, which the goal leaves open.

Two models then searched all results blind for defects, and 13 agreed checks ran on each. Defects left: `main` 2; one large task 4, 4 and 4;
with ticket 057's rules 2, and 1 with the later text (that result was not searched for defects of its own). A larger task alone is cheaper and leaves more small defects, so both tickets ship together. One run for each row: read the numbers as a direction, not as an average.

## Scope
- In: the size rule in `templates/roles/lead.md` and, shorter, in `planner.md`; the example in `templates/TASKS.md`; one check in `test/smoke.sh`.
- Out: a shorter chain of checks for low-risk work; the number of tasks in a candidate; teams that run now (their role files change the next time
  squad writes them: `up`, `start-seat`, `brief`, `upgrade`).

## Done when
- [x] The role file says when to split, with a bound for the size; a check fails on `main`.
- [x] A trial of the size rule that ships, with the goal as it was, no hint about tasks (the last row): fewer tasks and a lower cost than on `main`; the result passes the
  same hidden checks.
- [x] shellcheck is clean and CI is green. PR 64, commit 5c27991: Ubuntu, macOS with bash 5 and bash 3.2, and both `ts` jobs.
- [x] A fresh verifier says READY on the final commit (5c27991).

## Assumptions & open questions
- The bound of about 1,000 changed lines is a careful choice below the largest task of the trial (1,423 added lines). A larger one was not tried.
- After the last trial only three texts changed: the old contract file is deleted first, the wording for the reviewer, the planner's exceptions.
- The trial team had no planner: the planner's rule was not tried.
- One developer. With several devs, a split that lets two of them work at the same time buys time for money.
