// The lead's clear (ticket 041), as bash's lead_clear_tick: after a merge, a lead with a large conversation writes
// HANDOFF.md, then starts again from the files.
import { Effect } from 'effect';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { clearCmd } from '../core/guards.ts';
import { numIn } from '../core/watch-b.ts';
import { seatBusy } from './busy.ts';
import { logEvent, readLines } from './ledger.ts';
import { tellLead } from './queue.ts';
import { nowS, seatMayTypeIO, seatSend, sleep, waitForState, type Team } from './seat.ts';
import { seatContext } from './tokens.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const read = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1'); } catch { return undefined; } };
const mtime = (f: string): number => { try { return statSync(B(f)).mtimeMs; } catch { return 0; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const hasFiles = (d: string): boolean => { try { return readdirSync(B(d), { encoding: 'buffer' }).some((n) => n[0] !== 46 && isFile(`${d}/${n.toString('latin1')}`)); } catch { return false; } };
const drop = (f: string): void => rmSync(B(f), { force: true });
const put = (d: string, name: string, line: string): void => {
  const tmp = `${d}/.tmp.${process.pid}.${name}`;
  writeFileSync(B(tmp), B(`${line}\n`)); renameSync(B(tmp), B(`${d}/${name}`));
};
const merges = (t: Team): number => readLines(t.teamDir).filter((l) => !l.intent && l.date.includes(' ') && (l.event === 'MERGE' || l.event === 'CANDIDATE_MERGED')).length;

export function leadClearTick(t: Team, repo: string): void {
  const lead = t.conf.lead, d = `${t.teamDir}/observer`;
  const asked = `${d}/.lead-clear-asked`, going = `${d}/.lead-clear-going`;
  // the clear was typed and its line was not sent (or its watch stopped): the line goes out first
  if (isFile(going)) { cleared(t, d); return; }
  const limit = Number(t.conf.settings.get('lead_clear_tokens') ?? '200000');
  if (limit === 0 || isFile(`${t.teamDir}/READY.md`)) return; // ready: the owner may be talking to the lead
  const kind = t.conf.seats.find((s) => s.name === lead)?.kind ?? '';
  const clear = clearCmd(kind);
  if (clear === '-' || merges(t) <= numIn(read(`${d}/.lead-cleared`))) return;
  if (hasFiles(`${d}/.notices`) || hasFiles(`${d}/.lead-lines`)) return; // it has news to act on
  if (!seatMayTypeIO(t, 'command', lead) || seatBusy(t, repo, lead) !== '') return;
  const now = nowS();
  if (isFile(asked)) {
    if (mtime(`${t.teamDir}/HANDOFF.md`) > mtime(asked)) {
      copyFileSync(B(asked), B(going));
      if (seatSend(t, 'command', lead, clear) !== 0) { drop(going); return; }
      sleep(Number(process.env.SQUAD_MODEL_WAIT || '2'));
      waitForState(t, lead, 30, ['idle', 'done']);
      cleared(t, d); return;
    }
    if (now - (Number((read(asked) ?? '').trim().split(' ')[1]) || 0) < 1800) return;
  }
  const tokens = seatContext(t.teamDir, lead, kind) ?? 0;
  if (tokens <= limit) return;
  mkdirSync(B(d), { recursive: true });
  put(d, '.lead-clear-asked', `${tokens} ${now}`); // before the send: a handoff is newer than its question
  if (!tellLead(t, `[squad] Your conversation holds ${tokens} tokens, and each step reads them again. Write ${t.teamDir}/HANDOFF.md new, at most 40 lines: only what no file says yet (what the human told you, what you wait for, your next step). Then end your turn. squad clears the conversation and starts you again from the files.`)) drop(asked);
}

// lead_cleared: the line after the clear; not sent: a later tick sends it
function cleared(t: Team, d: string): void {
  const td = t.teamDir, going = `${d}/.lead-clear-going`;
  if (!tellLead(t, `[squad] Your conversation was cleared; the work goes on. Read ${td}/HANDOFF.md, ${td}/TASKS.md and the last 60 lines of ${td}/events.log; open SPEC.md, a brief or a report only when a step needs it. Then continue Phase 3 from the current state. Never redo a merged task.`)) return;
  Effect.runSync(logEvent(td, t.conf, t.conf.lead, '-', 'SEAT_CLEARED', `tokens=${numIn(read(going))}`));
  put(d, '.lead-cleared', String(merges(t)));
  drop(going); drop(`${d}/.lead-clear-asked`);
}
