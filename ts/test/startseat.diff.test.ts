// Differential test of `squad start-seat <seat>` (ticket 048e): bash's bin/squad and squad-ts on two copies of the same
// running team, with the smoke test's herdr stand-in. The planner gets its plan tab and its critic beside it, the
// observer its tab with the observer watch, the team's files are rendered from the templates, each seat's file and
// settings are written. squad-ts names itself where bash names bin/squad (the hooks, the rendered commands): those
// paths are compared as PROG. Compared: exit, stdout, stderr, herdr calls, new events, the team's files.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HOME_WT = resolve(import.meta.dirname, '../..');
const SQ = join(HOME_WT, 'bin/squad');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(HOME_WT, 'test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat planner claude planner\nseat critic codex critic\nseat observer claude observer\n';
const agents = (names: string[]): string => JSON.stringify({ result: { agents: names.map((name, i) => ({ name, agent_status: 'idle', pane_id: `w1:p${i + 1}` })) } });

interface Case { args: string[]; env?: Record<string, string>; ws?: boolean; prefix?: string }
interface Out { code: number | null; teamDir: string; out: string; err: string; herdr: string; events: string[]; files: string[] }

function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    if (r === 'events.log' || r === '.runtime' || r === '.lock.db' || r.startsWith('.lock')) return [];
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [`${r} -> ${readlinkSync(join(root, r))}`];
    if (st.isDirectory()) return walk(root, r);
    return [`${r}: ${readFileSync(join(root, r), 'latin1')}`];
  });
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const repo = teamRepo(CONF, '', c.prefix);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  const norm = (s: string): string => s.replaceAll(`'${process.execPath}' '${TS}'`, "'PROG'").replaceAll(`${process.execPath} ${TS}`, 'PROG')
    .replaceAll(`'${SQ}'`, "'PROG'").replaceAll(SQ, 'PROG').replaceAll(join(repo, '.team').replaceAll("'", "'\\''"), 'TEAMDIR').replaceAll(join(repo, '.team'), 'TEAMDIR').replaceAll(repo, 'REPO').replace(/ sock=\S*/g, '');
  try {
    mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(join(root, 'home'));
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), XDG_CONFIG_HOME: join(root, 'home/.config'),
      CLAUDE_CONFIG_DIR: join(root, 'home/.claude'), CODEX_HOME: join(root, 'home/.codex'), MOCK_LOG: join(root, 'log'), HERDR_ENV: '1',
      MOCK_AGENTS: agents(['lead', 'dev-a']), ...(c.ws === false ? {} : { MOCK_WS: JSON.stringify({ result: { workspaces: [{ label: `${repo.split('/').pop()} team`, workspace_id: 'w1' }] } }) }), ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [SQ, 'start-seat', ...c.args], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, 'start-seat', ...c.args], { cwd: repo, encoding: 'latin1', env: e });
    const raw = existsSync(join(root, 'log')) ? readFileSync(join(root, 'log'), 'latin1') : '', herdr = norm(raw);
    const typed = /^herdr pane run \S+ (export TEAM_ROLE=.*); clear(?: sock=\S*)?$/m.exec(raw)?.[1]; // what the pane's shell makes of it
    const teamDir = typed === undefined ? '' : norm(spawnSync('sh', ['-c', `${typed}; printf %s "$TEAM_DIR"`], { encoding: 'latin1' }).stdout).replace(/^\/private/, '');
    const events = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '').map((l) => l.slice(20));
    return { code: r.status, teamDir, out: norm(r.stdout), err: norm(r.stderr), herdr, events, files: walk(join(repo, '.team')).map(norm) };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('squad start-seat: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'the planner, and its critic beside it': { args: ['planner'] },
    'the critic beside the running planner': { args: ['critic'], env: { MOCK_AGENTS: agents(['lead', 'planner']), MOCK_PANES: JSON.stringify({ result: { panes: [{ label: 'planner', pane_id: 'w2:p7' }] } }) } },
    'the critic with no planner pane': { args: ['critic'] },
    'the observer, with its watch': { args: ['observer'] },
    'a dev: only squad up starts it': { args: ['dev-a'] },
    'a seat that team.conf does not name': { args: ['nobody'] },
    'a seat that runs already': { args: ['planner'], env: { MOCK_AGENTS: agents(['lead', 'planner']) } },
    'no team workspace': { args: ['planner'], ws: false },
    'no seat named': { args: [] },
    'a folder whose name has a quote and a $': { args: ['planner'], prefix: "sqts-it's $(echo x) " },
    'the planner does not start': { args: ['planner'], env: { MOCK_FAIL: 'planner' } },
  };
  let started = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    assert.deepEqual(t.files, b.files, `${name}: files`);
    if (t.teamDir !== '' || name.startsWith('a folder')) for (const x of [b, t]) assert.equal(x.teamDir, 'TEAMDIR', `${name}: the pane's TEAM_DIR`);
    started += (b.herdr.match(/agent start /g) ?? []).length;
    if (name === 'the observer, with its watch') {
      assert.match(t.herdr, /--add-dir \S*REPO-team\/dev-a /);
      assert.doesNotMatch(t.herdr, /--add-dir \S*REPO-team /, 'Claude Code stops at a trust dialog for the folder above the worktrees');
    }
  }
  assert.ok(started >= 4, `bash started ${started} agents`); // the test is not empty
});
