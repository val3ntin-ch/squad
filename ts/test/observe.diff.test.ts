// Differential test of the watch's observer tick (ticket 048d2): bash's `observe_tick` and `squad-ts _tick observe` on
// two copies of the same team, with the smoke test's herdr stand-in. An idle observer gets a pass while a task is open:
// the first pass, after new marks (a merge, a stall...), or after observe_minutes with new work; a pass after a large
// loss runs on observer_deep_model, once per loss. Compared: exit, the herdr calls, the observer's files (the time
// "now" as NOW), and the new events (no date).
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat observer claude observer - --model sonnet\nnotify_os off\n';
const DRIVE = driver('observe_tick\n');
const D = '2026-12-01 10:00:00';
const agents = (obs: string): string => `{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w1:p2"},{"name":"observer","agent_status":"${obs}","pane_id":"w1:p3"}]}}`;

interface Case { log: string; files?: Record<string, string>; conf?: string; env?: Record<string, string>; lock?: boolean }
interface Out { code: number | null; herdr: string; files: string[]; events: string[] }

function run(cmd: 'bash' | 'ts', c: Case, start: number): Out {
  const repo = teamRepo(c.conf ?? CONF, c.log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    mkdirSync(join(root, 'heavy'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (c.lock) symlinkSync('dev-a@team', join(root, 'heavy/lock'));
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const obs = join(repo, '.team/observer');
    for (const [n, text] of Object.entries(c.files ?? {})) if (text !== undefined) { mkdirSync(obs, { recursive: true }); writeFileSync(join(obs, n), text); }
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), MOCK_AGENTS: agents('idle'),
      SQUAD_HEAVY_DIR: join(root, 'heavy'), SQUAD_MODEL_WAIT: '0', MOCK_PANE_TEXT: 'Claude Code\n❯ ', MOCK_PANE_FILE: join(root, 'pane'), ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'observe'], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')) : '';
    const now = (s: string): string => s.replace(/\b[0-9]{10}\b/g, (n) => (Number(n) >= start ? 'NOW' : n));
    const files = existsSync(obs) ? readdirSync(obs).sort().map((n) => `${n}: ${now(readFileSync(join(obs, n), 'latin1'))}`) : ['(no folder)'];
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(c.log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    return { code: r.status, herdr, files, events };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the observer tick: squad-ts does what bash does', () => {
  const start = Math.floor(Date.now() / 1000);
  const m = (n: number): string => `${start - n * 60}\n`;
  const open = `${D} dev-a T-1 DISPATCH round=1\n`;
  const done = { '.pass': '3\n', '.last-pass': m(5), '.last-marks': '0\n', '.last-work': '1\n', '.last-line': '1\n' };
  const deep = 'seat lead claude lead\nseat dev-a claude dev\nseat observer claude observer - --model sonnet\nobserver_deep_model opus\nnotify_os off\n';
  const cases: Record<string, Case> = {
    'no observer seat': { log: open, conf: 'seat lead claude lead\nseat dev-a claude dev\nnotify_os off\n' },
    'the observer works': { log: open, env: { MOCK_AGENTS: agents('working') } },
    'no open task, no pass yet': { log: '' },
    'no open task after a pass: the clock starts again': { log: `${open}${D} lead T-1 MERGE sha=abc\n`, files: done },
    'the first pass': { log: open },
    'new marks: a pass': { log: `${open}${D} dev-a T-2 DISPATCH round=1\n${D} lead T-2 MERGE sha=abc\n`, files: done },
    'no new marks, 5 min: no pass': { log: open, files: done },
    '25 min and new work: a timed pass': { log: `${open}${D} dev-a T-1 DONE\n`, files: { ...done, '.last-pass': m(25) } },
    '25 min, only a dispatch that died before its send: no new work': { log: `${open}${D} dev-a T-3 DISPATCH_QUEUED sending id=1-1 intent=dispatch\n${D} dev-a T-3 DISPATCH_FAILED id=1-1 intent=ended x\n`, files: { ...done, '.last-pass': m(25) } },
    "an intent line between a dispatch and its failure: the task is closed": { log: `${open}${D} dev-a T-3 DISPATCH_QUEUED sending id=1-1 intent=dispatch\n${D} dev-a T-1 DISPATCH_FAILED busy\n`, files: done },
    'the last pass is ahead of the clock, nothing is new: a first pass (065)': { log: open, files: { ...done, '.last-pass': m(-60) } },
    'the time of the last pass is damaged, nothing is new: a first pass (065)': { log: open, files: { ...done, '.last-pass': '08\n' } },
    'the number of the last pass is damaged: pass 1 (065)': { log: `${open}${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.pass': '08\n' } },
    'the first line of an unfinished pass is damaged: from the start (065)': { log: `${open}${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.last-line': '2 08\n' } },
    '25 min, no new work: no pass': { log: open, files: { ...done, '.last-pass': m(25) } },
    'observe_minutes 30, 25 min: no pass': { log: `${open}${D} dev-a T-1 DONE\n`, files: { ...done, '.last-pass': m(25) }, conf: `${CONF}observe_minutes 30\n` },
    'a dispatch that failed closes its task': { log: `${open}${D} dev-a T-1 DISPATCH_FAILED busy\n`, files: done },
    'a withdrawn task is closed': { log: `${open}${D} lead T-1 WITHDRAWN\n`, files: done },
    'a candidate run that holds the lock is work': { log: `${D} dev-a CANDIDATE-3 HEAVY_START sha=abc\n`, lock: true },
    'a candidate run without the lock is no work': { log: `${D} dev-a CANDIDATE-3 HEAVY_START sha=abc\n` },
    'a loss of 45 min: a deep pass': { log: open, conf: deep, files: { 'NOW.md': '# Now\nLargest loss: 45 min, dev-a waited from 10:12 to 10:57\n' } },
    'the same loss again: a plain pass': { log: `${open}${D} lead T-9 MERGE sha=abc\n`, conf: deep, files: { ...done, 'NOW.md': 'Largest loss: 45 min, from 10:12\n', '.deep-keys': '10:12\n' } },
    'a loss with no time: its words are its key': { log: open, conf: deep, files: { 'NOW.md': 'Largest loss: 31 min of 2 seats idle\n', '.deep-keys': 'other\n' } },
    'a loss of 20 min: no deep pass': { log: open, conf: deep, files: { 'NOW.md': 'Largest loss: 20 min, from 10:12\n' } },
    'after a deep pass: back to the seat model': { log: open, conf: deep, files: { ...done, '.last-pass': m(25), '.last-work': '0\n', '.deep': '', '.deep-for': '0\n' } },
    'a team from before .last-line: from its last pass': { log: `${open}${D} observer - OBSERVE pass=3 x\n${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.last-line': undefined! } },
    'the last pass did not finish: its lines again': { log: `${open}${D} dev-a T-1 DONE\n${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.last-line': '2 0\n', 'passes.log': '10:00 pass 2: no loss\n10:20 pass 31: x\n' } },
    'no pass has finished yet: from the start': { log: `${open}${D} dev-a T-1 DONE\n${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.last-line': '2 0\n' } },
    'the last pass finished, its line in another form': { log: `${open}${D} dev-a T-1 DONE\n${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.last-line': '2 0\n', 'passes.log': '10:00 **Pass** #03: no loss\n' } },
    'another pass whose text has the number': { log: `${open}${D} dev-a T-1 DONE\n${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.last-line': '2 0\n', 'passes.log': '10:00 pass 2: the tester passed 3 of 3\n' } },
    'the last pass finished: only the new lines': { log: `${open}${D} dev-a T-1 DONE\n${D} lead T-9 MERGE sha=abc\n`, files: { ...done, '.last-line': '2 0\n', 'passes.log': '10:00 pass 3: no loss\n' } },
    'an event comes during the pass: new for the next pass': { log: open, env: { MOCK_ON_PROMPT: `echo "${D} dev-a T-1 DONE" >>.team/events.log` } },
    'an agent with no clear command': { log: `${open}${D} lead T-2 MERGE sha=abc\n`, files: done, conf: CONF.replace('observer claude', 'observer gemini') },
    'the clear is refused: no pass': { log: `${open}${D} lead T-2 MERGE sha=abc\n`, files: done, env: { MOCK_ON_PROMPT: '[ "$4" != /clear ] || exit 1' } },
    'no prompt after the clear: no pass': { log: `${open}${D} lead T-2 MERGE sha=abc\n`, files: done, env: { MOCK_ON_PROMPT: 'echo "❯ /clear" >"$MOCK_PANE_FILE"' } },
    'the message is not sent': { log: open, env: { MOCK_FAIL_PROMPT: 'observer' } },
  };
  let passes = 0; let deeps = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c, start);
    const t = run('ts', c, start);
    assert.equal(t.code, b.code, `${name}: exit`);
    const once = (s: string): string => (name.startsWith('no prompt after') ? s.replace(/^(.*\n)\1+/gm, '$1') : s); // it looks each second for 10 s
    assert.equal(once(t.herdr), once(b.herdr), `${name}: herdr calls`);
    assert.deepEqual(t.files, b.files, `${name}: the observer's files`);
    assert.deepEqual(t.events, b.events, `${name}: events.log`);
    // each pass after the first starts with an empty conversation, before a change of model; it is told where the new lines begin
    if (name === 'the first pass') { assert.doesNotMatch(b.herdr, /\/clear/); assert.match(b.herdr, /new from line 1\b/); }
    if (name === 'new marks: a pass') assert.match(b.herdr, /observer \/clear[\s\S]*Observer pass 4 [^\n]*NOW\.md, SUGGESTIONS\.md and the end of passes\.log[^\n]*new from line 2\b/);
    const line = b.files.find((f) => f.startsWith('.last-line: ')), sends = b.herdr.match(/agent prompt observer/g)?.length ?? 0;
    if (name === 'new marks: a pass') assert.equal(line, '.last-line: 3 1\n', name);
    if (/^(the last pass did not|no pass has|another pass)/.test(name)) { assert.match(b.herdr, /new from line 1\b/, name); assert.equal(line, '.last-line: 3 0\n', name); }
    if (name.startsWith('the last pass finished')) { assert.match(b.herdr, /new from line 3\b/, name); assert.equal(line, '.last-line: 3 2\n', name); }
    if (name === 'the message is not sent') assert.equal(line, undefined, name);
    if (name.startsWith('an event comes during')) assert.equal(line, '.last-line: 1 0\n', name);
    if (name === 'an agent with no clear command') assert.equal(sends, 1, name);
    if (name.endsWith(': no pass') && name.includes('the clear')) { assert.equal(sends, 1, name); assert.equal(line, '.last-line: 1\n', name); }
    if (name.startsWith('a team from before')) assert.match(b.herdr, /new from line 3\b/);
    if (name === 'after a deep pass: back to the seat model') assert.match(b.herdr, /\/clear[\s\S]*\/model sonnet[\s\S]*Observer pass/);
    if (name.endsWith(': a first pass (065)')) assert.match(b.herdr, /observer \/clear[\s\S]*Observer pass 4 \(first pass\)/, name); // its conversation is not new: cleared, as before each later pass
    if (name.endsWith('pass 1 (065)')) assert.match(b.herdr, /Observer pass 1\b/, name);
    if (name.endsWith('from the start (065)')) assert.match(b.herdr, /new from line 1\b/, name);
    passes += b.events.filter((l) => l.includes(' OBSERVE ')).length;
    deeps += b.events.filter((l) => l.includes('deep pass')).length;
  }
  assert.equal(passes, 21, 'bash gave 21 passes'); // the test is not empty
  assert.equal(deeps, 2, 'bash gave 2 deep passes');
});
