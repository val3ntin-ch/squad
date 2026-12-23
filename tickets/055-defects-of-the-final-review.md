# 055 · Defects that the final review of the whole program found
Status: Approved (val3ntin-ch, 23 Dec 2026: "make the fixes, all approved"); built (PR 62). The last two boxes are answered for the final commit in the pull request to `main`
Size: M

## Goal
Before `typescript` goes to `main`, five Claude and two GPT reviews read the whole program, bash and `squad-ts`. They found about 20 defects. Most are on
`main` too and are the same in both programs, so the tests that compare the two could not see them. This ticket fixes them in both.

## Scope
- In, by what goes wrong:
  - **A wrong merge or candidate**
    - A task that the lead withdrew, or that the tester failed, after the lead's APPROVE can still be put in a candidate and merged. Now such a line ends the approval; the lead approves the task again.
    - `candidate --from --without` sends back a task that another candidate merged meanwhile, and a plain build takes a task that is merged already.
    - `merge` refuses when a file of the integration worktree was written again with the same content.
    - In a batch step such as `yarn test | tee log`, a failed test passes. Now each step runs with `pipefail`.
  - **A text lost or sent twice**
    - A long task text that wraps in the input line is taken for a started task, and stays unsent.
    - The lead's own clear goes in behind a text that the owner is still writing.
    - Two `squad plan --feature` at once write one plan file.
  - **A seat or pane that stays away**
    - A seat that squad ended for a restart is not started again when it has no open task.
    - `up` stops when herdr refuses a pane's name, and does not put a missing observe pane back: no observer pass starts.
    - The observer skips lines when a finished pass names another pass.
    - An idle clock that another watch removed stops the round of the watch.
  - **A command that says nothing**
    - `squad decisions` without a `DECISIONS.md` ends with exit 2 and no text.
  - **Paths and locks**
    - A repository folder with `:` in its name breaks the heavy lock.
    - An install path with a space or a quote breaks the pane commands, the hooks and the Codex rules.
    - The start time of a process depends on the locale and the time zone of the reader: a live lock can look dead.
  - **Cost**
    - `squad report` starts several processes for each field of each decision.
    - All seats write the usage of the status line through one temporary file.
    - Each Claude seat can ask the model for a suggested prompt after each turn. Now the seats' settings turn it off.
- Out: the rows of ticket 051 that are not named here. A task text with a blank line in it that stays unsent in a seat's input line with no frame (Codex) can still be taken for started: squad's own task line has one paragraph. A draft with an empty first row in a Codex seat, which has no frame, still reads as an empty input line. A merge that squad's repair logs late ends also an approval that the lead gave in between: the refusal says to approve again. When herdr refuses the name of the watch pane, the watch runs and `up` says to close that pane before the next `up`.

## Done when
- [x] Each defect has a test that fails without the fix; it runs both programs, but for the report's cost and the pane commands of bash, which only bash had (`ts/test/audit-dec23.test.ts`, `merge.e2e`, `candidate.diff`, `lead-clear.diff`, `seatstick.diff`, `up.diff`).
- [x] Six checks of `test/smoke.sh` that passed also when the command crashed now need its output.
- [x] The report of a team with 60 decisions: 35.8 s before, 0.35 s after, on the same busy Mac, and that page is the same byte for byte. Pages differ from before only for a decision with no title or with a tab in its title.
- [ ] CI is green (Ubuntu; macOS with bash 5 and bash 3.2).
- [x] One GPT and four Claude reviewers read the full diff, one GPT and two Claude reviewers the fixes; each finding is fixed with a test or answered (above, "Out").
- [ ] A fresh verifier says READY on the final commit.

## The review before `main` (23 Dec 2026)
Four Claude and one GPT reviewer read the whole change against `main`, then GitHub's Codex. Fixed, each with a test that fails without the fix, but for the status line:
- A lead with text in its input line (a suggested prompt of an older seat, or a draft) was asked for HANDOFF.md again and again, and never cleared. Now squad asks only when the line is empty.
- In a pane of fewer than about 42 columns the first 40 characters of a task stand on two rows: squad did not find its own text and pressed no Enter (older than this change). Fixed in the input line, for a break between two words and inside one.
- A running observer with its old role file is cleared before each pass: the pass message now says which files to read first.
- `squad decisions`: a tab in a title becomes a space in `squad-ts` too.
- `squad-ts`: with a letter outside ASCII in the path of the program or the team, the hooks in the seats' settings named a program that does not exist, and the observer could not write its files.
- `squad-ts`: with the heavy folder on another file system than the repository, a candidate's run ended with no receipt. (The test runs on Linux in CI; on macOS it ran once with a disk image, `OTHER_FS`.)
- bash: a status line that is ended while it works leaves its temporary file only when it ends between two commands (no test: the time is too short to hit).

Accepted, with the reason:
- FAIL, then PASS of the same commit, then the lead's new APPROVE counts, but `squad state --check` lists that APPROVE as illegal: a rule of ticket 039, and it refuses nothing.
- `/clear` to an observer can go in behind a text that a person is typing there. A check of the line would stop every pass of an older observer that shows a suggested prompt.
- Background work of the lead does not hold its clear: a server that it keeps running would stop the clear for good. HANDOFF.md names what the lead waits for.
- A heavy queue entry of a killed waiter whose process number is in use again holds the queue until that process ends (older).
- One look of the watch with nothing to do starts 216 processes, 211 on `main`; 232 with the lead clear on, after a merge.
- While a team changes from the old program to this one: an old `squad heavy` that waits can free the lock of a killed new run and not stop that run's processes. Update when `squad heavy --status` shows no queue.

## What a running team sees
- After WITHDRAWN, or a FAIL of the tester, the lead's older APPROVE does not count any more; the same after its MERGE.
- A batch step that hid a failure behind a pipe can fail now, also a step whose reader stops early (`| head -1`, `| grep -q x`: exit 141).
- The seats show no suggested prompts after their next start.
