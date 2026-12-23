// The hooks' command names squad-ts by its path, a shell word each (review of the typescript branch): a path with a
// quote must reach the program whole and run nothing else.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selfCmd } from '../src/shell/start.ts';

test("selfCmd: a path with a quote is one word, and a command in it does not run", () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-q-'));
  try {
    const odd = `/x/o'neil'; touch ${d}/ran; '`;
    const r = spawnSync('sh', ['-c', `${selfCmd(['printf', '[%s]', odd])} end`], { encoding: 'utf8' });
    assert.equal(r.stdout, `[${odd}][end]`);
    assert.equal(existsSync(join(d, 'ran')), false, 'nothing ran');
  } finally { rmSync(d, { recursive: true, force: true }); }
});
