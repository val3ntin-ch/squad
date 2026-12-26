// Differential test of a Claude seat's hooks (ticket 048d2): bash's `squad seat-hook <event>` and `session-id <seat>`
// and squad-ts's, on two copies of the same team, with real hook JSON on stdin and the smoke test's herdr stand-in. The
// seat is found by TEAM_ROLE, by its seat file in an ancestor's arguments, or by its recorded conversation. A hook
// prints nothing and exits 0; its owner alert runs detached, so the test waits until herdr's log is quiet.
// Compared: exit, output, the herdr calls, the new events and the files in seats/ and observer/.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, lstatSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\n';
const D = '2026-12-01 10:00:00';
const OPEN = `${D} dev-a T-1 DISPATCH round=1\n`;
const nowS = (): number => Math.floor(Date.now() / 1000);
let t0 = 0;
const norm = (s: string): string => s.replace(/\b1[0-9]{9}\b/g, (x) => (Math.abs(Number(x) - nowS()) < 120 ? 'NOW' : Math.abs(Number(x) - t0) < 30 * 86400 ? `T-${Math.round((t0 - Number(x)) / 60)}m` : x));
function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [`${r} -> ${readlinkSync(join(root, r))}`];
    if (st.isDirectory()) return walk(root, r);
    return [norm(`${r}: ${readFileSync(join(root, r), 'latin1')}`)];
  });
}
const quiet = (...fs: string[]): void => { // the detached alert is done when herdr's log and events.log have not grown for 6 s (at most 60 s)
  let last = '', still = 0;
  for (let i = 0; i < 300 && still < 30; i++) {
    const n = fs.map((f) => (existsSync(f) ? statSync(f).size : 0)).join(' ');
    still = n === last ? still + 1 : 0; last = n;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
};

interface Case { hook: string[]; json: unknown; role?: string; args?: boolean; log?: string; files?: () => Record<string, string> }
interface Out { code: number | null; out: string; herdr: string; events: string[]; kept: string[] }

function run(cmd: 'bash' | 'ts', c: Case): Out {
  t0 = nowS();
  const log = c.log ?? OPEN;
  const repo = teamRepo(CONF, log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(c.files?.() ?? {})) { const f = join(repo, '.team', n); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); }
    const e: Record<string, string | undefined> = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, HOME: root, MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', TEAM_ROLE: c.role };
    if (c.role === undefined) delete e.TEAM_ROLE;
    const fn = c.hook[0] === 'session-id' ? 'cmd_session_id' : 'cmd_seat_hook';
    const inner = cmd === 'bash' ? `bash '${driver(`${fn} ${c.hook.slice(1).join(' ')}\n`)}'` : `'${process.execPath}' '${TS}' ${c.hook.join(' ')}`;
    // an ancestor whose arguments name the seat's file, as the agent's command line does
    const sh = c.args ? `: ${join(repo, '.team/seats/dev-a.md')}; ${inner}; exit $?` : `${inner}; exit $?`; // the shell stays the hook's parent
    const r = spawnSync('sh', ['-c', sh], { cwd: repo, encoding: 'latin1', env: e, input: typeof c.json === 'string' ? c.json : JSON.stringify(c.json) });
    quiet(join(root, 'log'), join(repo, '.team/events.log'));
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')) : '';
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    const kept = [...walk(join(repo, '.team/observer')), ...walk(join(repo, '.team/seats')).map((x) => `seats/${x}`)];
    return { code: r.status, out: r.stdout + r.stderr, herdr: norm(herdr), events, kept };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test("a seat's hooks: squad-ts does what bash does", () => {
  const bashCall = { session_id: 's-1', tool_name: 'Bash', tool_input: { command: 'npm test', description: 'run the tests' } };
  const ask = { session_id: 's-1', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which database: Postgres or SQLite?', options: [{ label: 'Postgres' }] }] } };
  const record = (age: number, tool: string, sum: string): string => `${nowS() - age} ${tool} 1 ${sum}\nwhat it asks\n`;
  // 1649861236 and 190895686: jq -cS of bashCall's input and of ask's questions, then cksum
  const cases: Record<string, Case> = {
    'Stop: its background tasks and the time': { hook: ['seat-hook', 'Stop'], role: 'dev-a', json: { session_id: 's-1', background_tasks: [{ id: 1 }, { id: 2 }] }, files: () => ({ 'observer/.seen/dev-a': '1\n', 'seats/dev-a.limit': '1 x\n' }) },
    'Stop: none': { hook: ['seat-hook', 'Stop'], role: 'dev-a', json: { session_id: 's-1' } },
    'a permission request: the record, the owner told': { hook: ['seat-hook', 'PermissionRequest'], role: 'dev-a', json: bashCall },
    'a question: the record, the owner told': { hook: ['seat-hook', 'AskUserQuestion'], role: 'dev-a', json: ask },
    'a question with no events.log line count to read': { hook: ['seat-hook', 'AskUserQuestion'], role: 'dev-a', json: { tool_name: 'AskUserQuestion', tool_input: { question: 'Go on?' } } },
    'the tool ended: its record ends': { hook: ['seat-hook', 'PostToolUse'], role: 'dev-a', json: bashCall, files: () => ({ 'seats/dev-a.owner-wait': record(30, 'Bash', '1649861236'), 'observer/.watchdog/held-wait-dev-a': '1 1\n' }) },
    'another call of the tool: the record stays': { hook: ['seat-hook', 'PostToolUseFailure'], role: 'dev-a', json: { ...bashCall, tool_input: { command: 'ls' } }, files: () => ({ 'seats/dev-a.owner-wait': record(30, 'Bash', '1649861236') }) },
    'a record of an older squad (no checksum) ends at its tool': { hook: ['seat-hook', 'PostToolUse'], role: 'dev-a', json: bashCall, files: () => ({ 'seats/dev-a.owner-wait': `${nowS() - 30} Bash 1\nold\n` }) },
    'PostToolUse with no wait anywhere': { hook: ['seat-hook', 'PostToolUse'], role: 'dev-a', json: bashCall },
    'a prompt was submitted: its record ends': { hook: ['seat-hook', 'UserPromptSubmit'], role: 'dev-a', json: { session_id: 's-1', prompt: 'go' }, files: () => ({ 'seats/dev-a.owner-wait': record(30, 'Bash', '1'), 'observer/.seen/dev-a': '1\n' }) },
    'the same wait, first reported at a time ahead of the clock: recorded again (065)': { hook: ['seat-hook', 'AskUserQuestion'], role: 'dev-a', json: ask, files: () => ({ 'seats/dev-a.owner-wait': record(-3600, 'AskUserQuestion', '190895686') }) },
    'the same wait reported twice': { hook: ['seat-hook', 'AskUserQuestion'], role: 'dev-a', json: ask, files: () => ({ 'seats/dev-a.owner-wait': record(2, 'AskUserQuestion', '190895686') }) },
    'a usage limit': { hook: ['seat-hook', 'StopFailure'], role: 'dev-a', json: { session_id: 's-1', error: 'rate_limit', last_assistant_message: "You've hit your limit · resets 5pm (Europe/Berlin)" } },
    'a sign-in error': { hook: ['seat-hook', 'StopFailure'], role: 'dev-a', json: { session_id: 's-1', error: 'authentication_failed' } },
    'a service error, told already': { hook: ['seat-hook', 'StopFailure'], role: 'dev-a', json: { error: 'server_error' }, files: () => ({ 'observer/.watchdog/held-fail-dev-a': '1 1\n' }) },
    'started bare, found by its conversation': { hook: ['seat-hook', 'SessionStart'], json: { session_id: 's-9', source: 'startup' }, files: () => ({ 'seats/dev-a.session': 's-9\n', 'seats/dev-a.owner-wait': record(30, 'Bash', '1') }) },
    'started bare, told once already': { hook: ['seat-hook', 'SessionStart'], role: 'dev-a', json: { session_id: 's-1', source: 'resume' }, files: () => ({ 'seats/dev-a.no-options': '' }) },
    'started with its options (its seat file in the arguments)': { hook: ['seat-hook', 'SessionStart'], args: true, json: { session_id: 's-1', source: 'startup' }, files: () => ({ 'seats/dev-a.no-options': '', 'observer/.watchdog/held-options-dev-a': '1 1\n' }) },
    'a compaction': { hook: ['seat-hook', 'SessionStart'], role: 'dev-a', json: { session_id: 's-1', source: 'compact' } },
    'a seat squad does not know': { hook: ['seat-hook', 'Stop'], role: 'nobody', json: { background_tasks: [] } },
    'not JSON': { hook: ['seat-hook', 'Stop'], role: 'dev-a', json: 'not json' },
    'session-id: a new conversation': { hook: ['session-id', 'dev-a'], json: { session_id: 'aaa-2', source: 'startup' }, files: () => ({ 'seats/dev-a.sessions': 'aaa-1\n', 'seats/dev-a.background': '1 1\n' }) },
    'session-id: a clear sets the floor': { hook: ['session-id', 'dev-a'], json: { session_id: 'aaa-3', source: 'clear' }, files: () => ({ 'seats/dev-a.sessions': 'aaa-1\naaa-2\n' }) },
    'session-id: one from before the floor counts again': { hook: ['session-id', 'dev-a'], json: { session_id: 'aaa-1', source: 'resume' }, files: () => ({ 'seats/dev-a.sessions': 'aaa-1\naaa-2\n', 'seats/dev-a.floor': '2\n' }) },
    'session-id: a floor that is no plain number counts for nothing (065)': { hook: ['session-id', 'dev-a'], json: { session_id: 'aaa-1', source: 'resume' }, files: () => ({ 'seats/dev-a.sessions': 'aaa-1\naaa-2\n', 'seats/dev-a.floor': '08\n' }) },
    'session-id: a compaction keeps its background': { hook: ['session-id', 'dev-a'], json: { session_id: 'aaa-1', source: 'compact' }, files: () => ({ 'seats/dev-a.background': '1 1\n' }) },
    'session-id: no id': { hook: ['session-id', 'dev-a'], json: { source: 'startup' } },
  };
  let effects = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: output`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    assert.deepEqual(t.kept, b.kept, `${name}: files kept`);
    if (name.includes('ahead of the clock')) assert.doesNotMatch(b.kept.join('\n'), /what it asks/, name);
    if (name.includes('floor that is no')) assert.ok(b.kept.some((x) => x.startsWith('seats/dev-a.sessions: aaa-1\naaa-2')), name);
    effects += b.events.length + (b.herdr.match(/notification show /g) ?? []).length;
  }
  assert.ok(effects >= 8, `bash had ${effects} effects in these cases`); // the test is not empty
});
