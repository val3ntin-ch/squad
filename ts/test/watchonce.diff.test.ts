// Differential test of the watch's look at the seats (ticket 048d2): bash's `watch_once` and `squad-ts _tick once` on two
// copies of the same team, with the smoke test's herdr stand-in. Each seat: its trouble (dead, login, blocked, stalled)
// is logged and told once, a dev with no task is reported to the lead and later the owner, its conversation is kept
// for resume, its state is marked; then the screen. Compared: exit, the screen, the herdr calls, the new events and
// the files the look keeps (an epoch of now and a log date are left out).
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b codex dev\nseat tester claude tester\n';
const DRIVE = driver('watch_once\n');
const D = '2026-12-01 10:00:00';
const nowS = (): number => Math.floor(Date.now() / 1000); // read live: under load one case can start minutes after the first
const ago = (min: number): number => nowS() - min * 60 - 30;
const agents = (st: Record<string, string>, extra: Record<string, string> = {}): string =>
  JSON.stringify({ result: { agents: Object.entries(st).map(([name, s], i) => ({ name, agent_status: s, pane_id: `w1:p${i + 1}`, ...(extra[name] ? { agent_session: { value: extra[name] } } : {}) })) } });
const ALL = (dev: string, more: Record<string, string> = {}) => ({ lead: 'idle', 'dev-a': dev, 'dev-b': 'working', tester: 'idle', ...more });
const TASKS = '| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-1 | a | dev-a | dev | |\n| T-2 | b | dev-b | merged | |\n| T-3 | c | - | todo | |\n| T-4 | d | - | waits for the owner | |\n| T-5 | e | rev | review r2 | |\n| T-6 | f | tester | test | |\n| T-7 | g | - | blocked | |\n| T-8 | h | dev-a | **stopped** at round 6 | |\n';

interface Case { log?: string; files?: Record<string, string>; env?: Record<string, string>; tasks?: string; heavy?: Record<string, string>; conf?: string; usage?: string }
interface Out { code: number | null; out: string; herdr: string; events: string[]; kept: string[] }

