// Differential test of squad heavy (ticket 048e): bash's `cmd_heavy` and `squad-ts heavy` on two copies of the same
// team, each with its own heavy folder (SQUAD_HEAVY_DIR). The lock, the queue and its stale entries, a run's output and
// exit code, the time limit, the hung check, --sample, a batch with the flake rule, a dev's snapshot and a candidate's
// receipt. Compared: exit, stdout, stderr, the new events and the files of the heavy folder and the team (a pid, a
// commit, a clock time and an epoch are left out).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heavyNext } from '../src/core/heavy.ts';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nflake_rerun 1\n';
const nowS = (): number => Math.floor(Date.now() / 1000);
const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

let t0 = 0;
const norm = (s: string, live: string[]): string => {
  let x = s.replace(/(cafÃ©-)?sqts-[A-Za-z0-9]{6}/g, 'REPO').replace(/build=[0-9a-f]{64}/g, 'build=SHA256').replace(/\b[0-9a-f]{40}\b/g, 'SHA').replace(/@[0-9a-f]{7}\b/g, '@SHA7').replace(/\b[0-9]{2}:[0-9]{2}\b/g, 'HH:MM')
    .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2} HH:MM:[0-9]{2}/g, 'DATE')
    .replace(/\b1[0-9]{9}\b/g, (e) => (Math.abs(Number(e) - t0) < 3 * 86400 ? 'EPOCH' : e));
  for (const p of live) x = x.split(p).join('LIVE');
  return x.replace(/^(heavy\/|)(queue\/[^:]*: 060) [^\n]+/, '$1$2 START').replace(/waited=[0-9]+s/g, 'waited=Ns').replace(/(run|stopped|checks)\.[0-9]+/g, '$1.PID').replace(/-[0-9]+-(dev-a|lead|tester|dev-b)@/g, '-PID-$1@').replace(/:[0-9]+:EPOCH/g, ':PID:EPOCH');
};
function walk(root: string, live: string[], d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    if (r === '.git' || r === 'events.log' || r === '.runtime' || r === '.lock.db' || r.startsWith('.lock')) return [];
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [norm(`${r} -> ${readlinkSync(join(root, r))}`, live)];
    if (st.isDirectory()) return [`${norm(r, live)}/`, ...walk(root, live, r)];
    return [norm(`${r}: ${readFileSync(join(root, r), 'latin1')}`, live)];
  }).sort();
}

interface Case { args: (r: Ctx) => string[]; prefix?: string; env?: Record<string, string>; setup?: (r: Ctx) => void; live?: () => string[] }
interface Ctx { repo: string; heavy: string; live: string[] }
interface Out { code: number | null; out: string; err: string; events: string[]; files: string[] }

