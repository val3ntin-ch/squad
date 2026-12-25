# 058 · A Codex seat resumes with codex 0.178 and later
Status: In review (val3ntin-ch, 24 Dec 2026: the new squad fixes all issues)
Size: S

## Goal
After a restart, `squad up` brings a Codex seat back in its own conversation, with write access to the team folder and
the git folder.

## Measured (24 Dec 2026, codex-cli 0.180.0, one throwaway conversation with two extra folders)
`squad up` left both Codex seats of a team stopped: "Cannot confirm --add-dir in the current workspace before resuming."
It is an open defect of Codex (openai/codex#69148), and both programs passed the flag.

| `codex resume <id>` with | It resumes | It writes to the folders | Also after `/clear` |
|---|---|---|---|
| `--add-dir <folder>` | no | - | - |
| no folder | yes | yes | no: "operation not permitted" |
| `-c sandbox_workspace_write.writable_roots=[…]` | yes | yes | yes |

squad clears a seat before each task, so leaving the flag out is not enough.

Of two `-c sandbox_workspace_write.writable_roots=…` Codex uses only the last (0.180.0, `codex sandbox`, both orders, 25 Dec
2026): squad's list stands after the arguments of `team.conf`.

## Scope
- In: `bin/squad` and `squad-ts`: on the resume of a Codex seat, each `--add-dir`, also one from `team.conf` and also
  `--add-dir=<folder>`, becomes an entry of `writable_roots`. A new conversation keeps `--add-dir`.
- A `--add-dir` with no folder (also `--add-dir=`), or followed by an option, stays in the arguments: Codex refuses that one seat and the
  others start. A folder that starts with `-` is given as `--add-dir=<folder>`.
- Out: `writable_roots` of the owner's own Codex configuration, or given with `-c` in `team.conf`: squad's list takes its
  place for a resumed seat. In `team.conf`, give a seat its folders with `--add-dir`.

## Done when
- [x] A check in `test/smoke.sh` fails on `main`: the resume names the folders as config and has no `--add-dir`.
- [x] `squad-ts` starts the seat with the same arguments (`ts/test/up.diff.test.ts`).
- [x] A real Codex seat of a throwaway conversation resumes with the arguments that squad builds, and writes after `/clear`.
