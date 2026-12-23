// The decisions of a dispatch that run in the team lock, as bash's dispatch_free and task_warn make them.
import { contractKind, parseLine, type Line } from './codec.ts';
import { taskState, type Team } from './project.ts';
import { Fold } from './table.ts';

export interface Free {
  readonly ok: boolean;
  readonly why: string; // MOVE_WHY: why it may not go on
  readonly runs: boolean; // MOVE_RUNS: another dispatch of the task is being sent now
  readonly reassignFrom: string; // REASSIGN_FROM: the dev that a move takes the task from
}

// May a dispatch of <task> to <seat> go on? since: a line of the log; a withdrawal after it stops the dispatch.
// intent: this process's own intent id; runs: whether the process of an intent id still runs.
export function dispatchFree(
  lines: readonly Line[], team: Team, seat: string, task: string, since: number, contract: 0 | 1, reassign: boolean,
  intent: string, runs: (id: string) => boolean,
): Free {
  const dev = team.seats.some((s) => s.role === 'dev' && s.name === seat);
  let why = '', moving = false, from = '';
  for (const row of taskState(lines, team, task, { seat, since, contract }).split('\n')) {
    const [k = '', a = '', b = ''] = readWords(row);
    if (k === 'holders') { // one dev per task (ticket 033)
      for (const h of `${a} ${b}`.split(' ').filter(Boolean)) if (dev && h !== seat && from === '') from = h;
      if (from !== '' && !reassign) why = `${task} is with ${from} (its dispatch has no DONE or BLOCKED yet): one dev per task. Not sent. To move the task: squad dispatch ${seat} ${task} --reassign, and tell ${from} to stop.`;
    } else if (k === 'sending') {
      if (b !== intent && runs(b)) { moving = true; why ||= `a dispatch of ${task} to ${a} runs now (process ${b.split('-')[0]}). Not sent. If it hangs, end that process.`; }
    } else if (k === 'gone') why = `not sent: ${task}, ${a}${b !== '' ? ` ${b}` : ''} meanwhile.`;
    else if (k === 'sent') why = `not sent: ${task}, sent to ${seat} by another dispatch meanwhile.`;
  }
  return { ok: why === '', why, runs: moving, reassignFrom: from };
}

// bash's `read -r k a b`: two words, then the rest, trimmed
function readWords(row: string): [string, string, string] {
  const m = /^[ \t]*([^ \t]*)[ \t]*([^ \t]*)[ \t]*([\s\S]*?)[ \t]*$/.exec(row)!; // a CR is a character of the rest, as in read
  return [m[1]!, m[2]!, m[3]!];
}

// The ILLEGAL_TRANSITION line for an event that TASK_TABLE does not allow, judged at the line's own place in the log
// (the last line equal to it), or '' (warn mode, ticket 039b).
export function taskWarn(lines: readonly Line[], team: Team, task: string, line: string): string {
  const role = new Map([['squad', 'squad'], ...team.seats.map((s) => [s.name, s.role] as [string, string])]);
  const fold = new Fold();
  let last = '';
  for (const l of lines) {
    if (l.task !== task) continue; // an intent's task is '-'
    const before = fold.state.get(task) ?? 'new';
    const r = role.get(l.seat) ?? '?';
    const v = fold.step(task, r, l.seat, l.event, contractKind(l, '') !== '');
    if (l.raw === line) last = v !== '' ? `${l.date} ${l.seat} ${task} ILLEGAL_TRANSITION ${v} from=${before} event=${r}:${l.event}` : '';
  }
  return last;
}

// One event for log_event: <seat> <task or -> <EVENT> [detail]
export interface Event { readonly seat: string; readonly task: string; readonly event: string; readonly detail: string }

