// Property test of ticket 048b: a refusal of `squad-ts dispatch` names the next step, and that step is accepted.
// Random team states (another dev holds the task, a tester and no contract, a dispatch of the task runs in a live
// process, --contract to a dev) are refused; the command that the message names is run, and it is accepted: exit 0 and
// a DISPATCH of the task to the seat it names. A refusal that names no command must be one of the known kinds.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rng } from './gen.ts';

const here = dirname(fileURLToPath(import.meta.url));
const TS = join(here, '../dist/squad-ts.mjs');
const CASES = Number(process.env.REFUSAL_CASES ?? 40);
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(here, '../../test/smoke.sh'), 'utf8'))![1]!;
// refusals that name no command: what the lead does next is not a dispatch. bash's "--contract goes to the tester"
// names no seat (a defect of bash's message, kept for parity and listed for ticket 051), so it counts here too.
const NO_COMMAND = [/^squad: not sent: T-1, .* meanwhile\.$/];
const NO_TESTER = 'squad: --contract goes to the tester.';

const procId = (pid: number): string =>
  `${pid}-${spawnSync('sh', ['-c', 'LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" | tr -s " " | sed "s/^ //; s/ $//" | cksum | cut -d" " -f1', 'sh', String(pid)], { encoding: 'latin1' }).stdout.trim()}`;

function team(seed: number): { root: string; repo: string; tester: boolean; sleeper?: number } {
  const r = rng(seed);
  const root = mkdtempSync(join(tmpdir(), 'sqts-ref-'));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`);
  chmodSync(join(root, 'bin/herdr'), 0o755);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, '.team/reports'), { recursive: true });
  spawnSync('git', ['init', '-q', repo]);
  const tester = r() < 0.5;
  symlinkSync('squad-ts', join(repo, '.team/.runtime')); // decision 3: a team of squad-ts
  writeFileSync(join(repo, '.team/team.conf'), `seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\n${tester ? 'seat qa claude tester\n' : ''}`);
  const log: string[] = [];
  if (r() < 0.5) log.push('2026-12-01 10:00:00 dev-b T-1 DISPATCH round=1');
  let sleeper: number | undefined;
  if (r() < 0.3) { // a dispatch of T-1 runs now in a live process
    // a grandchild (through sh): once killed, the system reaps it, so no zombie answers kill -0
    sleeper = Number(spawnSync('sh', ['-c', 'sleep 60 >/dev/null 2>&1 & echo $!'], { encoding: 'latin1' }).stdout.trim());
    log.push(`2026-12-01 10:01:00 dev-b T-1 DISPATCH_QUEUED sending id=${procId(sleeper)} intent=dispatch`);
  }
  if (tester && r() < 0.3) writeFileSync(join(repo, '.team/reports/T-1-contract.md'), 'rows\n');
  writeFileSync(join(repo, '.team/events.log'), log.map((l) => `${l}\n`).join(''));
  return { root, repo, tester, ...(sleeper === undefined ? {} : { sleeper }) };
}

function squad(root: string, args: readonly string[]): { code: number | null; err: string } {
  const r = spawnSync(process.execPath, [TS, 'dispatch', ...args], {
    cwd: join(root, 'repo'), encoding: 'latin1', timeout: 60_000,
    env: {
      ...process.env, PATH: `${root}/bin:${process.env.PATH}`, HOME: root, MOCK_LOG: join(root, 'log'), SQUAD_MODEL_WAIT: '0', SQUAD_DISPATCH_WAIT: '3',
      MOCK_AGENTS: '{"result":{"agents":[{"name":"dev-a","agent_status":"idle"},{"name":"dev-b","agent_status":"idle"},{"name":"qa","agent_status":"idle"},{"name":"lead","agent_status":"idle"}]}}',
      MOCK_PANE_TEXT: '✻ Working… (esc to interrupt)\n❯ ',
    },
  });
  return { code: r.status, err: r.stderr };
}
const logLines = (repo: string): string[] => (existsSync(join(repo, '.team/events.log')) ? readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n') : []);
// a DISPATCH of T-1 to the seat after line <from> of the log: the one this call added
const dispatched = (repo: string, seat: string, from: number): boolean => logLines(repo).slice(from).some((l) => l.split(' ')[2] === seat && / T-1 DISPATCH /.test(l));

const end = (pid: number): void => { // kill, and wait until it is gone
  try { process.kill(pid); } catch { return; }
  for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); } catch { return; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
};

// the step a refusal names: the command to run next, or an action and the same command; undefined: none
function nextStep(msg: string, args: readonly string[]): readonly string[] | undefined {
  const runs = /runs now \(process ([0-9]+)\)\. Not sent\. If it hangs, end that process\./.exec(msg);
  if (runs) { end(Number(runs[1])); return args; }
  const named = /squad dispatch ([^'()]+?)(?:'| first| \(|, and|$)/.exec(msg);
  if (named) return named[1]!.replace('<tester>', 'qa').trim().split(/ +/);
  return undefined;
}

test(`${CASES} random states: each refusal names a next step, and following the steps the dispatch is accepted`, () => {
  const seen = new Map<string, number>();
  for (let seed = 1; seed <= CASES; seed++) {
    const t = team(seed);
    const r = rng(seed * 7);
    let args: readonly string[] = r() < 0.2 ? ['dev-a', 'T-1', '--contract'] : [r() < 0.5 ? 'dev-a' : 'dev-b', 'T-1'];
    const trail: string[] = [];
    for (let step = 0; ; step++) {
      const from = logLines(t.repo).length - 1;
      const res = squad(t.root, args);
      trail.push(`squad dispatch ${args.join(' ')} -> ${res.code === 0 ? 'accepted' : res.err.trim()}`);
      if (res.code === 0) { assert.ok(dispatched(t.repo, args[0]!, Math.max(from, 0)), `seed ${seed}: a DISPATCH of T-1 to ${args[0]}\n${trail.join('\n')}`); break; }
      const msg = res.err.trim();
      assert.ok(step < 4, `seed ${seed}: accepted within 4 steps\n${trail.join('\n')}`);
      const next = nextStep(msg, args);
      if (next === undefined) { assert.ok(NO_COMMAND.some((p) => p.test(msg)) || msg === NO_TESTER, `seed ${seed}: names no next step\n${trail.join('\n')}`); break; }
      const kind = msg.replace(/T-1|dev-[ab]|qa|[0-9]+/g, '_').slice(0, 60);
      seen.set(kind, (seen.get(kind) ?? 0) + 1);
      args = next;
    }
    if (t.sleeper) end(t.sleeper);
  }
  assert.ok(seen.size >= 3, `the cases reach at least 3 kinds of refusal: ${[...seen.keys()].join(' | ')}`);
  console.log([...seen].map(([k, n]) => `${n} x ${k}`).join('\n'));
});
