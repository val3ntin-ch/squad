// Differential test of the watch's notices tick (ticket 048d2): bash's `notices_tick` and `squad-ts _tick notices` on two
// copies of the same team, with the smoke test's herdr stand-in. A kept notice (a DONE, a verdict, a BLOCKED) goes away
// when the lead acted on its task after it; else it is sent again after 15 min and the owner is told once after 30.
// Compared: exit, the herdr calls, the files left in observer/.notices (an epoch of now is left out), the new events.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\nseat tester claude tester\n';
const DRIVE = driver('notices_tick\n');
const IDLE = '{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w1:p2"}]}}';
const D = '2026-12-01 10:00:00';
const nowS = (): number => Math.floor(Date.now() / 1000); // read live: under load one case can start minutes after the first
const ago = (min: number): number => nowS() - min * 60 - 30; // half a minute in: both runs see the same whole minutes
const notice = (at: number, nr: number, seat: string, status: string, task: string, line = `[squad] ${seat} ${status} ${task}`) =>
  `${at} ${nr} ${seat} ${status} ${task}\n${line}\n`;

interface Case { log: string; files: Record<string, string>; env?: Record<string, string>; tick?: 'live' | 'dead'; record?: string; link?: true }
interface Out { code: number | null; herdr: string; left: string[]; events: string[] }
function run(cmd: 'bash' | 'ts', c: Case, livePid: number): Out {
  const repo = teamRepo(CONF, c.log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const d = join(repo, '.team/observer/.notices');
    mkdirSync(d, { recursive: true });
    for (const [n, text] of Object.entries(c.files)) writeFileSync(join(d, n), text, 'latin1');
    if (c.record) { mkdirSync(join(repo, '.team/candidates'), { recursive: true }); writeFileSync(join(repo, '.team/candidates', c.link ? 'x' : 'CANDIDATE-1'), c.record); if (c.link) symlinkSync('x', join(repo, '.team/candidates/CANDIDATE-1')); }
    if (c.tick) symlinkSync(c.tick === 'live' ? String(livePid) : '999999', join(d, '.tick'));
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', MOCK_AGENTS: IDLE, ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'notices'], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')) : '';
    const left = readdirSync(d).sort().map((n) => {
      const p = join(d, n);
      const v = lstatSync(p).isSymbolicLink() ? `-> ${readlinkSync(p) === String(livePid) ? 'LIVE' : readlinkSync(p)}` : readFileSync(p, 'latin1');
      return `${n}: ${v.replace(/\b1[0-9]{9}\b/g, (x) => (Math.abs(Number(x) - nowS()) < 120 ? 'NOW' : x))}`;
    });
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(c.log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    return { code: r.status, herdr, left, events };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the notices tick: squad-ts does what bash does', () => {
  const sleeper = spawn('sleep', ['3600'], { stdio: 'ignore' });
  try {
    const done = `${D} dev-a T-1 DONE\n`;
    const cases: Record<string, () => Case> = {
      'a fresh notice waits': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(2), 1, 'dev-a', 'DONE', 'T-1') } }),
      'after 15 min it is sent again': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'DONE', 'T-1') } }),
      'after 30 min the owner is told once (no answer: NOTIFY_NOT_SHOWN)': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(31), 1, 'dev-a', 'DONE', 'T-1') } }),
      'the owner told, shown': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(31), 1, 'dev-a', 'DONE', 'T-1') }, env: { MOCK_NOTIFY: '{"result":{"reason":"shown"}}' } }),
      'sent recently: not again': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(20), 1, 'dev-a', 'DONE', 'T-1'), '.sent-T-1.dev-a': `${ago(5)}\n` } }),
      'sent at a time ahead of the clock: sent again (065)': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(20), 1, 'dev-a', 'DONE', 'T-1'), '.sent-T-1.dev-a': `${ago(-60)}\n` } }),
      'the time of the report itself is ahead of the clock (065)': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(-60), 1, 'dev-a', 'DONE', 'T-1') } }),
      'the time of the report itself is damaged (065)': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(1), 1, 'dev-a', 'DONE', 'T-1').replace(/^[0-9]+/, '08') } }),
      'the owner knows, resends left': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(50), 1, 'dev-a', 'DONE', 'T-1'), '.sent-T-1.dev-a': `${ago(20)}\n`, '.owner-T-1.dev-a': '1\n' } }),
      'the owner knows, no resends left': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(90), 1, 'dev-a', 'DONE', 'T-1'), '.sent-T-1.dev-a': `${ago(20)}\n`, '.owner-T-1.dev-a': '3\n' } }),
      'an unsent notice goes out at once': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(1), 1, 'dev-a', 'DONE', 'T-1'), '.unsent-T-1.dev-a': '' } }),
      'an unsent notice, herdr down': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(1), 1, 'dev-a', 'DONE', 'T-1'), '.unsent-T-1.dev-a': '' }, env: { MOCK_DOWN: '1' } }),
      'the lead acted after it': () => ({ log: done + `${D} lead T-1 APPROVED\n`, files: { 'T-1.dev-a': notice(ago(40), 1, 'dev-a', 'DONE', 'T-1'), '.sent-T-1.dev-a': `${ago(20)}\n` } }),
      'the lead acted before it: no action': () => ({ log: `${D} lead T-1 SEEN\n` + done, files: { 'T-1.dev-a': notice(ago(16), 2, 'dev-a', 'DONE', 'T-1') } }),
      'a warning of the lead is no action': () => ({ log: done + `${D} lead T-1 ILLEGAL_TRANSITION x\n`, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'DONE', 'T-1') } }),
      'a new dispatch of the task acts': () => ({ log: done + `${D} dev-b T-1 DISPATCH round=2\n`, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'DONE', 'T-1') } }),
      'a dispatch that waited since before it, sent after it: no answer, an unsent notice still goes out': () => ({ log: `${D} dev-b T-1 DISPATCH_QUEUED\n${D} dev-a T-1 DONE\n${D} dev-b T-1 DISPATCH round=2\n`, files: { 'T-1.dev-a': notice(ago(2), 2, 'dev-a', 'DONE', 'T-1'), '.unsent-T-1.dev-a': '' } }),
      'a dispatch that waited and failed before it, then a new one: that one acts': () => ({ log: `${D} dev-b T-1 DISPATCH_QUEUED\n${D} dev-b T-1 DISPATCH_FAILED x\n${D} dev-a T-1 DONE\n${D} dev-b T-1 DISPATCH round=2\n`, files: { 'T-1.dev-a': notice(ago(16), 3, 'dev-a', 'DONE', 'T-1') } }),
      "another seat's contract request does not": () => ({ log: done + `${D} tester T-1 DISPATCH contract=1\n`, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'DONE', 'T-1') } }),
      'a candidate that lists the task acts': () => ({ log: done + `${D} lead CANDIDATE-1 CANDIDATE sha=x tasks=T-0 T-1\n`, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'DONE', 'T-1') } }),
      'a BLOCKED, and the lead waits for the owner': () => ({ log: `${D} dev-a T-1 BLOCKED why\n${D} lead - WAIT_OWNER x\n`, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'BLOCKED', 'T-1') } }),
      "a candidate's FAIL, then a dispatch of one of its tasks": () => ({ log: `${D} lead CANDIDATE-1 CANDIDATE sha=x tasks=T-1 T-2\n${D} tester CANDIDATE-1 FAIL x\n${D} dev-a T-2 DISPATCH round=2\n`, files: { 'CANDIDATE-1.tester': notice(ago(16), 2, 'tester', 'FAIL', 'CANDIDATE-1') } }),
      "a candidate's FAIL, no action": () => ({ log: `${D} lead CANDIDATE-1 CANDIDATE sha=x tasks=T-1 T-2\n${D} tester CANDIDATE-1 FAIL x\n${D} dev-a T-3 DISPATCH round=1\n`, files: { 'CANDIDATE-1.tester': notice(ago(16), 2, 'tester', 'FAIL', 'CANDIDATE-1') } }),
      'another watch holds the tick': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'DONE', 'T-1') }, tick: 'live' }),
      'a tick lock whose watch is gone': () => ({ log: done, files: { 'T-1.dev-a': notice(ago(16), 1, 'dev-a', 'DONE', 'T-1') }, tick: 'dead' }),
      'a broken notice file is skipped': () => ({ log: done, files: { 'T-1.dev-a': 'only one line\n' } }),
      'no notices': () => ({ log: done, files: {} }),
      "a candidate's PASS, then its only task is sent back (064)": () => ({ log: `${D} lead CANDIDATE-1 CANDIDATE sha=x tasks=T-1\n${D} tester CANDIDATE-1 PASS x\n${D} lead T-1 SENT_BACK from=CANDIDATE-1\n`, files: { 'CANDIDATE-1.tester': notice(ago(16), 2, 'tester', 'PASS', 'CANDIDATE-1') }, record: 'once=on\n' }),
      "a candidate's PASS, then its only task is sent back; its record is a link: no action (064)": () => ({ log: `${D} lead CANDIDATE-1 CANDIDATE sha=x tasks=T-1\n${D} tester CANDIDATE-1 PASS x\n${D} lead T-1 SENT_BACK from=CANDIDATE-1\n`, files: { 'CANDIDATE-1.tester': notice(ago(16), 2, 'tester', 'PASS', 'CANDIDATE-1') }, record: 'once=on\n', link: true }),
      "a candidate's PASS, then its only task is sent back without test_once: no action (064)": () => ({ log: `${D} lead CANDIDATE-1 CANDIDATE sha=x tasks=T-1\n${D} tester CANDIDATE-1 PASS x\n${D} lead T-1 SENT_BACK from=CANDIDATE-1\n`, files: { 'CANDIDATE-1.tester': notice(ago(16), 2, 'tester', 'PASS', 'CANDIDATE-1') } }),
      "a candidate's PASS, and a task sent back from another one (064)": () => ({ log: `${D} lead CANDIDATE-1 CANDIDATE sha=x tasks=T-1\n${D} tester CANDIDATE-1 PASS x\n${D} lead T-1 SENT_BACK from=CANDIDATE-11\n`, files: { 'CANDIDATE-1.tester': notice(ago(16), 2, 'tester', 'PASS', 'CANDIDATE-1') }, record: 'once=on\n' }),
    };
    let sent = 0; let owner = 0; let gone = 0;
    for (const [name, make] of Object.entries(cases)) {
      const c = make();
      const b = run('bash', c, sleeper.pid!);
      if (name.includes("PASS, ")) assert.equal(b.left.some((l) => l.startsWith('CANDIDATE-1.tester:')), /another one|no action/.test(name), name);
      const t = run('ts', c, sleeper.pid!);
      assert.equal(t.code, b.code, `${name}: exit`);
      assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
      assert.deepEqual(t.left, b.left, `${name}: files left`);
      assert.deepEqual(t.events, b.events, `${name}: events`);
      if (name.startsWith('a dispatch that waited since')) assert.match(b.herdr, /agent prompt lead /);
      if (name.includes('ahead of the clock')) assert.match(b.herdr, /agent prompt lead .*Sent again/, name);
      if (name.startsWith('the time of the report itself')) { assert.match(b.herdr, /Sent again: no event of yours for T-1 since \?\./, name); assert.match(b.herdr, /reported DONE on T-1 at \?; the lead has not acted on it\./, name); }
      if (name.startsWith('a dispatch that waited and failed')) assert.deepEqual(b.left, []);
      sent += (b.herdr.match(/agent prompt lead /g) ?? []).length;
      owner += (b.herdr.match(/notification show /g) ?? []).length;
      if (c.files['T-1.dev-a'] && !b.left.some((l) => l.startsWith('T-1.dev-a:'))) gone++;
    }
    assert.ok(sent >= 6 && owner >= 2 && gone >= 4, `bash sent ${sent} lines, told the owner ${owner} times, dropped ${gone} notices`); // the test is not empty
  } finally { sleeper.kill(); }
});