// log_event's lines for these events, appended one after the other: the line, and for a T- task its ILLEGAL_TRANSITION
// line when TASK_TABLE does not allow it there. date: "YYYY-MM-DD HH:MM:SS". A detail is one line: a newline or a
// carriage return in it becomes a blank, so a text cannot add a forged event.
export function ledgerLines(log: readonly Line[], team: Team, events: readonly Event[], date: string): string[] {
  const all = [...log];
  const out: string[] = [];
  const add = (raw: string): void => { out.push(raw); all.push(parseLine(raw, all.length + 1)); };
  for (const e of events) {
    const d = e.detail.replace(/[\n\r]/g, ' ');
    const raw = `${date} ${e.seat} ${e.task === '' ? '-' : e.task} ${e.event}${d === '' ? '' : ` ${d}`}`;
    add(raw);
    if (e.task.startsWith('T-') && e.event !== 'ILLEGAL_TRANSITION') {
      const v = taskWarn(all, team, e.task, raw);
      if (v !== '') add(v);
    }
  }
  return out;
}

export interface Ask {
  readonly seat: string; readonly task: string; readonly since: number; readonly contract: 0 | 1; readonly reassign: boolean;
  readonly intent: string; // this process's intent id, or ''
}
export type Decision = { readonly ok: false; readonly why: string; readonly runs: boolean } | { readonly ok: true; readonly events: readonly Event[] };

const free = (log: readonly Line[], team: Team, a: Ask, runs: (id: string) => boolean): Free =>
  dispatchFree(log, team, a.seat, a.task, a.since, a.contract, a.reassign, a.intent === '' ? '-' : a.intent, runs);
const moved = (team: Team, a: Ask, from: string): Event[] => (from === '' ? [] : [{ seat: team.lead, task: a.task, event: 'REASSIGNED', detail: `${from} -> ${a.seat}` }]);
const asContract = (a: Ask): string => (a.contract === 1 ? 'contract=1 ' : '');

// dispatch_accept: gives the task to this dispatch. how: 'send' (its intent: it sends now) or 'queue' (it waits for the
// seat; why: the state that holds it). A direct move is logged with its DISPATCH: one that fails before it moves nothing.
export function accept(log: readonly Line[], team: Team, a: Ask, how: { send: true } | { send: false; why: string }, runs: (id: string) => boolean): Decision {
  const f = free(log, team, a, runs);
  if (!f.ok) return { ok: false, why: f.why, runs: f.runs };
  if (how.send) return { ok: true, events: [{ seat: a.seat, task: a.task, event: 'DISPATCH_QUEUED', detail: `${asContract(a)}sending id=${a.intent} intent=dispatch` }] };
  const events = [...moved(team, a, f.reassignFrom), { seat: a.seat, task: a.task, event: 'DISPATCH_QUEUED', detail: `${asContract(a)}waits for ${a.seat} to be free (${how.why})` }];
  if (a.intent !== '') events.push({ seat: a.seat, task: a.task, event: 'DISPATCH_QUEUED', detail: `id=${a.intent} intent=ended it waits in the queue` });
  return { ok: true, events };
}

// dispatch_line: the DISPATCH, logged before the task is typed (a fast seat's report never comes before it).
// detail: round=<n>[ model=<m>] <usage tag>, as cmd_dispatch builds it.
export function line(log: readonly Line[], team: Team, a: Ask, round: string, model: string, tag: string, runs: (id: string) => boolean): Decision {
  const f = free(log, team, a, runs);
  if (!f.ok) return { ok: false, why: f.why, runs: f.runs };
  const detail = `${asContract(a)}round=${round}${model === '' ? '' : ` model=${model}`} ${tag}${a.intent === '' ? '' : ` id=${a.intent}`}`;
  return { ok: true, events: [...moved(team, a, f.reassignFrom), { seat: a.seat, task: a.task, event: 'DISPATCH', detail }] };
}

// The queue's sent(): after line <since>, the seat got this request's purpose (a contract, or the task) in a DISPATCH
// that did not end in DISPATCH_NOT_STARTED or DISPATCH_FAILED. The contract file, when written, is checked by the caller.
export function queuedSent(log: readonly Line[], seat: string, task: string, since: number, contract: 0 | 1): boolean {
  let ok = false, k: number | undefined;
  for (const l of log) {
    if (l.nr <= since || l.intent || !l.date.includes(' ') || l.seat !== seat || l.task !== task) continue;
    if (l.event === 'DISPATCH') { k = contractKind(l, 0); if (k === contract) ok = true; }
    if ((l.event === 'DISPATCH_NOT_STARTED' || l.event === 'DISPATCH_FAILED') && contractKind(l, k) === contract) ok = false;
  }
  return ok;
}
