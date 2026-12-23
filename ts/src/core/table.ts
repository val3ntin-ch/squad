// The task lifecycle as data (ticket 039b), the same rows as bash's TASK_TABLE, and the fold over them.
// A row: the states it applies to ('*': any), the role and event, the state it leads to ('=': unchanged), a guard.
// An event that is in no row is unknown; one whose row does not list the task's state is illegal.

import { awkEq } from './codec.ts';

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
  'SEAT_GONE', 'SEAT_STOPPED', 'SEAT_NO_OPTIONS', 'SEAT_RESTART', 'SEAT_RESTART_FAILED', 'SEAT_RESTART_STOPPED', 'SEAT_CLEARED',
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

// The table as one total map (architecture point 5): for every move and every state, the state after it. A cell is the
// state the task moves to, '=' (it stays), or '!<state>' (the table does not allow it there: the fold follows the move
// all the same, so one defect is reported once). A move missing here, or a row with a state missing, fails tsc. The
// rows above stay bash's TASK_TABLE as written (guards, the diagram); a test checks that each cell follows from them.
export type Move =
  | 'dev:DISPATCH'
  | 'dev:DONE'
  | 'dev:BLOCKED'
  | 'lead:CHANGES'
  | 'reviewer:CHANGES'
  | 'tester:FAIL'
  | 'lead:APPROVE'
  | 'lead:MERGE'
  | 'lead:MERGE_CONFLICT'
  | 'lead:WITHDRAWN'
  | 'lead:REASSIGNED'
  | '*:SENT_BACK'
  | 'tester:DISPATCH'
  | 'reviewer:DISPATCH'
  | 'lead:DISPATCH'
  | 'planner:DISPATCH'
  | 'critic:DISPATCH'
  | 'observer:DISPATCH'
  | 'tester:CONTRACT'
  | 'dev:CONTRACT_DEFERRED'
  | 'tester:PASS'
  | 'reviewer:APPROVE'
  | 'reviewer:BLOCKED'
  | 'tester:BLOCKED'
  | '*:DISPATCH_QUEUED'
  | '*:DISPATCH_FAILED'
  | '*:DISPATCH_DROPPED'
  | '*:DISPATCH_NOT_STARTED'
  | '*:DISPATCH_LOST'
  | 'lead:QUEUE_FIRST'
  | 'tester:PASS_REFUSED'
  | '*:ROUND_LIMIT'
  | '*:SEEN'
  | '*:STALLED'
  | '*:HUNG'
  | '*:FLAKE'
  | '*:SEAT_STALLED'
  | '*:SEAT_BLOCKED'
  | '*:SEAT_DEAD'
  | '*:SEAT_LOGIN'
  | '*:SEAT_GONE'
  | '*:SEAT_STOPPED'
  | '*:SEAT_NO_OPTIONS'
  | '*:SEAT_RESTART'
  | '*:SEAT_RESTART_FAILED'
  | '*:SEAT_RESTART_STOPPED'
  | '*:SEAT_CLEARED'
  | '*:HEAVY_START'
  | '*:HEAVY_END'
  | '*:HEAVY_WAIT'
  | '*:HEAVY_STALE'
  | '*:DECISION'
  | '*:DEFECT'
  | '*:ILLEGAL_TRANSITION';
export type Cell = TaskState | '=' | `!${TaskState}`;
type Cells = readonly [Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell]; // in the order of TASK_STATES

