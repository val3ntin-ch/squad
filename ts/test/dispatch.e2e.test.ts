// End-to-end differential test of `squad dispatch`: bin/squad and squad-ts run on two copies of the same team, each with
// the smoke test's stand-in for herdr (taken from test/smoke.sh, so there is one copy of it). Compared: exit code,
// stdout, stderr, the lines added to events.log, and every prompt, key and notification sent to herdr. Dates, process
// ids and the temp folders are normalized; reads of herdr (agent list, agent read) may differ in number and are not
// compared.
import './env.ts';
import { asBash } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BASH = join(here, '../../bin/squad');
const TS = join(here, '../dist/squad-ts.mjs');

function standIn(): string {
  const smoke = readFileSync(join(here, '../../test/smoke.sh'), 'utf8');
  const m = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(smoke);
  assert.ok(m, 'test/smoke.sh has its herdr stand-in');
  return `${m[1]}\n`;
}
const HERDR = standIn();

interface Scenario {
  readonly name: string;
  readonly conf: string;
  readonly log?: string;
  readonly files?: Readonly<Record<string, string>>; // paths under .team
  readonly env?: Readonly<Record<string, string>>;
  readonly args: readonly string[];
  // changes after the call, at these seconds, in both copies (paths under the root): a seat that becomes free, a
  // dialog that closes, a withdrawal; then the test waits for the queue's waiter to end
  readonly later?: readonly { readonly at: number; readonly write?: readonly [string, string]; readonly append?: readonly [string, string]; readonly remove?: string; readonly empty?: string; readonly mkdir?: string; readonly signal?: NodeJS.Signals }[];
  readonly root?: Readonly<Record<string, string>>; // files under the root before the call (the stand-in's state)
  readonly modes?: Readonly<Record<string, number>>; // file modes under the root, set before the call
  readonly repo?: string; // the repository folder's name (default: repo)
}

const TEAM = `seat lead claude lead
seat dev-a claude dev
seat dev-b codex dev
seat observer claude observer
`;

// one root per program: bin/ (herdr and the agents), home/, repo/ with .team, log (the stand-in's record)
function setup(s: Scenario): string {
  const root = mkdtempSync(join(tmpdir(), 'sqts-e2e-'));
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'bin/herdr'), HERDR);
  chmodSync(join(root, 'bin/herdr'), 0o755);
  for (const a of ['claude', 'codex']) { writeFileSync(join(root, 'bin', a), '#!/bin/sh\n'); chmodSync(join(root, 'bin', a), 0o755); }
  // the operating system's notification (notify_os): a stand-in that records the call, as in the smoke test
  writeFileSync(join(root, 'bin/osascript'), '#!/bin/sh\necho "osascript $*" >>"$MOCK_LOG"\n');
  chmodSync(join(root, 'bin/osascript'), 0o755);
  const repo = join(root, s.repo ?? 'repo');
  mkdirSync(join(repo, '.team/tasks'), { recursive: true });
  spawnSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, '.team/team.conf'), s.conf);
  if (s.log !== undefined) writeFileSync(join(repo, '.team/events.log'), s.log);
  for (const [p, text] of Object.entries(s.root ?? {})) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); }
  for (const [p, text] of Object.entries(s.files ?? {})) { // <team>: the team folder as find_repo names it
    mkdirSync(dirname(join(repo, '.team', p)), { recursive: true });
    writeFileSync(join(repo, '.team', p), text.replaceAll('<team>', realpathSync(join(repo, '.team'))));
  }
  for (const [p, mode] of Object.entries(s.modes ?? {})) chmodSync(join(root, p), mode);
  return root;
}

interface Result { code: number | null; out: string; err: string; events: string; herdr: string; queue: string; pending: string }

