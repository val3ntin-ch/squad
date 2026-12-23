// The attempts of dispatches (architecture point 5): one total table over the states of an attempt, keyed by its id.
// A missing (state, event) pair does not compile. The log names an attempt by id from its intent to its DISPATCH line,
// so the states it can tell are sending, sent and ended; a queued request and a started task carry no id in the log
// (bash's format) and are read from the task's own events. bash: LEDGER_AWK's sending[] and LEDGER_INTENTS.
import { arg, field, type Line } from './codec.ts';

export type AttemptState = 'sending' | 'sent' | 'ended';
type AttemptEvent = 'intent' | 'intent-ended' | 'dispatch' | 'withdrawn';

// every event decides the next state, from every state: a new intent with the same id starts again, as in bash
const NEXT: { readonly [S in AttemptState]: { readonly [E in AttemptEvent]: AttemptState } } = {
  sending: { intent: 'sending', 'intent-ended': 'ended', dispatch: 'sent', withdrawn: 'ended' },
  sent: { intent: 'sending', 'intent-ended': 'ended', dispatch: 'sent', withdrawn: 'sent' },
  ended: { intent: 'sending', 'intent-ended': 'ended', dispatch: 'sent', withdrawn: 'ended' },
};

export interface Attempt { readonly state: AttemptState; readonly seat: string; readonly task: string }

export class Attempts {
  private readonly all = new Map<string, Attempt>();
  private readonly lead: string;
  constructor(lead: string) { this.lead = lead; }

  private go(id: string, e: AttemptEvent, seat?: string, task?: string): void {
    const a = this.all.get(id);
    if (a === undefined && e !== 'intent') return; // only an intent starts an attempt
    const state = a === undefined ? 'sending' : NEXT[a.state][e];
    if (a !== undefined && a.state !== 'sending' && state === 'sending') this.all.delete(id); // a new attempt comes last, as in bash's order
    this.all.set(id, { state, seat: seat ?? a!.seat, task: task ?? a!.task });
  }

  // One line of the log, in order. True: the line is an intent, no event of its task (every reader skips it).
  step(l: Line): boolean {
    if (l.intent) {
      const id = arg(l, 'id');
      if (arg(l, 'intent') === 'dispatch') this.go(id, 'intent', l.seat, field(l, l.argStart - 2));
      else this.go(id, 'intent-ended');
      return true;
    }
    if (l.event === 'WITHDRAWN' && l.seat === this.lead) for (const [id, a] of this.all) if (a.state === 'sending' && a.task === l.task) this.go(id, 'withdrawn');
    if (l.event === 'DISPATCH') this.go(arg(l, 'id'), 'dispatch');
    return false;
  }

  // The attempts being sent now: id -> attempt, in the order their intents came
  sending(): Map<string, Attempt> {
    return new Map([...this.all].filter(([, a]) => a.state === 'sending'));
  }
}
