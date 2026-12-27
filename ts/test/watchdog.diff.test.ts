// Differential test of the watchdog (ticket 048d2): bash's `watchdog_tick` (its parts 1-3; the later ticks are stubbed,
// they have tests of their own) and `squad-ts _tick watchdog` on two copies of the same team, with the smoke test's herdr
// stand-in. 1. A stall: no event for stall_alert_minutes while a task waits for the lead: STALLED once, the lead is told,
// the owner is told. 2. A seat at its usage limit: LIMIT once, the owner is told, or with limit_fallback a Claude seat gets
// Escape and /model. 3. Claude's week at 80 %: the owner is told once a day.
// Compared: exit, the herdr calls, the new events (without their date) and the files left in observer/.watchdog and
// seats/. The minutes of "no event for N min" come from the clock: they are compared within the time the two runs took.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
// after Escape: the screen goes back to a prompt (PANE_CLEARS), or herdr lists the seats as AFTER_KEYS says
const WRAP = `#!/usr/bin/env bash
k="$(dirname "$MOCK_LOG")/keyed"
[ "$1 $2" != "agent send-keys" ] || { : >"$k"; [ -z "\${PANE_CLEARS:-}" ] || rm -f "$MOCK_PANE_FILE"; }
[ "$1 $2" != "agent list" ] || [ -z "\${AFTER_KEYS:-}" ] || [ ! -e "$k" ] || { echo "herdr $* sock=" >>"$MOCK_LOG"; echo "$AFTER_KEYS"; exit 0; }
exec "$(dirname "$0")/herdr-mock" "$@"
`;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b codex dev\nnotify_os off\n';
const FALLBACK = `${CONF}limit_fallback sonnet\n`;
const DRIVE = driver('seats_tick() { :; }; notices_tick() { :; }; lead_lines_tick() { :; }; owner_wait_tick() { :; }; ready_tick() { :; }; nightly_tick() { :; }\nwatchdog_tick || true\n'); // as the watch calls it: errexit is off inside
const pad = (n: number): string => String(n).padStart(2, '0');
const local = (ms: number): string => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const ago = (min: number): string => local(Date.now() - min * 60_000);
const agents = (a: Record<string, string>): string => JSON.stringify({ result: { agents: Object.entries(a).map(([name, st]) => ({ name, agent_status: st, pane_id: `w1:${name}` })) } });
const IDLE = agents({ lead: 'idle', 'dev-a': 'idle', 'dev-b': 'idle' });
const SHOWN = '{"result":{"reason":"shown"}}';
const LIMIT = "You've hit your limit · resets 3pm (Europe/Paris)\n> ";
const PROMPT = 'Claude Code\n❯ ';

function tree(d: string, at = ''): string[] {
  if (!existsSync(d)) return [];
  return readdirSync(d).sort().flatMap((n) => {
    const p = join(d, n), r = `${at}${n}`;
    return statSync(p).isDirectory() ? [`${r}/`, ...tree(p, `${r}/`)] : [`${r}=${readFileSync(p, 'latin1').replace(/ [0-9]{10}\n$/, ' NOW\n')}`];
  });
}
// "for N min" in minutes, and the text with each N as AGE
function minutes(s: string): { text: string; mins: number[] } {
  const mins: number[] = [];
  return { text: s.replace(/([Nn]o event for )([0-9]+)( min)/g, (_m, a: string, n: string, b: string) => { mins.push(Number(n)); return `${a}AGE${b}`; }), mins };
}

