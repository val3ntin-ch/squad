// Differences from bash that the last review of the whole branch found (23 Dec 2026).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lutimesSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLog } from '../src/core/codec.ts';
import { localHooks, seatHooks } from '../src/core/start.ts';
import { openRows } from '../src/core/look.ts';
import { planCheck } from '../src/core/plan.ts';
import { screenLook } from '../src/core/seat.ts';
import { waitDispatched } from '../src/core/watch-b.ts';
import { queueLockHeld } from '../src/shell/busy.ts';
import { clip } from '../src/shell/bytes.ts';
import { upRuns } from '../src/shell/look.ts';
import { machineId } from '../src/shell/mutex.ts';
import { BASH, TS, team, tsTeam } from './mergeteam.ts';

const PROGS = [['bash', BASH], [process.execPath, TS]] as const;
const temp = (f: (d: string) => void): void => { const d = mkdtempSync(join(tmpdir(), 'sqts-final-')); try { f(d); } finally { rmSync(d, { recursive: true, force: true }); } };

test("a worktree's hooks: another program's seat-hook command stays, squad's own are replaced", () => {
  const h = (command: string): unknown => ({ hooks: [{ type: 'command', command }] });
  const cur = { hooks: { Stop: [h("'/opt/tools/audit' seat-hook Stop"), h("'/old/bin/squad' seat-hook Stop"), h("'/n/node' '/old/ts/dist/squad-ts.mjs' seat-hook Stop")] } };
  const now = localHooks(cur, seatHooks("'/n/node' '/new/ts/dist/squad-ts.mjs'")) as { hooks: { Stop: { hooks: { command: string }[] }[] } };
  assert.deepEqual(now.hooks.Stop.map((g) => g.hooks[0]!.command), ["'/opt/tools/audit' seat-hook Stop", "'/n/node' '/new/ts/dist/squad-ts.mjs' seat-hook Stop"]);
});

test('timed: the deadline passes while a child of an ended command still runs', () => {
  const r = PROGS.map(([p, f]) => spawnSync(p, [f, 'timed', '1', '--', 'sh', '-c', 'trap "" TERM; sleep 30 & exit 0'], { env: { ...process.env, SQUAD_STOP_GRACE: '3' }, encoding: 'utf8', timeout: 20_000 }));
  assert.equal(r[0]!.status, 124);
  assert.deepEqual([r[1]!.status, r[1]!.stdout], [r[0]!.status, r[0]!.stdout]);
});

test('an owner wait: an undated queue line does not hide the dispatch that ends it', () => {
  const log = parseLog('10:00:00 dev T-1 DISPATCH_QUEUED waits for dev\n2026-12-01 10:01:00 lead - WAIT_OWNER a choice\n2026-12-01 10:02:00 dev T-1 DISPATCH round=1\n');
  assert.equal(waitDispatched(log, '2'), true);
});

test("report --open: the opener's exit code is squad's", () => {
  const r = PROGS.map(([p, f]) => {
    const t = f === TS ? tsTeam(team()) : team();
    try {
      const bin = join(t.root, 'open'); mkdirSync(bin);
      writeFileSync(join(bin, 'open'), '#!/bin/sh\nexit 7\n'); chmodSync(join(bin, 'open'), 0o755);
      const x = spawnSync(p, [f, 'report', '--open'], { cwd: t.repo, env: { ...t.env, PATH: `${bin}:${t.env.PATH}` }, encoding: 'utf8', timeout: 30_000 });
      return [x.status, x.stdout, x.stderr];
    } finally { rmSync(t.root, { recursive: true, force: true }); }
  });
  assert.equal(r[0]![0], 7);
  assert.deepEqual(r[1], r[0]);
});

test('new: without git nothing is created', () => temp((d) => {
  const bin = join(d, 'bin'); mkdirSync(bin);
  for (const c of ['bash', 'sh', 'dirname', 'readlink', 'uname', 'cat', 'sed', 'awk', 'grep', 'mkdir', 'basename', 'tr', 'cut', 'head', 'env']) {
    const at = spawnSync('sh', ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim();
    if (at.startsWith('/')) symlinkSync(at, join(bin, c));
  }
  const r = PROGS.map(([p, f], i) => {
    const x = spawnSync(p === 'bash' ? join(bin, 'bash') : p, [f, 'new', join(d, `p${i}`)], { cwd: d, env: { HOME: d, PATH: bin }, encoding: 'utf8', timeout: 20_000 });
    return [x.status, x.stdout, x.stderr, existsSync(join(d, `p${i}`))];
  });
  assert.equal(r[0]![3], false);
  assert.deepEqual(r[1], r[0]);
}));

test('timed: the command reads an empty stdin', () => {
  const r = PROGS.map(([p, f]) => { const x = spawnSync(p, [f, 'timed', '5', '--', 'cat'], { input: 'hello\n', encoding: 'utf8', timeout: 20_000 }); return [x.status, x.stdout]; });
  assert.deepEqual(r, [[0, ''], [0, '']]);
});

test("a lock whose owner's number a younger process has now is free", () => {
  const t = tsTeam(team());
  const other = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    const old = Date.now() / 1000 - 3600, dir = join(t.repo, '.team'), seat = join(dir, 'seats/dev-a.dispatching'), up = join(dir, 'up.lock');
    const tm = { teamDir: dir } as Parameters<typeof upRuns>[0];
    mkdirSync(join(dir, 'seats'), { recursive: true });
    for (const l of [seat, up]) symlinkSync(String(other.pid), l);
    assert.deepEqual([queueLockHeld(tm, 'dev-a'), upRuns(tm)], [true, true], 'the owner ran before the lock: it is held');
    for (const l of [seat, up]) lutimesSync(l, old, old);
    assert.deepEqual([queueLockHeld(tm, 'dev-a'), upRuns(tm), existsSync(seat)], [false, false, false]);
    const c = join(dir, '.candidate.lock');
    writeFileSync(c, `${other.pid} ${machineId()} 1\n`); utimesSync(c, old, old);
    const r = spawnSync(process.execPath, [TS, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: { ...t.env, SQUAD_MUTEX_TRIES: '3' }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
  } finally { other.kill(); rmSync(t.root, { recursive: true, force: true }); }
});

const L1 = (s: string): string => Buffer.from(s, 'utf8').toString('latin1');
test('text that is not ASCII: cut between letters, and compared in either case', () => {
  const was = process.env.LC_ALL; process.env.LC_ALL = 'en_US.UTF-8';
  try {
    const out = planCheck({ plan: L1('# P\n'), planPath: 'PLAN.md', critique: L1(`- [ ] ${'ă'.repeat(200)}\nITEMS: 1\n`), proof: () => false, clip });
    const line = Buffer.from(out.find((l) => l.startsWith('critique line 1 '))!, 'latin1').toString('utf8');
    assert.equal([...line].length, 160); assert.doesNotMatch(line, /\uFFFD/);
  } finally { if (was === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = was; }
  assert.deepEqual(openRows(L1('| T-1 | a | - | waits for ștefan | |\n'), L1('Ștefan')), { open: 1, waits: 'T-1' });
});

test('a no-break space after the prompt mark is a space', () => {
  assert.equal(screenLook(L1('❯\u00a0/clear')), '0 -');
  assert.equal(screenLook(L1('❯\u00a01. Yes\n  2. No')), '1 -');
  assert.equal(screenLook(L1('❯\u00a0')), '0 c');
});
