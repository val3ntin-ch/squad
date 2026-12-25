# Release squad

A live team runs a release: a tag, installed in `~/.local/share/squad/<tag>`. A merge to `main` changes no team that runs a release. A release is tagged only after the trial of step 3 passes.

1. **Choose the commit.** First, in a pull request of its own: set `VERSION` in `src/base.sh` and in `ts/src/core/help.ts` to the new version, run `./build.sh`, and correct "Install" and "Status of this project" in the README when they still say that no release exists. Merge it. Then start the full run on `main` by hand (Actions, CI, "Run workflow"): a push runs only Linux. The commit to tag is the one that this run tested: its job `full run` is green, and its commit is the newest one of `main`. A later merge needs a new full run.
2. **Write the notes.** List what changes for a team, and each step the owner must take. Name any new `team.conf` keyword: an older release refuses a `team.conf` that has it, so a rollback first removes that line.
3. **Try it with real agents.** Use a throwaway repository, its own herdr session, and one Claude and one Codex seat. Run the release from a checkout of the commit (`<checkout>/bin/squad`). Record every command and its result in a file, `trial-<tag>.md`, with no data of a real project. The trial passes when each of these is true:
   - `squad up` starts both seats, with their role and their permission mode.
   - The Claude seat and the Codex seat each take two dispatches in a row; the second one starts in a cleared conversation.
   - A seat with an open question gets nothing typed; its task goes out after the answer.
   - After a stop of the herdr session, `squad up` brings both seats back with their conversations.
   - `squad down` ends the team and leaves no process of it.
4. **Tag it.** The commit is the one of step 1: `gh run list --workflow ci.yml --event workflow_dispatch --commit <full sha> --json conclusion` says `success`. `git tag -a v<x.y.z> -m "squad v<x.y.z>" <commit>`, then `git push origin v<x.y.z>`.
5. **Publish it.** `gh release create v<x.y.z> --notes-file <notes> trial-v<x.y.z>.md`. The trial file is attached to the release.
6. **Upgrade one team that is not the owner's main team:** `squad upgrade v<x.y.z>`. Check `squad version`, the `UPGRADE` line in `.team/events.log`, and that the watch started again. Then `squad upgrade <the tag before>`, and the same checks: this proves the way back.
7. **Tell the owner.** The owner's own teams move when the owner says so.

A tag is never moved. A wrong release gets a new tag.
