// Processes as bash's proc_id and proc_runs see them: "<pid>-<cksum of its start time>", so a pid that is used again
// by another process is not taken for the old one.
import { spawnSync } from 'node:child_process';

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
