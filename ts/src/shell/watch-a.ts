// The watch's ticks (ticket 048d2), as bash's src/*.sh runs them: the lost-requests check, the watchdog, the herdr view.
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { lostDelivered, lostText, queuedBefore } from '../core/watch-a.ts';
import { logEvent, readLines } from './ledger.ts';
import { requestKind, tellLead, withdrawnWhy } from './queue.ts';
import type { Team } from './seat.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const names = (d: string): string[] => { try { return (readdirSync(B(d)) as unknown as Buffer[]).map((b) => b.toString('latin1')).sort((a, b) => Buffer.compare(B(a), B(b))); } catch { return []; } };
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const isDir = (p: string): boolean => { try { return statSync(B(p)).isDirectory(); } catch { return false; } };
const alive = (pid: string): boolean => { try { process.kill(Number(pid), 0); return /^[0-9]+$/.test(pid); } catch { return false; } }; // bash: kill -0
const event = (t: Team, seat: string, task: string, ev: string, detail: string): void => { try { Effect.runSync(logEvent(t.teamDir, t.conf, seat, task, ev, detail)); } catch { /* as bash: a failed log_event does not stop the check */ } };
const localTime = (epoch: string): string | undefined => {
  for (const a of [['-r', epoch], ['-d', `@${epoch}`]]) { const r = spawnSync('date', [...a, '+%Y-%m-%d %H:%M:%S'], { encoding: 'latin1' }); if (r.status === 0) return r.stdout.replace(/\n$/, ''); }
  return undefined;
};

// report_lost_requests: a queued request whose waiter is gone (a restart): the lead is told, squad sends nothing itself
export function lostRequestsTick(t: Team): void {
  const seats = `${t.teamDir}/seats`;
  mkdirSync(B(`${seats}/claims`), { recursive: true });
  // bash's glob seats/*.pending/*: the full paths in byte order, no hidden names
  const files = names(seats).filter((s) => s.endsWith('.pending') && !s.startsWith('.') && isDir(`${seats}/${s}`))
    .flatMap((s) => names(`${seats}/${s}`).filter((n) => !n.startsWith('.')).map((n) => ({ f: `${seats}/${s}/${n}`, n })));
  for (const { f, n } of files) {
    if (!isFile(f)) continue;
    if (alive(n.includes('-') ? n.split('-')[1]! : n)) continue; // cut -d- -f2: a name with no '-' is its own field
    const c = `${seats}/claims/${n}`;
    try { renameSync(B(f), B(c)); } catch { continue; } // one watch tells
    let raw = '';
    try { raw = readFileSync(B(c)).toString('latin1'); } catch { /* as bash: read of nothing */ }
    const words = raw.split('\0').slice(0, -1); // read -d '': a word without its NUL is not read
    const head = words[0] ?? '';
    if (!(head === 'squad-request' || head.startsWith('squad-request ')) || words.length < 3) { rmSync(B(c), { force: true }); continue; }
    const args = words.slice(1), [seat = '', task = ''] = args, kc = requestKind(args);
    if (kc === 1 && isFile(`${t.teamDir}/reports/${task}-contract.md`)) { rmSync(B(c), { force: true }); continue; }
    let since = head.slice('squad-request'.length).replace(/^ /, '');
    if (since === '') {
      const key = n.split('-')[0]!.slice(0, 10);
      const at = (/^[0-9]+$/.test(key) ? localTime(key) : undefined) ?? '9';
      since = String(queuedBefore(readLines(t.teamDir), seat, task, at));
    }
    const why = withdrawnWhy(t, task, Number(since), seat, kc);
    if (why !== '') { event(t, seat, task, 'DISPATCH_DROPPED', why); rmSync(B(c), { force: true }); continue; }
    if (lostDelivered(readLines(t.teamDir), seat, task, kc)) { rmSync(B(c), { force: true }); continue; }
    if (tellLead(t, lostText(seat, task, kc))) {
      event(t, seat, task, 'DISPATCH_LOST', 'its waiter stopped (a restart); the lead was told');
      rmSync(B(c), { force: true });
    } else { try { renameSync(B(c), B(f)); } catch { /* gone */ } } // the next look tells it
  }
}
