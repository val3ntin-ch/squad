// squad git and squad herdr (bash's cmd_git, cmd_herdr): another program run in squad's place, its exit code passed on.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { isatty } from 'node:tty';
import { gitRule } from '../core/git.ts';
import { allToOs, toOs } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const real = (p: string): string => Buffer.from(realpathSync(B(p), { encoding: 'buffer' })).toString('latin1');

// exec: the program with this process's terminal; its exit code, or 128 + its signal. bash's exec leaves one process, so
// a signal ends the program: here it is passed on, and squad waits for the program's end. On a terminal, Ctrl-C reaches
// the program by itself: a second SIGINT can mean "stop now, with no clean-up"
export const exec = (cmd: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<number> => new Promise((done) => {
  const c = spawn(cmd, allToOs(args), { stdio: 'inherit', env });
  const tty = isatty(0) || isatty(1) || isatty(2);
  const pass = (s: NodeJS.Signals): void => { if (s !== 'SIGINT' || !tty) c.kill(s); };
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, pass);
  c.on('error', (e: NodeJS.ErrnoException) => { process.stderr.write(B(`squad: ${cmd}: ${e.code === 'ENOENT' ? 'command not found' : e.message}\n`)); done(127); });
  c.on('exit', (code, sig) => done(code ?? 128 + (sig ? (osConstants.signals as Record<string, number>)[sig] ?? 0 : 0)));
});

// squad herdr: herdr, bound to the team's session
export function herdrCmd(teamDir: string, args: readonly string[]): Promise<number> {
  let sock = '';
  try { sock = readFileSync(B(`${teamDir}/herdr.sock`)).toString('latin1').replace(/\n+$/, ''); } catch { /* herdr's own */ }
  return exec('herdr', args, sock === '' ? process.env : { ...process.env, HERDR_SOCKET_PATH: toOs(sock) });
}

// squad git: only the writes a team needs (Codex keeps .git read-only), only inside the team; a string: the refusal
export function gitCmd(repo: string, teamDir: string, args: readonly string[], base: () => string): Promise<number> | string {
  if (!existsSync(B(`${teamDir}/team.conf`))) return 'squad git only runs inside a repository with a squad team.';
  const here = real('.');
  if (!(`${here}/`.startsWith(`${repo}/`) || `${here}/`.startsWith(`${repo}-team/`))) return "squad git only runs inside the team's repository or worktrees.";
  let r: ReturnType<typeof gitRule>;
  try { r = gitRule(args, base); } catch (e) { return (e as Error).message; } // team.conf that does not load (push reads it)
  if ('die' in r) return r.die;
  if (r.run === 'push') {
    const b = base();
    const head = spawnSync('git', ['symbolic-ref', '-q', '--short', 'HEAD'], { encoding: 'latin1' }).stdout?.replace(/\n+$/, '') ?? '';
    if (head !== b) return `squad git push: only ${b} is pushed (run it in the integration worktree). main and production stay the owner's.`;
    return exec('git', ['push', '--no-follow-tags', 'origin', `refs/heads/${b}:refs/heads/${b}`]);
  }
  return exec('git', args);
}
