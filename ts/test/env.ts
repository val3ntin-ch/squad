// The environment of every test, imported first: no herdr socket, team or settings folder of the person who runs it. With
// no socket named, squad falls back to the one in the home folder, so the home is an empty folder of its own.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const k of Object.keys(process.env)) if (/^(HERDR_|TEAM_|SQUAD_|XDG_|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(k)) delete process.env[k];
const home = mkdtempSync(join(tmpdir(), 'sqts-home-'));
process.env.HOME = home;
process.on('exit', () => rmSync(home, { recursive: true, force: true }));
