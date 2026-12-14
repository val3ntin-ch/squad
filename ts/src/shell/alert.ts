// owner_alert: a condition that still holds (ticket 025). The caller calls ownerAlert at every tick while it holds and
// ownerAlertEnd when it ends; the owner is told at once, then every OWNER_REPEAT_MINUTES, OWNER_REPEATS times at most.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { Team } from './seat.ts';
import { notify } from './herdr.ts';
import { transactSync } from './ledger.ts';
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
  const now = nowS();
  mkdirSync(bytes(d), { recursive: true });
  let n = 0;
  let row: string | undefined;
  try { row = readFileSync(bytes(f)).toString('latin1').split('\n')[0]!; } catch { /* not held yet */ }
  if (row !== undefined) {
    const [a = '', b = ''] = row.trim().split(/[ \t]+/);
    if (a !== '' && !/^[0-9]+$/.test(a)) return; // as bash: a test of a word that is no number fails
    n = Number(a || 0);
    if (!(n <= OWNER_REPEATS && now - (/^[0-9]+$/.test(b) ? Number(b) : 0) >= OWNER_REPEAT_MINUTES * 60)) return;
  }
  // the mark after the notification: a watch killed between the two tells twice, never not at all (bash: mark first)
  vNotify(t, title, n > 0 ? `${body} (reminder ${n} of ${OWNER_REPEATS})` : body);
  const tmp = `${d}/.tmp.${process.pid}.held-${key}`;
  writeFileSync(bytes(tmp), `${n + 1} ${now}\n`); renameSync(bytes(tmp), bytes(f));
}

export const ownerAlertEnd = (t: Team, key: string): void => rmSync(bytes(`${t.teamDir}/observer/.watchdog/held-${key}`), { force: true });