function norm(s: string): string {
  return s.replace(/\b1[0-9]{9}\b/g, (x) => (Math.abs(Number(x) - nowS()) < 120 ? 'NOW' : x)).replace(/[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}/g, 'DATE');
}
function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [`${r} -> ${readlinkSync(join(root, r))}`];
    if (st.isDirectory()) return walk(root, r);
    return [`${r}: ${norm(readFileSync(join(root, r), 'latin1'))}`];
  });
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const log = c.log ?? '';
  const repo = teamRepo(c.conf ?? CONF, log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    mkdirSync(join(root, 'home'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(c.files ?? {})) { mkdirSync(join(repo, '.team', n, '..'), { recursive: true }); writeFileSync(join(repo, '.team', n), text, 'latin1'); }
    if (c.tasks !== undefined) writeFileSync(join(repo, '.team/TASKS.md'), c.tasks);
    if (c.usage !== undefined) { mkdirSync(join(root, 'home/.cache/squad'), { recursive: true }); writeFileSync(join(root, 'home/.cache/squad/claude-usage.json'), c.usage); }
    const heavy = join(root, 'heavy');
    mkdirSync(join(heavy, 'queue'), { recursive: true });
    for (const [n, v] of Object.entries(c.heavy ?? {})) { if (n === 'lock') symlinkSync(v, join(heavy, n)); else writeFileSync(join(heavy, n), v); }
    const e = { ...process.env, LC_ALL: 'C', NO_COLOR: '', PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), XDG_CACHE_HOME: join(root, 'home/.cache'), CODEX_HOME: join(root, 'home/.codex'),
      SQUAD_HEAVY_DIR: heavy, MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', MOCK_AGENTS: agents(ALL('idle')), ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'once'], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')) : '';
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    const kept = [...walk(join(repo, '.team/observer')), ...walk(join(repo, '.team/seats')).map((x) => `seats/${x}`)].filter((x) => !x.startsWith('.runtime'));
    return { code: r.status, out: norm(r.stdout), herdr, events, kept };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the watch look at the seats: squad-ts does what bash does', () => {
  const open = `${D} dev-a T-1 DISPATCH round=1\n`;
  const cases: Record<string, () => Case> = {
    'all idle, no task, no TASKS.md': () => ({}),
    'a fresh look: TASKS.md shown, the last event, the heavy lock and queue': () => ({ log: open, tasks: TASKS, env: { MOCK_AGENTS: agents(ALL('working')) }, heavy: { lock: `dev-b@x:1:${ago(3)}`, 'lock.cmd': 'npm test', 'queue/0000000000001-1-tester@x': '' } }),
    'the heavy queue in the order its runs start (060)': () => ({ log: open, heavy: { lock: `dev-b@x:1:${ago(3)}`, 'lock.cmd': 'npm test', 'queue/0000000000002-1-tester@x': `060 ${nowS()}`, 'queue/000000000001-1-dev-a@x': `060 ${nowS() - 1000}` } }),
    'the usage line from the statusline cache': () => ({ usage: `{"p5":85.4,"r5":${nowS() + 3600},"p7":41,"r7":${nowS() - 60}}`, env: { MOCK_AGENTS: agents(ALL('working')) } }),
    'a dev with an open task, idle: its stall clock starts': () => ({ log: open }),
    'a dev with an open task, idle 16 min: stalled, told once': () => ({ log: open, files: { 'observer/.seen/dev-a': `${ago(16)}\n` } }),
    'a kill left only the untold mark: logged and told': () => ({ log: open, files: { 'observer/.seen/dev-a': `${ago(16)}\n`, 'observer/.alerted/dev-a.untold': '' } }),
    'stalled, already told': () => ({ log: open, files: { 'observer/.seen/dev-a': `${ago(16)}\n`, 'observer/.alerted/dev-a': 'stalled\n' } }),
    'stalled, told but the lead was not reached': () => ({ log: open, files: { 'observer/.seen/dev-a': `${ago(16)}\n`, 'observer/.alerted/dev-a': 'stalled\n', 'observer/.alerted/dev-a.untold': '' } }),
    'stalled, but its heavy run is alive (heartbeat)': () => ({ log: open, files: { 'observer/.seen/dev-a': `${ago(16)}\n`, 'seats/dev-a.heartbeat': `${ago(1)}\n` } }),
    'a dev at work: no trouble, its alert ends': () => ({ log: open, files: { 'observer/.seen/dev-a': `${ago(16)}\n`, 'observer/.alerted/dev-a': 'stalled\n' }, env: { MOCK_AGENTS: agents(ALL('working')) } }),
    'a dev gone with its task open: dead': () => ({ log: open, env: { MOCK_AGENTS: agents({ lead: 'idle', 'dev-b': 'working', tester: 'idle' }) } }),
    'dead, seat_restart on: the line is kept back': () => ({ log: open, conf: `${CONF}seat_restart on\n`, env: { MOCK_AGENTS: agents({ lead: 'idle', 'dev-b': 'working', tester: 'idle' }) } }),
    'a sign-in error on its screen': () => ({ log: open, env: { MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: 'x\nPlease run /login\n' } }),
    'herdr shows it blocked': () => ({ log: open, env: { MOCK_AGENTS: agents(ALL('blocked')) } }),
    'the lead is in trouble: logged, nobody told': () => ({ log: `${D} lead - DISPATCH x\n`, env: { MOCK_AGENTS: agents({ 'dev-a': 'idle', 'dev-b': 'working', tester: 'idle' }) } }),
    'the whole team is down: no trouble': () => ({ log: open, env: { MOCK_AGENTS: agents({}) } }),
    'herdr cannot be reached': () => ({ log: open, env: { MOCK_DOWN: '1' } }),
    'a dev with no task, the work is done: nobody is told': () => ({ tasks: '| T-1 | a | dev-a | merged | |\n', files: { 'READY.md': 'ready\n', 'observer/.idle/dev-a': `${ago(6)}\n` } }),
    'a dev with no task, READY.md, no TASKS.md: nobody is told': () => ({ files: { 'READY.md': 'ready\n', 'observer/.idle/dev-a': `${ago(6)}\n` } }),
    'a dev with no task, READY.md and an open row: the lead is told': () => ({ tasks: '| T-1 | a | dev-a | merged | |\n| T-2 | b | - | todo | |\n', files: { 'READY.md': 'ready\n', 'observer/.idle/dev-a': `${ago(6)}\n` } }),
    'a dev with no task for 6 min: the lead is told': () => ({ files: { 'observer/.idle/dev-a': `${ago(6)}\n` } }),
    'no task for 31 min, open rows wait for the owner: the owner is told': () => ({ tasks: TASKS, files: { 'observer/.idle/dev-a': `${ago(31)}\n`, 'observer/.idle/dev-a.told': '' } }),
    'no task for 31 min, no open rows': () => ({ tasks: '| ID | Title | Owner | Status | Depends on |\n| T-1 | a | x | **merged** 1 Dec | |\n', files: { 'observer/.idle/dev-a': `${ago(31)}\n`, 'observer/.idle/dev-a.told': '' } }),
    'a dev with an open task, idle since a time ahead of the clock: its stall clock starts now (065)': () => ({ log: open, files: { 'observer/.seen/dev-a': `${ago(-60)}\n` } }),
    'a dev with no task since a time ahead of the clock: the clock starts now (065)': () => ({ files: { 'observer/.idle/dev-a': `${ago(-60)}\n` } }),
    'a floor that is no plain number counts for nothing (065)': () => ({ env: { MOCK_AGENTS: agents(ALL('idle'), { lead: 'aaa-1' }) }, files: { 'seats/lead.sessions': 'aaa-1\n', 'seats/lead.floor': '08\n' } }),
    'idle_minutes 0: off': () => ({ conf: `${CONF}idle_minutes 0\n`, files: { 'observer/.idle/dev-a': `${ago(31)}\n` } }),
    "herdr's conversation ids are kept for resume": () => ({ env: { MOCK_AGENTS: agents(ALL('idle'), { lead: 'aaa-1', 'dev-a': 'bbb-2' }) }, files: { 'seats/dev-a.sessions': 'old-0\n', 'seats/lead.sessions': 'aaa-1\n', 'seats/lead.floor': '1\n' } }),
    'a state that did not change keeps its time': () => ({ files: { 'seats/dev-a.state': `idle ${ago(50)}\n` } }),
  };
  let told = 0; let logged = 0;
  for (const [name, make] of Object.entries(cases)) {
      const c = make();
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: the screen`);
    if (name.endsWith('(060)')) assert.match(b.out, /queue: dev-a@x tester@x/, `${name}: ${b.out}`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    if (name.includes('open rows wait')) assert.match(t.events.join('\n'), /, 2 wait for .* \(T-4 T-8\)/, 'a stopped task waits for the owner');
    assert.deepEqual(t.kept, b.kept, `${name}: files kept`);
    if (name.includes('ahead of the clock')) assert.ok(b.kept.some((x) => /^\.(seen|idle)\/dev-a: NOW/.test(x)), `${name}: ${b.kept.join('|')}`);
    if (name.startsWith('a floor')) assert.ok(b.kept.some((x) => x.startsWith('seats/lead.session: aaa-1')), `${name}: ${b.kept.join('|')}`);
    told += (b.herdr.match(/agent prompt lead |notification show /g) ?? []).length;
    logged += b.events.length;
  }
  assert.ok(told >= 6 && logged >= 7, `bash told ${told} times and logged ${logged} events`); // the test is not empty
});
