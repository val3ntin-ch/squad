// The program that runs a team (decision 3, 12 Dec 2026): `.team/.runtime`, a symbolic link made in one step whose
// target names it. `squad-ts`: a team of squad-ts. No link: a team of bash (every team made before the mark). Anything
// else, or a mark that cannot be read: neither program changes the team. The link is read, never followed.
import { readlinkSync } from 'node:fs';
import { Effect } from 'effect';
import { die } from './die.ts';

export type Owner = 'squad-ts' | 'bash' | 'unknown';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');

export function owner(teamDir: string): Owner {
  const mark = bytes(`${teamDir}/.runtime`);
  try { return readlinkSync(mark, 'latin1') === 'squad-ts' ? 'squad-ts' : 'unknown'; } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'bash' : 'unknown'; // a plain file (EINVAL), no access
  }
}

// Before a command changes anything: the team must be one of squad-ts
export const mine = (teamDir: string) => {
  const o = owner(teamDir);
  if (o === 'squad-ts') return Effect.void;
  return o === 'bash'
    ? die('this team runs on squad (bash): run its commands with squad. squad-ts changes only a team that squad-ts started.')
    : die(`this team's mark ${teamDir}/.runtime names no program that squad-ts knows: squad-ts changes nothing here.`);
};