//                                new          open         blocked      changes      objected     built        approved     merged
export const MOVES: { readonly [M in Move]: Cells } = {
  'dev:DISPATCH':                ['open',      'open',      'open',      'open',      'open',      'open',      'open',      '!open'],
  'dev:DONE':                    ['!built',    'built',     'built',     'built',     'built',     'built',     'approved',  '!built'],
  'dev:BLOCKED':                 ['blocked',   'blocked',   'blocked',   'blocked',   'blocked',   'blocked',   '!blocked',  '!blocked'],
  'lead:CHANGES':                ['!changes',  '=',         '!changes',  'changes',   'changes',   'changes',   'changes',   '!changes'],
  'reviewer:CHANGES':            ['!objected', '=',         '!objected', '=',         'objected',  'objected',  'objected',  '!objected'],
  'tester:FAIL':                 ['!changes',  '!changes',  '!changes',  'changes',   'changes',   'changes',   'changes',   '!changes'],
  'lead:APPROVE':                ['!approved', '!approved', '!approved', '!approved', 'approved',  'approved',  'approved',  '!approved'],
  'lead:MERGE':                  ['!merged',   '!merged',   '!merged',   '!merged',   '!merged',   '!merged',   'merged',    '!merged'],
  'lead:MERGE_CONFLICT':         ['!approved', '!approved', '!approved', '!approved', '!approved', '!approved', 'approved',  '!approved'],
  'lead:WITHDRAWN':              ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'lead:REASSIGNED':             ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SENT_BACK':                 ['!changes',  '=',         '=',         'changes',   'changes',   'changes',   'changes',   '!changes'],
  'tester:DISPATCH':             ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'reviewer:DISPATCH':           ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'lead:DISPATCH':               ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'planner:DISPATCH':            ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'critic:DISPATCH':             ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'observer:DISPATCH':           ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'tester:CONTRACT':             ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'dev:CONTRACT_DEFERRED':       ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'tester:PASS':                 ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'reviewer:APPROVE':            ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'reviewer:BLOCKED':            ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'tester:BLOCKED':              ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:DISPATCH_QUEUED':           ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:DISPATCH_FAILED':           ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:DISPATCH_DROPPED':          ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:DISPATCH_NOT_STARTED':      ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:DISPATCH_LOST':             ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'lead:QUEUE_FIRST':            ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  'tester:PASS_REFUSED':         ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:ROUND_LIMIT':               ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEEN':                      ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:STALLED':                   ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:HUNG':                      ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:FLAKE':                     ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_STALLED':              ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_BLOCKED':              ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_DEAD':                 ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_LOGIN':                ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_GONE':                 ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_STOPPED':              ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_NO_OPTIONS':           ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_RESTART':              ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_RESTART_FAILED':       ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_RESTART_STOPPED':      ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:SEAT_CLEARED':              ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:HEAVY_START':               ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:HEAVY_END':                 ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:HEAVY_WAIT':                ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:HEAVY_STALE':               ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:DECISION':                  ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:DEFECT':                    ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
  '*:ILLEGAL_TRANSITION':        ['=',         '=',         '=',         '=',         '=',         '=',         '=',         '='],
};
const MOVE_SET: ReadonlySet<string> = new Set(Object.keys(MOVES));
const COLUMN = new Map<string, number>(TASK_STATES.map((s, i) => [s, i]));

export type Verdict = '' | 'illegal' | 'unknown';

// The fold of LEDGER_FOLD: step() moves a task's state for one event and says whether the table allows it.
export class Fold {
  readonly state = new Map<string, string>();
  private readonly known = new Set<string>(TASK_TABLE.map((r) => r.event));
  private readonly queued = new Map<string, boolean>();
  private readonly was = new Map<string, string>();
  private readonly by = new Map<string, string>();

  // tagged: the line says contract=0 or contract=1
  step(task: string, role: string, seat: string, event: string, tagged = false): Verdict {
    const cur = this.state.get(task) ?? 'new';
    if (!this.known.has(event)) return 'unknown';
    const key = `${task}\u0000${seat}`;
    // a dispatch that never ran leaves the task as it was; a copy that ended in the queue leaves the dispatch that runs
    // (an older squad wrote DISPATCH_FAILED for that too, with no contract=)
    if (event === 'DISPATCH_QUEUED') this.queued.set(key, true);
    else if (event === 'DISPATCH') {
      this.queued.set(key, false);
      if (role === 'dev') { this.was.set(task, cur); this.by.set(task, seat); }
    } else if (this.queued.get(key) && (event === 'DISPATCH_LOST' || (event === 'DISPATCH_FAILED' && !tagged))) this.queued.set(key, false);
    else if ((event === 'DISPATCH_FAILED' || event === 'DISPATCH_NOT_STARTED') && awkEq(this.by.get(task), seat)) {
      this.state.set(task, this.was.get(task) ?? '');
      this.by.set(task, '');
    }
    // the move of the seat's role, else the move of any role; a known event that neither names is not allowed and moves nothing
    const move = MOVE_SET.has(`${role}:${event}`) ? `${role}:${event}` : MOVE_SET.has(`*:${event}`) ? `*:${event}` : undefined;
    if (move === undefined) return 'illegal';
    const cells = MOVES[move as Move];
    const col = COLUMN.get(cur);
    // no state of the table (bash's empty state): only a move that every state allows is allowed; else it follows the move
    const cell: Cell = col !== undefined ? cells[col]! : cells.every((c) => c === cells[0]) ? cells[0] : `!${cells[0].replace(/^!/, '')}` as Cell;
    const ok = !cell.startsWith('!');
    const to = ok ? cell : cell.slice(1);
    if (to !== '=') this.move(task, to, event);
    return ok ? '' : 'illegal';
  }

  private move(task: string, to: string, event: string): void {
    this.state.set(task, to);
    if (event !== 'DISPATCH') this.by.set(task, '');
  }
}

// The moves of the table as a Mermaid diagram (README).
export function diagram(): string {
  const out = ['stateDiagram-v2', '  [*] --> new'];
  for (const r of TASK_TABLE) {
    if (r.to === '=') continue;
    const label = r.role === '*' ? `any ${r.event}` : `${r.role} ${r.event}`;
    const froms = r.from === '*' ? ['*'] : r.from;
    for (const f of froms) out.push(`  ${f} --> ${r.to}: ${label}${r.guard ? ` [${r.guard}]` : ''}`);
  }
  out.push('  merged --> [*]');
  return out.join('\n') + '\n';
}
