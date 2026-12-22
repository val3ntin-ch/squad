# 042 · `plan required`: no task starts without the owner's approved plan
Status: Done — merged (PR 38, 30 Nov 2026). Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: S (≤ 2 h)

## Goal
squad's plan gate (proofs, GPT critique, a sealed approval) is skipped when a team has no
`PLAN.md`, so a team can work without it. With `plan required` a team
cannot dispatch a first task until the owner approved a plan.

## Scope
- In: a `plan required|optional` setting (new teams: required; `update-conf` adds `plan
  optional` to existing teams so nothing stops them); `plan_gate`; README; smoke tests.
- Out (not in this ticket): the content of the plan step.
- Order (27 Nov 2026): starts after 039b; `plan required` is a guard on the first DISPATCH
  transition in 039's table.

## Done when
- [x] With `plan required` and no approved `PLAN.md`, a first dispatch is refused with the
      command that starts the plan.
- [x] `squad new` writes `plan required`; `update-conf` writes `plan optional` into an
      existing team and says so.
- [ ] `test/smoke.sh` passes in CI, with a test for each item that fails before the change.

## Plan
- One setting read by `plan_gate`.

## Tests
Smoke tests.

## Assumptions & open questions
- A team that exists gets `plan optional` until the owner changes it.

## Verification
Independent verifier on d31dfd8 (30 Nov 2026), the third round: READY except CI, which is checked on the
pull request before the merge.

| Item | Result |
|---|---|
| In: `plan required\|optional`, a bad value refused; `plan_gate` a guard on the first DISPATCH; README and diagram; smoke tests | PASS |
| Out: the content of the plan step | PASS |
| 1: the first dispatch is refused with the way to start (a team with no planner: the two ways out) | PASS |
| 2: `squad new` writes `plan required` (each preset, a user default, `upgrade off`, an unknown preset); `update-conf` writes `plan optional` and says so | PASS |
| 3: a test for each item that fails without it (10 mutations, all found) | PASS |
| No secrets, no personal data, no data of a live team | PASS |

The CodeRabbit fixes after that commit are verified on the combined pull request #38, which holds this branch.
