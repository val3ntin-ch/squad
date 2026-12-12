// The typed table is bash's TASK_TABLE, row for row: a change to one without the other fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASK_TABLE } from '../src/core/table.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('TASK_TABLE equals the table in src/task.sh', () => {
  const sh = readFileSync(join(here, '../../src/task.sh'), 'utf8');
  const body = /^TASK_TABLE='\n([\s\S]*?)\n'$/m.exec(sh)?.[1];
  assert.ok(body, 'TASK_TABLE not found in src/task.sh');
  const bash = body.split('\n').map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 3).map((c) => c.join(' '));
  const ts = TASK_TABLE.map((r) => [r.from === '*' ? '*' : r.from.join('|'), `${r.role}:${r.event}`, r.to, ...(r.guard ? [r.guard] : [])].join(' '));
  assert.deepEqual(ts, bash);
});

// The total map (048d) says what the rows say: for every move and state, the cell is the first row's answer that the
// fold of the rows gave (legal: its target; illegal: '!' and the first row's target). And the fold that reads the map
// gives the same verdicts and states as the fold of the rows (ticket 039b's), on 20,000 random sequences of events.
import { Fold, MOVES, TASK_STATES, type Row } from '../src/core/table.ts';
import { awkEq } from '../src/core/codec.ts';
import { rng } from './gen.ts';

const groups = new Map<string, Row[]>();
for (const r of TASK_TABLE) groups.set(`${r.role}:${r.event}`, [...(groups.get(`${r.role}:${r.event}`) ?? []), r]);

test('every cell of MOVES follows from the rows, and every move of the rows is in MOVES', () => {
  assert.deepEqual(Object.keys(MOVES).sort(), [...groups.keys()].sort());
  for (const [k, rs] of groups) {
    TASK_STATES.forEach((s, i) => {
      const r = rs.find((x) => x.from === '*' || x.from.includes(s));
      assert.equal(MOVES[k as keyof typeof MOVES][i], r ? r.to : `!${rs[0]!.to}`, `${k} from ${s}`);
    });
  }
});

// the fold of the rows, as it was before 048d: the oracle
class RowFold {
  readonly state = new Map<string, string>();
  private readonly rows = groups;
  private readonly known = new Set(TASK_TABLE.map((r) => r.event));
  private readonly queued = new Map<string, boolean>();
  private readonly was = new Map<string, string>();
  private readonly by = new Map<string, string>();
  step(task: string, role: string, seat: string, event: string): string {
    const cur = this.state.get(task) ?? 'new';
    if (!this.known.has(event)) return 'unknown';
    const key = `${task}\u0000${seat}`;
    if (event === 'DISPATCH_QUEUED') this.queued.set(key, true);
    else if (event === 'DISPATCH') { this.queued.set(key, false); if (role === 'dev') { this.was.set(task, cur); this.by.set(task, seat); } }
    else if ((event === 'DISPATCH_FAILED' || event === 'DISPATCH_LOST') && this.queued.get(key)) this.queued.set(key, false);
    else if ((event === 'DISPATCH_FAILED' || event === 'DISPATCH_NOT_STARTED') && awkEq(this.by.get(task), seat)) { this.state.set(task, this.was.get(task) ?? ''); this.by.set(task, ''); }
    let first = '';
    for (const who of [role, '*']) {
      const rs = this.rows.get(`${who}:${event}`);
      if (!rs) continue;
      for (const [j, r] of rs.entries()) {
        if (r.from === '*' || (r.from as readonly string[]).includes(cur)) { if (r.to !== '=') this.move(task, r.to, event); return ''; }
        if (j === 0) first = r.to;
      }
    }
    if (first !== '' && first !== '=') this.move(task, first, event);
    return 'illegal';
  }
  private move(task: string, to: string, event: string): void { this.state.set(task, to); if (event !== 'DISPATCH') this.by.set(task, ''); }
}

test('the fold of MOVES equals the fold of the rows on 20,000 random sequences', () => {
  const events = [...new Set(TASK_TABLE.map((r) => r.event)), 'NOPE', 'DONE_X'];
  const roles = ['lead', 'dev', 'reviewer', 'tester', 'observer', 'planner', 'critic', ''];
  const seats = ['lead', 'dev-a', 'dev-b', 'rev', 'qa', ''];
  const n = Number(process.env.TABLE_SEQS ?? 20_000);
  let steps = 0;
  for (let seed = 1; seed <= n; seed++) {
    const r = rng(seed); const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
    const a = new Fold(); const b = new RowFold();
    for (let i = 0, len = 5 + Math.floor(r() * 60); i < len; i++) {
      const task = pick(['T-1', 'T-2', 'T-3']); const role = pick(roles); const seat = pick(seats); const event = pick(events);
      assert.equal(a.step(task, role, seat, event), b.step(task, role, seat, event), `seed ${seed} step ${i}: ${role} ${seat} ${task} ${event}`);
      assert.deepEqual([...a.state], [...b.state], `seed ${seed} step ${i}`);
      steps++;
    }
  }
  assert.ok(steps > n * 5);
});