function run(cmd: readonly string[], s: Scenario): Result {
  const root = setup(s);
  const repo = join(root, s.repo ?? 'repo');
  if (cmd[0] === process.execPath) symlinkSync('squad-ts', join(repo, '.team/.runtime')); // decision 3: a team of squad-ts
  const before = existsSync(join(repo, '.team/events.log')) ? readFileSync(join(repo, '.team/events.log'), 'latin1').length : 0;
  const r = spawnSync(cmd[0]!, [...cmd.slice(1), 'dispatch', ...s.args], {
    cwd: repo, encoding: 'latin1', timeout: 60_000,
    env: {
      PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), XDG_CONFIG_HOME: join(root, 'home/.config'), LC_ALL: 'C',
      MOCK_LOG: join(root, 'log'), SQUAD_MODEL_WAIT: '0', SQUAD_DISPATCH_WAIT: '4', SQUAD_QUEUE_POLL: '1',
      ...Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, v.replace('<root>', root)])),
    },
  });
  const norm = (t: string): string => t.split(root).join('<root>')
    .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}/g, '<date>')
    .replace(/\bid=[0-9]+-[0-9]+/g, 'id=<id>').replace(/\(process [0-9]+\)/g, '(process <n>)');
  const t0 = Date.now();
  const seen = new Set(waiters(join(repo, '.team/seats'))); // every waiter seen: a step can remove its request file
  for (const step of s.later ?? []) {
    const wait = t0 + step.at * 1000 - Date.now();
    if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    for (const pid of waiters(join(repo, '.team/seats'))) seen.add(pid);
    if (step.write) writeFileSync(join(root, step.write[0]), step.write[1]);
    if (step.append) appendFileSync(join(root, step.append[0]), step.append[1]);
    if (step.remove) rmSync(join(root, step.remove), { force: true });
    if (step.mkdir) mkdirSync(join(root, step.mkdir), { recursive: true });
    if (step.empty) for (const n of existsSync(join(root, step.empty)) ? readdirSync(join(root, step.empty)) : []) rmSync(join(root, step.empty, n));
    if (step.signal) { // a live waiter must be there to stop (at most 10 s)
      const until = Date.now() + 10_000;
      while (waiters(join(repo, '.team/seats')).length === 0 && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      const live = waiters(join(repo, '.team/seats'));
      assert.ok(live.length > 0, `${cmd[0]}: a live waiter to stop at ${step.at} s`);
      for (const pid of live) { process.kill(pid, step.signal); gone(pid); }
    }
  }
  if (s.later) waitQueue(join(repo, '.team/seats'), seen);
  const queueLog = join(repo, '.team/seats', `${s.args[0]}.queue.log`);
  const events = existsSync(join(repo, '.team/events.log')) ? readFileSync(join(repo, '.team/events.log'), 'latin1').slice(before) : '';
  const calls = existsSync(join(root, 'log')) ? asBash(readFileSync(join(root, 'log'), 'latin1')) : '';
  const effects = calls.split('\n').filter((l) => /^(herdr (agent prompt|agent send-keys|notification show|agent start) |osascript )/.test(l)).join('\n');
  const queue = existsSync(queueLog) && statSync(queueLog).isFile() ? readFileSync(queueLog, 'latin1') : '';
  const pend = join(repo, '.team/seats', `${s.args[0]}.pending`);
  const pending = existsSync(pend) ? readdirSync(pend).map((n) => n.replace(/^[0-9]+-[0-9]+-/, '<n>-<pid>-')).join(' ') : '';
  // bash's own shell errors (its script and line) and the errors of the tools it runs (rm, grep: worded by BSD or
  // GNU) on a broken file: squad-ts prints no such line (a known limit); the outcome is compared
  const err = r.stderr.split('\n').filter((l) => !/bin\/squad: line [0-9]+: |^(rm|grep|mv|ln|cat|mkdir|cut): /.test(l)).join('\n');
  return { pending, code: r.status, out: norm(r.stdout), err: norm(err), events: norm(events), herdr: norm(effects), queue: norm(queue) };
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = (pid: number): void => { for (let i = 0; i < 250 && alive(pid); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); };
// the live waiters: the pid in the name of each pending file whose process runs
function waiters(seats: string): number[] {
  if (!existsSync(seats)) return [];
  return readdirSync(seats).filter((n) => n.endsWith('.pending')).flatMap((d) => readdirSync(join(seats, d)))
    .map((n) => Number(n.split('-')[1])).filter((pid) => pid > 0 && alive(pid));
}

// the queue's waiters are done: none of the waiters seen runs, no live waiter has a request, no delivery lock (60 s)
function waitQueue(seats: string, seen: ReadonlySet<number>): void {
  const end = Date.now() + 60_000;
  for (;;) {
    const busy = [...seen].some(alive) || waiters(seats).length > 0 || (existsSync(seats) && readdirSync(seats).some((n) => n.endsWith('.dispatching')));
    if (!busy) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); return; }
    assert.ok(Date.now() < end, 'the queue ended within 60 s');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
}

