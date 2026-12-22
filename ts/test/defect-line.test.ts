// A system error inside a command (review of the typescript branch): one squad line and exit 1, never a Node stack trace.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

test('done with an events.log that cannot be written: one line, exit 1', (t) => {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '2026-12-01 10:00:00 dev-a T-1 DISPATCH round=1\n');
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    chmodSync(join(repo, '.team/events.log'), 0o444);
    if (process.getuid?.() === 0) { t.skip('root writes a read-only file'); return; }
    const r = spawnSync(process.execPath, [TS, 'done', 'lead', 'T-1', 'WITHDRAWN'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HERDR_ENV: '' } });
    assert.equal(r.status, 1, r.stderr);
    assert.doesNotMatch(r.stderr, /\n +at /, `no stack trace: ${r.stderr}`);
    assert.match(r.stderr, /^squad: cannot open [^\n]*events\.log: EACCES\.\n$/);
  } finally { chmodSync(join(repo, '.team/events.log'), 0o644); for (const d of [repo, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
});

test('init with a team folder that cannot be written: the same one-line form', (t) => {
  if (process.getuid?.() === 0) { t.skip('root writes a read-only folder'); return; }
  const repo = teamRepo('seat lead claude lead\n', '');
  try {
    rmSync(join(repo, '.team'), { recursive: true, force: true }); mkdirSync(join(repo, '.team'));
    chmodSync(join(repo, '.team'), 0o555);
    const r = spawnSync(process.execPath, [TS, 'init'], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /^squad: cannot [a-z]+ [^\n]+: EACCES\.\n$/, r.stderr);
    assert.doesNotMatch(r.stderr, /squad: Error:/);
  } finally { chmodSync(join(repo, '.team'), 0o755); for (const d of [repo, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
});

test('the team lock cannot be opened (.lock.db is a folder): one line, exit 1', () => {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '2026-12-01 10:00:00 dev-a T-1 DISPATCH round=1\n');
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(join(repo, '.team/.lock.db'));
    const r = spawnSync(process.execPath, [TS, 'done', 'lead', 'T-1', 'WITHDRAWN'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HERDR_ENV: '' } });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /^squad: cannot use the team lock \(\.team\/\.lock\.db\): [^\n]+\.\n$/, r.stderr);
  } finally { for (const d of [repo, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
});
