// Differential test: `squad-ts state ...` answers as `bin/squad state ...` does, on the same repository and log.
// Compared: exit code and stdout; stderr when squad itself dies (exit 1). Where bash prints in awk's hash order
// (the holders, the reviewer lines, the COUNT lines), the two are compared as sorted sets.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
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
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' } }); // bytes, not UTF-8: a changed byte must show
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
    if (f.endsWith('edge.log')) for (const t of ['0', '00']) same(dir, [t], f); // awk: an unset value equals a task id that reads as 0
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
    ...['heavy_silent_minutes 1000', 'lead_clear_tokens x', 'lead_clear_tokens 10000000', 'idle_minutes x', 'heavy_timeout 0', 'heavy_timeout_dev 1000', 'stall_minutes', 'observe_minutes 01',
      'verify_hook yes', 'upgrade 1', 'notify_os', 'seat_restart maybe', 'owner none', 'sample_percent 100', 'owner_name',
      'stall_alert_minutes 0', 'notice_redeliver_minutes x', 'notice_owner_minutes 1000', 'owner_reminder_hours',
      'plan maybe', 'done_check', "done_check yarn 'x'", 'done_check a;b', 'done_check a | b', 'seat_mcp some', 'seat_mcp none Dev',
      'nightly_workflow a/b.yml', 'consult', 'session a b', 'round_limit 100', 'escalate_model x', 'seat_mcp none dev-a',
      'seat rev2 claude reviewer dev-a,', 'seat rev2 claude reviewer dev-a,,dev-b', 'seat_mcp inherit', 'seat_mcp none', 'done_check  yarn   knip', 'heavy_silent_minutes 0', 'name x', 'step 1'].map(
      (line): [string, string] => [line, CONF + line + '\n']),
  ];
  for (const [label, conf] of bad) {
    const d = repo(conf, 'x');
    same(d, ['--diagram'], label);
    rmSync(d, { recursive: true });
  }
  // files that cannot be read: bash's own message names its script line, so only the exit code is compared
  const locked = repo(CONF, 'x');
  chmodSync(join(locked, '.team/team.conf'), 0o000);
  const lockedTs = run([process.execPath, TS, 'state', '--diagram'], locked);
  assert.equal(lockedTs.code, run([BASH, 'state', '--diagram'], locked).code, 'team.conf mode 000: exit code');
  assert.match(lockedTs.err, /^squad: cannot read .*team\.conf\.\n$/, 'team.conf mode 000: one squad line, no stack trace');
  chmodSync(join(locked, '.team/team.conf'), 0o644);
  rmSync(join(locked, '.team/events.log'));
  mkdirSync(join(locked, '.team/events.log'));
  same(locked, ['T-1'], 'events.log is a folder');
  rmSync(locked, { recursive: true });
  const outside = mkdtempSync(join(tmpdir(), 'sqts-nogit-'));
  same(outside, ['--diagram'], 'not a repository');
  rmSync(outside, { recursive: true });
});

test('bytes, standard input and seat states', () => {
  // a line that is not UTF-8, and a NUL byte in team.conf, pass through as bash passes them
  const dir = repo(CONF + 'rounds 1\0\n', null);
  writeFileSync(join(dir, '.team/events.log'), Buffer.from('2026-01-01 00:00:00 dev-a T-1 DISPATCH round=\xff\n2026-01-01 00:00:01 dev-a T-1 B\xe9AD\n', 'latin1'));
  same(dir, ['T-1'], 'bytes');
  same(dir, ['--check'], 'bytes');
  // awk's operands: "-" and name=value read standard input
  for (const op of ['-', 'x=y']) {
    const input = '2026-01-01 00:00:00 dev-a T-1 BOGUS\n2026-01-01 00:00:01 dev-a T-2 DONE\n';
    const b = spawnSync(BASH, ['state', '--check', op], { cwd: dir, input, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' } });
    const t = spawnSync(process.execPath, [TS, 'state', '--check', op], { cwd: dir, input, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(t.status, b.status, `--check ${op}: exit code`);
    assert.equal(normalize(['--check'], t.stdout), normalize(['--check'], b.stdout), `--check ${op}: stdout`);
  }
  // seat states: a time, a time in octal (bash reads a leading 0 so), no time, a bad line. Each age is at least 20 s
  // from the next minute, so the second or two between the two runs cannot change a row
  const now = Math.floor(Date.now() / 1000);
  mkdirSync(join(dir, '.team/seats'));
  const states: Record<string, string> = { 'dev-a': `working ${now - 7300}\n`, 'dev-b': `idle 0${(now - 1830).toString(8)}\n`, rev: `  blocked\t${now - 1800}  \n`, tester: 'idle\n', observer: 'garbage x y\n' };
  for (const [s, v] of Object.entries(states)) writeFileSync(join(dir, `.team/seats/${s}.state`), v);
  same(dir, ['--seats'], 'seats');
  writeFileSync(join(dir, '.team/seats/dev-b.state'), 'idle 08\n');
  // bash prints the seats before it, then stops (its message names its script line: stderr is not compared)
  const bad = run([BASH, 'state', '--seats'], dir), badTs = run([process.execPath, TS, 'state', '--seats'], dir);
  assert.equal(badTs.code, bad.code, '--seats with 08: exit code');
  assert.equal(badTs.out, bad.out, '--seats with 08: the rows before it');
  rmSync(dir, { recursive: true });
});