const AGENTS_IDLE = '{"result":{"agents":[{"name":"dev-a","agent_status":"idle"},{"name":"rev","agent_status":"idle"},{"name":"lead","agent_status":"idle"}]}}';
const WORKING = '✻ Working… (esc to interrupt)\n❯ ';
const MENU = 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel\n';
const WITHDRAW = '2026-12-01 10:00:00 lead T-1 WITHDRAWN\n';

const SCENARIOS: readonly Scenario[] = [
  { name: 'no arguments', conf: TEAM, args: [] },
  { name: 'a task id with markup', conf: TEAM, args: ['dev-a', '<img>'] },
  { name: 'no such seat', conf: TEAM, args: ['dev-x', 'T-1'] },
  { name: 'the lead to itself', conf: TEAM, args: ['lead', 'T-1'] },
  { name: 'an idle dev starts its task', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, files: { 'tasks/T-1.md': '# T-1\n' }, args: ['dev-a', 'T-1'] },
  { name: 'a dev that never starts', conf: TEAM, env: { MOCK_DYNAMIC: '1', MOCK_NEVER_WORK: '1', SQUAD_DISPATCH_WAIT: '2' }, args: ['dev-a', 'T-1'] },
  { name: 'the task is with another dev', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, log: '2026-11-20 10:00:00 dev-b T-1 DISPATCH round=1\n', args: ['dev-a', 'T-1'] },
  { name: '--reassign moves it', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, log: '2026-11-20 10:00:00 dev-b T-1 DISPATCH round=1\n', args: ['dev-a', 'T-1', '--reassign'] },
  { name: 'a dev with no contract from an idle tester', conf: `${TEAM}seat tester claude tester\n`, env: { MOCK_DYNAMIC: '1' }, args: ['dev-a', 'T-1'] },
  { name: '--contract to a dev', conf: `${TEAM}seat tester claude tester\n`, env: { MOCK_DYNAMIC: '1' }, args: ['dev-a', 'T-1', '--contract'] },
  { name: '--contract to a dev with a contract', conf: `${TEAM}seat tester claude tester\n`, env: { MOCK_DYNAMIC: '1' }, files: { 'reports/T-1-contract.md': 'rows\n' }, args: ['dev-a', 'T-1', '--contract'] },
  { name: 'a dev with its contract', conf: `${TEAM}seat tester claude tester\n`, env: { MOCK_DYNAMIC: '1' }, files: { 'reports/T-1-contract.md': 'rows\n' }, args: ['dev-a', 'T-1'] },
  { name: 'own text', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, args: ['dev-a', 'T-1', 'Fix', 'the', 'build.'] },
  {
    name: 'a fix after a review round', conf: `${TEAM}seat rev claude reviewer dev-a\n`, env: { MOCK_DYNAMIC: '1' },
    log: '2026-11-20 10:00:00 dev-a T-1 DISPATCH round=1\n2026-11-20 10:10:00 dev-a T-1 DONE\n2026-11-20 10:20:00 rev T-1 CHANGES head=aaa\n',
    args: ['dev-a', 'T-1'],
  },
  {
    name: 'the round limit', conf: `${TEAM}seat rev claude reviewer dev-a\nround_limit 1\n`, env: { MOCK_DYNAMIC: '1' },
    files: { 'reports/T-1-review-1.md': 'Reviewed: task/T-1 @ aaa\n' },
    log: '2026-11-20 10:00:00 dev-a T-1 DISPATCH round=1\n2026-11-20 10:10:00 dev-a T-1 DONE\n2026-11-20 10:20:00 rev T-1 CHANGES head=aaa\n',
    args: ['dev-a', 'T-1'],
  },
  {
    name: '--escalate on a seat with its model', conf: 'seat lead claude lead\nseat dev-a claude dev - --model claude-opus-5-6\nescalate_model claude-test-tier\n',
    env: { MOCK_DYNAMIC: '1' }, args: ['dev-a', 'T-1', '--escalate'],
  },
  { name: 'herdr cannot be reached', conf: TEAM, env: { MOCK_DOWN: '1' }, args: ['dev-a', 'T-1'] },
  {
    name: 'a busy seat: queued, then sent when it is free', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' },
    later: [{ at: 2, write: ['state', 'idle'] }], args: ['dev-a', 'T-1'],
  },
  {
    name: 'a dialog on the screen: queued, then sent when it closes', conf: TEAM, env: { MOCK_DYNAMIC: '1', MOCK_PANE_FILE: '<root>/menu' }, root: { menu: MENU },
    later: [{ at: 3, remove: 'menu' }], args: ['dev-a', 'T-1'],
  },
  {
    name: 'a queued task withdrawn by the lead', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' },
    later: [{ at: 2, append: ['repo/.team/events.log', WITHDRAW] }, { at: 4, write: ['state', 'idle'] }], args: ['dev-a', 'T-1'],
  },
  { name: 'own text that is not ASCII', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, args: ['dev-a', 'T-1', 'Fix', 'ș', 'and', 'é.'] },
  {
    name: 'own text that is not ASCII, through the queue', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' },
    later: [{ at: 2, write: ['state', 'idle'] }], args: ['dev-a', 'T-1', 'Fix', 'ș.'],
  },
  {
    name: 'a queued waiter stopped by SIGTERM keeps its request and sends nothing', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' },
    later: [{ at: 2, signal: 'SIGTERM' }, { at: 3, write: ['state', 'idle'] }, { at: 5 }], args: ['dev-a', 'T-1'],
  },
  {
    name: 'a reviewer, with no seats folder yet', conf: `${TEAM}seat rev claude reviewer dev-a\n`, args: ['rev', 'T-1'],
    env: { MOCK_AGENTS: AGENTS_IDLE, MOCK_PANE_TEXT: WORKING },
  },
  {
    name: 'a reviewer, and the .review of a seat that left team.conf', conf: `${TEAM}seat rev claude reviewer dev-a\n`, args: ['rev', 'T-1'],
    env: { MOCK_AGENTS: AGENTS_IDLE, MOCK_PANE_TEXT: WORKING }, files: { 'seats/old-rev.review': 'T-1 <team>/reports/T-1-review-1.md\n' },
  },
  {
    name: 'a queued task refused when it is delivered (another dev took it)', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' },
    later: [{ at: 2, append: ['repo/.team/events.log', '2026-12-01 10:00:00 dev-b T-1 DISPATCH round=1\n'] }, { at: 3, write: ['state', 'idle'] }], args: ['dev-a', 'T-1'],
  },
  {
    name: 'a queued task whose seat is gone for a whole wait', conf: TEAM, env: { MOCK_DYNAMIC: '1', SQUAD_DISPATCH_QUEUE_WAIT: '3' }, root: { state: 'working' },
    later: [{ at: 1, write: ['state', 'off'] }], args: ['dev-a', 'T-1'],
  },
  {
    name: 'a queued task whose place in the queue is removed', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' },
    later: [{ at: 2, empty: 'repo/.team/seats/dev-a.pending' }], args: ['dev-a', 'T-1'],
  },
  // CodeRabbit's review of PR 47
  {
    name: 'a log with CRLF line ends', conf: TEAM, env: { MOCK_DYNAMIC: '1' },
    log: '2026-11-20 10:00:00 dev-a T-1 DISPATCH round=1\r\n2026-11-20 10:10:00 dev-a T-1 DONE\r\n2026-11-20 10:20:00 lead T-1 APPROVE head=abc\r\n',
    args: ['dev-a', 'T-1'],
  },
  { name: 'a folder where the contract is', conf: `${TEAM}seat tester claude tester\n`, env: { MOCK_DYNAMIC: '1' }, files: { 'reports/T-1-contract.md/x': '' }, args: ['dev-a', 'T-1'] },
  { name: "a folder where the seat's note is", conf: TEAM, env: { MOCK_DYNAMIC: '1' }, files: { 'seats/dev-a.note/x': '' }, args: ['dev-a', 'T-1'] },
  { name: 'a repository path that is not ASCII', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, repo: 'repo-ș', args: ['dev-a', 'T-1'] },
  {
    name: 'a folder where the queue log is', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' }, files: { 'seats/dev-a.queue.log/x': '' },
    later: [{ at: 1 }], args: ['dev-a', 'T-1'],
  },
  {
    name: 'a queued contract request, and a folder appears where the contract goes', conf: `${TEAM}seat tester claude tester\n`,
    env: { MOCK_DYNAMIC: '1', MOCK_TESTER: 'working' },
    later: [{ at: 1, mkdir: 'repo/.team/reports/T-1-contract.md' }, { at: 4, append: ['repo/.team/events.log', '2026-12-01 10:00:00 lead T-1 WITHDRAWN\n'] }], args: ['tester', 'T-1', '--contract'],
  },
  {
    name: 'a waiter stopped by SIGTERM while it delivers', conf: TEAM, env: { MOCK_DYNAMIC: '1', MOCK_PROMPT_SLEEP: '3' }, root: { state: 'working' },
    later: [{ at: 2, write: ['state', 'idle'] }, { at: 4, signal: 'SIGTERM' }], args: ['dev-a', 'T-1'],
  },
  {
    name: 'a Codex usage file that cannot be read', conf: TEAM, env: { MOCK_DYNAMIC: '1' },
    root: { 'home/.codex/sessions/rollout-1.jsonl': '{"rate_limits":{"primary":{"used_percent":5}}}\n' }, modes: { 'home/.codex/sessions/rollout-1.jsonl': 0 },
    args: ['dev-a', 'T-1'],
  },
  { name: 'a seat herdr does not list', conf: TEAM, env: { MOCK_AGENTS: '{"result":{"agents":[]}}' }, args: ['dev-b', 'T-1'] },
];

