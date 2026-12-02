// The team lock's move (transactSync): a decision's own file steps run in the lock, before its lines, and only when it
// says yes (bash's dispatch_line removes the note and names the review before it logs DISPATCH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transactSync } from '../src/shell/ledger.ts';

const team = { lead: 'lead', seats: [{ name: 'lead', role: 'lead' }, { name: 'dev-a', role: 'dev' }] };
const event = { seat: 'dev-a', task: 'T-1', event: 'DISPATCH', detail: 'round=1' };

test('the steps of a yes run in the lock, before its lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-ledger-'));
  writeFileSync(join(dir, 'events.log'), '');
  let seen = '-';
  transactSync(dir, team, () => ({ ok: true, events: [event] }), () => { seen = readFileSync(join(dir, 'events.log'), 'latin1'); });
  assert.equal(seen, '', 'the log had no line yet when the steps ran');
  assert.match(readFileSync(join(dir, 'events.log'), 'latin1'), / dev-a T-1 DISPATCH round=1\n$/);
});

test('a no runs no step and appends nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-ledger-'));
  writeFileSync(join(dir, 'events.log'), '');
  let ran = false;
  const d = transactSync(dir, team, () => ({ ok: false, why: 'held', runs: false }), () => { ran = true; });
  assert.equal(d.ok, false);
  assert.equal(ran, false);
  assert.equal(readFileSync(join(dir, 'events.log'), 'latin1'), '');
});

test('a team folder whose path is not UTF-8: the lock is in that folder', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'sqts-ledger-'));
  const raw = Buffer.concat([Buffer.from(`${base}/team-`), Buffer.from([0xff, 0xfe])]);
  try { mkdirSync(raw); } catch { t.skip('this file system refuses a name that is not UTF-8 (APFS)'); return; }
  writeFileSync(Buffer.concat([raw, Buffer.from('/events.log')]), '');
  const teamDir = raw.toString('latin1'); // the shell holds a path as its bytes in a latin1 string
  const d = transactSync(teamDir, team, () => ({ ok: true, events: [event] }));
  assert.equal(d.ok, true);
  assert.ok(existsSync(Buffer.concat([raw, Buffer.from('/.lock.db')])), 'the lock file is in the team folder');
  assert.equal(readdirSync(base).length, 1, 'no second folder with U+FFFD in its name');
});
