# 056 · Larger tasks: the lead splits only for a reason
Status: In progress
Size: S

## Goal
The lead's role file told it to split every task that it would describe with "and". Each task costs a contract, a test run, a review, a
candidate and new conversations, whatever its size. A goal of six small parts became four tasks for one dev, one after the other.

## Measured (23 and 24 Dec 2026, a throwaway team: lead, one dev, tester, GPT reviewer, observer)
The goal: a Node library of six parts, about 1,100 lines with tests. Prices are the list prices of the models.

RESULTS

## Scope
- In: the size rule in `templates/roles/lead.md`; one check in `test/smoke.sh`.
- Out: a shorter chain of checks for low-risk work; the number of tasks in a candidate; teams that run now (their role files change at the next
  `squad up`).

## Done when
- [ ] The role file says when to split, with a bound for the size; a check fails on `main`.
- [ ] A trial of the new text with the goal as it was, no hint about tasks: fewer tasks and a lower cost than on `main`; the result passes the
  same hidden checks.
- [ ] shellcheck is clean and CI is green.
- [ ] A fresh verifier says READY on the final commit.

## Assumptions & open questions
- The bound of about 1,000 changed lines is the largest size that the trial covers. A larger task was not tried.
- One developer. With several devs, a split that lets two of them work at the same time buys time for money.
