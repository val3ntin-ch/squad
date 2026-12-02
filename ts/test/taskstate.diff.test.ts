// Differential test of the dispatch's view of a task: bash's `task_state <task> <seat> <line> <contract>` (the fields
// that dispatch_free and request_withdrawn read: sending, gone, sent) against the core's taskState, on the same logs.
// bash has no command that prints it, so the test sources bin/squad without its command switch and calls the function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateLog, rng } from './gen.ts';
import { parseLog } from '../src/core/codec.ts';
import { parseConf } from '../src/core/conf.ts';
import { taskState } from '../src/core/project.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, '../../test/fixtures');
const LOGS = Number(process.env.DIFF_LOGS ?? 200);

const CONF = `seat lead claude lead
seat dev-a claude dev
seat dev-b codex dev
seat rev claude reviewer dev-a,dev-b
seat tester claude tester
seat observer claude observer
`;
const SEATS = ['dev-a', 'dev-b', 'rev', 'tester', 'lead', 'ghost'];

// bin/squad up to its command switch: the functions, and nothing run
function library(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-lib-'));
  mkdirSync(join(dir, 'bin'));
  const src = readFileSync(join(here, '../../bin/squad'), 'latin1');
  const cut = src.search(/^cmd=\$\{1:-help\}/m);
  assert.ok(cut > 0, 'bin/squad has its command switch');
  writeFileSync(join(dir, 'bin/squad-lib'), src.slice(0, cut), 'latin1');
  writeFileSync(join(dir, 'drive.sh'), `. "${dir}/bin/squad-lib"
find_repo; load_conf
while read -r t s n c; do task_state "$t" "$s" "$n" "$c"; echo "@@END"; done
`);
  return join(dir, 'drive.sh');
}
const DRIVE = library();

type Query = readonly [task: string, seat: string, n0: number, con: 0 | 1];

function bashAnswers(log: string, queries: readonly Query[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-'));
  spawnSync('git', ['init', '-q', dir]);
  mkdirSync(join(dir, '.team'));
  writeFileSync(join(dir, '.team/team.conf'), CONF);
  writeFileSync(join(dir, '.team/events.log'), log, 'latin1');
  const r = spawnSync('bash', [DRIVE], {
    cwd: dir, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' },
    input: queries.map((q) => q.join(' ')).join('\n') + '\n',
  });
  assert.equal(r.status, 0, `bash driver: ${r.stderr}`);
  const parts = r.stdout.split('@@END\n');
  parts.pop();
  return parts;
}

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
  const bash = bashAnswers(log, queries);
  assert.equal(bash.length, queries.length, `${label}: one answer per query`);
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
  const files = [...readdirSync(FIXTURES).filter((f) => f.endsWith('.log')).map((f) => join(FIXTURES, f)), join(here, 'fixtures/edge.log')];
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
