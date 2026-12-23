// `squad heavy` stopped by a signal while a dev's snapshot setup runs (ticket 048e, CodeRabbit): the setup's group ends
// before the lock is free, or a later run resets the snapshot under it. bash leaves the setup running (ticket 051).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (p: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (!p()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 100)); } return true; };
const gitc = (dir: string, ...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });

async function stopDuringSetup(setupLine: (pidf: string) => string, marker: boolean): Promise<void> {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '');
  const heavy = `${repo}-heavy`, pidf = `${repo}-setup.pid`;
  writeFileSync(join(repo, '.team/team.conf'), `seat lead claude lead\nseat dev-a claude dev\nsetup ${setupLine(pidf)}\n`);
  let setup = 0;
  try {
    mkdirSync(heavy); symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    gitc(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const wt = `${repo}-team/dev-a`;
    gitc(repo, 'worktree', 'add', '-q', '-b', 'b-dev-a', wt);
    writeFileSync(join(wt, 'a.txt'), 'x\n'); gitc(wt, 'add', '.'); gitc(wt, 'commit', '-q', '-m', 'dev-a');
    const p = spawn(process.execPath, [TS, 'heavy', 'dev-a', 'T-1', '--', 'sh', '-c', `touch ${repo}-ran`], { cwd: repo, stdio: 'ignore', env: { ...process.env, SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1', SQUAD_STOP_GRACE: '1' } });
    const exit = new Promise<number | null>((res) => p.on('exit', (code) => res(code)));
    assert.ok(await until(() => existsSync(pidf) && readFileSync(pidf, 'utf8').trim() !== '', 20_000), 'the setup started');
    setup = Number(readFileSync(pidf, 'utf8').trim());
    p.kill('SIGTERM');
    assert.equal(await exit, 130, 'exit');
    assert.equal(alive(setup), false, 'the setup ended before squad-ts did');
    assert.equal(lstatSync(join(heavy, 'lock'), { throwIfNoEntry: false }), undefined, 'the lock is free');
    if (marker) { await new Promise((r) => setTimeout(r, 1500)); assert.equal(existsSync(`${repo}-ran`), false, 'the command did not start'); }
    assert.equal(existsSync(join(repo, '.team/heavy/dev-a.setup')), false, 'a stopped setup is not recorded as done');
  } finally {
    if (setup > 0 && alive(setup)) spawnSync('kill', ['-9', String(setup)]);
    for (const d of [repo, heavy, `${repo}-team`, pidf, `${repo}-ran`]) rmSync(d, { recursive: true, force: true });
  }
}

test("heavy, stopped by SIGTERM during a dev's setup: the setup ends and the lock is free", () => stopDuringSetup((f) => `echo $$ >${f}; exec sleep 60`, false));
// a setup that ends well on TERM (its exit 0) must not let the cancelled run start the command
test('heavy, stopped during a setup that ends well on TERM: the command does not start', () => stopDuringSetup((f) => `trap 'exit 0' TERM; echo $$ >${f}; sleep 60 & wait`, true));

// a command that ends well on TERM: the cancelled run records no end (as bash's trap), so no receipt can follow it
test('heavy, stopped while a command that ends well on TERM runs: no passing end is recorded', async () => {
  const repo = teamRepo('seat lead claude lead\n', '');
  const heavy = `${repo}-heavy`, pidf = `${repo}-cmd.pid`;
  let cmd = 0;
  try {
    mkdirSync(heavy); symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    gitc(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const p = spawn(process.execPath, [TS, 'heavy', 'lead', 'T-1', '--', 'sh', '-c', `trap 'exit 0' TERM; echo $$ >${pidf}; sleep 60 & wait`], { cwd: repo, stdio: 'ignore', env: { ...process.env, SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1', SQUAD_STOP_GRACE: '1' } });
    const exit = new Promise<number | null>((res) => p.on('exit', (code) => res(code)));
    assert.ok(await until(() => existsSync(pidf) && readFileSync(pidf, 'utf8').trim() !== '', 20_000), 'the command started');
    cmd = Number(readFileSync(pidf, 'utf8').trim());
    await new Promise((r) => setTimeout(r, 300));
    p.kill('SIGTERM');
    assert.equal(await exit, 130, 'exit');
    assert.doesNotMatch(readFileSync(join(repo, '.team/events.log'), 'utf8'), /HEAVY_END/, 'no end recorded: bash\'s trap exits 130 with none');
  } finally {
    if (cmd > 0 && alive(cmd)) spawnSync('kill', ['-9', String(cmd)]);
    for (const d of [repo, heavy, `${repo}-team`, pidf]) rmSync(d, { recursive: true, force: true });
  }
});
