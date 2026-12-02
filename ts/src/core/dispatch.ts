// The decisions of a dispatch that run in the team lock, as bash's dispatch_free and task_warn make them.
import type { Line } from './codec.ts';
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
  const m = /^[ \t]*([^ \t]*)[ \t]*([^ \t]*)[ \t]*(.*?)[ \t]*$/.exec(row)!;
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
    const v = fold.step(task, r, l.seat, l.event);
    if (l.raw === line) last = v !== '' ? `${l.date} ${l.seat} ${task} ILLEGAL_TRANSITION ${v} from=${before} event=${r}:${l.event}` : '';
  }
  return last;
}
