// The watch's ticks (ticket 048d2), as bash's src/watch.sh runs them. The core decides; this shell reads and acts.
import { putFile, readPlain } from './files.ts';
import { num, pastTime } from '../core/seat.ts';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { intentEnd, intentLostText, NOTICE_RESENDS, noticeActed, noticeAgainText, openIntents } from '../core/watch.ts';
import { vNotify } from './alert.ts';
import { nowS } from './seat.ts';
import type { Team } from './seat.ts';
import { readLines, transactSync } from './ledger.ts';
import { procRuns } from './proc.ts';
import { leadKeep, tellLead } from './queue.ts';
import { sq } from './self.ts';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
const TICK_LOCK_MS = 5_000; // bash: SQUAD_MUTEX_TRIES 25 x 0.2 s; a lock that stays ends this look, not the watch

// intents_tick: a dispatch whose process died between its intent and its send ends, and the lead is told (its line is
// kept before the event: a watch that stops between the two tells it twice, never not at all). Nothing is sent again.
export function intentsTick(t: Team): void {
  for (const i of openIntents(readLines(t.teamDir), t.conf.lead)) {
    if (procRuns(i.id)) continue;
    try {
      accessSync(bytes(`${t.teamDir}/events.log`), constants.W_OK);
      // as bash: an intent that another watch ended meanwhile ends this look too
      if (!transactSync(t.teamDir, t.conf, (log) => intentEnd(log, t.conf.lead, i), () => leadKeep(t, intentLostText(i, sq())), TICK_LOCK_MS).ok) return;
    } catch { return; } // the log cannot be written, or the lock stays: the next look goes on
  }
}

export const alive = (pid: string): boolean => { try { process.kill(Number(pid), 0); return /^[0-9]+$/.test(pid); } catch { return false; } }; // bash: kill -0
const names = (d: string): string[] => { try { return readdirSync(bytes(d), { encoding: 'buffer' }).map((b) => b.toString('latin1')).sort((a, b) => Buffer.compare(bytes(a), bytes(b))); } catch { return []; } };

// lead_lines_tick: the kept lines, oldest first; the first that is not sent ends the tick. Two watches can run at once:
// each line is claimed (renamed with this pid) before it is sent, so it goes out once. A line that is not sent, or whose
// claimer is gone, gets its name back.
export function leadLinesTick(t: Team): void {
  const d = `${t.teamDir}/observer/.lead-lines`;
  for (const c of names(d)) {
    if (!c.startsWith('.claim.')) continue;
    const p = c.slice('.claim.'.length).split('.')[0]!;
    if (!alive(p)) { try { renameSync(bytes(`${d}/${c}`), bytes(`${d}/${c.slice(`.claim.${p}.`.length)}`)); } catch { /* as bash: || true */ } }
  }
  for (const f of names(d)) {
    if (f.startsWith('.')) continue; // bash's glob: no hidden names (a claim, a line being written)
    try { if (!statSync(bytes(`${d}/${f}`)).isFile()) continue; } catch { continue; }
    const c = `${d}/.claim.${process.pid}.${f}`;
    try { renameSync(bytes(`${d}/${f}`), bytes(c)); } catch { continue; } // another watch has it
    let text = '';
    try { text = readFileSync(bytes(c)).toString('latin1').replace(/\n+$/, ''); } catch { /* as bash: $(cat) of nothing */ }
    if (tellLead(t, text)) rmSync(bytes(c), { force: true });
    else { try { renameSync(bytes(c), bytes(`${d}/${f}`)); } catch { /* gone */ } return; }
  }
}

