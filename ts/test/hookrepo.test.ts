// A hook finds its team without git (ticket 048d2): from the repository, a folder in it, and a worktree of it, as
// `git worktree list` names the main one. The seats run in worktrees, so this is the hook's usual case.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

for (const name of ['plain', 'café']) test(`a hook finds the team from the repository, a folder and a worktree (${name})`, () => {
  const repo0 = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '');
  const repo = `${repo0}-${name}`;
  renameSync(repo0, repo);
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const git = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
    assert.equal(git('worktree', 'add', '-q', join(repo, 'wt'), '-b', 'wt').status, 0);
    mkdirSync(join(repo, 'sub/deeper'), { recursive: true });
    for (const [where, id] of [[repo, 'a-1'], [join(repo, 'sub/deeper'), 'a-2'], [join(repo, 'wt'), 'a-3']] as const) {
      const r = spawnSync('node', [TS, 'session-id', 'dev-a'], { cwd: where, input: JSON.stringify({ session_id: id, source: 'startup' }), encoding: 'utf8' });
      assert.equal(r.status, 0);
      assert.equal(readFileSync(join(repo, '.team/seats/dev-a.session'), 'utf8'), `${id}\n`, `from ${where}`);
    }
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
