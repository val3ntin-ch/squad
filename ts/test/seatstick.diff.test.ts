// Differential test of the watch's per-seat tick (ticket 048d2): bash's `seats_tick` and `squad-ts _tick seats` on two
// copies of the same team, with the smoke test's herdr stand-in. A seat that waits for the owner, is stuck, is gone or
// runs without its squad options: the owner is told (owner_alert), the case is logged once, a restart note goes out;
// with seat_restart on, every path up to the start itself (the start is `squad up`'s, ticket 048e).
// Compared: exit, the herdr calls, the new events and the files kept (an epoch of now and a log date are left out).
import './env.ts';
import { asBash, herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester codex tester\n';
const DRIVE = driver(`mkdir -p "$TEAM_DIR/observer/.watchdog"   # watchdog_tick makes it\nseats_tick "$(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')"\n`);
const D = '2026-12-01 10:00:00';
const nowS = (): number => Math.floor(Date.now() / 1000); // read live: under load one case can start minutes after the first
const ago = (min: number): number => nowS() - min * 60 - 30;
const agents = (st: Record<string, string>): string =>
  JSON.stringify({ result: { agents: Object.entries(st).map(([name, s], i) => ({ name, agent_status: s, pane_id: `w1:p${i + 1}` })) } });
const ALL = (dev: string): string => agents({ lead: 'working', 'dev-a': dev, tester: 'working' });
const OPEN = `${D} dev-a T-1 DISPATCH round=1\n`;
const MENU = 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n';
const WS = (repo: string): string => JSON.stringify({ result: { workspaces: [{ label: `${repo.split('/').pop()} team`, workspace_id: 'w1' }] } });
const PANES = JSON.stringify({ result: { panes: [{ label: 'lead', pane_id: 'w1:p1' }, { label: 'dev-a', pane_id: 'w1:p2' }] } });

interface Case { log?: string; files?: Record<string, string>; home?: Record<string, string>; env?: Record<string, string>; conf?: string; ws?: boolean }
interface Out { code: number | null; herdr: string; events: string[]; kept: string[] }

const norm = (s: string): string => asBash(s).replace(/'[^'\n]*\/bin\/squad'|'[^'\n]*\/node' '[^'\n]*\/squad-ts\.mjs'/g, "'PROG'").replace(/\.lead-lines\/[0-9]+-[0-9]+-[0-9]+/g, '.lead-lines/LINE').replace(/\b1[0-9]{9}\b/g, (x) => (Math.abs(Number(x) - nowS()) < 120 ? 'NOW' : x)).replace(/[0-9]{2}:[0-9]{2}(?=[^0-9]|$)/g, 'HH:MM');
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

function run(cmd: 'bash' | 'ts', c: Case, live: number): Out {
  const log = c.log ?? '';
  const repo = teamRepo(c.conf ?? CONF, log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    mkdirSync(join(root, 'home'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(c.home ?? {})) { const f = join(root, 'home', n); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); }
    for (const [n, text] of Object.entries(c.files ?? {})) {
      const f = join(repo, '.team', n.replace('LIVE', String(live)));
      mkdirSync(join(f, '..'), { recursive: true });
      if (text.startsWith('-> ')) symlinkSync(text.slice(3).replace('LIVE', String(live)), f); else writeFileSync(f, text.replace('TEAMDIR', join(repo, '.team')), 'latin1');
    }
    const e: Record<string, string | undefined> = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), XDG_CACHE_HOME: join(root, 'home/.cache'),
      SQUAD_HEAVY_DIR: join(root, 'heavy'), MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', MOCK_AGENTS: ALL('idle'),
      ...(c.ws ? { MOCK_WS: WS(repo), MOCK_PANES: PANES } : {}), ...c.env };
    for (const [k, v] of Object.entries(e)) if (typeof v === 'string') e[k] = v.replace('TEAMDIR', join(repo, '.team'));
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'seats'], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? norm(herdrLog(readFileSync(join(root, 'log'), 'latin1')).replaceAll(join(repo, '.team'), 'TEAMDIR').replaceAll(repo, 'REPO')) : '';
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    const kept = [...walk(join(repo, '.team/observer')), ...walk(join(repo, '.team/seats')).map((x) => `seats/${x}`)].map((x) => norm(x.replaceAll(join(repo, '.team'), 'TEAMDIR').replaceAll(repo, 'REPO').replace(String(live), 'LIVE')));
    return { code: r.status, herdr, events, kept };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the per-seat tick: squad-ts does what bash does', () => {
  const sleeper = spawn('sleep', ['120'], { stdio: 'ignore' });
  const ON = `${CONF}seat_restart on\n`;
  const hook = (age: number, q = 'Allow the edit?'): string => `${ago(age)} hook 0 x\n${q}\n`;
  try {
    const cases: Record<string, () => Case> = {
      'herdr shows it blocked: its clock starts': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked') } }),
      'blocked for 6 min: the owner is told, with its question': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked'), MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: 'x\nShall I go on?\n' }, files: { 'observer/.watchdog/blocked-dev-a': `${ago(6)}\n` } }),
      'blocked 6 min, no question mark: its first line that is not empty': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked'), MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: '\n  Enter your authentication code\n' }, files: { 'observer/.watchdog/blocked-dev-a': `${ago(6)}\n` } }),
      'blocked, its hook recorded the question': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked') }, files: { 'seats/dev-a.owner-wait': hook(1) } }),
      'blocked, told 10 min ago: no reminder yet': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked') }, files: { 'seats/dev-a.owner-wait': hook(1), 'observer/.watchdog/held-wait-dev-a': `1 ${ago(10)}\n` } }),
      'blocked, told 40 min ago: a reminder': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked') }, files: { 'seats/dev-a.owner-wait': hook(1), 'observer/.watchdog/held-wait-dev-a': `1 ${ago(40)}\n` } }),
      'idle, a menu on its screen, no record: blocked': () => ({ log: OPEN, env: { MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: MENU }, files: { 'observer/.watchdog/blocked-dev-a': `${ago(6)}\n` } }),
      'idle, its hook record holds (narrow pane)': () => ({ log: OPEN, files: { 'seats/dev-a.owner-wait': hook(1) } }),
      'blocked, reminded 3 times: no more': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked') }, files: { 'seats/dev-a.owner-wait': hook(1), 'observer/.watchdog/held-wait-dev-a': `4 ${ago(40)}\n` } }),
      'no longer blocked: its alert and clock end': () => ({ log: OPEN, files: { 'observer/.watchdog/blocked-dev-a': `${ago(6)}\n`, 'observer/.watchdog/held-wait-dev-a': `1 ${ago(1)}\n` } }),
      'stalled (the look found it): the owner is told': () => ({ log: OPEN, files: { 'observer/.alerted/dev-a': 'stalled\n' } }),
      'a sign-in error: the owner is told': () => ({ log: OPEN, files: { 'observer/.alerted/dev-a': 'login\n' } }),
      'at work: its failure and stuck alerts end': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('working') }, files: { 'observer/.watchdog/held-fail-dev-a': '1 1\n', 'observer/.watchdog/held-stuck-dev-a': '1 1\n' } }),
      'a dev gone with its task open: logged once, the owner is told': () => ({ log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) } }),
      'gone, already logged': () => ({ log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'observer/.watchdog/held-gone-dev-a': `1 ${ago(5)}\n` } }),
      'the lead gone, no task': () => ({ env: { MOCK_AGENTS: agents({ 'dev-a': 'working', tester: 'working' }) } }),
      'a dev gone, no task: nothing': () => ({ env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) } }),
      "gone while 'squad up' runs: nothing": () => ({ log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'up.lock': '-> LIVE' } }),
      'runs without its squad options': () => ({ env: { MOCK_CMDLINE: 'claude --resume x' } }),
      'runs with its options: the marks end': () => ({ env: { MOCK_CMDLINE: 'claude --append-system-prompt-file TEAMDIR/seats/dev-a.md' }, files: { 'seats/dev-a.no-options': '', 'observer/.watchdog/bare-dev-a': '', 'observer/.watchdog/held-options-dev-a': '1 1\n' } }),
      'a restart note for its open task goes out': () => ({ log: OPEN, files: { 'seats/dev-a.note': 'T-1\n[squad] started again\n' } }),
      'a note for another task is dropped': () => ({ log: OPEN, files: { 'seats/dev-a.note': 'T-9\n[squad] old\n' } }),
      "a note's claim of a gone watch comes back and goes out": () => ({ log: OPEN, files: { 'seats/dev-a.note.claim.999999': 'T-1\n[squad] lost\n' } }),
      "a note's claim of a live watch is left": () => ({ log: OPEN, files: { 'seats/dev-a.note.claim.LIVE': 'T-1\n[squad] theirs\n' } }),
      'the whole team is down: nothing': () => ({ log: OPEN, env: { MOCK_AGENTS: agents({}) } }),
      'restart on, stopped after 3 restarts: the owner is told': () => ({ conf: ON, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'observer/.watchdog/restart-dev-a.stopped': '' } }),
      'restart on, 3 restarts in the hour: it stops': () => ({ conf: ON, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'observer/.watchdog/restart-dev-a': `${ago(50)}\n${ago(30)}\n${ago(12)}\n` } }),
      'restart on, the last restart 5 min ago: wait': () => ({ conf: ON, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'observer/.watchdog/restart-dev-a': `${ago(5)}\n` } }),
      'restart on, the last restart is ahead of the clock: the owner is told that its pane is closed (065)': () => ({ conf: ON, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'observer/.watchdog/restart-dev-a': `${ago(-60)}\n` } }),
      'restart on, held since a time ahead of the clock: the owner is told (065)': () => ({ conf: ON, ws: true, env: { MOCK_CMDLINE: 'claude --resume x' }, files: { 'seats/dev-a.heartbeat': `${ago(1)}\n`, 'observer/.watchdog/defer-dev-a': `${ago(-60)}\n` } }),
      'blocked since a time ahead of the clock: the owner is told (065)': () => ({ log: OPEN, env: { MOCK_AGENTS: ALL('blocked'), MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: 'x\nShall I go on?\n' }, files: { 'observer/.watchdog/blocked-dev-a': `${ago(-60)}\n` } }),
      'restart on, 3 restarts ahead of the clock do not stop it (065)': () => ({ conf: ON, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'observer/.watchdog/restart-dev-a': `${ago(-60)}\n${ago(-60)}\nx\n${ago(-60)}\n` } }),
      'restart on, 3 restarts at damaged times do not stop it (065)': () => ({ conf: ON, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'observer/.watchdog/restart-dev-a': `0${ago(50)}\n0${ago(30)}\n0${ago(12)}\n` } }),
      'a dialog recorded ahead of the clock ends when its prompt stays free (065)': () => ({ log: OPEN, env: { MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: 'Claude Code\n❯ \n' }, files: { 'seats/dev-a.owner-wait': `${ago(-60)} Bash 1 1\nAllow?\n`, 'seats/dev-a.owner-wait.free': `0 ${ago(1)}\n` } }),
      'a dialog whose free prompt was seen ahead of the clock: seen from now on (065)': () => { const at = ago(6); return { log: OPEN, env: { MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: 'Claude Code\n❯ \n' }, files: { 'seats/dev-a.owner-wait': `${at} Bash 1 1\nAllow?\n`, 'seats/dev-a.owner-wait.free': `${at} ${ago(-60)}\n` } }; },
      'restart on, its pane is closed': () => ({ conf: ON, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) } }),
      'restart on, bare, but its heavy run is alive: held': () => ({ conf: ON, ws: true, env: { MOCK_CMDLINE: 'claude --resume x' }, files: { 'seats/dev-a.heartbeat': `${ago(1)}\n` } }),
      'restart on, held for 12 min: the owner is told': () => ({ conf: ON, ws: true, env: { MOCK_CMDLINE: 'claude --resume x' }, files: { 'seats/dev-a.heartbeat': `${ago(1)}\n`, 'observer/.watchdog/defer-dev-a': `${ago(12)}\n` } }),
      'restart on, bare, text in its input line: held': () => ({ conf: ON, ws: true, env: { MOCK_CMDLINE: 'claude --resume x', MOCK_PANE_ONLY: 'dev-a', MOCK_PANE_TEXT: '──\n❯ a draft\n──\n' } }),
      'restart on, gone, a nameless agent in its pane: held': () => ({ conf: ON, ws: true, log: OPEN, env: { MOCK_AGENTS: JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: 'working', pane_id: 'w1:p1' }, { name: null, agent_status: 'idle', pane_id: 'w1:p2' }] } }) } }),
      'restart on, gone, a nameless agent in its pane, the key left out as herdr 0.9.5 does: held': () => ({ conf: ON, ws: true, log: OPEN, env: { MOCK_AGENTS: JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: 'working', pane_id: 'w1:p1' }, { agent_status: 'idle', pane_id: 'w1:p2' }] } }) } }),
      'restart on, gone, its pane is not a bare shell: held': () => ({ conf: ON, ws: true, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }), MOCK_CMDLINE: 'vim x' } }),
      'restart on, bare again after a restart: check its options': () => ({ conf: ON, env: { MOCK_CMDLINE: 'claude --resume x' }, files: { 'observer/.watchdog/bare-dev-a': '' } }),
      'restart on, bare and free: /exit, then started again': () => ({ conf: ON, ws: true, env: { MOCK_CMDLINE: 'claude --resume x', MOCK_PANE_ONLY: 'nobody', MOCK_AGENTS_GONE: agents({ lead: 'working', tester: 'working' }) }, files: { 'PROTOCOL.md': 'the protocol\n', 'roles/dev.md': 'the dev role\n' } }),
      'restart on, gone with its task: started again, its note kept': () => ({ conf: ON, ws: true, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'PROTOCOL.md': 'p\n', 'roles/dev.md': 'r\n', 'seats/dev-a.sessions': 'aaa-1\naaa-2\n', 'seats/dev-a.started': '' } }),
      'restart on, gone with a task that was sent back, test_once on: its note names the test report (064)': () => ({ conf: `${ON}test_once on\n`, ws: true, log: `${D} lead T-1 SENT_BACK from=CANDIDATE-1\n${OPEN}`, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'PROTOCOL.md': 'p\n', 'roles/dev.md': 'r\n', 'reports/T-1-test.md': 'x\n' } }),
      'restart on, gone, its own conversation resumed': () => ({ conf: ON, ws: true, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'PROTOCOL.md': 'p\n', 'roles/dev.md': 'r\n', 'seats/dev-a.session': 'bbb-1\n' }, home: { '.claude/projects/x/bbb-1.jsonl': '{"type":"user"}\n' } }),
      'restart on, gone, it does not start': () => ({ conf: ON, ws: true, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }), MOCK_FAIL: 'dev-a', MOCK_PANE_TEXT: 'Do you trust this folder?' }, files: { 'PROTOCOL.md': 'p\n', 'roles/dev.md': 'r\n' } }),
      'restart on, gone, herdr stops meanwhile': () => ({ conf: ON, ws: true, log: OPEN, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }), MOCK_STOPPED: 'dev-a' }, files: { 'PROTOCOL.md': 'p\n', 'roles/dev.md': 'r\n' } }),
      'restart on, the lead gone: started again, its note kept for it': () => ({ conf: ON, ws: true, env: { MOCK_AGENTS: agents({ 'dev-a': 'working', tester: 'working' }) }, files: { 'PROTOCOL.md': 'p\n', 'roles/lead.md': 'l\n' } }),
      'restart on, a codex seat gone: started with its pointer and sandbox': () => ({ conf: `${ON}`.replace('seat tester codex tester', 'seat tester codex tester --model x'), ws: true, log: `${D} tester T-1 DISPATCH round=1\n`, env: { MOCK_AGENTS: agents({ lead: 'working', 'dev-a': 'working' }), MOCK_PANES: JSON.stringify({ result: { panes: [{ label: 'tester', pane_id: 'w1:p3' }] } }) }, files: { 'PROTOCOL.md': 'p\n', 'roles/tester.md': 't\n' } }),
      'restart on, bare, it does not exit in time: it owes the start': () => ({ conf: ON, ws: true, env: { MOCK_CMDLINE: 'claude --resume x', MOCK_PANE_ONLY: 'nobody', SQUAD_EXIT_WAIT: '1' } }),
      'restart on, ended by squad with no task open: started again': () => ({ conf: ON, ws: true, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) }, files: { 'PROTOCOL.md': 'p\n', 'roles/dev.md': 'r\n', 'observer/.watchdog/restart-dev-a.undone': '' } }),
      'restart on, gone with no task open, not by squad: left alone': () => ({ conf: ON, ws: true, env: { MOCK_AGENTS: agents({ lead: 'working', tester: 'working' }) } }),
      'restart on, healthy: its stop and its waits end': () => ({ conf: ON, env: { MOCK_AGENTS: ALL('working') }, files: { 'observer/.watchdog/restart-dev-a.stopped': '', 'observer/.watchdog/restart-dev-a.undone': '', 'observer/.watchdog/defer-dev-a': '1\n', 'observer/.watchdog/held-restart-dev-a': '1 1\n' } }),
    };
    let told = 0; let logged = 0; let started = 0;
    for (const [name, make] of Object.entries(cases).filter(([n]) => n.includes(process.env.ONLY ?? ''))) { // ONLY: a part of the case names, to run fewer
      const c = make();
      const b = run('bash', c, sleeper.pid!);
      const t = run('ts', c, sleeper.pid!);
      assert.equal(t.code, b.code, `${name}: exit`);
      const once = (s: string): string => (name.includes('it does not exit in time') ? s.replace(/^(herdr agent list\n)\1+/gm, '$1') : s); // a look each second: their number is the clock's
      assert.equal(once(t.herdr), once(b.herdr), `${name}: herdr calls`);
      assert.deepEqual(t.events, b.events, `${name}: events`);
      assert.deepEqual(t.kept, b.kept, `${name}: files kept`);
      const undone = b.kept.some((x) => x.includes('restart-dev-a.undone'));
      if (name.includes('it does not exit in time')) assert.ok(undone && b.events.some((x) => x.includes('SEAT_RESTART_FAILED')), name);
      else if (name.startsWith('restart on')) assert.equal(undone, false, name);
      if (/(last restart is|held since a time|3 restarts) ahead of the clock/.test(name)) assert.match(b.herdr, /notification show squad: dev-a (is gone|needs a restart)/, name);
      if (/3 restarts (ahead|at damaged)/.test(name)) assert.ok(!b.events.some((x) => x.includes('SEAT_RESTART_STOPPED')), name);
      if (name.startsWith('blocked since a time ahead')) assert.match(b.herdr, /notification show squad: dev-a waits for you/, name);
      if (name.startsWith('a dialog recorded ahead')) assert.ok(!b.kept.some((x) => x.startsWith('seats/dev-a.owner-wait')), `${name}: ${b.kept.join('|')}`);
      if (name.startsWith('a dialog whose free prompt')) assert.ok(b.kept.some((x) => /^seats\/dev-a\.owner-wait\.free: [0-9]+ NOW/.test(x)), `${name}: ${b.kept.join('|')}`);
      if (name.includes('ended by squad with no task')) assert.match(b.herdr, /agent start dev-a/, name);
      if (name.includes('not by squad')) assert.doesNotMatch(b.herdr, /agent start/, name);
      told += (b.herdr.match(/notification show /g) ?? []).length;
      logged += b.events.filter((x) => / SEAT_/.test(x)).length;
      started += (b.herdr.match(/agent start /g) ?? []).length;
    }
    assert.ok(told >= 12 && logged >= 3 && started >= 6, `bash told the owner ${told} times, logged ${logged} seat events, started ${started} agents`); // the test is not empty
  } finally { sleeper.kill(); }
});
