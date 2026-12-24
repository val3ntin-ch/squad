# 057 · The reviewer checks the spec against the goal
Status: Done; merged 24 Dec 2026 (PR 64)
Size: S

## Goal
The lead writes the spec from `GOAL.md`; the dev, the tester and the reviewer check against the brief, the contract and
the spec, which all come from the lead's reading. A wrong limit in the spec passed
every gate.

## Measured (23 and 24 Dec 2026, the trial of ticket 056)
The goal said nothing about the decimals of a weight. In three of the four runs in the first four rows of
ticket 056's table, the lead's spec added a limit ("1 to 6 decimals"; a scaled sum
inside the safe integers), and the finished program refused a valid file with the weight 0.3333333333333333. The contract, the tester, the GPT
reviewer and the lead had passed it. Three runs of one agent with no spec accepted the file, also after
a GPT review and a fix round.

The first text of the rules allowed only a limit that the platform or the owner forces. The review of this change found that a lead would then
leave out a size limit for an upload; the rules now also accept the repository, security and resources. With the first text the spec said "any number of decimals", the review recorded that spec and goal agree, and the program accepted the file. A
limit without a reason remained: a running sum outside the safe integers is refused, also when the total fits. One run.
With the text after the review, the spec gave a reason beside most limits, among them those on weights and sums, and the program accepted the file too. It still refused a repeated column without a reason, and the reviewer did not report that. One run.

## Scope
- In: the rule for limits in `templates/roles/lead.md` and `reviewer.md`; what the lead does with a finding against the spec; the goal in the
  lead's last comparison, which also covers a team with no reviewer; one check in `test/smoke.sh`.
- Out: a contract from a second model; held-out checks; the queue itself, which drops a second contract request while the old contract file is
  there (both programs). The lead deletes the file first.

## Done when
- [x] The role files hold both rules; a check fails on `main`.
- [x] A trial: the spec sets no limit on the decimals of a weight, and the file with that weight is accepted.
- [x] shellcheck is clean and CI is green. PR 64, commit 5c27991: Ubuntu, macOS with bash 5 and bash 3.2, and both `ts` jobs.
- [x] A fresh verifier says READY on the final commit (5c27991).
