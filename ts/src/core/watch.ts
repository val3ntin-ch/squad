// The watch's decisions (ticket 048d2), pure: what the log and the facts the shell read say must happen now.
import type { Line } from './codec.ts';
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

export const intentLostText = (i: Intent): string =>
  `[squad] the dispatch of ${i.task} to ${i.seat} stopped before it was sent (its process is gone). Look at squad state ${i.task} first; when no seat has it, send it again with the options and the text you gave it. (Notification: first finish what you were doing.)`;
