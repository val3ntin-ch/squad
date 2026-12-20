// The hook's time (ticket 048d2): a seat runs `seat-hook` after every tool, so it must stay short. A throwaway team with
// a 20,000-line log; each hook runs 50 times with real hook JSON; prints the median and p95 in ms of squad-ts and of
// bash's squad. Stop writes the seat's background record; PermissionRequest writes the owner-wait record (its
// detached alert reads the log for the open task); PostToolUse then reads team.conf (a wait is open). Exit 1 when a median of squad-ts
// is over LIMIT_MS (100), or when a hook did not do its work. Run it on an idle machine.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LIMIT_MS = Number(process.env.LIMIT_MS ?? 100), RUNS = 50;
const ts = join(import.meta.dirname, '../dist/squad-ts.mjs'), sh = join(import.meta.dirname, '../../bin/squad');
const root = mkdtempSync(join(tmpdir(), 'sqts-hook-'));
const team = (name: string, mark: boolean): string => {
  const repo = join(root, name);
  spawnSync('git', ['init', '-q', repo]);
  mkdirSync(join(repo, '.team/seats'), { recursive: true });
  writeFileSync(join(repo, '.team/team.conf'), 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\n');
  let log = '';
  for (let i = 0; i < 20_000; i++) log += `2026-12-01 10:00:00 dev-${i % 2 ? 'a' : 'b'} T-${i % 500} ${['DISPATCH round=1', 'DONE', 'APPROVE', 'MERGE abc'][i % 4]}\n`;
  writeFileSync(join(repo, '.team/events.log'), log);
  if (mark) symlinkSync('squad-ts', join(repo, '.team/.runtime'));
  return repo;
};
mkdirSync(join(root, 'bin'));
writeFileSync(join(root, 'bin/herdr'), '#!/bin/sh\necho "{}"\n'); chmodSync(join(root, 'bin/herdr'), 0o755);
const env = { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, TEAM_ROLE: 'dev-a', HOME: root };
const json = JSON.stringify({ session_id: 's-1', tool_name: 'Bash', tool_input: { command: 'npm test' }, background_tasks: [] });

function time(cmd: string[], cwd: string, before?: () => void): { median: number; p95: number } {
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    before?.(); // outside the timed part
    const t = process.hrtime.bigint();
    spawnSync(cmd[0]!, cmd.slice(1), { cwd, env, input: json, stdio: ['pipe', 'ignore', 'ignore'] });
    ms.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  ms.sort((a, b) => a - b);
  return { median: ms[Math.floor(RUNS / 2)]!, p95: ms[Math.floor(RUNS * 0.95)]! };
}

try {
  const tsRepo = team('ts', true), shRepo = team('sh', false);
  let over = false;
  const did = (repo: string, f: string): boolean => existsSync(join(repo, '.team/seats', f));
  const record = (repo: string): string => readFileSync(join(repo, '.team/seats/dev-a.owner-wait'), 'latin1');
  let kept: Record<string, string> = {};
  // PostToolUse: with the wait its call ends (team.conf read, the record ended), and with no wait (the early return)
  for (const ev of ['Stop', 'PermissionRequest', 'PostToolUse', 'PostToolUse no wait']) {
    const hook = ev.split(' ')[0]!;
    // PermissionRequest: no record before each run, or 49 of 50 runs end at the duplicate check (the same wait within 10 s)
    const back = (repo: string) => (ev === 'PostToolUse' ? () => writeFileSync(join(repo, '.team/seats/dev-a.owner-wait'), kept[repo]!, 'latin1')
      : ev === 'PermissionRequest' ? () => { rmSync(join(repo, '.team/seats/dev-a.owner-wait'), { force: true }); spawnSync('sleep', ['0.4']); } : undefined); // and the run's detached alert ends before the next run
    if (ev === 'PostToolUse') kept = { [tsRepo]: record(tsRepo), [shRepo]: record(shRepo) };
    const a = time([process.execPath, ts, 'seat-hook', hook], tsRepo, back(tsRepo));
    const b = time(['bash', sh, 'seat-hook', hook], shRepo, back(shRepo));
    if (ev === 'PostToolUse' && (did(tsRepo, 'dev-a.owner-wait') || did(shRepo, 'dev-a.owner-wait'))) { console.log('PostToolUse: the wait did not end'); over = true; }
    const want = ({ Stop: 'dev-a.background', PermissionRequest: 'dev-a.owner-wait' } as Record<string, string>)[ev] ?? '';
    if (want !== '' && !(did(tsRepo, want) && did(shRepo, want))) { console.log(`${ev}: no ${want}: the hook did not do its work`); over = true; }
    console.log(`${ev.padEnd(20)} squad-ts median ${a.median.toFixed(1)} ms, p95 ${a.p95.toFixed(1)} ms | bash median ${b.median.toFixed(1)} ms, p95 ${b.p95.toFixed(1)} ms`);
    if (a.median > LIMIT_MS) over = true;
  }
  process.exitCode = over ? 1 : 0;
} finally { rmSync(root, { recursive: true, force: true }); }
