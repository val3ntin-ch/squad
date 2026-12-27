// The lead's clear (ticket 041), as bash's lead_clear_tick: after a merge, a lead with a large conversation writes
// HANDOFF.md and starts again from the files.
// observer/.lead-clear: <phase> <tokens> <since> <session> <last call>
//   asked: HANDOFF.md is asked for. written: it is there, and the lead did nothing after it. going: /clear is typed next.
//   line: the new conversation got its first line; <last call> is then the call before that line, often none.
//   In each phase squad's other messages to the lead wait, 3 minutes at most (leadHeld).
import { putFile } from './files.ts';
import { Effect } from 'effect';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { clearCmd } from '../core/guards.ts';
import { openRows } from '../core/look.ts';
import { num, pastTime, inputEmpty } from '../core/seat.ts';
import { numIn } from '../core/watch-b.ts';
import { seatBusy } from './busy.ts';
import { paneText } from './herdr.ts';
import { logEvent, readLines } from './ledger.ts';
import { tellLead } from './queue.ts';
import { leadHeld, nowS, SEAT_NOW, seatMayTypeIO, seatSend, sleep, waitReady, waitStarted, whileClearing, type Team } from './seat.ts';
import { seatContext, toldAt } from './tokens.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const read = (f: string): string => { try { return readFileSync(B(f)).toString('latin1'); } catch { return ''; } };
const mtime = (f: string): number => { try { return statSync(B(f)).mtimeMs; } catch { return 0; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const hasFiles = (d: string): boolean => { try { return readdirSync(B(d), { encoding: 'buffer' }).some((n) => n[0] !== 46 && isFile(`${d}/${n.toString('latin1')}`)); } catch { return false; } };
const drop = (f: string): void => rmSync(B(f), { force: true });
const put = (d: string, name: string, line: string): void => putFile(`${d}/${name}`, `${line}\n`);
const merges = (t: Team): number => readLines(t.teamDir).filter((l) => !l.intent && l.date.includes(' ') && (l.event === 'MERGE' || l.event === 'CANDIDATE_MERGED')).length;
const news = (t: Team): boolean => hasFiles(`${t.teamDir}/observer/.notices`) || hasFiles(`${t.teamDir}/observer/.lead-lines`);
const session = (t: Team): string => { const id = read(`${t.teamDir}/seats/${t.conf.lead}.session`).split('\n')[0]!.trim(); return /^[A-Za-z0-9-]+$/.test(id) ? id : '-'; };

interface Mark { phase: string; tokens: string; at: number; was: string; key: string }
const text = (m: Mark): string => [m.phase, m.tokens, m.at, m.was, m.key].join(' ');

export function leadClearTick(t: Team, repo: string): void {
  const lead = t.conf.lead, td = t.teamDir, d = `${td}/observer`, f = `${d}/.lead-clear`;
  const kind = t.conf.seats.find((s) => s.name === lead)?.kind ?? '', clear = clearCmd(kind);
  if (kind !== 'claude') return; // Codex: not measured when its new session id shows
  const [phase = '', tokens = '0', at = '0', was = '', key = ''] = read(f).split('\n')[0]!.split(' ');
  const m: Mark = { phase, tokens: String(num(tokens)), at: pastTime(at, nowS()), was, key };
  const id = session(t), now = nowS();
  if (phase === 'going' || phase === 'line') { restart(t, kind, m, id, now); return; }
  const limit = Number(t.conf.settings.get('lead_clear_tokens') ?? '0'), owner = t.conf.settings.get('owner_name') || 'the owner';
  if (limit === 0) return;
  if (isFile(`${td}/READY.md`) && openRows(read(`${td}/TASKS.md`), owner).open === 0) return; // the work is done: the owner may be talking to the lead
  if (m.phase !== '' && id !== m.was) { drop(f); return; } // another conversation than the one that was asked
  if (merges(t) <= numIn(read(`${d}/.lead-cleared`))) return;
  if (!seatMayTypeIO(t, 'command', lead) || seatBusy(t, repo, lead) !== '') return;
  const ctx = seatContext(kind, id), call = ctx?.call ?? '';
  if (m.phase !== '') {
    if (mtime(`${td}/HANDOFF.md`) > mtime(f)) {
      // a message that came after the handoff, or in its second, before any look: what it said can be in no file: asked again
      if (toldAt(kind, id) >= Math.floor(mtime(`${td}/HANDOFF.md`) / 1000)) { drop(f); return; }
      m.phase = 'written'; m.key = call; put(d, '.lead-clear', text(m)); }
    else if (m.phase === 'written' && m.key !== call) { drop(f); return; } // it went on after the handoff: asked again
    else if (m.phase === 'asked') { if (now - m.at < 1800) return; m.phase = ''; }
  }
  const held = leadHeld(t);
  if (news(t) && !held) return; // it has reports to act on; those that came after the question wait for the new conversation
  if (m.phase === '') {
    if (ctx === undefined || ctx.tokens <= limit) { drop(f); return; }
    // only at its empty prompt: a /clear that was not taken can still stand there; with any text in the line the clear would not follow
    if (!seatMayTypeIO(t, 'task', lead) || !inputEmpty(paneText(td, lead))) return;
    mkdirSync(B(d), { recursive: true });
    put(d, '.lead-clear', text({ phase: 'asked', tokens: String(ctx.tokens), at: now, was: id, key: call })); // before the send: the handoff is newer than its question
    if (!whileClearing(() => tellLead(t, `[squad] Your conversation holds ${ctx.tokens} tokens, and each step reads them again. First put what ${owner} told you where it belongs: a decision in DECISIONS.md, a requirement in SPEC.md or the brief. Then write ${td}/HANDOFF.md, about 40 lines: what ${owner} told you that is in no other file, in their own words (keep the lines of the old HANDOFF.md that still hold); what you wait for; your next step. Then end your turn: squad clears the conversation when you are free. When anything happens before that, correct HANDOFF.md before you end that turn.`))) drop(f);
    return;
  }
  const back = { ...m, phase: 'written' };
  put(d, '.lead-clear', text({ ...m, phase: 'going', at: now }));
  sleep(Number(process.env.SQUAD_MODEL_WAIT || '2')); // a message that was typed just before now shows: the lead works on it
  // 2: nothing was typed. 1: herdr can have typed it all the same, and the session tells
  if ((news(t) && !held) || (seatContext(kind, id)?.call ?? '') !== m.key || !inputEmpty(paneText(td, lead)) // a text the owner is still writing: /clear would go in behind it
    || seatSend(t, 'command', lead, clear) === 2) { put(d, '.lead-clear', text(back)); return; }
  let next = id;
  for (let i = 0; i < WAIT() && (next = session(t)) === m.was; i++) sleep(1);
  if (next !== m.was) waitReady(t, lead, kind, 10);
  restart(t, kind, { ...m, phase: 'going', at: now }, next, now);
}
const WAIT = (): number => Number(process.env.SQUAD_CLEAR_WAIT || '30');

// lead_restart: the first line of the new conversation; not taken: a later tick goes on here
function restart(t: Team, kind: string, m: Mark, id: string, now: number): void {
  const lead = t.conf.lead, td = t.teamDir, d = `${td}/observer`, f = `${d}/.lead-clear`;
  if (id === m.was) { if (now - m.at >= 120) drop(f); return; } // the clear was not taken: from the start again
  if (!seatMayTypeIO(t, 'task', lead) && !(m.phase === 'line' && SEAT_NOW === 'busy')) return; // only at its empty prompt
  // going: the line was not sent, also when another message came first in the new conversation
  const call = seatContext(kind, id)?.call ?? '';
  if (m.phase === 'going' || (SEAT_NOW !== 'busy' && call === m.key)) {
    const line = `[squad] Your conversation was cleared; the work goes on. Read ${td}/HANDOFF.md, ${td}/TASKS.md, "Decisions and constraints" in ${td}/SPEC.md (it wins over your role file) and the last 60 lines of ${td}/events.log, which is newer than HANDOFF.md where they differ. For a task that is not merged and that those lines do not name: grep -E '[ =]<ID>( |$)' ${td}/events.log | tail -5 (an APPROVE with no candidate after it goes into the next candidate). Open a brief or a report only when a step needs it. Then continue from the current state; when every task is merged, that is "Finishing". Never redo a merged task.`;
    if (!whileClearing(() => tellLead(t, line))) return;
    put(d, '.lead-clear', text({ ...m, phase: 'line', at: now, key: call }));
    if (!waitStarted(t, lead, line, WAIT())) return;
  }
  put(d, '.lead-cleared', String(merges(t))); drop(f);
  Effect.runSync(logEvent(td, t.conf, lead, '-', 'SEAT_CLEARED', `tokens=${m.tokens}`));
}
