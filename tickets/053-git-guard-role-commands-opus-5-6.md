# 053 · Fixes of the audit in bash's squad, and Opus 5.6 in the presets
Status: In review. Approved by val3ntin-ch, 22 Dec 2026: "fix all, also update the squad to always use opus 5.6"
Size: M

## Goal
The audit of `squad-ts` (ticket 048, 22 Dec 2026) compared both programs and found defects that bash's squad has too. This ticket brings
their fixes to `main`, so that a team of bash's squad gets them. And every Opus seat of the presets runs Claude Opus 5.6.

## Scope
- In:
  - `squad git` refuses force, delete and rename also when the option is joined (`-qf`), cut (`--forc`), `--discard-changes`, `-C`, or comes
    after `--` in `switch` and `branch`. Before, each of these passed the guard and could throw work away.
  - The lead and the observer get each worktree of the devs and the tester by name (`--add-dir`), not the folder above them: Claude Code
    2.1.326 and later stops the seat with a trust dialog for that folder at every start.
  - The role files name `squad candidate`, `plan`, `timed`, `nightly`, `report` and `git push` by the program's full path, as the other commands.
  - The role files say what the program does: an approved task is merged only in a candidate; the `escalate_model` can be the same model.
  - Presets, README and test fixtures: `claude-opus-5-6` in the place of `claude-opus-5-5`.
  - README, ROADMAP and comments corrected; the names of real teams taken out.
- Out: `squad-ts` (branch `typescript`); the Sonnet seats; a running team's own team.conf (its owner changes it); the rows of ticket 051.

## Done when
- [ ] Each refused form of `squad git` has a check in `test/smoke.sh` that fails on `main`, and a message that contains `-f` still commits.
- [ ] No seat gets the folder above the worktrees; a check fails on `main`.
- [ ] No rendered role file has a bare `squad` command that an agent runs; a check fails on `main`.
- [ ] No preset, fixture or README line names Opus 5.5.
- [ ] `./build.sh --check`, shellcheck and `test/smoke.sh` pass in CI (Ubuntu; macOS with bash 5 and bash 3.2).

## Assumptions & open questions
- A team made before this change keeps `claude-opus-5-5` in its team.conf until its owner edits it: `squad update-conf` adds missing lines and
  changes none.