export const numIn = (f: string): number => { try { const x = readFileSync(bytes(f)).toString('latin1').split('\n')[0]!.replace(/^[ \t]+/, '').split(/[ \t]/)[0]!; return num(x); } catch { return 0; } };
export const timeIn = (f: string, now: number): number => pastTime(String(numIn(f)), now); // the time that starts the file, or 0
export const put = (f: string, text: string): void => putFile(f, `${text}\n`);
export const hm = (at: number): string => { if (at === 0) return '?'; const d = new Date(at * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// notices_tick: one watch at a time (the lock is a link to its holder's pid, made in one step), else two would each send
export function noticesTick(t: Team): void {
  const d = `${t.teamDir}/observer/.notices`;
  const lk = `${d}/.tick`;
  mkdirSync(bytes(d), { recursive: true });
  try { if (lstatSync(bytes(lk)).isDirectory()) rmSync(bytes(lk), { recursive: true, force: true }); } catch { /* none */ } // an older squad's lock folder
  try { symlinkSync(String(process.pid), bytes(lk)); } catch {
    let p = ''; try { p = readlinkSync(bytes(lk), 'latin1'); } catch { /* gone */ }
    if (alive(p)) return; // another watch's tick holds the notices
    rmSync(bytes(lk), { recursive: true, force: true });
    try { symlinkSync(String(process.pid), bytes(lk)); } catch { return; }
  }
  try { noticesTick1(t, d); } catch { /* as bash: notices_tick_1 || true */ }
  try { if (readlinkSync(bytes(lk), 'latin1') === String(process.pid)) rmSync(bytes(lk), { force: true }); } catch { /* gone */ }
}

function noticesTick1(t: Team, d: string): void {
  const lead = t.conf.lead;
  const setting = (k: string, v: string): string => t.conf.settings.get(k) ?? v;
  const redeliver = Number(setting('notice_redeliver_minutes', '15'));
  const ownerAfter = Number(setting('notice_owner_minutes', '30'));
  const now = nowS();
  for (const b of names(d)) {
    if (b.startsWith('.')) continue; // bash's glob: no hidden names
    const f = `${d}/${b}`;
    try { if (!statSync(bytes(f)).isFile()) continue; } catch { continue; }
    let text: string; try { text = readFileSync(bytes(f)).toString('latin1'); } catch { continue; }
    const rows = text.split('\n'); // bash's two reads: each needs its newline
    if (rows.length < 3) continue;
    const head = rows[0]!.replace(/^[ \t]+|[ \t]+$/g, '').split(/[ \t]+/);
    const [at0 = '', nr0 = '', seat = '', status = ''] = head;
    const task = head.slice(4).join(' ');
    const line = rows[1]!;
    const at = pastTime(at0, now); const nr = Number(nr0);
    const once = task.startsWith('CANDIDATE-') && readPlain(`${t.teamDir}/candidates/${task}`).split('\n').includes('once=on');
    if (noticeActed(readLines(t.teamDir), { nr, seat, status, task }, lead, once)) {
      // squad done can replace the notice meanwhile (a newer report): that one stays, with its marks
      let cur: string | undefined; try { cur = readFileSync(bytes(f)).toString('latin1'); } catch { /* gone */ }
      if (cur === text) for (const x of [b, `.sent-${b}`, `.owner-${b}`, `.unsent-${b}`]) rmSync(bytes(`${d}/${x}`), { force: true });
      continue;
    }
    let sent = timeIn(`${d}/.sent-${b}`, now); if (!(sent > 0)) sent = at;
    const owner = `${d}/.owner-${b}`;
    if (existsSync(bytes(`${d}/.unsent-${b}`))) { // its first send was held or failed: it goes out as soon as the lead is free
      if (tellLead(t, line)) {
        put(`${d}/.sent-${b}`, String(now));
        let cur: string | undefined; try { cur = readFileSync(bytes(f)).toString('latin1').replace(/\n+$/, ''); } catch { /* gone */ }
        if (cur === `${at0} ${nr0} ${seat} ${status} ${task}\n${line}`) rmSync(bytes(`${d}/.unsent-${b}`), { force: true }); // squad done can replace it meanwhile
      }
    } else if (now - sent >= redeliver * 60) {
      if (existsSync(bytes(owner)) && numIn(owner) >= NOTICE_RESENDS) { /* the owner knows: no line for ever */ }
      else if (tellLead(t, noticeAgainText(line, task, hm(at), sq()))) {
        put(`${d}/.sent-${b}`, String(now));
        if (existsSync(bytes(owner))) put(owner, String(numIn(owner) + 1));
      }
    }
    if (now - at >= ownerAfter * 60 && !existsSync(bytes(owner))) { // the mark after the notification: a kill between tells twice, never not at all
      vNotify(t, `squad: ${task} ${status} waits for the lead`, `${seat} reported ${status} on ${task} at ${hm(at)}; the lead has not acted on it${at === 0 ? '' : ` for ${Math.floor((now - at) / 60)} min`}.`);
      writeFileSync(bytes(owner), '');
    }
  }
}
