// Differential test of the watch's owner-wait tick (ticket 048d2): bash's `owner_wait_tick` and `squad-ts _tick
// owner-wait` on two copies of the same team, with the smoke test's herdr stand-in. A wait for the owner ends at the
// first dated DISPATCH after it; else the owner is reminded every owner_reminder_hours, and the reminder's time has its
// own file. Compared: exit, the herdr calls, the files of the wait (the time "now" as NOW), the new events (no date).
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nnotify_os off\n';
const DRIVE = driver('owner_wait_tick\n');
// 'squad wait-owner --done' removes the file right after bash has looked at it
const ENDED = driver('[() { local rc=0; builtin [ "$@" || rc=$?; case "$1 $2" in "-f "*/owner-wait) rm -f "$2" ;; esac; return $rc; }; owner_wait_tick\n');
const D = '2026-12-01 10:00:00';
const SHOWN = '{"result":{"reason":"shown"}}';

interface Case { log: string; wait?: string; reminded?: string; conf?: string; env?: Record<string, string> }
interface Out { code: number | null; herdr: string; files: string[]; events: string[] }

function run(cmd: 'bash' | 'ts', c: Case, start: number): Out {
  const repo = teamRepo(CONF + (c.conf ?? ''), c.log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    if (c.wait !== undefined) writeFileSync(join(repo, '.team/owner-wait'), c.wait, 'latin1');
    if (c.reminded !== undefined) writeFileSync(join(repo, '.team/owner-wait.reminded'), c.reminded);
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'owner-wait'], { cwd: repo, encoding: 'latin1', env: e });
    const name = repo.split('/').pop()!; // the copies' folders differ: the repository's name is REPO
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')).replaceAll(name, 'REPO') : '';
    const now = (s: string): string => s.replace(/\b[0-9]{10}\b/g, (n) => (Number(n) >= start ? 'NOW' : n));
    const files = readdirSync(join(repo, '.team')).filter((n) => n.startsWith('owner-wait')).sort()
      .map((n) => `${n}: ${now(readFileSync(join(repo, '.team', n), 'latin1'))}`);
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(c.log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20).replaceAll(name, 'REPO'));
    return { code: r.status, herdr, files, events };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the owner-wait tick: squad-ts does what bash does', () => {
  const start = Math.floor(Date.now() / 1000);
  const h = (n: number): number => start - n * 3600;
  const log2 = `${D} lead T-1 WAIT_OWNER the logo\n${D} dev-a T-1 DISPATCH round=1\n`;
  const cases: Record<string, Case> = {
    'no wait': { log: log2 },
    'a dispatch after the wait ends it': { log: log2 + `${D} dev-a T-2 DISPATCH round=1\n`, wait: `${h(5)} 2 ${h(5)}\nthe logo\n`, reminded: `${h(1)}\n` },
    'a dispatch before the wait does not end it; 5 h: reminded': { log: log2, wait: `${h(5)} 2 ${h(5)}\nthe logo\n` },
    'reminded and shown: no NOTIFY_NOT_SHOWN': { log: log2, wait: `${h(5)} 2 ${h(5)}\nthe logo\n`, env: { MOCK_NOTIFY: SHOWN } },
    '1 h since the start: not yet': { log: log2, wait: `${h(1)} 2 ${h(1)}\nthe logo\n` },
    'a reminder 1 h ago: not yet': { log: log2, wait: `${h(9)} 2 ${h(9)}\nthe logo\n`, reminded: `${h(1)}\n` },
    'a reminder ahead of the clock: reminded (065)': { log: log2, wait: `${h(5)} 2 ${h(5)}\nthe logo\n`, reminded: `${h(-1)}\n` },
    'a damaged reminder time that would be recent: reminded (065)': { log: log2, wait: `${h(5)} 2 ${h(5)}\nthe logo\n`, reminded: `0${h(1)}\n` },
    'the start of the wait is ahead of the clock: reminded, with no hour (065)': { log: log2, wait: `${h(-1)} 2 ${h(-1)}\nthe logo\n` },
    'a reminder of an earlier wait: reminded': { log: log2, wait: `${h(5)} 2 ${h(5)}\nthe logo\n`, reminded: `${h(30)}\n` },
    'owner_reminder_hours 1, 2 h: reminded': { log: log2, wait: `${h(2)} 2 ${h(2)}\nthe logo\n`, conf: 'owner_reminder_hours 1\n' },
    'a dispatch that waited in the queue since before the wait does not end it': { log: `${D} dev-a T-2 DISPATCH_QUEUED\n${log2}${D} dev-a T-2 DISPATCH round=1\n`, wait: `${h(1)} 3 ${h(1)}\nthe logo\n` },
    'a contract that squad itself sends after a queued dispatch does not end it': { log: `${D} dev-a T-2 DISPATCH_QUEUED\n${log2}${D} dev-a T-2 DISPATCH round=1\n${D} dev-a T-2 CONTRACT_DEFERRED the tester was in a run\n${D} tester T-2 DISPATCH round=1 contract=1\n`, wait: `${h(1)} 3 ${h(1)}\nthe logo\n` },
    'the contract and the test of a task both waited since before the wait: neither ends it': { log: `${D} tester T-2 DISPATCH_QUEUED contract=1 busy\n${D} tester T-2 DISPATCH_QUEUED busy\n${log2}${D} tester T-2 DISPATCH round=1 contract=1\n${D} tester T-2 DISPATCH round=1\n`, wait: `${h(1)} 4 ${h(1)}\nthe logo\n` },
    'squad\'s own contract failed in the queue; the lead sends one: that ends it': { log: `${D} dev-a T-2 DISPATCH round=1\n${D} dev-a T-2 CONTRACT_DEFERRED the tester was in a run\n${D} tester T-2 DISPATCH_QUEUED contract=1 busy\n${D} tester T-2 DISPATCH_FAILED still busy after 120 min in the queue\n${log2}${D} tester T-2 DISPATCH contract=1 round=1\n`, wait: `${h(1)} 6 ${h(1)}\nthe logo\n` },
    'a contract dropped while the test of its task waits: the test, queued before the wait, does not end it': { log: `${D} tester T-2 DISPATCH_QUEUED contract=1 busy\n${D} tester T-2 DISPATCH_QUEUED busy\n${D} tester T-2 DISPATCH_DROPPED its dev reported DONE contract=1\n${log2}${D} tester T-2 DISPATCH round=1\n`, wait: `${h(1)} 5 ${h(1)}\nthe logo\n` },
    'an undated dispatch does not end it': { log: log2 + '10:00:01 dev-a T-2 DISPATCH round=1\n', wait: `${h(1)} 2 ${h(1)}\nthe logo\n` },
    'an intent does not end it': { log: log2 + `${D} dev-a T-2 DISPATCH_QUEUED sending id=1-1 intent=dispatch\n`, wait: `${h(1)} 2 ${h(1)}\nthe logo\n` },
    'a wait of one line: nothing': { log: log2, wait: `${h(5)} 2 ${h(5)}\n` },
    'a reminder file that is not a number: from the start': { log: log2, wait: `${h(5)} 2 ${h(5)}\nthe logo\n`, reminded: 'x\n' },
  };
  let reminded = 0; let ended = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c, start);
    const t = run('ts', c, start);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
    assert.deepEqual(t.files, b.files, `${name}: the wait's files`);
    assert.deepEqual(t.events, b.events, `${name}: events.log`);
    if (name.endsWith('no hour (065)')) assert.match(b.herdr, /the logo \(since \?\)/, name);
    reminded += (b.herdr.match(/notification show squad: \S+ still waits for you/g) ?? []).length;
    ended += b.events.filter((l) => l.includes('WAIT_OWNER_DONE')).length;
  }
  assert.equal(reminded, 8, 'bash reminded the owner in 8 cases'); // the test is not empty
  assert.equal(ended, 2, 'bash ended 2 waits');
});

test('a pipe where the wait for the owner is kept does not hold the watch (061)', () => {
  for (const cmd of ['bash', 'ts'] as const) {
    const repo = teamRepo(CONF, `${D} lead T-1 WAIT_OWNER the logo\n`), pipe = join(repo, '.team/owner-wait');
    try {
      if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
      assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
      const r = cmd === 'bash' ? spawnSync('bash', [DRIVE], { cwd: repo, timeout: 20_000 }) : spawnSync('node', [TS, '_tick', 'owner-wait'], { cwd: repo, timeout: 20_000 });
      assert.deepEqual([r.status, statSync(pipe).isFIFO()], [0, true], cmd);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  }
});

test('a wait that ends right after the look of the tick does not come back (061)', () => {
  const repo = teamRepo(CONF, `${D} lead T-1 WAIT_OWNER the logo\n`), f = join(repo, '.team/owner-wait');
  try {
    writeFileSync(f, '1 1 1\nthe logo\n');
    const r = spawnSync('bash', [ENDED], { cwd: repo, encoding: 'utf8', timeout: 20_000 });
    assert.deepEqual([r.status, existsSync(f)], [0, false], r.stderr);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
