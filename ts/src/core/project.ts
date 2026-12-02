// Projections of the log: `squad state --check` and `squad state <task>`, as bash's task_check and task_state.
import { arg, awkEq, field, type Line } from './codec.ts';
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
    let v: string = fold.step(k, r, l.seat, l.event);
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
  const sending = new Map<string, string>(); // an open intent: its id -> "<seat> <task>"
  let gone = '', sent = false, sc = false;
  for (const l of lines) {
    if (l.intent) {
      const id = arg(l, 'id');
      if (arg(l, 'intent') === 'dispatch') sending.set(id, `${l.seat} ${field(l, l.argStart - 2)}`);
      else sending.delete(id);
      continue;
    }
    const { seat: S, task: K, event: E } = l;
    if (E === 'WITHDRAWN' && S === team.lead) {
      for (const [x, v] of sending) if (v.slice(v.indexOf(' ') + 1) === K) sending.delete(x);
    }
    if (E === 'DISPATCH') sending.delete(arg(l, 'id'));
    if (E === 'CANDIDATE_FAIL' && arg(l, 'task') === t) { sb = K; sbn = l.nr; }
    if (E === 'CANDIDATE') {
      const at = l.raw.lastIndexOf('tasks='); // sub(/.*tasks=/, ""): from the last one; no "tasks=": the whole line
      const x = at < 0 ? l.raw : l.raw.slice(at + 'tasks='.length);
      if (` ${x} `.includes(` ${t} `)) batch = K;
    }
    if (K === t) fold.step(t, role.get(S) ?? '?', S, E);
    const a = att.get(S);
    if (!ATTEMPT_KEEPS.test(E)) att.set(S, '');
    if (K !== t) continue;
    if (me && l.nr > me.since && l.date.includes(' ')) {
      if (S === team.lead && E === 'WITHDRAWN') gone = 'withdrawn';
      else if (S === team.lead && E === 'REASSIGNED' && field(l, l.argStart) === me.seat) gone = `moved to ${field(l, l.argStart + 2)}`;
      else if (me.contract === 1 && E === 'DONE' && isDev(S)) gone = 'its dev reported DONE';
      if (S === me.seat && /^DISPATCH(_FAILED|_NOT_STARTED)?$/.test(E)) {
        if (E === 'DISPATCH') sc = arg(l, 'contract') === '1';
        if (Number(sc) === me.contract) sent = E === 'DISPATCH';
      }
    }
    if (E !== 'ILLEGAL_TRANSITION') { last = E; lastd = l.date; }
    if (E === 'DISPATCH' && arg(l, 'round') !== '') round = arg(l, 'round');
    if (E === 'REASSIGNED') { // <from> -> <to>; a copy that only waited is dropped
      const from = field(l, l.argStart);
      rf = w.get(from) ? from : '';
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
      if (E === 'DISPATCH') { w.set(S, true); q.set(S, false); }
      else if (E === 'DISPATCH_QUEUED') q.set(S, true);
      else if (E === 'DISPATCH_FAILED') { if (q.get(S)) q.set(S, false); else w.set(S, false); }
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
    for (const [x, v] of sending) {
      const [s = '', k = ''] = v.split(' ');
      if (k === t && (s === m.seat || (isDev(s) && isDev(m.seat)))) r.push(`sending ${s} ${x}`);
    }
    if (gone !== '') r.push(`gone ${gone}`);
    if (sent) r.push('sent');
    return r;
  }
}


const ANSWERS = /^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT|DISPATCH_FAILED|DISPATCH_NOT_STARTED)$/;

// open_tasks: seat -> task, for each seat whose last dispatch has no answer yet. As in bash's awk, an answer of a seat
// with no open dispatch leaves the seat in the list with an empty task (reading open[S] creates it).
export function openTasks(lines: readonly Line[], lead: string): Map<string, string> {
  const open = new Map<string, string>();
  for (const l of lines) {
    if (l.intent) continue;
    const { seat: S, task: K, event: E } = l;
    if (E === 'DISPATCH') open.set(S, K);
    if (ANSWERS.test(E)) { if (!open.has(S)) open.set(S, ''); if (open.get(S) === K) open.delete(S); }
    if (E === 'WITHDRAWN' && S === lead) for (const [s, t] of open) if (t === K) open.delete(s);
  }
  return open;
}
