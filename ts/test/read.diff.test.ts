// Differential test of the read commands (ticket 048e): bash's `squad status|usage|statusline|herdr-line|defect|metrics`
// and squad-ts's, on two copies of the same team, each with its own HOME. Compared: exit, stdout, stderr, the new
// events and the files the command keeps (the statusline's usage cache, the list of running teams).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQ = join(import.meta.dirname, '../../bin/squad');
const CONF = 'seat lead claude lead\nseat dev-a codex dev --model x -c a=b\nseat tester claude tester\n';
const nowS = (): number => Math.floor(Date.now() / 1000);
const D = '2026-12-01 10:00:00';

interface Case { args: string[]; log?: string; stdin?: string; env?: Record<string, string>; setup?: (repo: string, home: string) => void; conf?: string }
interface Out { code: number | null; out: string; err: string; events: string[]; files: string[] }

function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => { const r = d === '' ? n : `${d}/${n}`; try { return [`${r}: ${readFileSync(join(root, r), 'latin1')}`]; } catch { return walk(root, r); } });
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const repo = teamRepo(c.conf ?? CONF, c.log ?? '');
  const home = join(repo, '..', `${repo.split('/').pop()}-home`);
  const norm = (s: string): string => s.split(repo).join('REPO').split(home).join('HOME').replace(/sqts-[A-Za-z0-9]{6}/g, 'NAME').replace(/\b1[0-9]{9}\b/g, (x) => (Math.abs(Number(x) - nowS()) < 2 * 86400 ? 'EPOCH' : x));
  try {
    mkdirSync(join(home, 'bin'), { recursive: true });
    writeFileSync(join(home, 'bin/herdr'), '#!/bin/sh\n[ -n "${MOCK_FAIL:-}" ] && exit 1\ncase "${HERDR_SOCKET_PATH:-}" in *rest*) echo \'{"result":{"agents":[{"name":"x","agent_status":"idle","tokens":{"role":"dev"}}]}}\'; exit 0 ;; esac\nif [ -n "${MOCK_AGENTS:-}" ]; then printf "%s\\n" "$MOCK_AGENTS"; else echo \'{"result":{"agents":[]}}\'; fi\n'); chmodSync(join(home, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    c.setup?.(repo, home);
    const e = { ...process.env, LC_ALL: 'C', HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}`, XDG_CACHE_HOME: join(home, '.cache'), CODEX_HOME: join(home, '.codex'), ...c.env };
    const r = cmd === 'bash' ? spawnSync('bash', [SQ, ...c.args], { cwd: repo, encoding: 'latin1', env: e, input: c.stdin ?? '' }) : spawnSync('node', [TS, ...c.args], { cwd: repo, encoding: 'latin1', env: e, input: c.stdin ?? '' });
    const lines = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = lines.slice((c.log ?? '').split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    return { code: r.status, out: norm(r.stdout), err: norm(r.stderr), events, files: [...walk(home).filter((f) => !f.startsWith('bin/')), ...walk(join(repo, '.team')).filter((f) => !/^(events\.log|\.runtime|\.lock)/.test(f)).map((f) => `team/${f}`)].map(norm) };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
}

test('the read commands: squad-ts does what bash does', () => {
  const usage = (h: string, j: unknown): void => { mkdirSync(join(h, '.cache/squad'), { recursive: true }); writeFileSync(join(h, '.cache/squad/claude-usage.json'), JSON.stringify(j)); };
  const list = (h: string, teams: Record<string, string>): void => { mkdirSync(join(h, '.config/squad/teams'), { recursive: true }); for (const [n, td] of Object.entries(teams)) writeFileSync(join(h, '.config/squad/teams', n), `${td}\n`); };
  const agents = JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: 'working', tokens: { role: 'lead' } }, { name: 'dev-a', agent_status: 'blocked', tokens: { role: 'dev' } }, { name: 'mine', agent_status: 'blocked' }] } });
  const back = nowS() + 3600; // one time for both programs: they show its minute
  const cases: Record<string, Case> = {
    'status: the seats only': { args: ['status'] },
    'status: spec, tasks and herdr': { args: ['status'], env: { HERDR_ENV: '1', MOCK_AGENTS: agents }, setup: (r) => { writeFileSync(join(r, '.team/SPEC.md'), '# Spec\nStatus: approved <!-- by the owner -->\n'); writeFileSync(join(r, '.team/TASKS.md'), 'intro\n| ID | Title |\n|---|---|\n| T-1 | a |\n\n| other | table |\n'); } },
    'status: a spec with no status line, herdr down': { args: ['status'], env: { HERDR_ENV: '1', MOCK_FAIL: '1' }, setup: (r) => writeFileSync(join(r, '.team/SPEC.md'), '# Spec\n') },
    'status: no team.conf': { args: ['status'], setup: (r) => rmSync(join(r, '.team/team.conf')) },
    'usage: nothing known': { args: ['usage'] },
    'usage: Claude near its limit': { args: ['usage'], setup: (_r, h) => usage(h, { p5: 91.5, r5: back, p7: 40, r7: nowS() - 10 }) },
    'statusline: saves the usage': { args: ['statusline'], stdin: JSON.stringify({ model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 12, resets_at: nowS() + 600 }, seven_day: { used_percentage: 55 } } }) },
    'statusline: no rate limits, an old cache': { args: ['statusline'], stdin: JSON.stringify({ model: { display_name: 'Sonnet' } }), setup: (_r, h) => usage(h, { p5: 5, r5: null, p7: null, r7: null }) },
    'statusline: a text after the JSON': { args: ['statusline'], stdin: '{"rate_limits":{"five_hour":{"used_percentage":7}}} junk' },
    'statusline: not JSON': { args: ['statusline'], stdin: 'x' },
    'herdr-line: nobody': { args: ['herdr-line'] },
    'herdr-line: a team that needs the owner, a gone team, a team at rest': {
      args: ['herdr-line'], env: { MOCK_AGENTS: agents },
      setup: (r, h) => { writeFileSync(join(r, '.team/herdr.sock'), '/tmp/x.sock\n'); mkdirSync(join(h, 'rest/.team'), { recursive: true }); writeFileSync(join(h, 'rest/.team/herdr.sock'), '/tmp/rest.sock\n'); list(h, { a: join(r, '.team'), b: '/no/such/team/.team', c: join(h), d: join(h, 'rest/.team') }); },
    },
    'defect: usage': { args: ['defect', 'T-1'] },
    'defect: a blank text': { args: ['defect', 'T-1', '  '] },
    'defect: a wrong id': { args: ['defect', 'T 1', 'x'] },
    'defect: not a task': { args: ['defect', 'C-1', 'x'] },
    'defect: not merged': { args: ['defect', 'T-1', 'it breaks'], log: `${D} dev-a T-1 DISPATCH round=1\n` },
    'defect: a merged task': { args: ['defect', 'T-1', 'it', 'breaks'], log: `${D} lead T-1 MERGE abc\n`, env: { TEAM_ROLE: 'tester' } },
    'tokens: no sessions': { args: ['tokens'], log: `${D} lead T-1 DISPATCH round=1\n` },
    'tokens: a Claude and a Codex seat, two tasks': {
      args: ['tokens'],
      log: `${D.replace('10:00', '09:00')} lead T-1 DISPATCH round=1\n2026-12-01 09:30:00 lead T-1 DONE\n2026-12-01 09:40:00 dev-a T-2 DISPATCH round=1\n2026-12-01 09:41:00 dev-a T-2 DISPATCH_QUEUED sending id=1-1 intent=dispatch\n2026-12-01 10:30:00 lead T-3 DISPATCH round=1\n`,
      setup: (r, h) => {
        mkdirSync(join(r, '.team/seats'), { recursive: true });
        writeFileSync(join(r, '.team/seats/lead.sessions'), 'aaa-1\n'); writeFileSync(join(r, '.team/seats/lead.session'), 'aaa-2\n');
        writeFileSync(join(r, '.team/seats/dev-a.sessions'), 'ccc-1\nbad id\n'); writeFileSync(join(r, '.team/seats/tester.sessions'), 'ddd-1\n');
        const at = (hm: string): string => { const d = new Date(`2026-12-01T${hm}:00`); return d.toISOString().replace('.000Z', '.123Z'); };
        const msg = (id: string, hm: string, u: Record<string, number>, model = 'claude-x') => JSON.stringify({ type: 'assistant', timestamp: at(hm), message: { id, model, usage: u } });
        mkdirSync(join(h, '.claude/projects/p/aaa-1/subagents'), { recursive: true });
        writeFileSync(join(h, '.claude/projects/p/aaa-1.jsonl'), [msg('m1', '09:10', { input_tokens: 10, output_tokens: 5 }), msg('m1', '09:10', { input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 100 }), 'not json', msg('m2', '09:50', { input_tokens: 3 }), msg('m3', '10:40', { input_tokens: 1, cache_creation_input_tokens: 9 }, '<synthetic>'), msg('m4', '10:45', { input_tokens: 2 })].join('\n') + '\n');
        writeFileSync(join(h, '.claude/projects/p/aaa-1/subagents/s.jsonl'), msg('m5', '09:20', { input_tokens: 4, output_tokens: 1 }) + '\n');
        mkdirSync(join(h, '.codex/sessions/2026/12/01'), { recursive: true });
        const tc = (hm: string, tot: number, inp: number, cached: number, out: number) => JSON.stringify({ type: 'event_msg', timestamp: at(hm), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: tot }, last_token_usage: { input_tokens: inp, cached_input_tokens: cached, output_tokens: out } } } });
        writeFileSync(join(h, '.codex/sessions/2026/12/01/rollout-x-ccc-1.jsonl'), [tc('09:45', 100, 50, 20, 5), tc('09:45', 100, 50, 20, 5), tc('09:46', 180, 60, 10, 8)].join('\n') + '\n');
        writeFileSync(join(h, '.codex/sessions/2026/12/01/rollout-y-ddd-1.jsonl'), JSON.stringify({ type: 'other' }) + '\n');
      },
    },
    'tokens: a long session (5,000 calls)': {
      args: ['tokens'],
      log: `2026-12-01 09:00:00 lead T-1 DISPATCH round=1\n2026-12-01 23:00:00 lead T-1 DONE\n`,
      setup: (r, h) => {
        mkdirSync(join(r, '.team/seats'), { recursive: true }); writeFileSync(join(r, '.team/seats/lead.sessions'), 'eee-1\n');
        mkdirSync(join(h, '.claude/projects/p'), { recursive: true });
        const ls: string[] = [];
        for (let i = 0; i < 5000; i++) ls.push(JSON.stringify({ type: 'assistant', timestamp: `2026-12-01T10:${String(Math.floor(i / 100) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.123Z`, message: { id: `m${i}`, model: 'claude-x', usage: { input_tokens: 1, output_tokens: 2 } } }));
        writeFileSync(join(h, '.claude/projects/p/eee-1.jsonl'), `${ls.join('\n')}\n`);
      },
    },
    'version': { args: ['version'] },
    'upgrade: a checkout is no release': { args: ['upgrade'] },
    'upgrade: two tags': { args: ['upgrade', 'v1', 'v2'] },
    "upgrade: from an agent's pane": { args: ['upgrade'], env: { TEAM_ROLE: 'dev-a' } },
    'metrics: its options reach the program': { args: ['metrics', '--no-tokens', '--csv', '--since', '2026-12-01'], log: `${D} lead T-1 DISPATCH round=1\n${D} dev-a T-1 DONE\n${D} lead T-1 MERGE abc\n` },
    'metrics': { args: ['metrics', '--no-tokens'], log: `${D} lead T-1 DISPATCH round=1\n${D} dev-a T-1 DONE\n${D} lead T-1 MERGE abc\n` },
  };
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    // bash closes the tasks still open in awk's hash order, which differs between awks: the task rows compare by task
    const byTask = (o: string): string => { const ls = o.split('\n'), h = ls.findIndex((l) => l.startsWith('task ')); return h < 0 ? o : [...ls.slice(0, h + 1), ...ls.slice(h + 1).filter((l) => l !== '').sort((x, y) => (x.split(' ')[0]! < y.split(' ')[0]! ? -1 : x.split(' ')[0]! > y.split(' ')[0]! ? 1 : 0))].join('\n'); };
    assert.equal(name.startsWith('tokens') ? byTask(t.out) : t.out, name.startsWith('tokens') ? byTask(b.out) : b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    assert.deepEqual(t.files, b.files, `${name}: files`);
    if (name.startsWith('tokens: a Claude')) { // the test is not empty: measured seats and tasks, and a part not measured
      assert.match(b.out, /\nlead +all +[1-9]/); assert.match(b.out, /\nT-2 +dev-a +[1-9]/); assert.match(b.out, /not measured/);
    }
    if (name === 'defect: a merged task') assert.equal(b.events.length, 1);
  }
});
