# 064 · Each task is tested once, in its merge group
Status: Approved (val3ntin-ch, 25 Dec 2026: "yes i approve", to "testing each task once in its merge group")
Size: M

## Goal
A finished task waits for the test lane once, not twice, and no check is lost.

## Now
The tester tests a task on its own branch; after the review the same stories run again in the candidate. On a live team the
code of the candidate was never the code that the tester had passed, because the base had moved: the first result does not
prove what is merged, and the second run repeats most of the first.

## Scope
- In: `test_once on` in `team.conf`, in both programs, with the texts of the lead, the tester and `PROTOCOL.md`:
  1. After a dev's DONE the lead sends the task to the reviewer. Its APPROVE needs the reviewer's verdict on the commit, not a
     PASS of the tester.
  2. The candidate takes the approved tasks, at most 2.
  3. The tester tests the candidate and writes the report of each of its tasks too (`reports/<ID>-test.md`, for people), and its
     results in one fixed form for squad (`reports/<ID>-test.rows`): `CANDIDATE-<n> @ <sha>` on the first line, then a line
     `<row> <result>` for each row. `squad done` refuses the candidate's PASS when a task of it has no such file for this
     commit, a row of its brief or its contract has no result (each row of the contract's tables has one word of its own in its first cell; squad refuses a contract in another form and names the line), a row failed, or a line has another form.
  4. A FAIL names the task, as today; the others go into the next candidate.
- Out: fewer checks; a test on GitHub; a change for a team without the setting. The lead can still send one task to the tester
  before its candidate, for example a risky one.
- The price: a task that fails holds the others of its candidate back for one more run. That is why a candidate has at most 2.

## Decided (design choices are delegated)
- The limit of 2 does not hold for `--from`: a candidate from before the setting can hold more, and its good tasks go on.
- A setting, off when it is missing: a running team changes only when its `team.conf` says so.
- Not in the presets yet: `squad up` copies a preset's settings that `team.conf` lacks, so it would turn on in every running
  team. The presets get it after the measurement on a live team.
- A row that the tester left `pending`, `unavailable` or `inconclusive` does not refuse the candidate's PASS (27 Dec 2026; the
  first text of this ticket refused it). Measured on a live team: many tasks have such a row, most of them a visual check of
  the lead or the owner, and their single PASS takes it today. squad names each one to the lead, who looks before the merge;
  `squad merge` refuses every other seat for a candidate built with the setting (by TEAM_ROLE, as the other commands of the
  lead do: a guard against a mistake, no protection from a seat that changes its environment).
- squad does not search the report for results (27 Dec 2026; the first version did). In free text a failed row can be written in
  endless ways (each review found one more: a table with two result columns, HTML, a checkbox), and a missed one is not seen. The
  file of one form is what the tester states, as its PASS is; that its report says the same is the tester's duty, and the
  lead reads the report of each open row.
- `squad merge` refuses a candidate built with the setting while one of its tasks is sent back, or named in the FAIL of another candidate, and `squad candidate` does not build with such a task; the lead's new approval
  ends that. When the task needs no fix, its dev reports DONE again first, or the tester passes its commit alone: a send-back gives the task to its dev. (After that PASS alone, the log warns that the approval is a move out of order, as it does today after a FAIL; nothing is blocked.) A candidate built without the setting merges as before.
- The check reads a task's brief as it is at the PASS, as `squad done` does for one task: the lead can correct it while the candidate is in test. A seat that can write in `.team/` can change the brief, and also the log and
  the candidate's record, so a hash of the brief in that record would protect nothing.
- The reports stay one file for each task: the dev who gets a task back reads the file that it reads today.

## Pull requests
Two, so that a reviewer can read each one whole: the program with its tests, and then the limit of 2 tasks (with its reminder), the notice of a candidate that is sent back, the role files with their sections for each setting, PROTOCOL.md and the README.
Between them the setting works, is off, and no text names it.

## Done when
- [ ] With `test_once on`: the lead's APPROVE is taken with the reviewer's verdict and no PASS; without the setting it is refused as today.
- [ ] With `test_once on`: a candidate's PASS is refused for each of these: a task without its results file, one for another
      commit, a row without a result, a row that failed, a line of another form. It is taken when no row failed, and squad names each open row to the lead.
- [ ] A candidate of 3 tasks is refused with the setting.
- [ ] `squad-ts` does the same (differential tests). Each test fails without its part of the change.
- [ ] The role files say the same as the code, for both settings.
- [ ] On a live team, over at least 10 merged tasks: the time from DONE to merged before and after, and the FAILs of the candidates.
