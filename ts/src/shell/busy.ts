// Is a seat busy with something herdr does not show (bash's seat_busy), and is its dispatch queue in use
// (queue_lock_held, queue_pending)?
import { num, pastTime, readVars } from '../core/seat.ts';
import { lstatSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { basename } from 'node:path';
import { openTasks } from '../core/project.ts';
import { readLines } from './ledger.ts';
import { startedAfter } from './mutex.ts';
import { nowS, type Team } from './seat.ts';
import { envL } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const BUSY_HOOK_MINUTES = 60; // the hook's reading counts this long

// kill -0: true only when the signal may be sent (a process of another user answers false, as in bash)
export function alive(pid: string): boolean {
  if (!/^[0-9]+$/.test(pid) || Number(pid) === 0) return false;
  try { process.kill(Number(pid), 0); return true; } catch { return false; }
}
const link = (p: string): string | undefined => { try { return readlinkSync(B(p), { encoding: 'buffer' }).toString('latin1'); } catch { return undefined; } };
const text = (p: string): string => { try { return readFileSync(B(p)).toString('latin1'); } catch { return ''; } };
// a folder's entries as bash's "$d"/* gives them: sorted, no dot files
export const entries = (dir: string): string[] => { try { return readdirSync(B(dir), { encoding: 'buffer' }).map((b) => b.toString('latin1')).filter((n) => !n.startsWith('.')).sort(); } catch { return []; } };

export const heavyDir = (): string => envL('SQUAD_HEAVY_DIR') || `${envL('XDG_CACHE_HOME') || `${envL('HOME')}/.cache`}/squad/heavy`;

// a seat's name in the lock and the queue; ":" separates the fields of the lock
export const heavyMe = (seat: string, repo: string): string => `${seat}@${basename(repo).replaceAll(':', '_')}`;

// '' when free; else BUSY_WHY: what keeps it busy
export function seatBusy(t: Team, repo: string, seat: string): string {
  const me = heavyMe(seat, repo), now = nowS();
  const hb = text(`${t.teamDir}/seats/${seat}.heartbeat`).replace(/\n+$/, '');
  if (now - pastTime(hb, now) < 180) return 'its heavy run';
  const ow = link(`${heavyDir()}/lock`) ?? '';
  if (ow.startsWith(`${me}:`) && alive(ow.split(':')[1] ?? '')) return 'its heavy run';
  for (const f of entries(`${heavyDir()}/queue`)) { // [0 for a tester]<arrival>-<pid>-<seat>@<repo>
    if (f.split('-').slice(2).join('-') === me && alive(f.split('-')[1] ?? '')) return 'it waits in the heavy queue';
  }
  const [bg, at] = readVars(text(`${t.teamDir}/seats/${seat}.background`).split('\n')[0]!, 2);
  if (num(bg) === 0 || now - pastTime(at, now) >= BUSY_HOOK_MINUTES * 60) return '';
  // only while its task is open: a process the seat keeps alive after its report does not hold its next dispatch
  return openTasks(readLines(t.teamDir), t.conf.lead).has(seat) ? 'background work of its open task' : '';
}

// a lock that is a link to its owner's process number: that owner lives (a signal ends Node with the lock left behind,
// and its number can be another process's by then)
export function linkHeld(l: string): boolean {
  const p = link(l);
  if (p === undefined || !alive(p)) return false;
  try { return !startedAfter(p, lstatSync(B(l)).mtimeMs); } catch { return false; }
}

// a queued dispatch is being delivered to the seat now (its owner is alive); a lock left by a killed queue is cleared
export function queueLockHeld(t: Team, seat: string): boolean {
  const l = `${t.teamDir}/seats/${seat}.dispatching`;
  const p = link(l);
  if (p === undefined) return false;
  if (linkHeld(l)) return true;
  // under a claim, or two callers that saw the dead owner would delete each other's new lock
  const claim = `${l}.break`;
  try { symlinkSync(String(process.pid), B(claim)); } catch {
    const c = link(claim);
    if (c !== undefined && !alive(c)) rmSync(B(claim), { force: true }); // killed while it cleared: the next look clears
    return true;
  }
  if (link(l) === p && !linkHeld(l)) rmSync(B(l), { force: true });
  rmSync(B(claim), { force: true });
  return false;
}

export const QUEUE_MAX = 20; // requests that may wait for one seat: each is a process with no time limit
// how many dispatches wait for this seat (ahead of mine, when given)
export function queueAhead(t: Team, seat: string, mine?: string): number {
  const own = (f: string): string => f.slice(f.indexOf('-') + 1); // <pid>-<task>: 'squad queue' renames only what stands before it
  const me = mine === undefined ? undefined : own(mine.slice(mine.lastIndexOf('/') + 1));
  let n = 0;
  for (const f of entries(`${t.teamDir}/seats/${seat}.pending`)) {
    if (own(f) === me) break;
    if (alive(f.split('-')[1] ?? '')) n++;
  }
  return n;
}
// how many live requests came before mine, whatever their place (<my first file name without its rank>); one that was moved counts as older
export function queueOlder(t: Team, seat: string, came: string): number {
  const own = (f: string): string => f.slice(f.indexOf('-') + 1);
  return entries(`${t.teamDir}/seats/${seat}.pending`).filter((f) => f.slice(1) < came && own(f) !== own(came) && alive(f.split('-')[1] ?? '')).length;
}
// another dispatch waits for this seat (ahead of mine, when given)
export function queuePending(t: Team, seat: string, mine?: string): boolean {
  const d = `${t.teamDir}/seats/${seat}.pending`;
  for (const n of entries(d)) {
    if (`${d}/${n}` === mine) return false; // sorted: the files before mine are ahead of me
    if (alive(n.split('-')[1] ?? '')) return true; // a dead waiter's file stays: report_lost_requests tells the lead
  }
  return false;
}
