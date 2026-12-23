// The watch's look lock left by a killed watch whose process number is used again (review of the typescript branch,
// and of its fix PR): the next look takes it at once, by the holder's start time, not after an age.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';
import { machineId } from '../src/shell/mutex.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

test('watch --once: a look lock that names a reused process number does not hold the look', () => {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '');
  const bin = `${repo}-bin`;
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(bin); writeFileSync(join(bin, 'herdr'), '#!/bin/sh\necho "{}"\n'); chmodSync(join(bin, 'herdr'), 0o755);
    mkdirSync(join(repo, '.team/observer'), { recursive: true });
    const lock = join(repo, '.team/observer/.watch.lock');
    writeFileSync(lock, `${process.pid} ${machineId()} 1\n`); // this test: alive, and started after the claim below
    const t = new Date(Date.now() - 20 * 60_000); utimesSync(lock, t, t);
    const r = spawnSync(process.execPath, [TS, 'watch', '--once'], { cwd: repo, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: bin, HERDR_ENV: '1', NO_COLOR: '1' } });
    assert.equal(r.signal, null, 'the look did not wait for the lock');
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(r.stdout.trim(), '', 'it looked');
    assert.equal(existsSync(lock), false, 'and left no lock');
  } finally { for (const d of [repo, bin, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
});
