// The mutex's left-over claims (review of the typescript branch): a cleaner killed while it held <lock>.break, and the
// watch's look lock whose owner's process number is in use again, must not block the lock for ever.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineId, mutex } from '../src/shell/mutex.ts';

const GONE = spawnSync('true').pid; // a process that has ended
const old = (p: string): void => { const t = new Date(Date.now() - 20 * 60_000); utimesSync(p, t, t); };

test('mutex: a left-over claim under a .break that a killed cleaner left is removed', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-'));
  try {
    const p = join(d, 'lock');
    writeFileSync(p, `${GONE} ${machineId()} 1\n`); // a process that is gone
    writeFileSync(`${p}.break`, ''); old(`${p}.break`);
    assert.equal(mutex(p, 3), '');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('mutex (reuse): a live process that started after the claim is not its owner', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-'));
  try {
    const p = join(d, 'lock');
    writeFileSync(p, `${process.pid} ${machineId()} 1\n`); old(p); // this test started seconds ago: its number was used again
    assert.notEqual(mutex(p, 2), '', "bash's rule: a live process holds it");
    assert.equal(mutex(p, 2, true), '', 'the process started after the claim was made');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('mutex (reuse): a live owner that started before its claim keeps it, however old (a Mac asleep during a look)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-'));
  try {
    const p = join(d, 'lock');
    writeFileSync(p, `${process.pid} ${machineId()} 1\n`); // made now, by a process that runs since before
    assert.notEqual(mutex(p, 2, true), '');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('mutex: a cleaner whose .break is no longer its own removes neither the lock nor that .break', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-')), path = process.env.PATH;
  try {
    const p = join(d, 'lock'), claim = `${process.pid} ${machineId()} 1\n`;
    writeFileSync(p, claim); old(p);
    // ps answers that the owner started just now (a used-again number); asked under the .break, that has a new owner first
    writeFileSync(join(d, 'ps'), `#!/bin/sh\n[ ! -e '${p}.break' ] || echo 'another cleaner' >'${p}.break'\necho 00:01\n`); chmodSync(join(d, 'ps'), 0o755);
    process.env.PATH = `${d}:${path}`;
    assert.notEqual(mutex(p, 1, true), '');
    assert.equal(readFileSync(p, 'latin1'), claim);
    assert.equal(readFileSync(`${p}.break`, 'latin1'), 'another cleaner\n');
  } finally { process.env.PATH = path; rmSync(d, { recursive: true, force: true }); }
});

test("mutex: a .break of a live cleaner stays, however old (a cleaner paused before it removes the lock)", () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-'));
  try {
    const p = join(d, 'lock');
    writeFileSync(p, `${GONE} ${machineId()} 1\n`); // left over
    writeFileSync(`${p}.break`, `${process.pid} ${machineId()} 7\n`); old(`${p}.break`); // its cleaner runs
    assert.notEqual(mutex(p, 3), '');
    assert.equal(readFileSync(`${p}.break`, 'latin1'), `${process.pid} ${machineId()} 7\n`);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("mutex: another machine's claim is not ours to judge; a claim from before a restart is left over", (t) => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-mx-'));
  try {
    const p = join(d, 'lock'), [machine, boot] = machineId().split(' ');
    writeFileSync(p, `${GONE} another-machine ${boot} 1\n`);
    assert.notEqual(mutex(p, 2), '');
    if (boot === '-') { t.diagnostic('this system names no boot'); return; }
    writeFileSync(p, `${process.pid} ${machine} another-boot 1\n`);
    assert.equal(mutex(p, 3), '');
  } finally { rmSync(d, { recursive: true, force: true }); }
});
