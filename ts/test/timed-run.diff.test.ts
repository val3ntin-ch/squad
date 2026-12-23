// `squad timed` runs a command as bash's perl exec does (review of the fix PR): a file with no #! line runs in sh, and
// a file that cannot run gives perl's line and errno as the exit code. Compared with bash: exit, stdout, stderr.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQ = join(import.meta.dirname, '../../bin/squad');

test('timed: a script with no #! line, and a file with no x bit, as bash', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-timed-'));
  try {
    writeFileSync(join(d, 'ns.sh'), 'echo from sh "$1"\n'); chmodSync(join(d, 'ns.sh'), 0o755);
    writeFileSync(join(d, 'nx.sh'), 'echo never\n'); chmodSync(join(d, 'nx.sh'), 0o644);
    for (const cmd of [['./ns.sh', 'a b'], ['./nx.sh']]) {
      const b = spawnSync('bash', [SQ, 'timed', '5', '--', ...cmd], { cwd: d, encoding: 'utf8' });
      const t = spawnSync(process.execPath, [TS, 'timed', '5', '--', ...cmd], { cwd: d, encoding: 'utf8' });
      assert.equal(t.status, b.status, `${cmd[0]}: exit`);
      assert.equal(t.stdout, b.stdout, `${cmd[0]}: stdout`);
      // bash's own job notices ("bin/squad: line N: ... Killed: 9 sleep", when its timer is killed) come and go: a known limit
      const own = (e: string): string => e.split('\n').filter((l) => !/bin\/squad: line [0-9]+: /.test(l)).join('\n');
      assert.equal(t.stderr, own(b.stderr), `${cmd[0]}: stderr`);
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});
