// End-to-end differential test of `squad dispatch`: bin/squad and squad-ts run on two copies of the same team, each with
// the smoke test's stand-in for herdr (taken from test/smoke.sh, so there is one copy of it). Compared: exit code,
// stdout, stderr, the lines added to events.log, and every prompt, key and notification sent to herdr. Dates, process
// ids and the temp folders are normalized; reads of herdr (agent list, agent read) may differ in number and are not
// compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  readonly later?: readonly { readonly at: number; readonly write?: readonly [string, string]; readonly append?: readonly [string, string]; readonly remove?: string }[];
  readonly root?: Readonly<Record<string, string>>; // files under the root before the call (the stand-in's state)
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
  const repo = join(root, 'repo');
  mkdirSync(join(repo, '.team/tasks'), { recursive: true });
  spawnSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, '.team/team.conf'), s.conf);
  if (s.log !== undefined) writeFileSync(join(repo, '.team/events.log'), s.log);
  for (const [p, text] of Object.entries(s.root ?? {})) writeFileSync(join(root, p), text);
  for (const [p, text] of Object.entries(s.files ?? {})) {
    mkdirSync(dirname(join(repo, '.team', p)), { recursive: true });
    writeFileSync(join(repo, '.team', p), text);
  }
  return root;
}

interface Result { code: number | null; out: string; err: string; events: string; herdr: string; queue: string }

function run(cmd: readonly string[], s: Scenario): Result {
  const root = setup(s);
  const repo = join(root, 'repo');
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
  for (const step of s.later ?? []) {
    const wait = t0 + step.at * 1000 - Date.now();
    if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    if (step.write) writeFileSync(join(root, step.write[0]), step.write[1]);
    if (step.append) appendFileSync(join(root, step.append[0]), step.append[1]);
    if (step.remove) rmSync(join(root, step.remove), { force: true });
  }
  if (s.later) waitQueue(join(repo, '.team/seats'));
  const queueLog = join(repo, '.team/seats', `${s.args[0]}.queue.log`);
  const events = existsSync(join(repo, '.team/events.log')) ? readFileSync(join(repo, '.team/events.log'), 'latin1').slice(before) : '';
  const calls = existsSync(join(root, 'log')) ? readFileSync(join(root, 'log'), 'latin1') : '';
  const effects = calls.split('\n').filter((l) => /^(herdr (agent prompt|agent send-keys|notification show|agent start) |osascript )/.test(l)).join('\n');
  const queue = existsSync(queueLog) ? readFileSync(queueLog, 'latin1') : '';
  return { code: r.status, out: norm(r.stdout), err: norm(r.stderr), events: norm(events), herdr: norm(effects), queue: norm(queue) };
}

// the queue's waiters are done: no pending file and no delivery lock (at most 60 s)
function waitQueue(seats: string): void {
  const end = Date.now() + 60_000;
  for (;;) {
    const busy = existsSync(seats) && readdirSync(seats).some((n) => (n.endsWith('.pending') && readdirSync(join(seats, n)).length > 0) || n.endsWith('.dispatching'));
    if (!busy) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); return; }
    assert.ok(Date.now() < end, 'the queue ended within 60 s');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
}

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
    name: '--escalate on a seat with its model', conf: 'seat lead claude lead\nseat dev-a claude dev - --model claude-opus-5-5\nescalate_model claude-test-tier\n',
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
  });
}