const gitc = (dir: string, ...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
function worktree(repo: string, name: string, file = 'a.txt'): string {
  if (gitc(repo, 'rev-parse', '--verify', '-q', 'HEAD').status !== 0) gitc(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const wt = `${repo}-team/${name}`;
  gitc(repo, 'worktree', 'add', '-q', '-b', `b-${name}`, wt);
  writeFileSync(join(wt, file), 'x\n'); gitc(wt, 'add', '.'); gitc(wt, 'commit', '-q', '-m', name);
  return wt;
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  t0 = nowS();
  const repo = teamRepo(c.env?.CONF ?? CONF, '', c.prefix);
  const heavy = join(repo, '..', `${repo.split('/').pop()}-heavy`);
  const live = c.live?.() ?? [];
  const ctx: Ctx = { repo, heavy, live };
  try {
    mkdirSync(heavy);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    c.setup?.(ctx);
    const args = c.args(ctx);
    const e = { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1', SQUAD_STOP_GRACE: '1', SQUAD_WATCH_TICK: '1', ...c.env };
    delete (e as Record<string, unknown>).CONF;
    const r = cmd === 'bash'
      ? spawnSync('bash', [driver(`cmd_heavy ${args.map((a) => q(Buffer.from(a, 'utf8').toString('latin1'))).join(' ')}\n`)], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, 'heavy', ...args], { cwd: repo, encoding: 'latin1', env: e });
    const lines = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const files = [...walk(heavy, live).map((f) => `heavy/${f}`), ...walk(join(repo, '.team'), live), ...walk(`${repo}-team`, live).map((f) => `team/${f}`)]
      .filter((f) => !/^team\/[^/]+\/\.git|\.git: /.test(f));
    // bash's own shell errors (its script and line) are not squad's messages: squad-ts prints none (048b, known limit)
    const own = (x: string): string => x.split('\n').filter((l) => !/\/bin\/squad-lib: line [0-9]+: /.test(l)).join('\n');
    return { code: r.status, out: norm(r.stdout, live), err: norm(own(r.stderr), live), events: lines.map((l) => norm(l.slice(20), live)), files };
  } finally { for (const d of [repo, heavy, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
}

// a process that ends by itself after <s> seconds, not a child of this test (its exit is not held as a zombie)
const sleeper = (s: number): string => spawnSync('sh', ['-c', `sleep ${s} >/dev/null 2>&1 & echo $!`], { encoding: 'utf8' }).stdout.trim();

const NO_PS = mkdtempSync(join(tmpdir(), 'no-ps-')); writeFileSync(join(NO_PS, 'ps'), '#!/bin/sh\nexit 1\n', { mode: 0o755 }); // a sandbox without ps
process.on('exit', () => rmSync(NO_PS, { recursive: true, force: true }));

// the start of a process as squad heavy writes it: on Linux the ticks since the boot and the boot's id, else the time of ps
const born = (pid: string): string => (existsSync(`/proc/${pid}/stat`)
  ? `${readFileSync(`/proc/${pid}/stat`, 'latin1').replace(/^[\s\S]*\) /, '').split(' ')[19]}-${readFileSync('/proc/sys/kernel/random/boot_id', 'latin1').trim()}`
  : spawnSync('ps', ['-o', 'lstart=', '-p', pid], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' } }).stdout.replace(/ +/g, ' ').trim());

test('squad heavy: squad-ts does what bash does', () => {
  const lock = (h: string, val: string, cmd = '@abc1234 (20 min): npm test\n'): void => { symlinkSync(val, join(h, 'lock')); writeFileSync(join(h, 'lock.cmd'), cmd); };
  const cases: Record<string, Case> = {
    'status: free': { args: () => ['--status'] },
    'status: held, two waiting': { args: () => ['--status'], setup: (r) => { lock(r.heavy, `dev-b@x:1:${nowS() - 60}:1200`); mkdirSync(join(r.heavy, 'queue')); writeFileSync(join(r.heavy, 'queue/000000000002-1-lead@x'), ''); writeFileSync(join(r.heavy, 'queue/0000000000001-1-tester@x'), ''); } },
    'status: the waiting runs in the order they start (061)': { args: () => ['--status'], live: () => [sleeper(12)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); for (const [n, age] of [['000000000001', 0], ['000000000002', 1000], ['0000000000003', 0]] as const) { const f = join(r.heavy, `queue/${n}-${r.live[0]}-w${Number(n)}@x`); writeFileSync(f, `060 ${born(r.live[0]!)}\n`); utimesSync(f, nowS() - age, nowS() - age); } } },
    'an exit code hidden by echo: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false >x.log 2>&1; echo EXIT=$?'] },
    'an exit code of a pipe hidden by echo: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false | tail -3; echo s=${PIPESTATUS[0]}; tail -1 x.log'] },
    'a batch with a hidden exit code: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), 'true\nfalse; echo rc=$?\n') },
    'an exit code that is echoed and kept: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '(exit 3); rc=$?; echo rc=$rc; exit $rc'] },
    'an echo of $? before an exit: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'true; echo rc=$?; exit 4'] },
    'an echo of $? in a run that is only a report: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "exit=$? (report only)"; true'] },
    'the time limit is named (061)': { args: () => ['lead', 'T-1', '--', 'sleep', '30'], env: { SQUAD_HEAVY_LIMIT_SECONDS: '2' } },
    'usage: nothing': { args: () => [] },
    'usage: a seat only': { args: () => ['lead'] },
    'usage: an unknown option': { args: () => ['lead', 'T-1', '--bogus', '--', 'true'] },
    'usage: a wrong limit': { args: () => ['lead', '--limit', '0', '--', 'true'] },
    'usage: a batch that is no file': { args: () => ['lead', '--batch', 'nofile'] },
    'usage: two tasks': { args: () => ['lead', 'T-1', 'T-2', '--', 'true'] },
    'usage: a wrong task id': { args: () => ['lead', 'bad id', '--', 'true'] },
    'usage: no command': { args: () => ['lead', '--'] },
    'an unknown seat': { args: () => ['nobody', '--', 'true'] },
    'a run: its output, its exit code': { args: () => ['lead', 'T-1', '--', 'sh', '-c', 'echo out; echo err >&2; exit 3'] },
    'a non-ASCII argument': { args: () => ['lead', '--', 'printf', '%s\n', 'café'] },
    'a batch with a non-ASCII step': { args: (r) => ['lead', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), "printf '%s\\n' café\n") },
    "a dev's run, the repository under a non-ASCII path": { prefix: 'café-sqts-', args: () => ['dev-a', 'T-1', '--', 'sh', '-c', 'pwd; ls'], setup: (r) => { worktree(r.repo, 'dev-a'); } },
    'a command that does not exist': { args: () => ['lead', '--', 'no-such-command-x'] },
    'the time limit': { args: () => ['lead', '--', 'sleep', '30'], env: { SQUAD_HEAVY_LIMIT_SECONDS: '2' } },
    'hung: no output, no CPU': { args: () => ['lead', '--', 'sleep', '30'], env: { SQUAD_SILENT_SECONDS: '3' } },
    'a lock whose owner is gone': { args: () => ['lead', '--', 'true'], setup: (r) => lock(r.heavy, `dev-b@x:999999:${nowS() - 60}:1200`) },
    'a lock over its time': { args: () => ['lead', '--', 'true'], live: () => [sleeper(60)], setup: (r) => { lock(r.heavy, `dev-b@x:${r.live[0]}:${nowS() - 2000}:60`); writeFileSync(join(r.heavy, 'lock.pgid'), '999999 x\n'); } },
    'a waiter, then the lock is free': { args: () => ['lead', 'T-1', '--', 'echo', 'ran'], live: () => [sleeper(6)], setup: (r) => lock(r.heavy, `dev-b@x:${r.live[0]}:${nowS()}:1200`) },
    'the tester goes before an earlier waiter': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(6)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); writeFileSync(join(r.heavy, `queue/000000000000-${r.live[0]}-lead@x`), ''); } },
    'the tester waits for a dev that has waited 15 minutes (060)': { args: () => ['tester', '--', 'echo', 'second'], live: () => [sleeper(12)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, `060 ${born(r.live[0]!)}\n`); utimesSync(f, nowS() - 1000, nowS() - 1000); } },
    'the tester does not wait for a dev that has waited less (060)': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, `060 ${born(r.live[0]!)}\n`); utimesSync(f, nowS() - 865, nowS() - 865); } },
    'the tester does not wait for a file with no start, which can be a dead waiter\'s (060)': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, '060 \n'); utimesSync(f, nowS() - 1000, nowS() - 1000); } },
    'the tester does not wait for a waiter of an older squad (060)': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, ''); utimesSync(f, nowS() - 1000, nowS() - 1000); } },
    'a queue file whose pid is used by another process (another start time) is cleared (060)': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, '060 Thu Jan  1 00:00:00 1970\n'); utimesSync(f, nowS() - 1000, nowS() - 1000); } },
    'no way to read the start of a process: the run says that the 15 minutes do not count for it (060)': { args: () => ['lead', 'T-1', '--', 'echo', 'ran'], env: { PATH: `${NO_PS}:${process.env.PATH}` } },
    'a waiter whose process is gone is cleared': { args: () => ['lead', '--', 'true'], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); writeFileSync(join(r.heavy, 'queue/000000000001-999999-dev-b@x'), ''); } },
    '--sample': { args: () => ['lead', 'T-7', '--sample', '--', 'echo', 'shard={shard}', '$SQUAD_SHARD'] },
    '--sample without {shard}': { args: () => ['lead', 'T-7', '--sample', '--', 'echo', 'all'] },
    '{shard} without --sample': { args: () => ['lead', '--', 'echo', '{shard}'] },
    'a batch: a flaky step runs once more': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), '# the checks\necho one\n\ntest -f m || { touch m; exit 1; }\necho three\n') },
    'a batch: a step that fails twice': { args: (r) => ['lead', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), 'exit 4\necho two\n') },
    'a batch with no command': { args: (r) => ['lead', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), '# none\n') },
    "a dev's run in its snapshot": { args: () => ['dev-a', 'T-1', '--', 'sh', '-c', 'pwd; ls'], setup: (r) => { worktree(r.repo, 'dev-a'); } },
    "a dev's worktree with a change": { args: () => ['dev-a', '--', 'true'], setup: (r) => { const wt = worktree(r.repo, 'dev-a'); writeFileSync(join(wt, 'a.txt'), 'y\n'); writeFileSync(join(wt, 'new.txt'), 'n\n'); } },
    "a dev's run with --limit": { args: () => ['dev-a', '--limit', '5', '--', 'true'] },
    "a dev with no worktree": { args: () => ['dev-a', '--', 'true'] },
    "a candidate's run: its receipt": {
      args: (r) => ['tester', 'CANDIDATE-1', '--batch', join(r.repo, '.team/tasks/CANDIDATE-1.checks')],
      setup: (r) => {
        const wt = worktree(r.repo, 'tester');
        const sha = gitc(wt, 'rev-parse', 'HEAD').stdout.trim();
        mkdirSync(join(r.repo, '.team/tasks')); mkdirSync(join(r.repo, '.team/candidates'));
        const checks = 'echo a\nexit 2\n';
        writeFileSync(join(r.repo, '.team/tasks/CANDIDATE-1.checks'), checks);
        writeFileSync(join(r.repo, '.team/candidates/CANDIDATE-1'), `sha=${sha}\nchecks=${createHash('sha256').update(checks).digest('hex')}\n`);
      },
    },
    "a candidate's run that changes the worktree: no receipt": {
      args: (r) => ['tester', 'CANDIDATE-1', '--batch', join(r.repo, '.team/tasks/CANDIDATE-1.checks')],
      setup: (r) => {
        const sha = gitc(worktree(r.repo, 'tester'), 'rev-parse', 'HEAD').stdout.trim(), checks = 'echo changed >>a.txt\ngit checkout -q a.txt\n';
        mkdirSync(join(r.repo, '.team/tasks')); mkdirSync(join(r.repo, '.team/candidates'));
        writeFileSync(join(r.repo, '.team/tasks/CANDIDATE-1.checks'), checks);
        writeFileSync(join(r.repo, '.team/candidates/CANDIDATE-1'), `sha=${sha}\nchecks=${createHash('sha256').update(checks).digest('hex')}\n`);
      },
    },
    "a candidate's run with another check list": {
      args: (r) => ['tester', 'CANDIDATE-1', '--batch', join(r.repo, 'other')],
      setup: (r) => { worktree(r.repo, 'tester'); mkdirSync(join(r.repo, '.team/candidates')); writeFileSync(join(r.repo, '.team/candidates/CANDIDATE-1'), 'sha=x\nchecks=y\n'); writeFileSync(join(r.repo, 'other'), 'true\n'); },
    },
  };
  let runs = 0;
  const chosen = Object.entries(cases).filter(([n]) => n.includes(process.env.ONLY ?? '')); // ONLY: a part of the case names, to run fewer
  assert.ok(chosen.length > 0, `no case name holds ONLY=${process.env.ONLY}`);
  for (const [name, c] of chosen) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit\n${t.err}\n---\n${b.err}`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    assert.deepEqual(t.files, b.files, `${name}: files`);
    if (name.includes('no receipt')) { assert.match(t.err, /no receipt for CANDIDATE-1/, t.err); assert.notEqual(t.code, 0); }
    if (name.startsWith('status: the waiting runs in the order')) assert.match(b.out, /^queue: w2@x w3@x w1@x$/m, name);
    if (name.endsWith(': refused (061)')) { assert.equal(b.code, 1, name); assert.match(b.err, /would count as passed/, name); assert.deepEqual(b.events, [], name); }
    if (name === 'an exit code that is echoed and kept: runs (061)') assert.equal(b.code, 3, name);
    if (name === 'an echo of $? before an exit: runs (061)') assert.equal(b.code, 4, name);
    if (name.includes('only a report')) assert.equal(b.code, 0, name);
    if (name === 'the time limit is named (061)') assert.ok(b.events.some((e) => / HEAVY_END rc=124 .* stopped=limit$/.test(e)), `${name}: ${b.events.join(' | ')}`);
    if (name.startsWith('no way to read')) assert.equal(/cannot read when this process started/.test(b.out), !existsSync('/proc/self/stat'), `${name}: ${b.out}`);
    if (name.endsWith('(060)')) { // beyond parity: what the lane really did; the tester must wait only for a due, live, new-squad dev
      const waited = b.events.some((e) => e.includes('HEAVY_WAIT')), started = b.events.some((e) => e.includes('HEAVY_START')), ended = b.events.some((e) => e.includes('HEAVY_END rc=0'));
      assert.equal(b.code, 0, name);
      assert.ok(started && ended, `${name}: the run started and ended with rc=0 (${b.events.join(' | ')})`);
      assert.equal(waited, name.includes('waits for a dev that has waited 15 minutes'), `${name}: HEAVY_WAIT only where the tester must wait for a due dev`);
    }
    runs += b.events.filter((x) => x.includes('HEAVY_END')).length;
  }
  if (!process.env.ONLY) assert.ok(runs >= 10, `bash ran ${runs} steps in these cases`); // the full run is not empty
});

// The stale cleanup stops the run's group when its leader is the recorded one: the start time from ps has spaces
test('a stale lock whose run still lives: its group is stopped, as in bash', () => {
  const alive = (pid: string): boolean => /^[^Z]/.test(spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).stdout.trim()); // a zombie has ended
  for (const who of ['bash', 'ts'] as const) {
    let leader = '';
    try {
      const o = run(who, { args: () => ['lead', '--', 'true'], setup: (r) => {
        const c = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' }); c.unref(); leader = String(c.pid); // a group of its own, as a run's
        const start = spawnSync('ps', ['-o', 'lstart=', '-p', leader], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' } }).stdout.replace(/ +/g, ' ').trim();
        assert.match(start, / /);
        symlinkSync(`dev-b@x:999999:${nowS() - 60}:1200`, join(r.heavy, 'lock')); writeFileSync(join(r.heavy, 'lock.cmd'), '@abc1234 (20 min): npm test\n');
        writeFileSync(join(r.heavy, 'lock.pgid'), `${leader} ${start}\n`);
      } });
      assert.equal(alive(leader), false, `${who}: the run's group was stopped (exit ${o.code}: ${o.out}${o.err}${o.events.join('\n')})`);
    } finally { if (leader !== '') spawnSync('kill', ['-9', leader]); }
  }
});

