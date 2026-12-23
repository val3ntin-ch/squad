// The environment of every test, imported first: no herdr socket, team or settings folder of the person who runs it. With
// no socket named, squad falls back to the one in the home folder, so the home is an empty folder of its own.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const k of Object.keys(process.env)) if (/^(HERDR_|TEAM_|SQUAD_|XDG_|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(k)) delete process.env[k];
// every temporary folder of the test, and of the programs it starts, is in this one, which goes when the test ends
// (not those of mktemp with no template on macOS: it does not read TMPDIR)
const tmp = mkdtempSync(join(tmpdir(), 'sqts-'));
process.env.TMPDIR = tmp;
const home = mkdtempSync(join(tmp, 'home-'));
process.env.HOME = home;
// a name for git: on a machine that guesses none (CI), a commit or a merge of the program under test would fail
for (const k of ['AUTHOR', 'COMMITTER']) { process.env[`GIT_${k}_NAME`] = 't'; process.env[`GIT_${k}_EMAIL`] = 't@example.invalid'; }
process.on('exit', () => { try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a program still writes there: the test's result stands */ } });
