# 040 · Safe releases: live teams run a tagged squad, an upgrade is a step, a release is tried first
Status: Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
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
- [ ] After `install.sh`, `squad version` prints the tag; a merge to `main` does not change
      what a live team runs.
- [ ] `squad upgrade v<x>` switches the team to that tag, re-renders role files, restarts
      the watch, and logs `UPGRADE from=<a> to=<b>`; `squad upgrade <a>` rolls back.
- [ ] `docs/RELEASE.md` lists the release steps, and a release is tagged only after the trial
      passes (the trial's log is attached to the release).
- [ ] The repo has an `AGENTS.md` (written with the `writing-for-agents` skill).
- [ ] `test/smoke.sh` passes in CI, with tests for install, upgrade and rollback.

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
