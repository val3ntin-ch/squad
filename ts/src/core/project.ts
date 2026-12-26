// Projections of the log: `squad state --check` and `squad state <task>`, as bash's task_check and task_state.
import { Attempts } from './attempt.ts';
import { arg, awkEq, contractKind, field, type Line } from './codec.ts';
import { Fold } from './table.ts';

export interface Team {
  readonly lead: string;
  readonly seats: readonly { readonly name: string; readonly role: string }[];
}

function roleMap(pairs: readonly (readonly [string, string])[]): Map<string, string> {
  return new Map(pairs); // a later pair wins, as in the awk program
}

// One line per illegal or unknown event of a T- task, then the counts.
export function check(lines: readonly Line[], team: Team): string {
  const role = roleMap([['squad', 'squad'], ...team.seats.map((s) => [s.name, s.role] as const)]);
  const fold = new Fold();
  const old = new Map<string, boolean>();
  const counts = new Map<string, number>();
  const out: string[] = [];
  for (const l of lines) {
    if (l.intent || !l.task.startsWith('T-')) continue;
    const k = l.task;
    if (!old.has(k)) old.set(k, !l.date.includes(' ')); // a task that began before dates were logged
    const before = fold.state.get(k) ?? 'new';
    const r = role.get(l.seat) ?? '?';
    let v: string = fold.step(k, r, l.seat, l.event, contractKind(l, '') !== '');
    if (v !== '') {
      if (old.get(k) && v === 'illegal') v = 'history';
      out.push(`${v.toUpperCase()} ${l.nr} ${k} ${before} ${r}:${l.event}`);
      const c = `${v} ${before} ${r}:${l.event}`;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    if (fold.state.has(k) && fold.state.get(k) !== before) old.set(k, false); // from here its state is known
  }
  for (const [c, n] of counts) out.push(`COUNT ${n} ${c}`);
  return out.map((l) => `${l}\n`).join('');
}

const ATTEMPT_KEEPS = /^(SEAT_|STALLED$|IDLE$|ILLEGAL_TRANSITION$)/;

// For a dispatch to a seat (dispatch_free, request_withdrawn): since: a line number of the log; contract: 1 for a contract
export interface Asker { readonly seat: string; readonly since: number; readonly contract: 0 | 1 }

// The task folded from the log: one "key value" line per field.
export function taskState(lines: readonly Line[], team: Team, t: string, me?: Asker): string {
  const devs = ` ${team.seats.filter((s) => s.role === 'dev').map((s) => s.name).join(' ')} `;
  const revs = `${team.seats.filter((s) => s.role === 'reviewer').map((s) => ` ${s.name}`).join('')} `;
  const isDev = (s: string): boolean => devs.includes(` ${s} `);
  const isRev = (s: string): boolean => revs.includes(` ${s} `);
  const role = roleMap(team.seats.map((s) => [s.name, s.role] as const));
  const fold = new Fold();
  const att = new Map<string, string>();
  let w = new Map<string, boolean>();
  let q = new Map<string, boolean>();
  const rv = new Map<string, string>();
  let sb = '', sbn = 0, batch = '', last = '', lastd = '', round = '', merged = '', lv = '', rf = '', rt = '';
  let open = 0;
  const attempts = new Attempts(team.lead); // the dispatches being sent: an intent with no DISPATCH or end yet
  let gone = '', sent = false, sc: 0 | 1 = 0;
  for (const l of lines) {
    if (attempts.step(l)) continue;
    const { seat: S, task: K, event: E } = l;
    if (E === 'CANDIDATE_FAIL' && arg(l, 'task') === t) { sb = K; sbn = l.nr; }
    if (E === 'CANDIDATE') {
      const at = l.raw.lastIndexOf('tasks='); // sub(/.*tasks=/, ""): from the last one; no "tasks=": the whole line
      const x = at < 0 ? l.raw : l.raw.slice(at + 'tasks='.length);
      if (` ${x} `.includes(` ${t} `)) batch = K;
    }
    if (K === t) fold.step(t, role.get(S) ?? '?', S, E, contractKind(l, '') !== '');
    const a = att.get(S);
    if (!ATTEMPT_KEEPS.test(E)) att.set(S, '');
    if (K !== t) continue;
    if (me && l.nr > me.since && l.date.includes(' ')) {
      if (S === team.lead && E === 'WITHDRAWN') gone = 'withdrawn';
      else if (S === team.lead && E === 'REASSIGNED' && field(l, l.argStart) === me.seat) gone = `moved to ${field(l, l.argStart + 2)}`;
      else if (S === team.lead && E === 'MERGE') gone = 'merged';
      else if (me.contract === 1 && E === 'DONE' && isDev(S)) gone = 'its dev reported DONE';
      if (S === me.seat && /^DISPATCH(_FAILED|_NOT_STARTED)?$/.test(E)) {
        if (E === 'DISPATCH') sc = contractKind(l, 0);
        if (contractKind(l, sc) === me.contract) sent = E === 'DISPATCH';
      }
    }
    if (E !== 'ILLEGAL_TRANSITION') { last = E; lastd = l.date; }
    if (E === 'DISPATCH' && arg(l, 'round') !== '') round = arg(l, 'round');
    if (E === 'REASSIGNED') { // <from> -> <to>; a copy that only waited is dropped
      const from = field(l, l.argStart);
      rf = w.get(from) ? from : awkEq(rt, from) ? rf : '';
      w = new Map(); q = new Map();
      rt = field(l, l.argStart + 2);
      continue;
    }
    if (E === 'MERGE') { sb = ''; merged = field(l, l.argStart); }
    if (E === 'MERGE' || E === 'WITHDRAWN') { w = new Map(); q = new Map(); rf = ''; open = 0; continue; }
    if (E === 'SENT_BACK') { sb = arg(l, 'from'); sbn = l.nr; }
    if (E === 'DISPATCH') { open++; att.set(S, t); }
    if ((E === 'DISPATCH_FAILED' || E === 'DISPATCH_NOT_STARTED') && awkEq(a, t) && open > 0) open--;
    if ((E === 'APPROVE' || E === 'CHANGES') && l.date.includes(' ')) {
      const h = arg(l, 'head');
      if (S === team.lead) lv = `${E} ${h}`;
      if (isRev(S)) rv.set(S, `${E} head=${h} line=${l.nr}`);
    }
    if (isDev(S)) {
      if (E === 'DISPATCH') { w.set(S, true); q.set(S, false); if (S === rf) rf = ''; }
      else if (E === 'DISPATCH_QUEUED') q.set(S, true);
      else if (E === 'DISPATCH_FAILED') { if (!q.get(S) || contractKind(l, '') !== '') w.set(S, false); q.set(S, false); }
      else if (E === 'DISPATCH_NOT_STARTED') w.set(S, false);
      else if (E === 'DISPATCH_LOST') q.set(S, false);
      else if (E === 'DONE' || E === 'BLOCKED') { w.set(S, false); q.set(S, false); if (S === rf) rf = ''; }
      if (rf !== '' && awkEq(rt, S)) {
        if (E === 'DONE' || E === 'BLOCKED') rf = '';
        else if (!w.get(S) && !q.get(S) && /^DISPATCH_(FAILED|NOT_STARTED|LOST)$/.test(E)) { w.set(rf, true); rf = ''; }
      }
    }
  }
  const holders = [...[...w].filter(([, v]) => v).map(([s]) => s), ...[...q].filter(([s, v]) => v && !w.get(s)).map(([s]) => s)];
  const out = [
    `task ${t}`, `state ${fold.state.get(t) ?? 'new'}`, `last ${last}`, `last_at ${lastd}`, `open ${open > 0 ? open : 0}`,
    `holders${holders.map((s) => ` ${s}`).join('')}`, `lead ${lv}`,
    ...[...rv].map(([s, v]) => `reviewer ${s} ${v}`),
    ...(me ? asked(me) : []),
    `round ${round}`, `batch ${batch}`, `sent_back ${sb !== '' ? `${sb} ${sbn}` : ''}`, `merged ${merged}`,
  ];
  return out.map((l) => `${l}\n`).join('');

  function asked(m: Asker): string[] {
    const r: string[] = [];
    for (const [x, { seat: s, task: k }] of attempts.sending()) {
      if (k === t && (s === m.seat || (isDev(s) && isDev(m.seat)))) r.push(`sending ${s} ${x}`);
    }
    if (gone !== '') r.push(`gone ${gone}`);
    if (sent) r.push('sent');
    return r;
  }
}


const ANSWERS = /^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT|DISPATCH_FAILED|DISPATCH_NOT_STARTED)$/;

