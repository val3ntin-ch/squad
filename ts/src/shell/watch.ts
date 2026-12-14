// The watch's ticks (ticket 048d2), as bash's src/watch.sh runs them. The core decides; this shell reads and acts.
import { accessSync, constants, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { intentEnd, intentLostText, openIntents } from '../core/watch.ts';
import type { Team } from './seat.ts';
import { readLines, transactSync } from './ledger.ts';
import { procRuns } from './proc.ts';
import { leadKeep, tellLead } from './queue.ts';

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
      if (!transactSync(t.teamDir, t.conf, (log) => intentEnd(log, t.conf.lead, i), () => leadKeep(t, intentLostText(i)), TICK_LOCK_MS).ok) return;
    } catch { return; } // the log cannot be written, or the lock stays: the next look goes on
  }
}

const alive = (pid: string): boolean => { try { process.kill(Number(pid), 0); return /^[0-9]+$/.test(pid); } catch { return false; } }; // bash: kill -0
const names = (d: string): string[] => { try { return (readdirSync(bytes(d)) as unknown as Buffer[]).map((b) => b.toString('latin1')).sort((a, b) => Buffer.compare(bytes(a), bytes(b))); } catch { return []; } };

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
