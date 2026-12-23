// `squad timed` stopped by a signal (ticket 048e review): bash traps TERM, INT and HUP and stops the command's group.
// squad-ts must too: a detached command left running would outlive its time limit.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQ = join(import.meta.dirname, '../../bin/squad');
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (p: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (!p()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 100)); } return true; };

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  test(`timed, stopped by ${sig}: the command's group ends, as in bash`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sqts-timed-'));
    try {
      for (const who of ['bash', 'ts'] as const) {
        const pidf = join(dir, `${who}.pid`);
        const argv = ['timed', '60', '--', 'sh', '-c', `echo $$ >${pidf}; exec sleep 60`];
        const p = who === 'bash' ? spawn('bash', [SQ, ...argv], { stdio: 'ignore' }) : spawn(process.execPath, [TS, ...argv], { stdio: 'ignore' });
        const exit = new Promise<number | null>((res) => p.on('exit', (code) => res(code)));
        assert.ok(await until(() => existsSync(pidf) && readFileSync(pidf, 'utf8').trim() !== '', 10_000), `${who}: the command started`);
        const child = Number(readFileSync(pidf, 'utf8').trim());
        await new Promise((r) => setTimeout(r, 300)); // the trap is set
        p.kill(sig);
        const code = await exit;
        const gone = await until(() => !alive(child), 15_000);
        if (!gone) spawnSync('kill', ['-9', String(child)]);
        assert.ok(gone, `${who}: the command ended after ${sig}`);
        assert.equal(code, 130, `${who}: exit`);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
