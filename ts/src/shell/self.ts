// Where this program is, as squad gives it away in files, hooks and typed lines.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ownCommands } from '../core/render.ts';

// the program's path as squad gives it away: links followed, as bash follows them, to <home>/ts/dist/squad-ts.mjs; in a
// release (<share>/<tag>/.tag, ticket 040) it is <share>/current/..., which stays when a new release is installed
export const selfScript = (): string => {
  const real = realpathSync(process.argv[1] ?? '.'), home = resolve(dirname(real), '../..');
  const given = existsSync(`${home}/.tag`) ? `${dirname(home)}/current/${real.slice(home.length + 1)}` : real;
  return Buffer.from(given, 'utf8').toString('latin1');
};
// the release's own folder (bash's SQUAD_HOME)
export const squadHome = (): string => resolve(dirname(selfScript()), '../..');
// a line typed to a seat: each squad command in it names this program (bash's squad refuses a team of squad-ts)
export const typed = (text: string): string => ownCommands(text, `${Buffer.from(process.execPath, 'utf8').toString('latin1')} ${selfScript()}`);
