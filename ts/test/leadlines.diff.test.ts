// Differential test of the watch's lead-lines tick (ticket 048d2): bash's `lead_lines_tick` and `squad-ts _tick
// lead-lines` on two copies of the same team, with the smoke test's herdr stand-in. The kept lines go to the lead
// oldest first; each is claimed (renamed with the watch's pid) before it is sent, so two watches send it once; a line
// that is not sent gets its name back and ends the tick; a claim whose watch is gone gets its name back first.
// Compared: exit, the herdr calls, and the files left in observer/.lead-lines (a claim's pid is left out).
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\n';
const DRIVE = driver('lead_lines_tick || true\n'); // as the watch calls it: set -e is off inside
const IDLE = '{"result":{"agents":[{"name":"lead","agent_status":"idle","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"idle","pane_id":"w1:p2"}]}}';

interface Out { code: number | null; herdr: string; left: string[] }
function run(cmd: 'bash' | 'ts', files: Record<string, string>, env: Record<string, string>, livePid: number): Out {
  const repo = teamRepo(CONF, '');
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const d = join(repo, '.team/observer/.lead-lines');
    mkdirSync(d, { recursive: true });
    for (const [n, text] of Object.entries(files)) writeFileSync(join(d, n.replace('LIVE', String(livePid))), text);
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', MOCK_AGENTS: IDLE, ...env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, '_tick', 'lead-lines'], { cwd: repo, encoding: 'latin1', env: e });
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')) : '';
    const left = readdirSync(d).map((n) => n.replace(/^\.claim\.\d+\./, '.claim.PID.')).sort();
    return { code: r.status, herdr, left };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('the lead-lines tick: squad-ts does what bash does', async () => {
  const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    const cases: Record<string, [Record<string, string>, Record<string, string>]> = {
      'two lines to an idle lead, oldest first': [{ '1765000002-11-5': '[squad] second\n', '1765000001-11-4': '[squad] first\n' }, {}],
      'herdr cannot be reached: the first line stays': [{ '1765000001-11-4': '[squad] first\n', '1765000002-11-5': '[squad] second\n' }, { MOCK_DOWN: '1' }],
      'a claim of a watch that is gone is sent again': [{ '.claim.999999.1765000001-11-4': '[squad] lost\n' }, {}],
      'a claim of a live watch is left to it': [{ '.claim.LIVE.1765000001-11-4': '[squad] theirs\n', '1765000003-11-6': '[squad] mine\n' }, {}],
      'a line being written (hidden) is not sent': [{ '.tmp.11.1765000001-11-4': '[squad] half\n' }, {}],
      'no lines': [{}, {}],
    };
    let sent = 0;
    for (const [name, [files, env]] of Object.entries(cases)) {
      const b = run('bash', files, env, sleeper.pid!);
      const t = run('ts', files, env, sleeper.pid!);
      assert.equal(t.code, b.code, `${name}: exit`);
      assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
      assert.deepEqual(t.left, b.left, `${name}: files left`);
      sent += (b.herdr.match(/agent prompt lead \[squad\]/g) ?? []).length;
    }
    assert.ok(sent >= 4, `bash sent ${sent} lines in these cases`); // the test is not empty
  } finally { sleeper.kill(); }
});