// open_tasks: seat -> task, for each seat whose last dispatch has no answer yet
export function openTasks(lines: readonly Line[], lead: string): Map<string, string> {
  const open = new Map<string, string>(), moved = new Map<string, { from: string; to: string }>();
  for (const l of lines) {
    if (l.intent) continue;
    const { seat: S, task: K, event: E } = l;
    if (E === 'DISPATCH') { open.set(S, K); for (const [k, m] of moved) if (m.from === S) moved.delete(k); }
    if (ANSWERS.test(E) && open.get(S) === K) open.delete(S);
    if (E === 'WITHDRAWN' && S === lead) for (const [s, t] of open) if (t === K) open.delete(s);
    if (E === 'REASSIGNED' && S === lead) { // <from> -> <to>: moved to another seat; moved on before it was sent, the first seat is still the one that had it
      const from = field(l, l.argStart), to = field(l, l.argStart + 2), before = moved.get(K);
      if (open.get(from) === K) { open.delete(from); moved.set(K, { from, to }); }
      else if (before?.to === from) moved.set(K, { from: before.from, to }); else moved.delete(K);
    }
    if (E === 'MERGE' || E === 'WITHDRAWN') moved.delete(K);
    const m = moved.get(K);
    if (m === undefined) continue;
    if ((E === 'DONE' || E === 'BLOCKED') && (S === m.from || S === m.to)) moved.delete(K);
    // the move failed: the first seat has the task again, as in task_state
    if (S === m.to && /^DISPATCH_(FAILED|NOT_STARTED|LOST)$/.test(E) && open.get(S) !== K) { open.set(m.from, K); moved.delete(K); }
  }
  return open;
}
