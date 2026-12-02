// The task lifecycle as data (ticket 039b), the same rows as bash's TASK_TABLE, and the fold over them.
// A row: the states it applies to ('*': any), the role and event, the state it leads to ('=': unchanged), a guard.
// An event that is in no row is unknown; one whose row does not list the task's state is illegal.

export const TASK_STATES = ['new', 'open', 'blocked', 'changes', 'objected', 'built', 'approved', 'merged'] as const;
export type TaskState = (typeof TASK_STATES)[number];
export type Role = 'lead' | 'dev' | 'reviewer' | 'tester' | 'observer' | 'planner' | 'critic';
export type Guard = 'plan_gate' | 'rows_gate' | 'evidence_gate';

export interface Row {
  readonly from: readonly TaskState[] | '*';
  readonly role: Role | '*';
  readonly event: string;
  readonly to: TaskState | '=';
  readonly guard?: Guard;
}

const row = (from: readonly TaskState[] | '*', who: `${Role | '*'}:${string}`, to: TaskState | '=', guard?: Guard): Row => {
  const [role, event] = who.split(':') as [Role | '*', string];
  return guard ? { from, role, event, to, guard } : { from, role, event, to };
};

const ANY = '*';
const FACTS = [
  'DISPATCH_QUEUED', 'DISPATCH_FAILED', 'DISPATCH_DROPPED', 'DISPATCH_NOT_STARTED', 'DISPATCH_LOST',
] as const;
const SEAT_FACTS = [
  'ROUND_LIMIT', 'SEEN', 'STALLED', 'HUNG', 'FLAKE', 'SEAT_STALLED', 'SEAT_BLOCKED', 'SEAT_DEAD', 'SEAT_LOGIN',
  'SEAT_GONE', 'SEAT_STOPPED', 'SEAT_NO_OPTIONS', 'SEAT_RESTART', 'SEAT_RESTART_FAILED', 'SEAT_RESTART_STOPPED',
  'HEAVY_START', 'HEAVY_END', 'HEAVY_WAIT', 'HEAVY_STALE', 'DECISION', 'DEFECT', 'ILLEGAL_TRANSITION',
] as const;

export const TASK_TABLE: readonly Row[] = [
  row(['new', 'open', 'blocked', 'changes', 'objected', 'built'], 'dev:DISPATCH', 'open', 'plan_gate'),
  row(['approved'], 'dev:DISPATCH', 'open', 'plan_gate'),
  row(['open', 'blocked', 'changes', 'objected'], 'dev:DONE', 'built', 'rows_gate'),
  row(['built'], 'dev:DONE', 'built', 'rows_gate'),
  row(['approved'], 'dev:DONE', 'approved', 'rows_gate'),
  row(['new', 'open', 'built', 'changes', 'objected', 'blocked'], 'dev:BLOCKED', 'blocked'),
  row(['built', 'approved', 'changes', 'objected'], 'lead:CHANGES', 'changes'),
  row(['open'], 'lead:CHANGES', '='),
  row(['built', 'approved', 'objected'], 'reviewer:CHANGES', 'objected'),
  row(['open', 'changes'], 'reviewer:CHANGES', '='),
  row(['built', 'approved', 'changes', 'objected'], 'tester:FAIL', 'changes'),
  row(['built', 'approved', 'objected'], 'lead:APPROVE', 'approved', 'evidence_gate'),
  row(['approved'], 'lead:MERGE', 'merged'),
  row(['approved'], 'lead:MERGE_CONFLICT', 'approved'),
  row(ANY, 'lead:WITHDRAWN', '='),
  row(ANY, 'lead:REASSIGNED', '='),
  row(['built', 'approved', 'changes', 'objected'], '*:SENT_BACK', 'changes'),
  row(['open', 'blocked'], '*:SENT_BACK', '='),
  row(ANY, 'tester:DISPATCH', '=', 'plan_gate'),
  row(ANY, 'reviewer:DISPATCH', '=', 'plan_gate'),
  row(ANY, 'lead:DISPATCH', '=', 'plan_gate'),
  row(ANY, 'planner:DISPATCH', '=', 'plan_gate'),
  row(ANY, 'critic:DISPATCH', '=', 'plan_gate'),
  row(ANY, 'observer:DISPATCH', '=', 'plan_gate'),
  row(ANY, 'tester:CONTRACT', '='),
  row(ANY, 'dev:CONTRACT_DEFERRED', '='),
  row(ANY, 'tester:PASS', '='),
  row(ANY, 'reviewer:APPROVE', '='),
  row(ANY, 'reviewer:BLOCKED', '='),
  row(ANY, 'tester:BLOCKED', '='),
  ...FACTS.map((e) => row(ANY, `*:${e}`, '=')),
  row(ANY, 'lead:QUEUE_FIRST', '='),
  row(ANY, 'tester:PASS_REFUSED', '='),
  ...SEAT_FACTS.map((e) => row(ANY, `*:${e}`, '=')),
];

