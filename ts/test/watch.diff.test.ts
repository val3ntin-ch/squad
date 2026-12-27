// Differential test of one whole look of the watch (ticket 048d2): bash's `squad watch --once` (and `--once --observe`)
// and `squad-ts watch` with the same options, on two copies of the same team, with the smoke test's herdr stand-in.
// Every tick runs, in bash's order, on one team that needs most of them at once. Compared: exit, the screen, the herdr
// calls, the new events and the files the watch keeps (an epoch of now and a log date are left out).
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\nseat tester claude tester\nseat observer claude observer\n';
const nowS = (): number => Math.floor(Date.now() / 1000);
const ago = (min: number): number => nowS() - min * 60 - 30;
const day = (min: number): string => { const d = new Date((nowS() - min * 60) * 1000); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const agents = (st: Record<string, string>): string =>
  JSON.stringify({ result: { agents: Object.entries(st).map(([name, s], i) => ({ name, agent_status: s, pane_id: `w1:p${i + 1}` })) } });

interface Case { log: () => string; files?: () => Record<string, string>; env?: Record<string, string>; args: string[] }
interface Out { code: number | null; out: string; herdr: string; events: string[]; kept: string[] }

let t0 = 0; // the start of the run: an older epoch is written as minutes before it, the same in both runs
// day() lies on a whole minute and ago() on a half: + 0.25 keeps both 15 seconds from the edge when the clock moves on
const norm = (s: string): string => s.replace(/sqts-[A-Za-z0-9]{6}/g, 'REPO').replace(/\b1[0-9]{9}\b/g, (x) => (Math.abs(Number(x) - nowS()) < 120 ? 'NOW' : Math.abs(Number(x) - t0) < 30 * 86400 ? `T-${Math.floor((t0 - Number(x)) / 60 + 0.25)}m` : x))
  .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}/g, 'DATE').replace(/\b[0-9]{2}:[0-9]{2}\b/g, 'HH:MM');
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

function run(cmd: 'bash' | 'ts', c: Case): Out {
  t0 = nowS();
  const log = c.log(), files = c.files?.() ?? {}; // per run: under load the second run starts minutes after the first
  const repo = teamRepo(CONF, log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    for (const d of ['bin', 'home/.config/squad/teams']) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(files)) { const f = join(repo, '.team', n); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text, 'latin1'); }
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), XDG_CACHE_HOME: join(root, 'home/.cache'), CODEX_HOME: join(root, 'home/.codex'),
      SQUAD_HEAVY_DIR: join(root, 'heavy'), MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', NO_COLOR: '', ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [driver(`cmd_watch ${c.args.join(' ')}\n`)], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, 'watch', ...c.args], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? norm(herdrLog(readFileSync(join(root, 'log'), 'latin1'))) : '';
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(log.split('\n').filter((l) => l !== '').length).map((l) => norm(l.slice(20)));
    const kept = [...walk(join(repo, '.team/observer')), ...walk(join(repo, '.team/seats')).map((x) => `seats/${x}`)];
    return { code: r.status, out: norm(r.stdout), herdr, events, kept };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('one look of the whole watch: squad-ts does what bash does', () => {
  const busy = agents({ lead: 'idle', 'dev-a': 'idle', 'dev-b': 'blocked', tester: 'idle', observer: 'idle' });
  const cases: Record<string, Case> = {
    'a team that needs most ticks at once': {
      args: ['--once'],
      log: () => `${day(60)} dev-a T-1 DISPATCH round=1\n${day(50)} dev-a T-1 DONE\n${day(45)} dev-b T-2 DISPATCH round=1\n${day(40)} dev-b T-3 DISPATCH_QUEUED sending id=1-1 intent=dispatch\n`,
      files: () => ({ 'observer/.notices/T-1.dev-a': `${ago(50)} 2 dev-a DONE T-1\n[squad] dev-a DONE T-1\n`, 'observer/.lead-lines/1765000001-1-1': '[squad] kept\n', 'observer/.seen/dev-b': `${ago(20)}\n`, 'observer/.idle/dev-a': `${ago(40)}\n` }),
      env: { MOCK_AGENTS: busy },
    },
    'approved work that waits (061)': { args: ['--once'], log: () => `${day(11)} lead T-1 APPROVE report=x head=abc\n`, env: { MOCK_AGENTS: busy } },
    'a quiet team': { args: ['--once'], log: () => '', env: { MOCK_AGENTS: agents({ lead: 'working', 'dev-a': 'working', 'dev-b': 'working', tester: 'idle', observer: 'idle' }) } },
    'the observer look': { args: ['--once', '--observe'], log: () => `${day(60)} dev-a T-1 DISPATCH round=1\n${day(30)} lead T-1 MERGE abc\n`, env: { MOCK_AGENTS: agents({ lead: 'idle', 'dev-a': 'idle', 'dev-b': 'idle', tester: 'idle', observer: 'idle' }) } },
  };
  let effects = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: the screen`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
    assert.deepEqual(t.events.sort(), b.events.sort(), `${name}: events`);
    assert.deepEqual(t.kept, b.kept, `${name}: files kept`);
    if (name === 'approved work that waits (061)') assert.match(b.herdr, /agent prompt lead \[squad\] approved and in no candidate: T-1 /, 'the watch calls the tick');
    effects += b.events.length + (b.herdr.match(/agent prompt |notification show /g) ?? []).length;
  }
  assert.ok(effects >= 6, `bash had ${effects} effects in these cases`); // the test is not empty
});
