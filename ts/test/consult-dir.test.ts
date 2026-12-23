// A consult whose folder takes no new file (ticket 048e, CodeRabbit): squad-ts stops with the error. Only a number
// already taken moves on to the next. bash tries the next number forever (ticket 051).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

test('consult: a folder that takes no file ends the consult with an error', (t) => {
  const repo = teamRepo('seat lead claude lead\n', '');
  const bin = `${repo}-bin`;
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(bin); writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, 'codex'), 0o755);
    mkdirSync(join(repo, '.team/consult')); chmodSync(join(repo, '.team/consult'), 0o555);
    try { writeFileSync(join(repo, '.team/consult/probe'), ''); t.skip('this user writes into a read-only folder (root)'); return; } catch { /* denied, as wanted */ }
    const r = spawnSync(process.execPath, [TS, 'consult', '--wait', 'q'], { cwd: repo, encoding: 'latin1', timeout: 20_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(r.signal, null, 'it ended by itself');
    assert.equal(r.status, 1, `exit (stderr: ${r.stderr})`);
    assert.match(r.stderr, /consult\/1\.md/, 'the error names the file');
  } finally {
    chmodSync(join(repo, '.team/consult'), 0o755);
    for (const d of [repo, bin, `${repo}-team`]) rmSync(d, { recursive: true, force: true });
  }
});
