// Differential test: `squad-ts state ...` answers as `bin/squad state ...` does, on the same repository and log.
// Compared: exit code and stdout; stderr when squad itself dies (exit 1). Where bash prints in awk's hash order
// (the holders, the reviewer lines, the COUNT lines), the two are compared as sorted sets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateLog } from './gen.ts';

const here = dirname(fileURLToPath(import.meta.url));
const BASH = join(here, '../../bin/squad');
const TS = join(here, '../dist/squad-ts.mjs');
const FIXTURES = join(here, '../../test/fixtures');
const LOGS = Number(process.env.DIFF_LOGS ?? 200);

const CONF = `# synthetic team
seat lead claude lead
seat dev-a claude dev
seat dev-b codex dev
seat rev claude reviewer dev-a,dev-b
seat tester claude tester
seat observer claude observer
`;

function repo(conf: string | null, log: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-'));
  spawnSync('git', ['init', '-q', dir]);
  mkdirSync(join(dir, '.team'));
  if (conf !== null) writeFileSync(join(dir, '.team/team.conf'), conf);
  if (log !== null) writeFileSync(join(dir, '.team/events.log'), log);
  return dir;
}

type Run = { code: number | null; out: string; err: string };
function run(cmd: string[], cwd: string): Run {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function normalize(args: string[], out: string): string {
  if (args[0] === '--check') {
    const lines = out.split('\n');
    return [...lines.filter((l) => !l.startsWith('COUNT ')), ...lines.filter((l) => l.startsWith('COUNT ')).sort()].join('\n');
  }
  if (args[0] === '--diagram' || args[0] === '--seats') return out;
  const lines = out.split('\n').map((l) => (l.startsWith('holders') ? ['holders', ...l.slice(7).split(' ').filter(Boolean).sort()].join(' ') : l));
  return [...lines.filter((l) => !l.startsWith('reviewer ')), ...lines.filter((l) => l.startsWith('reviewer ')).sort()].join('\n');
}

function same(cwd: string, args: string[], label: string): void {
  const b = run([BASH, 'state', ...args], cwd);
  const t = run([process.execPath, TS, 'state', ...args], cwd);
  const where = `${label}: state ${args.join(' ')}`;
  assert.equal(t.code, b.code, `${where}: exit code\nbash stderr: ${b.err}\nts stderr: ${t.err}`);
  assert.equal(normalize(args, t.out), normalize(args, b.out), `${where}: stdout`);
  if (b.code === 1) assert.equal(t.err, b.err, `${where}: stderr`);
}

test('the fixture logs and the edge log: every task, --check, --diagram', () => {
  for (const f of ['ledger.log', 'metrics.log', join(here, 'fixtures/edge.log')]) {
    const log = readFileSync(f.startsWith('/') ? f : join(FIXTURES, f), 'utf8');
    const dir = repo(CONF, log);
    const tasks = new Set(log.split('\n').map((l) => l.trim().split(/[ \t]+/)).map((x) => (/^\d{4}-/.test(x[0] ?? '') ? x[3] : x[2])).filter((k): k is string => !!k && /^T-/.test(k)));
    same(dir, ['--check'], f);
    same(dir, ['--check', f.startsWith('/') ? f : join(FIXTURES, f)], f);
    same(dir, ['--diagram'], f);
    for (const t of tasks) same(dir, [t], f);
    rmSync(dir, { recursive: true });
  }
});

test(`${LOGS} generated logs: --check and each task`, () => {
  for (let seed = 1; seed <= LOGS; seed++) {
    const { log, tasks } = generateLog(seed);
    const dir = repo(CONF, log);
    same(dir, ['--check'], `seed ${seed}`);
    for (const t of [...tasks, 'T-404']) same(dir, [t], `seed ${seed}`);
    rmSync(dir, { recursive: true });
  }
});

test('no log yet, and refusals: usage, task id, config, repository', () => {
  const dir = repo(CONF, null);
  same(dir, ['T-1'], 'no log');
  same(dir, ['--seats'], 'no log');
  for (const args of [[], ['a', 'b'], ['T-1', 'x', 'y'], ['bad id'], ['-x'], ['.T']]) same(dir, args, 'usage');
  rmSync(dir, { recursive: true });
  const bad: [string, string | null][] = [
    ['missing', null],
    ['two leads', CONF + 'seat lead2 claude lead\n'],
    ['no lead', 'seat dev-a claude dev\n'],
    ['unknown keyword', CONF + 'colour blue\n'],
    ['bad seat name', CONF + 'seat Dev claude dev\n'],
    ['bad role', CONF + 'seat dev-c claude boss\n'],
    ['twice', CONF + 'seat dev-a claude dev\n'],
    ['reviewer of no dev', CONF + 'seat rev2 claude reviewer tester\n'],
    ['reviewer without devs', CONF + 'seat rev2 claude reviewer\n'],
    ['short seat', CONF + 'seat x claude\n'],
    ['rounds', CONF + 'rounds 0\n'],
    ['flake', CONF + 'flake_rerun 2\n'],
    ['seat_mcp', CONF + 'seat_mcp none nobody\n'],
    ['done_check', CONF + 'done_check yarn a && b\n'],
    ['comment and blank', '# x\n\n' + CONF + 'base   main # comment\n'],
  ];
  for (const [label, conf] of bad) {
    const d = repo(conf, 'x');
    same(d, ['--diagram'], label);
    rmSync(d, { recursive: true });
  }
  const outside = mkdtempSync(join(tmpdir(), 'sqts-nogit-'));
  same(outside, ['--diagram'], 'not a repository');
  rmSync(outside, { recursive: true });
});
