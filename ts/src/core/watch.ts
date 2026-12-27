// The watch's decisions (ticket 048d2), pure: what the log and the facts the shell read say must happen now.
import { contractKind, type Line } from './codec.ts';
import { Attempts } from './attempt.ts';
import type { Decision } from './dispatch.ts';

export interface Intent { readonly id: string; readonly seat: string; readonly task: string }

// open_intents: each dispatch intent with no end (no DISPATCH, no ended line, no withdrawal by the lead)
export function openIntents(log: readonly Line[], lead: string): Intent[] {
  const a = new Attempts(lead);
  for (const l of log) a.step(l);
  return [...a.sending()].map(([id, x]) => ({ id, seat: x.seat, task: x.task }));
}

// intent_end, in the lock: the intent is still open (another watch, or a new dispatch, can have ended it meanwhile)
export function intentEnd(log: readonly Line[], lead: string, i: Intent): Decision {
  const open = openIntents(log, lead).some((o) => o.id === i.id && o.seat === i.seat && o.task === i.task);
  if (!open) return { ok: false, why: '', runs: false };
  return { ok: true, events: [{ seat: i.seat, task: i.task, event: 'DISPATCH_FAILED', detail: `id=${i.id} intent=ended its process ended before the send` }] };
}

export const intentLostText = (i: Intent, sq = 'squad'): string =>
  `[squad] the dispatch of ${i.task} to ${i.seat} stopped before it was sent (its process is gone). Look at ${sq} state ${i.task} first; when no seat has it, send it again with the options and the text you gave it. (Notification: first finish what you were doing.)`;

// when each dispatch was asked for: a DISPATCH that waited in the queue was asked for at its DISPATCH_QUEUED line
export class QueuedAt {
  private readonly at = new Map<string, number>();
  contract = false; // the kind of the last dispatch line
  step(l: Line): number {
    const key = (contract: boolean): string => `${l.seat} ${l.task} ${contract ? 1 : 0}`; // the contract and the test of one task can both wait for the tester
    const contract = contractKind(l, 0) === 1;
    this.contract = contract;
    let k = key(contract);
    if (l.event === 'DISPATCH_QUEUED') { if (!this.at.has(k)) this.at.set(k, l.nr); return l.nr; }
    if (!/^DISPATCH(_FAILED|_LOST|_DROPPED)?$/.test(l.event)) return l.nr;
    if (l.event !== 'DISPATCH' && !this.at.has(k)) { this.contract = contractKind(l, 1) === 1; k = key(this.contract); }
    const nr = this.at.get(k) ?? l.nr;
    this.at.delete(k);
    return nr;
  }
}

export interface Notice { readonly nr: number; readonly seat: string; readonly status: string; readonly task: string }

// notices_tick's awk: the lead acted on the notice's task after the notice's own line (lines up to nr are older)
export function noticeActed(log: readonly Line[], n: Notice, lead: string, once: boolean): boolean { // once: the candidate was built with test_once
  const t = n.task;
  let mine = ''; // a candidate's tasks, from its CANDIDATE line
  const asked = new QueuedAt();
  for (const l of log) {
    if (!l.date.includes(' ')) continue;
    if (l.task === t && l.event === 'CANDIDATE') mine = ` ${l.raw.replace(/.*tasks=/, '')} `;
    const at = asked.step(l);
    if (l.nr <= n.nr) continue;
    const disp = (l.event === 'DISPATCH' && at > n.nr) || l.event === 'DISPATCH_QUEUED';
    if (l.seat === lead && l.task === t && l.event !== 'ILLEGAL_TRANSITION' && l.event !== 'QUEUE_FIRST') return true; // a warning, or a move in a queue, is no action
    if (t.startsWith('CANDIDATE-')) {
      if (l.seat === lead && l.event === 'CANDIDATE') return true;
      if (once && n.status === 'PASS' && l.seat === lead && l.event === 'SENT_BACK' && l.fields.slice(l.argStart - 1).includes(`from=${t}`)) return true; // sent back with no task left: no new candidate
      if (n.status === 'FAIL' && disp && (l.task === t || mine.includes(` ${l.task} `))) return true;
      continue;
    }
    if (disp && l.task === t && (!l.raw.includes('contract=1') || l.seat === n.seat)) return true; // a contract request: squad sends it itself
    if (l.seat === lead && l.event === 'CANDIDATE' && `${l.raw.replace('tasks=', ' ')} `.includes(` ${t} `)) return true;
    if (n.status === 'BLOCKED' && l.seat === lead && l.event === 'WAIT_OWNER') return true;
  }
  return false;
}

export const NOTICE_RESENDS = 3; // after the owner was told, the lead gets the line this many times more

export const noticeAgainText = (line: string, task: string, hm: string, sq = 'squad'): string =>
  `${line} (Sent again: no event of yours for ${task} since ${hm}. When it needs no action: ${sq} seen ${task})`;
