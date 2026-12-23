// Differential test of `squad queue <seat> [first <task>]` (ticket 048e): bin/squad and squad-ts on copies of one team.
// The dispatches that wait for a seat, in their order (a waiter that stopped is left out); the lead moves one first.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { compare, type Case } from './cmdlib.ts';

const CONF = 'seat lead claude lead\nseat dev-a claude dev\n';
const req = (task: string, ...more: string[]) => ['squad-request', 'dev-a', task, ...more].join('\0');

test('squad queue: squad-ts does what bash does', () => {
  const sleeper = spawn('sleep', ['600'], { stdio: 'ignore' });
  const P = sleeper.pid!;
  const waiting = () => ({
    [`seats/dev-a.pending/01765000001-${P}-T-1`]: req('T-1'),
    [`seats/dev-a.pending/01765000002-${P}-T-2`]: req('T-2', '--escalate', '--contract'),
    [`seats/dev-a.pending/01765000003-999999-T-3`]: req('T-3'),
    [`seats/dev-a.pending/01765000004-${P}-T-4`]: req('T-4'),
  });
  try {
    const cases: Record<string, Case> = {
      'no seat': { args: ['queue'] },
      'two words': { args: ['queue', 'dev-a', 'first'] },
      'a bad task id': { args: ['queue', 'dev-a', 'first', 'x/y'] },
      'no such seat': { args: ['queue', 'dev-z'] },
      'nothing waits': { args: ['queue', 'dev-a'] },
      'the list': { args: ['queue', 'dev-a'], files: waiting },
      'T-4 first': { args: ['queue', 'dev-a', 'first', 'T-4'], role: 'lead', files: waiting },
      'T-4 first, then T-2 first': { args: ['queue', 'dev-a', 'first', 'T-2'], files: () => ({ [`seats/dev-a.pending/004999999999-${P}-T-4`]: req('T-4'), [`seats/dev-a.pending/01765000002-${P}-T-2`]: req('T-2') }) },
      'T-4 first after a move': { args: ['queue', 'dev-a', 'first', 'T-4'], files: () => ({ [`seats/dev-a.pending/004999999999-${P}-T-1`]: req('T-1'), [`seats/dev-a.pending/01765000002-${P}-T-4`]: req('T-4') }) },
      'the first is first already': { args: ['queue', 'dev-a', 'first', 'T-1'], files: waiting },
      'a task that does not wait': { args: ['queue', 'dev-a', 'first', 'T-3'], files: waiting },
      "an older squad's file": { args: ['queue', 'dev-a', 'first', 'T-5'], files: () => ({ ...waiting(), [`seats/dev-a.pending/1765000009-${P}-T-5`]: req('T-5') }) },
      'a dev reorders': { args: ['queue', 'dev-a', 'first', 'T-4'], role: 'dev-a', files: waiting },
      'a delivery runs': { args: ['queue', 'dev-a', 'first', 'T-4'], files: () => ({ ...waiting(), 'seats/dev-a.dispatching': `-> ${P}` }) },
    };
    const { effects, refused } = compare(cases, CONF, assert);
    assert.ok(effects >= 2 && refused >= 6, `bash made ${effects} effects and refused ${refused} calls`); // the test is not empty
  } finally { sleeper.kill(); }
});
