// Differential test of the lead's clear (ticket 041a): bash's `lead_clear_tick` and `squad-ts _tick lead-clear` on two
// copies of the same team. After a merge, a lead whose last model call held more than lead_clear_tokens writes
// HANDOFF.md, then gets /clear and one line to go on. Compared: exit, the herdr calls, the observer's files, the new events.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nnotify_os off\n';
const DRIVE = driver('lead_clear_tick\n');
const D = '2026-12-01 10:00:00';
const agents = (lead: string): string => `{"result":{"agents":[{"name":"lead","agent_status":"${lead}","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w1:p2"}]}}`;
const call = (id: string, read: number): string => `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T10:00:00.000Z', message: { id, model: 'claude-opus-5-6', usage: { input_tokens: 10, cache_read_input_tokens: read, cache_creation_input_tokens: 500, output_tokens: 90 } } })}\n`;
const DAY = 86400;

// files: under .team; age: seconds before now (default: 2 days)
interface Case { log: string; session?: string; files?: Record<string, string>; age?: Record<string, number>; conf?: string; env?: Record<string, string> }
interface Out { code: number | null; herdr: string; files: string[]; events: string[] }

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const repo = teamRepo(c.conf ?? CONF, c.log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    for (const d of ['bin', 'heavy', 'claude/projects/p/sess-1/subagents']) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(join(repo, '.team/seats'), { recursive: true });
    writeFileSync(join(repo, '.team/seats/lead.session'), 'sess-1\n');
    if (c.session !== undefined) writeFileSync(join(root, 'claude/projects/p/sess-1.jsonl'), c.session);
    writeFileSync(join(root, 'claude/projects/p/sess-1/subagents/a.jsonl'), call('sub', 900000)); // a subagent's context is not the lead's
    const now = Math.floor(Date.now() / 1000);
    for (const [n, text] of Object.entries(c.files ?? {})) {
      const f = join(repo, '.team', n); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text);
      const at = now - (c.age?.[n] ?? 2 * DAY); utimesSync(f, at, at);
    }
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), MOCK_AGENTS: agents('idle'),
      SQUAD_HEAVY_DIR: join(root, 'heavy'), CLAUDE_CONFIG_DIR: join(root, 'claude'), SQUAD_MODEL_WAIT: '0', ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'lead-clear'], { cwd: repo, encoding: 'latin1', env: e });
    const flat = (s: string): string => s.split(repo).join('REPO');
    const herdr = existsSync(join(root, 'log')) ? flat(herdrLog(readFileSync(join(root, 'log'), 'latin1'))) : '';
    const obs = join(repo, '.team/observer');
    const files = existsSync(obs) ? readdirSync(obs).sort().filter((n) => statSync(join(obs, n)).isFile()).map((n) => `${n}: ${readFileSync(join(obs, n), 'latin1').replace(/\b[0-9]{10}\b/, (x) => (Number(x) >= now ? 'NOW' : x))}`) : [];
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(c.log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    return { code: r.status, herdr, files, events };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the lead is cleared after a merge when its conversation is large: squad-ts does what bash does', () => {
  const merged = `${D} dev-a T-1 DISPATCH round=1\n${D} lead T-1 MERGE sha=abc\n`;
  const big = call('a', 100) + call('b', 250000), small = call('a', 250000) + call('b', 90000);
  const start = Math.floor(Date.now() / 1000);
  const asked = { 'observer/.lead-clear-asked': `250600 ${start - 120}\n` };
  const wrote = { ...asked, 'HANDOFF.md': 'next: T-2\n' };
  const later = { 'observer/.lead-clear-asked': 120, 'HANDOFF.md': 60 };
  type Want = 'nothing' | 'ask' | 'clear' | 'line';
  const cases: Record<string, Case & { want: Want }> = {
    'a merge and a large conversation: the handoff is asked for': { want: 'ask', log: merged, session: big },
    'a candidate merge counts too': { want: 'ask', log: `${D} lead CANDIDATE-1 CANDIDATE_MERGED sha=abc\n`, session: big },
    'a line cut in the middle is no call': { want: 'ask', log: merged, session: `${big}{"type":"assist` },
    'a small conversation': { want: 'nothing', log: merged, session: small },
    'no session file: not measured': { want: 'nothing', log: merged },
    'no merge yet': { want: 'nothing', log: `${D} dev-a T-1 DISPATCH round=1\n`, session: big },
    'no merge since the last clear': { want: 'nothing', log: merged, session: big, files: { 'observer/.lead-cleared': '1\n' } },
    'a new merge since the last clear': { want: 'ask', log: `${merged}${D} lead T-2 MERGE sha=abd\n`, session: big, files: { 'observer/.lead-cleared': '1\n' } },
    'the setting is 0: off': { want: 'nothing', log: merged, session: big, conf: `${CONF}lead_clear_tokens 0\n` },
    'the setting is higher': { want: 'nothing', log: merged, session: big, conf: `${CONF}lead_clear_tokens 300000\n` },
    'the setting is lower': { want: 'ask', log: merged, session: small, conf: `${CONF}lead_clear_tokens 80000\n` },
    'the lead works': { want: 'nothing', log: merged, session: big, env: { MOCK_AGENTS: agents('working') } },
    'a notice is open': { want: 'nothing', log: merged, session: big, files: { 'observer/.notices/dev-a-T-2': '1 1 dev-a DONE T-2\nx\n' } },
    'a line for the lead is kept': { want: 'nothing', log: merged, session: big, files: { 'observer/.lead-lines/1-1-1': 'x\n' } },
    'the team is ready: the owner may talk to the lead': { want: 'nothing', log: merged, session: big, files: { 'READY.md': 'x\n' } },
    'the question is not sent: asked again later': { want: 'nothing', log: merged, session: big, env: { MOCK_FAIL_PROMPT: 'lead' } },
    'asked, no handoff yet': { want: 'nothing', log: merged, session: big, files: asked, age: { 'observer/.lead-clear-asked': 60 } },
    'an old handoff does not count': { want: 'nothing', log: merged, session: big, files: wrote, age: { 'observer/.lead-clear-asked': 60, 'HANDOFF.md': 600 } },
    'asked over 30 min ago, no handoff: asked again': { want: 'ask', log: merged, session: big, files: { 'observer/.lead-clear-asked': `250600 ${start - 1900}\n` } },
    'the handoff is written: the clear, then the line': { want: 'clear', log: merged, session: big, files: wrote, age: later },
    'the handoff is written, a notice came: the clear waits': { want: 'nothing', log: merged, session: big, files: { ...wrote, 'observer/.notices/dev-a-T-2': '1 1 dev-a DONE T-2\nx\n' }, age: later },
    'the handoff is written, the lead works: the clear waits': { want: 'nothing', log: merged, session: big, files: wrote, age: later, env: { MOCK_AGENTS: agents('working') } },
    'the clear is refused: it stays asked': { want: 'nothing', log: merged, session: big, files: wrote, age: later, env: { MOCK_FAIL_PROMPT: 'lead' } },
    'a watch stopped between the clear and the line: the line goes out': { want: 'line', log: merged, files: { 'observer/.lead-clear-going': '250600 1\n' } },
  };
  for (const [name, { want, ...c }] of Object.entries(cases)) {
    const b = run('bash', c), t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
    assert.deepEqual(t.files, b.files, `${name}: the observer's files`);
    assert.deepEqual(t.events, b.events, `${name}: events.log`);
    const sent = b.herdr.split('\n').filter((l) => l.includes('agent prompt lead')).join('\n');
    const ev = b.events.join('\n'), failed = c.env?.MOCK_FAIL_PROMPT !== undefined;
    if (want === 'nothing') { if (!failed) assert.equal(sent, '', name); assert.equal(ev, '', name); }
    if (want === 'ask') { assert.match(sent, /HANDOFF\.md/, name); assert.doesNotMatch(sent, /\/clear/, name); assert.match(b.files.join(''), /\.lead-clear-asked: [0-9]+ NOW/, name); }
    if (want === 'clear') { assert.match(b.herdr, /agent prompt lead \/clear[\s\S]*agent prompt lead \[squad\] Your conversation was cleared/, name); }
    if (want === 'line') { assert.doesNotMatch(sent, /\/clear/, name); assert.match(sent, /Your conversation was cleared/, name); }
    if (want === 'clear' || want === 'line') {
      assert.equal(ev, 'lead - SEAT_CLEARED tokens=250600', name);
      assert.deepEqual(b.files, ['.lead-cleared: 1\n'], name);
    }
  }
});

test('a clear whose start line is refused sends it at a later tick', () => {
  const c: Case = { log: `${D} lead T-1 MERGE sha=abc\n`, files: { 'observer/.lead-clear-going': '250600 1\n' }, env: { MOCK_FAIL_PROMPT: 'lead' } };
  for (const cmd of ['bash', 'ts'] as const) {
    const o = run(cmd, c);
    assert.deepEqual(o.files, ['.lead-clear-going: 250600 1\n'], cmd);
    assert.deepEqual(o.events, [], cmd);
  }
});