test('heavyNext: the order of the waiting runs (060)', () => {
  const dev = '000000000005-1-dev-a@x', dev2 = '000000000012-1-dev-b@x', early = '0000000000003-1-tester@x', later = '0000000000009-1-tester@x';
  const next = (names: string[], late: string[]): string => heavyNext([...names].sort(), (n) => (late.includes(n) ? 900 : 899));
  assert.equal(next([dev, dev2, later], []), later);
  assert.equal(next([dev, dev2], []), dev);
  assert.equal(next([dev, dev2, later], [dev2]), dev2);
  assert.equal(next([dev, dev2, later], [dev, dev2, later]), dev);
  assert.equal(next([dev, dev2, early], [dev, dev2, early]), early);
});

// Every case above writes the other waiter's file by hand: this one reads the file squad-ts writes for itself
test('squad-ts marks its own queue file with 060, so that a dev of it can be late (060)', () => {
  const repo = teamRepo(CONF, ''), heavy = join(repo, '..', `${repo.split('/').pop()}-heavy`);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    mkdirSync(heavy); symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    symlinkSync(`dev-b@x:${sleeper(20)}:${nowS()}:1200`, join(heavy, 'lock')); writeFileSync(join(heavy, 'lock.cmd'), '@abc1234 (20 min): npm test\n');
    child = spawn('node', [TS, 'heavy', 'lead', '--', 'true'], { cwd: repo, stdio: 'ignore', env: { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1' } });
    let text = ''; // the file is created, then written: wait for its text, not only for its name
    for (let i = 0; i < 100 && text === ''; i++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      const f = existsSync(join(heavy, 'queue')) ? (readdirSync(join(heavy, 'queue'))[0] ?? '') : '';
      text = f === '' ? '' : readFileSync(join(heavy, 'queue', f), 'utf8');
    }
assert.equal(text, `060 ${born(String(child.pid))}\n`, 'squad-ts joined the queue with its marker and the start of its process');
    assert.ok(born(String(child.pid)).length > 8);
  } finally {
    child?.kill('SIGKILL');
    for (const d of [repo, heavy, `${repo}-team`]) rmSync(d, { recursive: true, force: true });
  }
});

// The cases above have the tester run and another waiter by hand: here squad-ts itself is the one that has waited too long
test('a squad-ts run that has waited 15 minutes starts before a tester that waits (060)', () => {
  const repo = teamRepo(CONF, ''), heavy = join(repo, '..', `${repo.split('/').pop()}-heavy`), q = join(heavy, 'queue');
  const log = (): string => readFileSync(join(repo, '.team/events.log'), 'latin1'), pause = (): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); };
  let child: ReturnType<typeof spawn> | undefined;
  try {
    mkdirSync(heavy); symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const tester = sleeper(60);
    symlinkSync(`dev-b@x:${tester}:${nowS()}:1200`, join(heavy, 'lock')); writeFileSync(join(heavy, 'lock.cmd'), '@abc1234 (20 min): npm test\n');
    child = spawn('node', [TS, 'heavy', 'lead', 'T-1', '--', 'true'], { cwd: repo, stdio: 'ignore', env: { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1' } });
    for (let i = 0; i < 200 && !/ lead T-1 HEAVY_WAIT /.test(log()); i++) pause();
    const mine = readdirSync(q)[0]!, other = join(q, `0000000000000-${tester}-tester@x`);
    writeFileSync(other, `060 ${born(tester)}\n`); // it came first and is a tester, but has not waited 15 minutes
    utimesSync(join(q, mine), nowS() - 1000, nowS() - 1000);
    rmSync(join(heavy, 'lock'));
    for (let i = 0; i < 200 && !/ lead T-1 HEAVY_END rc=0 /.test(log()); i++) pause();
    assert.match(log(), / lead T-1 HEAVY_END rc=0 /); assert.ok(existsSync(other), 'the tester still waits');
  } finally {
    child?.kill('SIGKILL');
    for (const d of [repo, heavy, `${repo}-team`]) rmSync(d, { recursive: true, force: true });
  }
});
