// Processes as bash's proc_id and proc_runs see them: "<pid>-<cksum of its start time>", so a pid that is used again
// by another process is not taken for the old one.
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { getSystemErrorMessage } from 'node:util';
import { allToOs, toOs } from './bytes.ts';

// bash's run_in_group, perl's exec { $ARGV[0] } @ARGV: a file with no #! line runs in sh, as execvp runs it (Node throws)
export function spawnCommand(cmd: readonly string[], opts: SpawnOptions): ChildProcess {
  try { return spawn(toOs(cmd[0]!), allToOs(cmd.slice(1)), opts); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOEXEC') throw e; return spawn('sh', allToOs(cmd), opts); }
}
// perl's die line for a command that cannot run, and errno, its exit code
export function cannotRun(name: string, e: NodeJS.ErrnoException): { line: string; code: number } {
  const why = getSystemErrorMessage(e.errno ?? 0);
  return { line: `squad heavy: cannot run ${name}: ${why.charAt(0).toUpperCase()}${why.slice(1)}\n`, code: -(e.errno ?? -127) };
}

const START = 'LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2>/dev/null | tr -s " " | sed "s/^ //; s/ $//" | cksum | cut -d" " -f1';
const NO_START = '4294967295'; // the checksum of nothing: no ps (a sandbox), or no such process

export function procId(pid: number): string {
  const r = spawnSync('sh', ['-c', START, 'sh', String(pid)], { encoding: 'latin1' });
  return `${pid}-${(r.stdout ?? '').trim()}`;
}

// with no start in one of the two, the number decides
export function procRuns(id: string): boolean {
  const pid = Number(id.split('-')[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const now = procId(pid);
  if (!`${id} ${now}`.includes(`-${NO_START}`)) return id === now;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
}
