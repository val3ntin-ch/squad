// Differential test of the watch's intents tick (ticket 048d2): bash's `intents_tick` and `squad-ts _tick intents` on two
// copies of the same team. A dispatch whose process died between its intent and its send: the intent ends with a
// DISPATCH_FAILED line, and a line for the lead is kept first; nothing else is touched. The order of several ended
// intents is awk's hash order in bash, so the lines are compared as sets. The date of a line is left out.
import './env.ts';
import { asBash } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';
import { procId } from '../src/shell/proc.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\n';
const D = '2026-12-01 10:00:00';
const DRIVE = driver('intents_tick || true\n'); // as the watch calls it: set -e is off inside
const DEAD = '1-1'; // pid 1 with another start: no process of this team
const intent = (seat: string, task: string, id: string) => `${D} ${seat} ${task} DISPATCH_QUEUED sending id=${id} intent=dispatch\n`;

interface Out { code: number | null; events: string[]; kept: string[] }
function run(cmd: 'bash' | 'ts', log: string, readOnly: boolean): Out {
  const repo = teamRepo(CONF, log);
  try {
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    if (readOnly) chmodSync(join(repo, '.team/events.log'), 0o444);
    const r = cmd === 'bash'
      ? spawnSync('bash', [DRIVE], { cwd: repo, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' } })
      : spawnSync('node', [TS, '_tick', 'intents'], { cwd: repo, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' } });
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20)).sort();
    const dir = join(repo, '.team/observer/.lead-lines');
    const kept = existsSync(dir) ? readdirSync(dir).map((f) => readFileSync(join(dir, f), 'latin1')).sort() : [];
    if (cmd === 'ts') for (const l of kept) assert.doesNotMatch(l, /squad (state|dispatch|merge) /, 'the line names the program, not a bare squad');
    return { code: r.status, events, kept: kept.map(asBash) };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

test('the intents tick: squad-ts does what bash does', async () => {
  const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 300));
  const LIVE = procId(sleeper.pid!);
  try {
    const cases: Record<string, [string, boolean?]> = {
      'a dead intent': [intent('dev-a', 'T-1', DEAD)],
      'a live intent': [intent('dev-a', 'T-1', LIVE)],
      'a dead intent that was sent': [intent('dev-a', 'T-1', DEAD) + `${D} dev-a T-1 DISPATCH round=1 id=${DEAD}\n`],
      'a dead intent withdrawn by the lead': [intent('dev-a', 'T-1', DEAD) + `${D} lead T-1 WITHDRAWN\n`],
      'a dead intent that was ended': [intent('dev-a', 'T-1', DEAD) + `${D} dev-a T-1 DISPATCH_FAILED id=${DEAD} intent=ended x\n`],
      'two dead intents and a live one': [intent('dev-a', 'T-1', DEAD) + intent('dev-b', 'T-2', '2-2') + intent('dev-a', 'T-3', LIVE)],
      'a dead intent, the log cannot be written': [intent('dev-a', 'T-1', DEAD), true],
      'no log lines': [''],
    };
    let ended = 0;
    for (const [name, [log, ro]] of Object.entries(cases)) {
      if (ro && process.getuid?.() === 0) continue; // root writes a read-only file
      const b = run('bash', log, ro ?? false);
      const t = run('ts', log, ro ?? false);
      assert.equal(t.code, b.code, `${name}: exit`);
      assert.deepEqual(t.events, b.events, `${name}: events.log`);
      assert.deepEqual(t.kept, b.kept, `${name}: the lines kept for the lead`);
      ended += b.events.length;
    }
    assert.equal(ended, 3, 'bash ended 3 intents in these cases'); // the test is not empty
  } finally { sleeper.kill(); }
});
