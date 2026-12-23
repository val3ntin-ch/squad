# 057 · The reviewer checks the spec against the goal
Status: In progress
Size: S

## Goal
The lead writes the spec from `GOAL.md`; the dev, the tester and the reviewer check against the spec only. A wrong limit in the spec passed
every gate.

## Measured (23 and 24 Dec 2026, the trial of ticket 056)
The goal said nothing about the decimals of a weight. In three of four runs the lead's spec added a limit ("1 to 6 decimals"; a scaled sum
inside the safe integers), and the finished program refused a valid file with the weight 0.3333333333333333. The contract, the tester, the GPT
reviewer and the lead had passed it. Six runs of one agent with no spec accepted the file.

With the new rules the spec said "any number of decimals", the review recorded that spec and goal agree, and the program accepted the file.
One run.

## Scope
- In: one rule in `templates/roles/lead.md`, one in `templates/roles/reviewer.md`, one check in `test/smoke.sh`.
- Out: a contract from a second model; held-out checks.

## Done when
- [x] The role files hold both rules; a check fails on `main`.
- [x] A trial with the new text: no limit in the spec that the goal does not state, and the file with that weight is accepted.
- [ ] shellcheck is clean and CI is green.
- [ ] A fresh verifier says READY on the final commit.
