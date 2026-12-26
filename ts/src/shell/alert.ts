// owner_alert: a condition that still holds (ticket 025). The caller calls ownerAlert at every tick while it holds and
// ownerAlertEnd when it ends; the owner is told at once, then every OWNER_REPEAT_MINUTES, OWNER_REPEATS times at most.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { Team } from './seat.ts';
import { notify } from './herdr.ts';
import { transactSync } from './ledger.ts';
import { claimOf, mutex } from './mutex.ts';
import { nowS } from './seat.ts';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
export const OWNER_REPEAT_MINUTES = 30;
export const OWNER_REPEATS = 3;

// v_notify with its NOTIFY_NOT_SHOWN line
export function vNotify(t: Team, title: string, body: string): void {
  const r = notify(title, body, (t.conf.settings.get('notify_os') ?? 'on') === 'on');
  if (r !== 'shown') transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat: t.conf.lead, task: '-', event: 'NOTIFY_NOT_SHOWN', detail: `${r}: ${title}` }] }));
}

export function ownerAlert(t: Team, key: string, title: string, body: string): void {
  const d = `${t.teamDir}/observer/.watchdog`;
  const f = `${d}/held-${key}`;
  mkdirSync(bytes(d), { recursive: true });
  if (due(f) === undefined) return;
  // one teller at a time, and no wait for it: it tells the same dialog, and a caller that waited could tell an old dialog
  // in the place of a new one. ownerAlertEnd takes the claim away, so the mark of an old dialog never hides a new one.
  const claim = `${d}/.telling-${key}`;
  let why = mutex(claim, 1, true);
  if (why !== '' && claimOf(claim) === undefined) why = mutex(claim, 1, true); // a dead teller's claim: removed just now
  if (why !== '' && claimOf(claim) !== undefined) return;
  const mine = (): boolean => claimOf(claim)?.startsWith(`${process.pid} `) === true;
  try {
    const n = due(f);
    if (n === undefined) return;
    // the mark after the notification: a watch killed between the two tells twice, never not at all (bash: mark first)
    const now = nowS();
    vNotify(t, title, n > 0 ? `${body} (reminder ${n} of ${OWNER_REPEATS})` : body);
    if (why === '' && !mine()) return;
    const tmp = `${d}/.tmp.${process.pid}.held-${key}`;
    rmSync(bytes(tmp), { force: true }); writeFileSync(bytes(tmp), `${n + 1} ${now}\n`, { flag: 'wx' }); renameSync(bytes(tmp), bytes(f));
  } finally { if (mine()) rmSync(bytes(claim), { force: true }); }
}

// how often the owner was told of it already, or undefined when nothing is due now
function due(f: string): number | undefined {
  let row: string;
  try { row = readFileSync(bytes(f)).toString('latin1').split('\n')[0]!; } catch { return 0; }
  const [a = '', b = ''] = row.trim().split(/[ \t]+/);
  if (a !== '' && !/^[0-9]+$/.test(a)) return undefined; // as bash: a test of a word that is no number fails
  const n = Number(a || 0);
  return n <= OWNER_REPEATS && nowS() - (/^[0-9]+$/.test(b) ? Number(b) : 0) >= OWNER_REPEAT_MINUTES * 60 ? n : undefined;
}

export { ownerAlertEnd } from './seat.ts';
