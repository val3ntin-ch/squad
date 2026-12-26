// putFile and bash's put: a link that a seat puts at the place of the temp file is not followed (ticket 061)
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { putFile } from '../src/shell/files.ts';

test('putFile writes the file and leaves alone what a link at its temp file points to (061)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try {
    writeFileSync(join(d, 'owner'), 'mine\n'); symlinkSync('owner', join(d, `.tmp.${process.pid}.f`));
    putFile(join(d, 'f'), 'text\n');
    assert.deepEqual([readFileSync(join(d, 'owner'), 'utf8'), readFileSync(join(d, 'f'), 'utf8'), readdirSync(d).sort()], ['mine\n', 'text\n', ['f', 'owner']]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
