// The mutex's left-over claims (review of the typescript branch): a cleaner killed while it held <lock>.break, and the
// watch's look lock whose owner's process number is in use again, must not block the lock for ever.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineId, mutex } from '../src/shell/mutex.ts';

const old = (p: string): void => { const t = new Date(Date.now() - 20 * 60_000); utimesSync(p, t, t); };

test('mutex: a left-over claim under a .break that a killed cleaner left is removed', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-'));
  try {
    const p = join(d, 'lock');
    writeFileSync(p, `999999 ${machineId()} 1\n`); // a process that is gone
    writeFileSync(`${p}.break`, ''); old(`${p}.break`);
    assert.equal(mutex(p, 3), '');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('mutex: a claim older than its bound is left over, whatever its process number', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-'));
  try {
    const p = join(d, 'lock');
    writeFileSync(p, `${process.ppid} ${machineId()} 1\n`); old(p); // a live process: its number was used again
    assert.notEqual(mutex(p, 2), '', 'with no bound the claim holds');
    assert.equal(mutex(p, 2, 10 * 60_000), '', 'a look holds it for a minute at most');
  } finally { rmSync(d, { recursive: true, force: true }); }
});
