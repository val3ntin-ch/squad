// squad plan --approve on a real terminal (python3's pty): the owner's typed word approves and seals the plan, in bash
// and in squad-ts alike. A presets' team starts no task before it.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQ = join(import.meta.dirname, '../../bin/squad');
// types <word> when the prompt is there, passes the output on, and ends with the command's exit code
const PTY = `import os, pty, sys, select, time
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
out = b''; sent = False; end = time.time() + 30
while time.time() < end:
    if not select.select([fd], [], [], 0.5)[0]: continue
    try: d = os.read(fd, 4096)
    except OSError: break
    if not d: break
    out += d
    if b'Type APPROVE' in out and not sent:
        sent = True; time.sleep(0.5)
        try: os.write(fd, sys.argv[1].encode() + b'\\n')
        except OSError: pass
sys.stdout.buffer.write(out); sys.stdout.flush()
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;
const PLAN = '# Plan\n\nStatus: draft\n\n## Platform and versions\nnode 24\n\n## Feasibility\n| # | Claim | Source | Proof | Result |\n|---|---|---|---|---|\n| F-1 | it works | https://docs.example/x | p1.txt | proven |\n\n## Other\n';

for (const [who, cmd] of [['bash', ['bash', SQ]], ['squad-ts', [process.execPath, TS]]] as const) {
  for (const word of ['APPROVE', 'no']) {
    test(`${who}: the owner types ${word}`, () => {
      const repo = teamRepo('seat lead claude lead\nseat planner claude planner\n', '');
      const home = `${repo}-home`;
      try {
        if (who === 'squad-ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
        mkdirSync(join(repo, '.team/plan/proofs'), { recursive: true }); mkdirSync(home);
        writeFileSync(join(repo, '.team/PLAN.md'), PLAN);
        writeFileSync(join(repo, '.team/plan/proofs/p1.txt'), 'ran\n');
        writeFileSync(join(repo, '.team/plan/critique.md'), '# Critique\nITEMS: 0\n');
        const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, LC_ALL: 'C' };
        delete env.TEAM_ROLE;
        const r = spawnSync('python3', ['-I', '-c', PTY, word, ...cmd, 'plan', '--approve'], { cwd: repo, env, encoding: 'latin1' });
        const seals = join(home, '.config/squad/approvals');
        const approved = /^Status: approved by the owner /m.test(readFileSync(join(repo, '.team/PLAN.md'), 'latin1'));
        assert.equal(r.status, word === 'APPROVE' ? 0 : 1, r.stdout + r.stderr);
        assert.equal(approved, word === 'APPROVE', r.stdout);
        assert.equal(existsSync(seals) ? readdirSync(seals).length : 0, word === 'APPROVE' ? 1 : 0);
        assert.equal(/ PLAN_APPROVED /.test(readFileSync(join(repo, '.team/events.log'), 'latin1')), word === 'APPROVE');
      } finally { for (const d of [repo, home, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
    });
  }
}
