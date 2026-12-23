# 040 · Safe releases: live teams run a tagged squad, an upgrade is a step, a release is tried first
Status: Done — merged (PR 41, 30 Nov 2026). Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: M (≤ 1 day)

## Goal
Today `~/.local/bin/squad` links to the repo checkout, and the running `squad watch`
restarts itself when that file changes: a merge reaches the live team at once, with no pin
and no rollback (23 Nov 2026). After this ticket a live team runs a tagged version, the owner
upgrades it with one command, and a rollback is one command.

## Scope
- In: `install.sh` (install a tag into a versioned folder); `squad upgrade [<tag>]` and
  `squad version`; the watch's self-restart (only after an upgrade); a release checklist with
  a real-agent trial (one Claude and one Codex seat on the throwaway team); an `AGENTS.md`
  for the squad repo.
- Out (not in this ticket): publishing squad as a package.

## Done when
- [x] After `install.sh`, `squad version` prints the tag; a merge to `main` does not change
      what a live team runs.
- [x] `squad upgrade v<x>` switches the team to that tag, re-renders role files, restarts
      the watch, and logs `UPGRADE from=<a> to=<b>`; `squad upgrade <a>` rolls back.
- [x] `docs/RELEASE.md` lists the release steps, and a release is tagged only after the trial
      passes (the trial's log is attached to the release).
- [x] The repo has an `AGENTS.md` (written with the `writing-for-agents` skill).
- [x] `test/smoke.sh` passes in CI, with tests for install, upgrade and rollback.

## Plan
- Versioned folders under `~/.local/share/squad/<tag>`, `~/.local/bin/squad` points to one.

## Tests
Smoke tests with a local bare repo and two tags; one real upgrade of the throwaway team.

## Assumptions & open questions
- The owner's live team moves to a tag only on the owner's word.

## Chosen (technical)
- The release belongs to the team, not to the machine: a pin per repository in `<share>/teams/`
  (a seat cannot write there). `~/.local/bin/squad` and every path squad gives to seats is
  `<share>/current/bin/squad`, which hands the call to the team's release. So Codex rules stay
  once per machine, and one team's upgrade or rollback changes no other team.
- A repository that moves to another path gets a new pin at its next `squad up`; a release from before
  040 is not a way back (`install.sh --link` on an older commit is). `install.sh` refuses a releases
  folder that is a git clone: the owner's Mac has one there.

## Trial (30 Nov 2026, real agents)
cc0a3f5, a local bare repository with the tags v9.0.1 and v9.0.2, the throwaway team (three Claude Haiku seats), its own data
and bin folders, herdr 0.9.5. Shown: `install.sh v9.0.1` and `squad version`; `squad up` with every seat on its options and a pin of
the team; the watch on the release; `squad version` is the same 25 s after a merge to the branch; `squad upgrade v9.0.2` (1 s):
`UPGRADE` logged, the version, the role file and the dev's seat file are the new ones, the watch is the same process with a new
command, each seat keeps its conversation; `squad upgrade v9.0.1`: logged, the version and the files are the old ones.
Not shown: another team that keeps its release (the check ran in a folder that is no repository; the smoke test has it);
`squad down` alone leaves no process (the herdr server was stopped and the `squad up` terminal ended before the look; the agents' own processes were not
looked at); a Codex seat; a dispatch after the upgrade; the new start of the watch after the rollback (its command is the same pin
path); a real tag on GitHub; the folder of the owner's Mac. The script printed 17 PASS; these two are not counted.

## Verification
Independent verifier on 8969bc9 (30 Nov 2026), the combined branch with 031 and 046: code READY when CI passes; it found the two
sentences of the trial that are corrected above.

| Item | Result |
|---|---|
| 1: `install.sh`, the version is the tag, a merge changes no team | PASS |
| 2: `squad upgrade`, files, watch, `UPGRADE`, rollback | PASS |
| 3: `docs/RELEASE.md`; 4: `AGENTS.md` | PASS |
| 5: tests | PASS in CI: run 46471931299 on 1d746a2, 1429 of 1429 on three shells |
| Trial against its raw output | PASS after the correction |
| The merge of the three branches: nothing lost, one conflict (both test blocks kept) | PASS |
| No secrets, no personal data, no live team's name or data | PASS |
