// A changed team.conf starts the watch again (ticket 048d2) as bash's exec does: the same process becomes the new
// watch, so a long watch stays one process however often the file changes.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const wait = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

test('a changed team.conf restarts the watch in the same process', async () => {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '');
  const bin = join(repo, '..', `${repo.split('/').pop()}-bin`);
  mkdirSync(bin);
  writeFileSync(join(bin, 'herdr'), '#!/bin/sh\necho "{}"\n'); chmodSync(join(bin, 'herdr'), 0o755);
  symlinkSync('squad-ts', join(repo, '.team/.runtime'));
  const w = spawn(process.execPath, [TS, 'watch', '--observe'], { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: bin, SQUAD_WATCH_POLL: '1', NO_COLOR: '1' } });
  let looks = 0, screen = '';
  w.stdout.on('data', (d: Buffer) => { looks += (d.toString().match(/\x1b\[H/g) ?? []).length; screen = (screen + d.toString()).slice(-20000); });
  const until = async (f: () => boolean): Promise<void> => { for (let i = 0; i < 600 && !f(); i++) await new Promise((r) => setTimeout(r, 200)); };
  try {
    await until(() => looks >= 1);
    for (let i = 0; i < 3; i++) { const n = looks; appendFileSync(join(repo, '.team/team.conf'), `# change ${i}\n`); await until(() => looks >= n + 2); }
    // a new seat: the watch that started again shows it (a watch that kept the old team.conf does not)
    const n = looks; screen = '';
    appendFileSync(join(repo, '.team/team.conf'), 'seat dev-z claude dev\n');
    await until(() => looks >= n + 2 && /dev-z/.test(screen));
    assert.match(screen, /dev-z/, 'the watch reads the changed team.conf');
    const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' }).stdout;
    const kids = ps.split('\n').map((l) => l.trim().split(/\s+/)).filter(([, pp, c]) => pp === String(w.pid) && /node/.test(c ?? ''));
    assert.equal(w.exitCode, null, 'the watch runs');
    assert.ok(looks >= 7, `the watch looked again after each change (${looks} looks)`);
    assert.deepEqual(kids, [], 'no watch waits on a second watch');
  } finally { // the watch and any watch it started (without exec they pile up and keep the output open)
    const all = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout.split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const tree = [w.pid!];
    for (let i = 0; i < tree.length; i++) for (const [p, pp] of all) if (pp === tree[i] && p !== undefined) tree.push(p);
    for (const p of tree.reverse()) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
    wait(200); rmSync(repo, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true });
  }
});
