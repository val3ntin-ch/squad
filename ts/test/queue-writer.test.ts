// One writer of a queued request (reviews of the fix PR): the call that starts the waiter writes its request file. A
// waiter that finds none (the call died) writes none, logs DISPATCH_LOST and tells the lead; it takes no file of another
// waiter whose task name ends like its own number and task.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

async function waiter(foreign: boolean): Promise<void> {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '');
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const pend = join(repo, '.team/seats/dev-a.pending');
    mkdirSync(pend, { recursive: true });
    const p = spawn(process.execPath, [TS, '_queue', 'dev-a', 'T-1', '0', '0', '0', 'dev-a', 'T-1'], { cwd: repo, stdio: 'ignore', env: { ...process.env, PATH: '/usr/bin:/bin', SQUAD_DISPATCH_QUEUE_WAIT: '3', SQUAD_QUEUE_POLL: '1' } });
    const kill = setTimeout(() => p.kill('SIGKILL'), 40_000); // a wrong waiter would wait for its queue's time
    // another waiter's request, pid 1, task T-<this pid>-T-1: its name ends in -<this pid>-T-1
    if (foreign) writeFileSync(join(pend, `21765000000000000000-1-T-${p.pid}-T-1`), 'squad-request 0\0dev-z\0T-1\0');
    const code = await new Promise<number | null>((res) => p.on('exit', (c) => res(c)));
    clearTimeout(kill);
    assert.equal(code, 1);
    const log = readFileSync(join(repo, '.team/events.log'), 'latin1');
    assert.match(log, / dev-a T-1 DISPATCH_LOST its request file was never written: not sent contract=0\n/);
    const kept = join(repo, '.team/observer/.lead-lines');
    assert.ok(existsSync(kept) && readdirSync(kept).some((f) => readFileSync(join(kept, f), 'latin1').includes('never written')), 'the lead is told');
    assert.deepEqual(readdirSync(pend).filter((n) => !n.includes(`-T-${p.pid}-`)), [], 'it wrote no file');
  } finally { for (const d of [repo, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
}

test('a waiter with no request file of its own writes none, logs DISPATCH_LOST and tells the lead', () => waiter(false));
test("a waiter takes no other waiter's file whose name ends like its own", () => waiter(true));
