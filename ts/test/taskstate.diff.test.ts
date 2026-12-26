// Differential test of the dispatch's view of a task: bash's `task_state <task> <seat> <line> <contract>` (the fields
// that dispatch_free and request_withdrawn read: sending, gone, sent) against the core's taskState, on the same logs.
// bash has no command that prints it, so the test sources bin/squad without its command switch and calls the function.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { generateLog, rng } from './gen.ts';
import { EDGE, FIXTURES, answers, driver } from './bashlib.ts';
import { parseLog } from '../src/core/codec.ts';
import { parseConf } from '../src/core/conf.ts';
import { taskState } from '../src/core/project.ts';

const LOGS = Number(process.env.DIFF_LOGS ?? 200);

const CONF = `seat lead claude lead
seat dev-a claude dev
seat dev-b codex dev
seat rev claude reviewer dev-a,dev-b
seat tester claude tester
seat observer claude observer
`;
const SEATS = ['dev-a', 'dev-b', 'rev', 'tester', 'lead', 'ghost'];

const DRIVE = driver('while read -r t s n c; do task_state "$t" "$s" "$n" "$c"; echo "@@END"; done\n');

type Query = readonly [task: string, seat: string, n0: number, con: 0 | 1];

// awk prints holders, reviewer and sending lines in hash order: compared as sets
function normalize(out: string): string {
  const lines = out.split('\n').map((l) => (l.startsWith('holders') ? ['holders', ...l.slice(7).split(' ').filter(Boolean).sort()].join(' ') : l));
  const unordered = (l: string): boolean => l.startsWith('reviewer ') || l.startsWith('sending ');
  return [...lines.filter((l) => !unordered(l)), ...lines.filter(unordered).sort()].join('\n');
}

function compare(log: string, queries: readonly Query[], label: string): void {
  const team = parseConf(CONF);
  assert.ok(team.ok);
  const lines = parseLog(log);
  const bash = answers(DRIVE, CONF, log, queries.map((q) => q.join(' ')));
  queries.forEach((q, i) => {
    const ts = taskState(lines, team.team, q[0], { seat: q[1], since: q[2], contract: q[3] });
    assert.equal(normalize(ts), normalize(bash[i]!), `${label}: task_state ${q.join(' ')}`);
  });
}

function queriesFor(tasks: readonly string[], size: number, seed: number): Query[] {
  const r = rng(seed);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const out: Query[] = [];
  for (const t of tasks) for (const s of SEATS) out.push([t, s, Math.floor(r() * size), r() < 0.3 ? 1 : 0]);
  for (let i = 0; i < 6; i++) out.push([pick(tasks), pick(SEATS), pick([0, size, size + 5]), pick([0, 1] as const)]);
  return out;
}

test('the fixtures and the edge log: task_state with a seat answers as bash', () => {
  const files = [...readdirSync(FIXTURES).filter((f) => f.endsWith('.log')).map((f) => join(FIXTURES, f)), EDGE];
  for (const f of files) {
    const log = readFileSync(f, 'latin1');
    const tasks = [...new Set(parseLog(log).map((l) => l.task).filter((t) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(t)))].slice(0, 8);
    compare(log, queriesFor(tasks, log.split('\n').length, 7), f);
  }
});

test(`${LOGS} generated logs: task_state with a seat answers as bash`, () => {
  for (let seed = 1; seed <= LOGS; seed++) {
    const { log, tasks } = generateLog(seed);
    compare(log, queriesFor(tasks, log.split('\n').length, seed), `seed ${seed}`);
  }
});

test('a task moved back before the move was sent: its first seat holds it when that request is lost, and not after a failed send, which cleared it (061)', () => {
  for (const [ends, holders] of [[['DISPATCH_LOST x'], 'holders dev-a'], [['DISPATCH round=1', 'DISPATCH_FAILED x'], 'holders'], [['DISPATCH round=1', 'DISPATCH_NOT_STARTED x'], 'holders']] as const) {
    const log = ['dev-a T-1 DISPATCH round=1', 'lead T-1 REASSIGNED dev-a -> dev-b', 'dev-b T-1 DISPATCH_QUEUED x', 'lead T-1 REASSIGNED dev-b -> dev-a', ...ends.map((e) => `dev-a T-1 ${e}`)].map((e) => `2026-12-01 10:00:00 ${e}\n`).join('');
    compare(log, [['T-1', 'dev-a', 0, 0]], ends.join(', '));
    assert.ok(answers(DRIVE, CONF, log, ['T-1 dev-a 0 0'])[0]!.split('\n').includes(holders), ends.join(', '));
  }
});

test('a dispatch that waits when its task is merged is not sent; one asked for after the merge is', () => {
  const log = '2026-12-01 10:00:00 lead T-1 APPROVE head=a\n2026-12-01 10:01:00 dev-a T-1 DISPATCH_QUEUED id=1 intent=queued\n2026-12-01 10:02:00 lead T-1 MERGE abc candidate=CANDIDATE-1\n';
  const team = parseConf(CONF);
  assert.ok(team.ok);
  const gone = (since: number): boolean => /^gone merged$/m.test(taskState(parseLog(log), team.team, 'T-1', { seat: 'dev-a', since, contract: 0 }));
  assert.equal(gone(1), true);
  assert.equal(gone(3), false);
  compare(log, [['T-1', 'dev-a', 1, 0], ['T-1', 'dev-a', 3, 0], ['T-1', 'tester', 1, 1]], 'merged while it waits');
});
