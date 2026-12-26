// Differential test of the watch's nightly tick (ticket 048d2): bash's `nightly_tick` and `squad-ts _tick nightly` on two
// copies of the same team, with the smoke test's herdr stand-in and a gh stand-in. Once per poll the watch reads the
// newest scheduled run of the team's nightly workflow; a run is on record once (its marker), with one NIGHTLY event, and
// a failed run is told to the lead and to the owner. Compared: exit, the herdr and gh calls, the watch's files (the
// time "now" as NOW), the lines kept for the lead, and the new events (no date).
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const GH = `#!/usr/bin/env bash
echo "gh $*" >>"$MOCK_LOG"
case "$2" in list) printf '%s\\n' "$MOCK_GH_LIST" ;; view) printf '%s\\n' "$MOCK_GH_VIEW" ;; esac
[ "\${MOCK_GH_RC:-0}" = 0 ] || { echo "HTTP 401: login needed" >&2; exit "$MOCK_GH_RC"; }
`;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nnotify_os off\n';
const DRIVE = driver('nightly_tick\n');
const IDLE = '{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w1:p2"}]}}';
const BUSY = IDLE.replace('"idle","pane_id":"w1:p1"', '"working","pane_id":"w1:p1"');

interface Case { conf?: string; env?: Record<string, string>; asked?: string; marker?: string; noGh?: boolean }
interface Out { code: number | null; calls: string; files: string[]; events: string[] }

function run(cmd: 'bash' | 'ts', c: Case, start: number): Out {
  const repo = teamRepo(CONF + (c.conf ?? 'nightly_workflow nightly.yml\n'), '');
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    writeFileSync(join(root, 'gh'), GH); chmodSync(join(root, 'gh'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const obs = join(repo, '.team/observer');
    if (c.asked !== undefined) { mkdirSync(obs, { recursive: true }); writeFileSync(join(obs, '.nightly-asked'), c.asked); }
    if (c.marker !== undefined) { mkdirSync(join(obs, '.nightly-runs'), { recursive: true }); writeFileSync(join(obs, '.nightly-runs', c.marker), ''); }
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), MOCK_AGENTS: IDLE,
      SQUAD_GH: c.noGh ? join(root, 'no-gh') : join(root, 'gh'), ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'nightly'], { cwd: repo, encoding: 'latin1', env: e });
    const name = repo.split('/').pop()!; // the copies' folders differ: the repository's name is REPO
    const calls = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')).replaceAll(name, 'REPO') : '';
    const now = (s: string): string => s.replace(/\b[0-9]{10}\b/g, (n) => (Number(n) >= start ? 'NOW' : n));
    const files: string[] = [];
    const walk = (d: string, p: string): void => {
      if (!existsSync(d)) return;
      for (const n of readdirSync(d).sort()) {
        const f = join(d, n);
        if (existsSync(f) && readdirSync(d, { withFileTypes: true }).find((x) => x.name === n)!.isDirectory()) walk(f, `${p}${n}/`);
        else files.push(p.startsWith('.lead-lines/') ? `${p}*: ${readFileSync(f, 'latin1')}` : `${p}${n}: ${now(readFileSync(f, 'latin1'))}`);
      }
    };
    walk(obs, '');
    files.sort();
    const events = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '').map((l) => l.slice(20).replaceAll(name, 'REPO'));
    return { code: r.status, calls, files, events };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

const iso = (s: number): string => new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
const runJson = (o: Record<string, unknown>): string => JSON.stringify([{ databaseId: 4711, headSha: 'abcdef0123456789abcd', conclusion: 'success', status: 'completed', createdAt: '2026-12-01T02:00:00Z', url: 'https://example.test/runs/4711', ...o }]);
const jobs = (n: number): string => JSON.stringify({ jobs: [
  { name: 'unit', conclusion: 'success', url: 'https://example.test/j/0' }, { name: 'docs', conclusion: 'skipped', url: 'https://example.test/j/s' },
  ...Array.from({ length: n }, (_, i) => ({ name: `suite ${i + 1}\tpart`, conclusion: i % 2 ? 'failure' : 'cancelled', url: `https://example.test/j/${i + 1}` })),
  { name: 'pending', conclusion: null, url: 'https://example.test/j/p' }] });

test('the nightly tick: squad-ts does what bash does', () => {
  const start = Math.floor(Date.now() / 1000);
  const cases: Record<string, Case> = {
    'no workflow is set': { conf: '', env: { MOCK_GH_LIST: runJson({}) } },
    'gh is not there': { noGh: true, env: { MOCK_GH_LIST: runJson({}) } },
    'asked a minute ago': { asked: `${start - 60}\n`, env: { MOCK_GH_LIST: runJson({}) } },
    'asked at a time ahead of the clock: asked again (065)': { asked: `${start + 3600}\n`, env: { MOCK_GH_LIST: runJson({}) } },
    'a passing run': { asked: `${start - 700}\n`, env: { MOCK_GH_LIST: runJson({}) } },
    'a passing run already on record': { env: { MOCK_GH_LIST: runJson({}) }, marker: '4711' },
    'a failed run, 2 failed jobs': { env: { MOCK_GH_LIST: runJson({ conclusion: 'failure' }), MOCK_GH_VIEW: jobs(2) } },
    'a failed run, 7 failed jobs': { env: { MOCK_GH_LIST: runJson({ conclusion: 'failure' }), MOCK_GH_VIEW: jobs(7) } },
    'a failed run, the jobs cannot be read': { env: { MOCK_GH_LIST: runJson({ conclusion: 'failure' }), MOCK_GH_VIEW: 'not json' } },
    'a failed run 3 days old, the lead busy': { env: { MOCK_GH_LIST: runJson({ conclusion: 'failure', createdAt: iso(start - 3 * 86400) }), MOCK_GH_VIEW: jobs(1), MOCK_AGENTS: BUSY } },
    'a run not ended': { env: { MOCK_GH_LIST: runJson({ status: 'in_progress', conclusion: null }) } },
    'gh fails': { env: { MOCK_GH_LIST: runJson({}), MOCK_GH_RC: '1' } },
    'not a list': { env: { MOCK_GH_LIST: '{"a":1}' } },
    'no run yet': { env: { MOCK_GH_LIST: '[]' } },
    'odd fields: a tab, a backslash, a number, no date': { env: { MOCK_GH_LIST: JSON.stringify([{ databaseId: '99', headSha: 'ab\tcd', conclusion: 'neutral', status: 'completed', url: 'https://example.test/a\\b', createdAt: 5 }]) } },
  };
  let nightly = 0; let failed = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c, start);
    const t = run('ts', c, start);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.calls, b.calls, `${name}: herdr and gh calls`);
    assert.deepEqual(t.files, b.files, `${name}: the watch's files`);
    assert.deepEqual(t.events, b.events, `${name}: events.log`);
    nightly += b.events.filter((l) => l.includes(' NIGHTLY ')).length;
    failed += (b.calls.match(/notification show squad: the nightly run failed/g) ?? []).length;
  }
  assert.equal(nightly, 7, 'bash logged 7 runs'); // the test is not empty
  assert.equal(failed, 5, 'bash told the owner of 5 failed runs');
});
