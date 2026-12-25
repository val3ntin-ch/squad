# 063 · The full test run is a job twice a month
Status: In review (val3ntin-ch, 25 Dec 2026: the full test suites run in a job twice a month; a pull request runs Linux only)
Size: S

## Goal
A pull request gets its answer in about 25 minutes, and macOS is still tested.

## Measured (3 green runs of 25 Dec 2026)
| Jobs | They ran | They waited for a machine |
|---|---|---|
| Linux: smoke test, squad-ts | 17 to 25 min | 0 min |
| macOS: smoke test with bash 5 and 3.2, squad-ts | 30 to 32 min | 0 to 25 min |

## Scope
- In: a pull request and a push to `main` run the two Linux jobs. The full run, with the three macOS jobs, starts on the 1st and
  the 15th and by hand on any branch. `AGENTS.md` and `docs/RELEASE.md` say when to start it by hand.
- Out: the names of the required checks in the branch protection. `test (macos-latest)` stays required and stays the job that
  collects the others, so a red squad-ts job still blocks a merge. On a pull request it no longer stands for macOS.
- Accepted: a fault that only macOS or bash 3.2 shows can stay unseen on `main` for up to 17 days (from the 15th to the 1st),
  longer when a scheduled run is late or fails. The branch `typescript` has no scheduled run: it needs one by hand, after
  `main` is merged into it: GitHub starts a run by hand only on a branch whose `ci.yml` has that trigger.

## Done when
- [x] `.github/ci-jobs.sh --check`: each event gets its jobs; it runs in each CI run.
- [ ] The CI of the pull request runs the two Linux jobs and the collecting job, no macOS job, and is green.
- [ ] After the merge: a run started by hand has the five jobs, and its collecting job is called `full run`. GitHub offers that button only for a
      workflow that is on `main`.
- [ ] `main` is merged into `typescript`, or that branch is retired.
- [ ] The run of 1 January 2027 started by itself.
