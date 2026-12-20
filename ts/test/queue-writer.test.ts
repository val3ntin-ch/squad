// One writer of a queued request (review of the fix PR, GPT): the call that starts the waiter writes its request
// file; a waiter that finds none (the call died) writes none, so no waiter ever waits behind a second file of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

test('a waiter with no request file of its own writes none and ends', () => {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '');
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(join(repo, '.team/seats/dev-a.pending'), { recursive: true });
    const r = spawnSync(process.execPath, [TS, '_queue', 'dev-a', 'T-1', '0', '0', '0', 'dev-a', 'T-1'], { cwd: repo, encoding: 'utf8', timeout: 30_000, env: { ...process.env, PATH: '/usr/bin:/bin' } });
    assert.equal(r.signal, null, 'it ended by itself');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /no request file of this waiter/);
    assert.deepEqual(existsSync(join(repo, '.team/seats/dev-a.pending')) ? readdirSync(join(repo, '.team/seats/dev-a.pending')) : [], []);
  } finally { for (const d of [repo, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
});