export type Verdict = '' | 'illegal' | 'unknown';

// The fold of LEDGER_FOLD: step() moves a task's state for one event and says whether the table allows it.
export class Fold {
  readonly state = new Map<string, string>();
  private readonly rows = new Map<string, Row[]>();
  private readonly known = new Set<string>();
  private readonly queued = new Map<string, boolean>();
  private readonly was = new Map<string, string>();
  private readonly by = new Map<string, string>();

  constructor(table: readonly Row[] = TASK_TABLE) {
    for (const r of table) {
      const k = `${r.role}:${r.event}`;
      this.known.add(r.event);
      this.rows.set(k, [...(this.rows.get(k) ?? []), r]);
    }
  }

  step(task: string, role: string, seat: string, event: string): Verdict {
    const cur = this.state.get(task) ?? 'new';
    if (!this.known.has(event)) return 'unknown';
    const key = `${task}\u0000${seat}`;
    // a dispatch that never ran leaves the task as it was; a failed copy from the queue leaves the dispatch that runs
    if (event === 'DISPATCH_QUEUED') this.queued.set(key, true);
    else if (event === 'DISPATCH') {
      this.queued.set(key, false);
      if (role === 'dev') { this.was.set(task, cur); this.by.set(task, seat); }
    } else if ((event === 'DISPATCH_FAILED' || event === 'DISPATCH_LOST') && this.queued.get(key)) this.queued.set(key, false);
    else if ((event === 'DISPATCH_FAILED' || event === 'DISPATCH_NOT_STARTED') && (this.by.get(task) ?? '') === seat) {
      this.state.set(task, this.was.get(task) ?? '');
      this.by.set(task, '');
    }
    let first: string = '';
    for (const who of [role, '*']) {
      const rs = this.rows.get(`${who}:${event}`);
      if (!rs) continue;
      for (const [j, r] of rs.entries()) {
        if (r.from === '*' || r.from.includes(cur as TaskState)) {
          if (r.to !== '=') this.move(task, r.to, event);
          return '';
        }
        if (j === 0) first = r.to;
      }
    }
    if (first !== '' && first !== '=') this.move(task, first, event); // follow what happened, so one defect is reported once
    return 'illegal';
  }

  private move(task: string, to: string, event: string): void {
    this.state.set(task, to);
    if (event !== 'DISPATCH') this.by.set(task, '');
  }
}

// The moves of the table as a Mermaid diagram (README).
export function diagram(table: readonly Row[] = TASK_TABLE): string {
  const out = ['stateDiagram-v2', '  [*] --> new'];
  for (const r of table) {
    if (r.to === '=') continue;
    const label = r.role === '*' ? `any ${r.event}` : `${r.role} ${r.event}`;
    const froms = r.from === '*' ? ['*'] : r.from;
    for (const f of froms) out.push(`  ${f} --> ${r.to}: ${label}${r.guard ? ` [${r.guard}]` : ''}`);
  }
  out.push('  merged --> [*]');
  return out.join('\n') + '\n';
}
