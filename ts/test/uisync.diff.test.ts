// Differential test of the watch's herdr view (ticket 048d2): bash's `ui_sync` and `squad-ts _tick ui-sync` on two copies
// of the same team, with the smoke test's herdr stand-in. Each seat's pane gets its task, phase and age; the team's
// workspace gets its progress, the heavy lock and how many seats wait for the owner; herdr's Agents view is set once;
// a second tick sends only what changed. Compared: exit, the herdr calls of two ticks, the socket calls, the files the
// tick keeps (observer/.ui) and the team's line in ~/.config/squad/teams.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b codex dev\nseat tester claude tester\nseat reviewer codex reviewer dev-a,dev-b\nseat planner claude planner\nseat observer claude observer\n';
const DRIVE = driver('ui_sync || true\n'); // as the watch calls it: errexit is off inside
const pad = (n: number): string => String(n).padStart(2, '0');
const local = (ms: number): string => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
// dates 2h05 and 7 min ago; or a day ahead, which reads as 0m whenever it runs (a second tick then sees no change)
const dates = (ahead = true, now = Date.now()) => ahead ? { D: local(now + 86_400_000), E: local(now + 86_400_000 + 60_000) } : { D: local(now - 125 * 60_000), E: local(now - 7 * 60_000) };
const agent = (name: string, kind: string, st = 'idle', pane = `w1:${name}`) => ({ name, agent: kind, agent_status: st, pane_id: pane });
const agents = (...a: object[]): string => JSON.stringify({ result: { agents: a } });
const ALL = agents(agent('lead', 'claude'), agent('dev-a', 'claude', 'working'), agent('dev-b', 'codex', 'blocked'), agent('tester', 'claude', 'working'),
  agent('reviewer', 'codex'), agent('planner', 'claude'), agent('observer', 'claude'), agent('mine', 'claude', 'blocked'));
const LOG = (ahead = true): string => { const { D, E } = dates(ahead); return [
  `${D} lead T-1 DISPATCH_QUEUED x`, `${D} dev-a T-1 DISPATCH round=1 a`, `${E} dev-a T-1 DISPATCH round=2 b`,
  `${D} dev-b T-2 DISPATCH round=1`, `${E} dev-b T-2 DONE ok`, `${E} reviewer T-2 APPROVE fine`, `${E} lead T-2 MERGE`,
  `${D} tester CANDIDATE-1 DISPATCH c`, `${E} planner - PLAN_START a plan for the next week | with a bar`, `${E} planner - PLAN_CRITIQUE`,
].join('\n') + '\n'; };
const TASKS = '| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-1 | The `first` task [x] | dev-a | dev | |\n| T-2 | Second, with a long title that is cut at sixty characters by the clip helper | dev-b | **merged | |\n| T-3 | Café crème ünïcödé title that is long enough to be cut in the middle ok | | todo | |\n';

// the ages in herdr's calls ("12m", "2h05", "lock dev-b 10m") in minutes, and the calls with each age as AGE
function ages(h: string): { text: string; mins: number[] } {
  const mins: number[] = [];
  const text = h.replace(/(when=(?:r[0-9]+ \u00c2\u00b7 )?|lock [^ ]+ )(?:([0-9]+)h([0-9]{2})|([0-9]+)m)/g, (_m, p: string, hh?: string, mm?: string, m?: string) => {
    mins.push(hh !== undefined ? Number(hh) * 60 + Number(mm) : Number(m)); return `${p}AGE`;
  });
  return { text, mins };
}

function tree(d: string, at = ''): string[] {
  if (!existsSync(d)) return [];
  return readdirSync(d).sort().flatMap((n) => {
    const p = join(d, n), r = `${at}${n}`;
    return statSync(p).isDirectory() ? [`${r}/`, ...tree(p, `${r}/`)] : [`${r}=${readFileSync(p, 'latin1')}`];
  });
}

