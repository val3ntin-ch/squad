// The typed table is bash's TASK_TABLE, row for row: a change to one without the other fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASK_TABLE } from '../src/core/table.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('TASK_TABLE equals the table in src/task.sh', () => {
  const sh = readFileSync(join(here, '../../src/task.sh'), 'utf8');
  const body = /^TASK_TABLE='\n([\s\S]*?)\n'$/m.exec(sh)?.[1];
  assert.ok(body, 'TASK_TABLE not found in src/task.sh');
  const bash = body.split('\n').map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 3).map((c) => c.join(' '));
  const ts = TASK_TABLE.map((r) => [r.from === '*' ? '*' : r.from.join('|'), `${r.role}:${r.event}`, r.to, ...(r.guard ? [r.guard] : [])].join(' '));
  assert.deepEqual(ts, bash);
});