interface Case { conf?: string; log: () => string; files?: Record<string, string>; env?: Record<string, string>; lock?: boolean; usage?: object; waitLink?: boolean; waitPipe?: boolean }
interface Out { code: number | null; herdr: string; events: string; left: string[] }
function run(cmd: 'bash' | 'ts', c: Case, log: string): Out {
  const repo = teamRepo(c.conf ?? CONF, log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(join(root, 'home')); mkdirSync(join(root, 'cache/squad'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr-mock'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr-mock'), 0o755);
    writeFileSync(join(root, 'bin/herdr'), WRAP); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(c.files ?? {})) { const p = join(repo, '.team', n); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); }
    if (c.waitLink) { writeFileSync(join(repo, '.team/other'), '1 1 1\nx\n'); symlinkSync('other', join(repo, '.team/owner-wait')); }
    if (c.waitPipe) spawnSync('mkfifo', [join(repo, '.team/owner-wait')]);
    if (c.lock) { mkdirSync(join(root, 'heavy')); symlinkSync(`dev-b@x:1:${Math.floor(Date.now() / 1000)}`, join(root, 'heavy/lock')); }
    if (c.usage) writeFileSync(join(root, 'cache/squad/claude-usage.json'), JSON.stringify(c.usage));
    const pane = join(root, 'pane');
    const e: Record<string, string> = { ...process.env as Record<string, string>, LC_ALL: 'C', HOME: join(root, 'home'), XDG_CACHE_HOME: join(root, 'cache'), SQUAD_HEAVY_DIR: join(root, 'heavy'),
      SQUAD_MODEL_WAIT: '0', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', MOCK_AGENTS: IDLE, MOCK_NOTIFY: SHOWN, MOCK_PANE_FILE: pane, ...c.env };
    delete e.HERDR_SOCKET_PATH;
    if (e.SCREEN !== undefined) writeFileSync(pane, e.SCREEN);
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'watchdog'], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')).replaceAll(repo.split('/').pop()!, 'REPO') : '';
    const n = log.split('\n').filter((l) => l !== '').length;
    const events = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '').slice(n).map((l) => `${l.slice(20)}\n`).join('').replaceAll(repo.split('/').pop()!, 'REPO');
    return { code: r.status, herdr, events, left: [...tree(join(repo, '.team/observer/.watchdog'), 'watchdog/'), ...tree(join(repo, '.team/seats'), 'seats/')] };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the watchdog: squad-ts does what bash does', () => {
  const waits = (m = 45) => () => `${ago(m + 5)} dev-a T-1 DISPATCH round=1\n${ago(m)} dev-a T-1 DONE ready\n${ago(m)} observer - OBSERVE x\n`;
  const at = (m: number) => Math.floor((Date.now() - m * 60_000) / 1000);
  const limitOf = (min: number) => `${at(min)} resets 3pm (Europe/Paris)\n`;
  const cases: Record<string, Case> = {
    'a stall: the lead and the owner are told, STALLED once': { log: waits() },
    'a stall, the lead and herdr cannot be reached': { log: waits(), env: { MOCK_DOWN: '1' } },
    'a stall already told: only the owner, at most every 30 min': { log: waits(), files: {} },
    'no stall yet': { log: waits(10) },
    'a seat at work is no stall': { log: waits(), env: { MOCK_AGENTS: agents({ lead: 'idle', 'dev-a': 'working', 'dev-b': 'idle' }) } },
    'the owner is waited for: no stall': { log: waits(), files: { 'owner-wait': 'x\n' } },
    'a link stands where the wait for the owner is kept: it is no wait, a stall': { log: waits(), waitLink: true },
    'a pipe stands there: a stall': { log: waits(), waitPipe: true },
    'the heavy lock is held: no stall': { log: waits(), lock: true },
    'nothing waits for the lead; an old alert ends': { log: () => `${ago(50)} dev-a T-1 DISPATCH round=1\n`, files: { 'observer/.watchdog/held-stall-123': '1 1765000000\n' } },
    'an approved task with a candidate run after it waits for nobody': { log: () => `${ago(60)} reviewer T-1 APPROVE ok\n${ago(55)} tester CANDIDATE-1 DISPATCH c\n` },
    'an approved task, its candidate ended: it waits': { log: () => `${ago(60)} tester CANDIDATE-1 DISPATCH c\n${ago(58)} tester CANDIDATE-1 PASS\n${ago(55)} reviewer T-1 APPROVE ok\n` },
    'a seat at its limit: LIMIT, the owner is told': { log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT } },
    'a seat at its limit, told before: no new LIMIT': { log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT }, files: { 'observer/.watchdog/limit-dev-a': '', 'observer/.watchdog/held-limit-dev-a': `1 ${at(5)}\n` } },
    'a seat at work keeps no limit alert': { log: waits(5), env: { MOCK_AGENTS: agents({ lead: 'idle', 'dev-a': 'working', 'dev-b': 'idle' }) }, files: { 'observer/.watchdog/held-limit-dev-a': `1 ${at(5)}\n` } },
    'a limit that is over: its marks go': { log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: PROMPT }, files: { 'observer/.watchdog/limit-dev-a': '', 'observer/.watchdog/fallback-dev-a': '', 'observer/.watchdog/held-limit-dev-a': `1 ${at(5)}\n` } },
    'the hook reported a limit the screen does not show': { log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: PROMPT }, files: { 'seats/dev-a.limit': limitOf(2) } },
    'limit_fallback: Escape, then /model; the seat leaves its dialog': { conf: FALLBACK, log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT, MOCK_PANE_TEXT: PROMPT, PANE_CLEARS: '1' }, files: { 'seats/dev-a.limit': limitOf(2) } },
    'limit_fallback: the screen still shows the limit words': { conf: FALLBACK, log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT }, files: { 'seats/dev-a.limit': limitOf(2) } },
    'limit_fallback: at work after Escape, /model is not typed': { conf: FALLBACK, log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT, AFTER_KEYS: agents({ lead: 'idle', 'dev-a': 'working', 'dev-b': 'idle' }) }, files: { 'seats/dev-a.limit': limitOf(2) } },
    'limit_fallback: a dialog gets no key': { conf: FALLBACK, log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT, MOCK_AGENTS: agents({ lead: 'idle', 'dev-a': 'blocked', 'dev-b': 'idle' }) } },
    'limit_fallback: switched before, still at its limit': { conf: FALLBACK, log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT }, files: { 'observer/.watchdog/limit-dev-a': '', 'observer/.watchdog/fallback-dev-a': '', 'seats/dev-a.limit': limitOf(2) } },
    'limit_fallback: a Codex seat is not switched': { conf: FALLBACK, log: waits(5), env: { MOCK_PANE_ONLY: 'dev-b', SCREEN: LIMIT } },
    'the owner is not shown the notice: NOTIFY_NOT_SHOWN': { log: waits(5), env: { MOCK_PANE_ONLY: 'dev-a', SCREEN: LIMIT, MOCK_NOTIFY: '{"error":{"code":"muted"}}' } },
    "Claude's week at 85 %": { log: waits(5), usage: { p7: 85.4, r7: at(-600) } },
    "Claude's week at 85 %, past its reset": { log: waits(5), usage: { p7: 85.4, r7: at(600) } },
    "Claude's week at 79 %": { log: waits(5), usage: { p7: 79.9 } },
    'an empty log': { log: () => '' },
  };
  // a stall already told: its marks, for the same last event (the date of the newest counted line)
  cases['a stall already told: only the owner, at most every 30 min']!.log = (() => { const l = waits()(); const key = Math.floor(new Date(l.split('\n')[1]!.slice(0, 19).replace(' ', 'T')).getTime() / 1000);
    cases['a stall already told: only the owner, at most every 30 min']!.files = { [`observer/.watchdog/stall-${key}`]: '', [`observer/.watchdog/stall-${key}.logged`]: '', [`observer/.watchdog/held-stall-${key}`]: `1 ${at(10)}\n` }; return () => l; })();
  const seen = { STALLED: 0, LIMIT: 0, FALLBACK: 0, week: 0, notThrough: 0 };
  for (const [name, c] of Object.entries(cases)) {
    const log = c.log(), start = Date.now();
    const b = run('bash', c, log), t = run('ts', c, log);
    const slack = Math.ceil((Date.now() - start) / 60_000) + 1;
    assert.equal(b.code, 0, `${name}: bash ends well`);
    assert.equal(t.code, b.code, `${name}: exit`);
    for (const k of ['herdr', 'events'] as const) {
      const [x, y] = [minutes(b[k]), minutes(t[k])];
      assert.equal(y.text, x.text, `${name}: ${k}`);
      x.mins.forEach((m, i) => assert.ok(y.mins[i]! >= m && y.mins[i]! <= m + slack, `${name}: ${y.mins[i]} min after ${m}`));
    }
    assert.deepEqual(t.left, b.left, `${name}: files left`);
    seen.STALLED += (b.events.match(/ STALLED /g) ?? []).length; seen.LIMIT += (b.events.match(/ LIMIT /g) ?? []).length;
    seen.FALLBACK += (b.events.match(/ FALLBACK /g) ?? []).length; seen.week += (b.herdr.match(/Claude week/g) ?? []).length;
    seen.notThrough += (b.herdr.match(/did not go through/g) ?? []).length;
  }
  assert.deepEqual(seen, { STALLED: 5, LIMIT: 8, FALLBACK: 2, week: 1, notThrough: 1 }, 'what bash did in these cases'); // the test is not empty
});