interface Out { code: (number | null)[]; herdr: string[]; sock: string; ui: string[]; teams: string[] }
async function run(cmd: 'bash' | 'ts', log: string, files: Record<string, string>, env: Record<string, string>, opts: { sock?: boolean; lock?: string; aged?: boolean } = {}): Promise<Out> {
  const repo = teamRepo(CONF, log), name = basename(repo), real = realpathSync(repo);
  const root = join(repo, '..', `${name}-bin`);
  let server: ReturnType<typeof spawn> | undefined;
  try {
    mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(join(root, 'home'));
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(files)) { const p = join(repo, '.team', n); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); }
    if (opts.lock !== undefined) { mkdirSync(join(root, 'heavy')); symlinkSync(opts.lock, join(root, 'heavy/lock')); }
    const e: Record<string, string> = { ...process.env as Record<string, string>, LC_ALL: 'C', HOME: join(root, 'home'), SQUAD_HEAVY_DIR: join(root, 'heavy'), PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), HERDR_ENV: '1' };
    for (const [k, v] of Object.entries(env)) e[k] = v.replaceAll('REPO', name);
    delete e.HERDR_SOCKET_PATH; delete e.XDG_CACHE_HOME;
    if (opts.sock) {
      e.HERDR_SOCKET_PATH = join(root, 's.sock');
      server = spawn(process.execPath, ['-e', `require('net').createServer((c) => c.on('data', (b) => { require('fs').appendFileSync(${JSON.stringify(join(root, 'sock.log'))}, b); c.write('{"id":"squad","result":{}}\\n'); })).listen(${JSON.stringify(e.HERDR_SOCKET_PATH)})`], { stdio: 'ignore' });
      for (let i = 0; i < 100 && !existsSync(e.HERDR_SOCKET_PATH); i++) await new Promise((r) => setTimeout(r, 50));
    }
    const code: (number | null)[] = [], herdr: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = cmd === 'bash'
        ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
        : spawnSync('node', [TS, '_tick', 'ui-sync'], { cwd: repo, encoding: 'latin1', env: e });
      code.push(r.status);
      herdr.push(existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')) : '');
      rmSync(join(root, 'log'), { force: true });
    }
    const sock = existsSync(join(root, 'sock.log')) ? readFileSync(join(root, 'sock.log'), 'latin1') : '';
    const teams = tree(join(root, 'home/.config/squad/teams')).map((l) => l.replaceAll(real, 'REPO').replaceAll(repo, 'REPO').replaceAll(name, 'NAME'));
    return { code, herdr, sock, ui: tree(join(repo, '.team/observer/.ui')), teams };
  } finally { server?.kill(); rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the herdr view: squad-ts does what bash does', async () => {
  const WS = '{"result":{"workspaces":[{"label":"other team","workspace_id":"w9"},{"label":"REPO team","workspace_id":"w1"}]}}';
  const FULL = { 'TASKS.md': TASKS, 'tasks/CANDIDATE-1.md': '# c\n- Branch: candidate/1 (task/T-1, task/T-3x, task/T-2.)\n', 'observer/NOW.md': 'x\nLargest loss: the tester waits 20 min for a free lock, every round\n' };
  const cases: Record<string, [() => string, Record<string, string>, Record<string, string>, { sock?: boolean; lock?: string; aged?: boolean }?]> = {
    'a full team: every seat, the workspace, the view': [() => LOG(false), FULL, { MOCK_AGENTS: ALL, MOCK_WS: WS }, { sock: true, lock: `dev-b@other:4242:${Math.floor(Date.now() / 1000) - 630}`, aged: true }],
    'no socket: the view is set at a later tick': [LOG, FULL, { MOCK_AGENTS: ALL, MOCK_WS: WS }],
    'herdr cannot be reached': [LOG, FULL, { MOCK_AGENTS: ALL, MOCK_DOWN: '1' }],
    'no workspace of this team, no TASKS.md': [LOG, {}, { MOCK_AGENTS: ALL }],
    'a seat with no pane or no agent kind is left out': [LOG, FULL, { MOCK_AGENTS: agents({ name: 'lead', agent_status: 'idle', pane_id: 'w1:p1' }, { name: 'dev-a', agent: 'claude', agent_status: 'idle' }), MOCK_WS: WS }],
    'a list that is not JSON': [LOG, FULL, { MOCK_AGENTS: 'not json', MOCK_WS: WS }],
    'a seat that failed to start, an older log line': [() => { const { D, E } = dates(false); return '10:00:00 dev-a T-1 DISPATCH round=1\n' + `${D} dev-a T-1 DISPATCH round=3\n${E} dev-a T-1 DISPATCH_FAILED herdr\n`; }, FULL, { MOCK_AGENTS: ALL, MOCK_WS: WS }, { aged: true }],
  };
  let reports = 0, aged = 0;
  for (const [name, [log, files, env, opts]] of Object.entries(cases)) {
    const l = log(), start = Date.now();
    const b = await run('bash', l, files, env, opts), t = await run('ts', l, files, env, opts);
    // an age is read from the clock: the two runs may be a minute or more apart on a loaded machine
    const slack = Math.ceil((Date.now() - start) / 60_000) + 1;
    for (const i of opts?.aged ? [0] : [0, 1]) { // an aged case's second tick sends again what a minute changed
      const [x, y] = [ages(b.herdr[i]!), ages(t.herdr[i]!)];
      assert.equal(y.text, x.text, `${name}: herdr calls, tick ${i + 1}`);
      x.mins.forEach((m, k) => assert.ok(y.mins[k]! >= m && y.mins[k]! <= m + slack, `${name}: age ${y.mins[k]} after ${m}`));
    }
    if (b.herdr.some((h) => /when=r?[0-9]/.test(h))) aged++;
    assert.deepEqual(b.code, [0, 0], `${name}: bash ends well`);
    assert.deepEqual(t.code, b.code, `${name}: exit`);
    assert.equal(t.sock, b.sock, `${name}: socket calls`);
    if (opts?.sock) assert.notEqual(b.sock, '', `${name}: bash called the socket`);
    const noAge = (u: string[]) => u.map((f) => f.replace(/([ |])(?:[0-9]+h[0-9]{2}|[0-9]+m)(?=\||$)/g, '$1AGE')); // checked in herdr's calls above
    assert.deepEqual(noAge(t.ui), noAge(b.ui), `${name}: observer/.ui`);
    assert.deepEqual(t.teams, b.teams, `${name}: ~/.config/squad/teams`);
    reports += (b.herdr[0]!.match(/report-metadata/g) ?? []).length;
  }
  assert.ok(aged >= 2, `${aged} cases read an age`);
  assert.ok(reports >= 12, `bash sent ${reports} reports in these cases`); // the test is not empty
});

test('a finished task waits for its review with test_once, and for its test without (064)', async () => {
  for (const [once, later, phase] of [['on', '', 'WAITS FOR REVIEW'], ['off', '', 'WAITS FOR TEST'], ['on', 'reviewer T-1 APPROVE', 'APPROVED'],
    ['on', 'reviewer T-1 CHANGES', 'CHANGES ASKED'], ['on', 'lead T-1 SENT_BACK', 'SENT BACK'], ['on', 'lead T-1 MERGE', 'MERGED']] as const) {
    const args = [`${dates().D} dev-a T-1 DONE x\n${later && `${dates().D} ${later} x\n`}`, { 'team.conf': `${CONF}test_once ${once}\n` }, { MOCK_AGENTS: ALL }] as const;
    const b = await run('bash', ...args), t = await run('ts', ...args);
    assert.ok(b.herdr[0]!.includes(`phase=${phase}`), b.herdr[0]); assert.equal(t.herdr[0], b.herdr[0]);
  }
});