for (const s of SCENARIOS) {
  test(`dispatch, ${s.name}: squad-ts does what bash does`, () => {
    const b = run([BASH], s);
    const t = run([process.execPath, TS], s);
    assert.equal(t.code, b.code, `exit code\nbash: ${b.err}\nts: ${t.err}`);
    assert.equal(t.out, b.out, 'stdout');
    assert.equal(t.err, b.err, 'stderr');
    assert.equal(t.events, b.events, 'events.log');
    assert.equal(t.herdr, b.herdr, 'herdr calls');
    assert.equal(t.queue, b.queue, 'the queue log');
    assert.equal(t.pending, b.pending, 'the requests left in the queue');
  });
}

// review of the typescript branch: the request file is written by the call, not by its waiter after a node start (about
// 60 ms, more under load), so a second dispatch right after it sees it (first come, first served, ticket 047a)
test('a queued dispatch: its request file is there when the call returns', () => {
  const s: Scenario = { name: 'queued', conf: TEAM, env: { MOCK_DYNAMIC: '1' }, root: { state: 'working' }, args: ['dev-a', 'T-1'] };
  const root = setup(s), repo = join(root, 'repo');
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const r = spawnSync(process.execPath, [TS, 'dispatch', 'dev-a', 'T-1'], { cwd: repo, encoding: 'latin1', env: {
      PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), XDG_CONFIG_HOME: join(root, 'home/.config'), LC_ALL: 'C',
      MOCK_LOG: join(root, 'log'), SQUAD_MODEL_WAIT: '0', SQUAD_DISPATCH_WAIT: '4', SQUAD_QUEUE_POLL: '1', MOCK_DYNAMIC: '1' } });
    const names = readdirSync(join(repo, '.team/seats/dev-a.pending'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(names.length, 1, `one request file at once: ${names.join(' ')}`);
    assert.match(names[0]!, /^2[0-9]+-[0-9]+-T-1$/);
    const waiter = Number(names[0]!.split('-')[1]);
    // the waiter takes that file as its own and writes no second one: wait until it has asked herdr (it runs by then)
    const calls = (): number => (existsSync(join(root, 'log')) ? readFileSync(join(root, 'log'), 'latin1').split('\n').length : 0);
    const n0 = calls(), until = Date.now() + 10_000;
    while (Date.now() < until && calls() <= n0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    assert.ok(calls() > n0, 'the waiter ran');
    assert.deepEqual(readdirSync(join(repo, '.team/seats/dev-a.pending')), names);
    process.kill(waiter, 'SIGKILL'); gone(waiter);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
