// Differential test of the watch's lost-requests check (ticket 048d2): bash's `report_lost_requests` and `squad-ts _tick
// lost-requests` on two copies of the same team, with the smoke test's herdr stand-in. A queued request whose waiter is
// gone: a delivered one or a written contract ends quietly, a withdrawn one is dropped, any other is told to the lead
// (squad sends nothing itself); when the lead cannot be told, the request goes back to wait for the next look.
// Compared: exit, the herdr calls, the new events (without their date) and the files left under seats/.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\n';
const DRIVE = driver('report_lost_requests || true\n'); // as the watch calls it: errexit is off inside
const IDLE = '{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w1:p2"},{"name":"dev-b","agent_status":"idle","pane_id":"w1:p3"}]}}';
const D = '2026-12-01 10:00:00';
const req = (since: string | null, ...args: string[]): string => [...(since === null ? [] : [`squad-request${since === '' ? '' : ` ${since}`}`]), ...args].map((a) => `${a}\0`).join('');
const queued = (seat: string, task: string, c = '') => `${D} ${seat} ${task} DISPATCH_QUEUED ${c}seat busy\n`;

function tree(d: string, at = ''): string[] {
  if (!existsSync(d)) return [];
  return readdirSync(d).sort().flatMap((n) => {
    const p = join(d, n), r = `${at}${n}`;
    return statSync(p).isDirectory() ? [`${r}/`, ...tree(p, `${r}/`)] : [`${r}=${readFileSync(p, 'latin1').replace(/\0/g, '|')}`];
  });
}

interface Out { code: number | null; herdr: string; events: string[]; left: string[] }
function run(cmd: 'bash' | 'ts', log: string, files: Record<string, string>, env: Record<string, string>, live: number): Out {
  const repo = teamRepo(CONF, log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(files)) {
      const p = join(repo, '.team', n.replace('LIVE', String(live)));
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, text, 'latin1');
    }
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', MOCK_AGENTS: IDLE, ...env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'lost-requests'], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')) : '';
    const n = log.split('\n').filter((l) => l !== '').length;
    const events = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '').slice(n).map((l) => l.slice(20));
    return { code: r.status, herdr, events, left: tree(join(repo, '.team/seats')) };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the lost-requests check: squad-ts does what bash does', async () => {
  const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    const P = 'seats/dev-a.pending/', F = '21765000000000000000-999999-T-1';
    const requeued = queued('dev-a', 'T-1') + `${D} lead T-1 WITHDRAWN\n` + queued('dev-a', 'T-1');
    const cases: Record<string, [string, Record<string, string>, Record<string, string>?]> = {
      'a waiter that runs': [queued('dev-a', 'T-1'), { [`${P}21765000000000000000-LIVE-T-1`]: req('0', 'dev-a', 'T-1') }],
      'a lost request: the lead is told': [queued('dev-a', 'T-1'), { [P + F]: req('0', 'dev-a', 'T-1') }],
      'a lost contract request: told with --contract': [queued('dev-a', 'T-1', 'contract=1 '), { [P + F]: req('0', 'dev-a', 'T-1', '--contract') }],
      'a lost request, the lead cannot be told: it waits again': [queued('dev-a', 'T-1'), { [P + F]: req('0', 'dev-a', 'T-1') }, { MOCK_DOWN: '1' }],
      'delivered: ends quietly': [queued('dev-a', 'T-1') + `${D} dev-a T-1 DISPATCH round=1\n`, { [P + F]: req('0', 'dev-a', 'T-1') }],
      'delivered, then the send failed: told': [queued('dev-a', 'T-1') + `${D} dev-a T-1 DISPATCH round=1\n${D} dev-a T-1 DISPATCH_FAILED herdr\n`, { [P + F]: req('0', 'dev-a', 'T-1') }],
      "delivered, then its contract's request ended: ends quietly": [queued('dev-a', 'T-1') + `${D} dev-a T-1 DISPATCH round=1\n${D} dev-a T-1 DISPATCH_FAILED still busy contract=1\n`, { [P + F]: req('0', 'dev-a', 'T-1') }],
      'delivered, then queued again: told': [queued('dev-a', 'T-1') + `${D} dev-a T-1 DISPATCH round=1\n` + queued('dev-a', 'T-1'), { [P + F]: req('1', 'dev-a', 'T-1') }],
      'withdrawn by the lead after it was queued: dropped': [queued('dev-a', 'T-1') + `${D} lead T-1 WITHDRAWN\n`, { [P + F]: req('0', 'dev-a', 'T-1') }],
      'a contract that is written meanwhile: ends quietly': [queued('dev-a', 'T-1', 'contract=1 '), { [P + F]: req('0', 'dev-a', 'T-1', '--contract'), 'reports/T-1-contract.md': 'c\n' }],
      // queued, withdrawn, queued again: a time after the log reads the second line (told), one before it reads none (dropped)
      'an older file with no line: from its own time, after the log': [requeued, { [P + F]: req('', 'dev-a', 'T-1') }],
      'an older file with no line: from its own time, before the log': [requeued, { [`${P}01765000000-999999-T-1`]: req('', 'dev-a', 'T-1') }],
      'a file without its request: removed': [queued('dev-a', 'T-1'), { [P + F]: req(null, 'dev-a', 'T-1') }],
      'a file with too few words: removed': [queued('dev-a', 'T-1'), { [P + F]: req('0', 'dev-a') }],
      'two seats, both lost, in name order': [queued('dev-a', 'T-1') + queued('dev-b', 'T-2'), { [P + F]: req('0', 'dev-a', 'T-1'), 'seats/dev-b.pending/21765000000000000001-999998-T-2': req('1', 'dev-b', 'T-2') }],
      'no requests': ['', {}],
    };
    let told = 0, dropped = 0;
    for (const [name, [log, files, env]] of Object.entries(cases)) {
      const b = run('bash', log, files, env ?? {}, sleeper.pid!);
      const t = run('ts', log, files, env ?? {}, sleeper.pid!);
      assert.equal(t.code, b.code, `${name}: exit`);
      assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
      assert.deepEqual(t.events, b.events, `${name}: events`);
      assert.deepEqual(t.left, b.left, `${name}: files left`);
      told += b.events.filter((e) => e.includes('DISPATCH_LOST')).length;
      dropped += b.events.filter((e) => e.includes('DISPATCH_DROPPED')).length;
    }
    assert.equal(told, 7, 'bash told the lead of 7 lost requests in these cases'); // the test is not empty
    assert.equal(dropped, 2, 'bash dropped 2 withdrawn requests');
  } finally { sleeper.kill(); }
});
