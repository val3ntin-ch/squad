// The watch's ticks for the owner's wait, the nightly run and the observer's passes (ticket 048d2), as src/watch.sh.
import { Effect } from 'effect';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { numIn, readOwnerWait, reminderDue, waitDispatched } from '../core/watch-b.ts';
import { notify } from './herdr.ts';
import { logEvent, readLines } from './ledger.ts';
import { nowS, sleep, type Team } from './seat.ts';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
const read = (f: string): string | undefined => { try { return readFileSync(bytes(f)).toString('latin1'); } catch { return undefined; } };
const setting = (t: Team, k: string, d: string): string => t.conf.settings.get(k) ?? d;
const log = (t: Team, seat: string, task: string, event: string, detail = ''): void => Effect.runSync(logEvent(t.teamDir, t.conf, seat, task, event, detail));

// put: a new file in one step (a reader never sees half of it)
function put(f: string, ...lines: string[]): void {
  const tmp = `${dirname(f)}/.tmp.${process.pid}.${basename(f)}`;
  writeFileSync(bytes(tmp), bytes(lines.map((l) => `${l}\n`).join('')));
  renameSync(bytes(tmp), bytes(f));
}

// v_notify: an answer other than "shown" goes to events.log
function vNotify(t: Team, title: string, body: string): void {
  const r = notify(title, body, setting(t, 'notify_os', 'on') === 'on');
  if (r !== 'shown') log(t, t.conf.lead, '-', 'NOTIFY_NOT_SHOWN', `${r}: ${title}`);
}

// fmt_hm: the local hour and minute of a time in seconds, '?' when it is no time
const fmtHm = (at: string): string => {
  if (!/^[0-9]+$/.test(at)) return '?';
  const d = new Date(Number(at) * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const repoName = (t: Team): string => basename(dirname(t.teamDir));

// owner_wait_tick: a new dispatch ends the wait; else the owner is reminded every owner_reminder_hours
export function ownerWaitTick(t: Team): void {
  const f = `${t.teamDir}/owner-wait`;
  const now = nowS();
  const text = read(f);
  if (text === undefined) return;
  const w = readOwnerWait(text);
  if (w === undefined) return;
  if (waitDispatched(readLines(t.teamDir), w.nr)) {
    rmSync(bytes(f), { force: true }); rmSync(bytes(`${f}.reminded`), { force: true });
    log(t, t.conf.lead, '-', 'WAIT_OWNER_DONE', 'a new dispatch');
    return;
  }
  if (!reminderDue(w, numIn(read(`${f}.reminded`)), now, Number(setting(t, 'owner_reminder_hours', '4')))) return;
  if (process.env.SQUAD_TEST_REMIND_PAUSE) sleep(Number(process.env.SQUAD_TEST_REMIND_PAUSE)); // the smoke test ends the wait here
  // the reminder's time has its own file: writing the wait again would bring back a wait that --done just ended
  put(`${f}.reminded`, String(now));
  vNotify(t, `squad: ${repoName(t)} still waits for you`, `${w.what} (since ${fmtHm(w.at)})`);
}
