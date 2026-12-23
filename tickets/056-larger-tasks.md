# 056 · Larger tasks: the lead splits only for a reason
Status: In progress
Size: S

## Goal
The lead's role file told it to split every task that it would describe with "and". Each task costs a contract, a test run, a review, a
candidate and new conversations, whatever its size. A goal of six small parts became four tasks for one dev, one after the other.

## Measured (23 and 24 Dec 2026, a throwaway team: lead, one dev, tester, GPT reviewer, observer)
The goal: a Node library of six parts, about 1,100 lines with tests. Prices are the list prices of the models.

| Run | Tasks | Fix rounds | Tokens | Cost | Time |
|---|---|---|---|---|---|
| `main` | 4 | 0 | 11.0 M | $7.44 | 32 min |
| `main`, the goal asks for one task | 1 | 0 | 3.2 M | $3.20 | 21 min |
| the same again | 1 | 1 | 6.0 M | $4.39 | 21 min |
| this ticket's rule, the goal as it was | 1 | 0 | 4.5 M | $4.03 | 32 min |
| with ticket 057's rules too | 1 | 1 | 7.0 M | $5.27 | 29 min |

All five results pass the same 52 hidden checks of the goal. One run for each row: read the numbers as a direction, not as an average.

## Scope
- In: the size rule in `templates/roles/lead.md`; one check in `test/smoke.sh`.
- Out: a shorter chain of checks for low-risk work; the number of tasks in a candidate; teams that run now (their role files change at the next
  `squad up`).

## Done when
- [x] The role file says when to split, with a bound for the size; a check fails on `main`.
- [x] A trial of the new text with the goal as it was, no hint about tasks: fewer tasks and a lower cost than on `main`; the result passes the
  same hidden checks.
- [ ] shellcheck is clean and CI is green.
- [ ] A fresh verifier says READY on the final commit.

## Assumptions & open questions
- The bound of about 1,000 changed lines is the largest size that the trial covers. A larger task was not tried.
- One developer. With several devs, a split that lets two of them work at the same time buys time for money.
