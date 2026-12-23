// A herdr that does not answer (ticket 048d2): every herdr call has a time limit (SQUAD_HERDR_LIMIT seconds, 60), so a
// hung herdr ends one look of the watch, never the watch. Bash has no limit: its watch waits for ever.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

test('a herdr that hangs ends the look in time', () => {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '2026-12-01 10:00:00 dev-a T-1 DISPATCH round=1\n');
  const bin = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(bin);
    writeFileSync(join(bin, 'herdr'), '#!/bin/sh\nexec sleep 600\n'); chmodSync(join(bin, 'herdr'), 0o755);
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const t = Date.now();
    const r = spawnSync('node', [TS, 'watch', '--once'], { cwd: repo, encoding: 'latin1', timeout: 240_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: bin, SQUAD_HERDR_LIMIT: '1', NO_COLOR: '1' } });
    const s = (Date.now() - t) / 1000;
    assert.equal(r.signal, null, `the look was stopped by the test after ${s} s: it waited for herdr`);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /dev-a/, 'the screen is printed');
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }); }
});
