# 053 · Fixes of the audit in bash's squad, and Opus 5.6 in the presets
Status: Done (PR 56, merged 22 Dec 2026). Approved by val3ntin-ch, 22 Dec 2026: "fix all, also update the squad to always use opus 5.6"
Size: M

## Goal
The audit of `squad-ts` (ticket 048, 22 Dec 2026) compared both programs and found defects that bash's squad has too. This ticket brings
their fixes to `main`, so that a team of bash's squad gets them. And every Opus seat of the presets runs Claude Opus 5.6.

## Scope
- In:
  - `squad git` refuses force, delete and rename also when the option is joined (`-qf`), cut (`branch --forc`), `--discard-changes` or `-C`. Before,
    each of these passed the guard. It also refuses `rebase --exec` (it runs any command, with no question to the owner in a Codex seat),
    `rebase --update-refs` (it moves other branches), `stash clear` (every worktree of the repository shares the stash) and `stash export` (it
    can overwrite a branch).
  - The lead and the observer get each worktree of the devs and the tester by name (`--add-dir`), not the folder above them: Claude Code
    2.1.326 and later stops the seat with a trust dialog for that folder at every start.
  - The role files name `squad candidate`, `plan`, `timed`, `nightly`, `report` and `git push` by the program's full path, as the other commands.
  - The role files say what the program does: an approved task is merged only in a candidate; the `escalate_model` can be the same model.
  - Presets, README and test fixtures: `claude-opus-5-6` in the place of `claude-opus-5-5`.
  - README, ROADMAP and comments corrected; the names of real teams taken out.
- Out: `squad-ts` (branch `typescript`); the Sonnet seats; a running team's own team.conf (its owner changes it); the rows of ticket 051.

## Done when
- [x] Each refused form of `squad git` has a check in `test/smoke.sh` that fails on `main`, and a message that contains `-f` still commits.
- [x] No seat gets the folder above the worktrees; a check fails on `main`.
- [x] No rendered role file has a bare `squad` command that an agent runs; a check fails on `main`.
- [x] No preset, fixture or README line names Opus 5.5.
- [x] `./build.sh --check`, shellcheck and `test/smoke.sh` pass in CI (Ubuntu; macOS with bash 5 and bash 3.2).

## Assumptions & open questions
- A team made before this change keeps `claude-opus-5-5` in its team.conf until its owner edits it: `squad update-conf` adds missing lines and
  changes none.
- A dev or tester added to a running team is not in the lead's and the observer's folder list until they start again (README).

## Review (22 Dec 2026)
GPT and Claude Opus 5.6 on the full branch diff; the bash changes were also in the two audit rounds of ticket 048. No critical defect.
Fixed: `rebase --exec` and `rebase --no-ff` (the same as `--force-rebase`), `stash clear`, the check that could not see `git push`, `nightly`
and `report`, commands with no words after them in the role files, and a wrong sentence about `--` in this ticket. The verifier then showed
twice that a value (`rebase --strategy -- --exec ...`) hid the options after it. The guard no longer guesses which word is a value: in `add`,
`rebase`, `switch` and `branch` every word with a `-` counts as an option. The cost: `branch --sort -key` and `add -- -f` are refused
(`--sort=-key` and `./-f` work). 10,000 random commands
run against git 2.56: none that the guard lets through forced, deleted, moved another branch or ran a command (a rebase moves the branch it names, as asked). A later run of the
verifier found `stash export` and `rebase --update-refs`; both are refused. `rebase --trailer` stays: it changes only the commits being rebased.
CodeRabbit: `squad notify` left a seat out of its "not told" list when herdr refused the message; the seat is named now.
