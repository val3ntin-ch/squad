// Where this program is, as squad gives it away in files, hooks and typed lines.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// the program's path as squad gives it away: links followed, as bash follows them, to <home>/ts/dist/squad-ts.mjs; in a
// release (<share>/<tag>/.tag, ticket 040) it is <share>/current/..., which stays when a new release is installed
export const selfScript = (): string => {
  const real = realpathSync(process.argv[1] ?? '.'), home = resolve(dirname(real), '../..');
  const given = existsSync(`${home}/.tag`) ? `${dirname(home)}/current/${real.slice(home.length + 1)}` : real;
  return Buffer.from(given, 'utf8').toString('latin1');
};
// the release's own folder (bash's SQUAD_HOME)
export const squadHome = (): string => resolve(dirname(selfScript()), '../..');
// the program as a command that an agent or a pane's shell runs; a word is quoted only when it needs it
export const selfPath = (self: readonly string[]): string => self.map((w) => (/[\t\n !-*;<>?[-^`{-~]/.test(w) ? `'${w.replace(/'/g, "'\\''")}'` : w)).join(' ');
// the same, for a command in a line that squad writes to a seat: a bare `squad` can be bash's, which refuses this team
export const sq = (): string => selfPath([Buffer.from(process.execPath, 'utf8').toString('latin1'), selfScript()]);
