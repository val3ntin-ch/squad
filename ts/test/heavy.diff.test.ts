// Differential test of squad heavy (ticket 048e): bash's `cmd_heavy` and `squad-ts heavy` on two copies of the same
// team, each with its own heavy folder (SQUAD_HEAVY_DIR). The lock, the queue and its stale entries, a run's output and
// exit code, the time limit, the hung check, --sample, a batch with the flake rule, a dev's snapshot and a candidate's
// receipt. Compared: exit, stdout, stderr, the new events and the files of the heavy folder and the team (a pid, a
// commit, a clock time and an epoch are left out).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heavyOrder, hidesExit, pollSeconds, quietSeconds, wokeSeconds } from '../src/core/heavy.ts';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nflake_rerun 1\n';
const nowS = (): number => Math.floor(Date.now() / 1000);
const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

// the exit code of the run for the forms that the rule accepts (061)
const CODES: Record<string, number> = {
  'the code of an echo in a second name, and an exit with the code of the test': 3, 'the code of an echo, and a last true': 0,
  'exit $? after the test': 3, 'exit with PIPESTATUS after a pipe': 3, 'an exit $? in a guard behind the test': 0, 'a $( ) that passes on the code of the test': 3,
  'a group with its output in a file, then && without spaces': 1, 'a group with its output in a file, then ; without spaces': 1,
};

let t0 = 0;
const norm = (s: string, live: string[]): string => {
  let x = s.replace(/(cafÃ©-)?sqts-[A-Za-z0-9]{6}/g, 'REPO').replace(/build=[0-9a-f]{64}/g, 'build=SHA256').replace(/\b[0-9a-f]{40}\b/g, 'SHA').replace(/@[0-9a-f]{7}\b/g, '@SHA7').replace(/\b[0-9]{2}:[0-9]{2}\b/g, 'HH:MM')
    .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2} HH:MM:[0-9]{2}/g, 'DATE')
    .replace(/\b1[0-9]{9}\b/g, (e) => (Math.abs(Number(e) - t0) < 3 * 86400 ? 'EPOCH' : e));
  for (const p of live) x = x.split(p).join('LIVE');
  return x.replace(/waited=[0-9]+s/g, 'waited=Ns').replace(/(run|stopped|checks)\.[0-9]+/g, '$1.PID').replace(/-[0-9]+-(dev-a|lead|tester|dev-b)@/g, '-PID-$1@').replace(/:[0-9]+:EPOCH/g, ':PID:EPOCH');
};
function walk(root: string, live: string[], d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    if (r === '.git' || r === 'events.log' || r === '.runtime' || r === '.lock.db' || r.startsWith('.lock')) return [];
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [norm(`${r} -> ${readlinkSync(join(root, r))}`, live)];
    if (st.isDirectory()) return [`${norm(r, live)}/`, ...walk(root, live, r)];
    return [norm(`${r}: ${readFileSync(join(root, r), 'latin1')}`, live)];
  }).sort();
}

interface Case { args: (r: Ctx) => string[]; prefix?: string; env?: Record<string, string>; setup?: (r: Ctx) => void; live?: () => string[] }
interface Ctx { repo: string; heavy: string; live: string[] }
interface Out { code: number | null; out: string; err: string; events: string[]; files: string[] }

const gitc = (dir: string, ...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
function worktree(repo: string, name: string, file = 'a.txt'): string {
  if (gitc(repo, 'rev-parse', '--verify', '-q', 'HEAD').status !== 0) gitc(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const wt = `${repo}-team/${name}`;
  gitc(repo, 'worktree', 'add', '-q', '-b', `b-${name}`, wt);
  writeFileSync(join(wt, file), 'x\n'); gitc(wt, 'add', '.'); gitc(wt, 'commit', '-q', '-m', name);
  return wt;
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  t0 = nowS();
  const repo = teamRepo(c.env?.CONF ?? CONF, '', c.prefix);
  const heavy = join(repo, '..', `${repo.split('/').pop()}-heavy`);
  const live = c.live?.() ?? [];
  const ctx: Ctx = { repo, heavy, live };
  try {
    mkdirSync(heavy);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    c.setup?.(ctx);
    const args = c.args(ctx);
    const e = { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1', SQUAD_STOP_GRACE: '1', SQUAD_WATCH_TICK: '1', ...c.env };
    delete (e as Record<string, unknown>).CONF;
    const r = cmd === 'bash'
      ? spawnSync('bash', [driver(`cmd_heavy ${args.map((a) => q(Buffer.from(a, 'utf8').toString('latin1'))).join(' ')}\n`)], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, 'heavy', ...args], { cwd: repo, encoding: 'latin1', env: e });
    const lines = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const files = [...walk(heavy, live).map((f) => `heavy/${f}`), ...walk(join(repo, '.team'), live), ...walk(`${repo}-team`, live).map((f) => `team/${f}`)]
      .filter((f) => !/^team\/[^/]+\/\.git|\.git: /.test(f));
    // bash's own shell errors (its script and line) are not squad's messages: squad-ts prints none (048b, known limit)
    const own = (x: string): string => x.split('\n').filter((l) => !/\/bin\/squad-lib: line [0-9]+: /.test(l)).join('\n');
    return { code: r.status, out: norm(r.stdout, live), err: norm(own(r.stderr), live), events: lines.map((l) => norm(l.slice(20), live)), files };
  } finally { for (const d of [repo, heavy, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
}

// a process that ends by itself after <s> seconds, not a child of this test (its exit is not held as a zombie)
const sleeper = (s: number): string => spawnSync('sh', ['-c', `sleep ${s} >/dev/null 2>&1 & echo $!`], { encoding: 'utf8' }).stdout.trim();

test('squad heavy: squad-ts does what bash does', () => {
  const lock = (h: string, val: string, cmd = '@abc1234 (20 min): npm test\n'): void => { symlinkSync(val, join(h, 'lock')); writeFileSync(join(h, 'lock.cmd'), cmd); };
  const cases: Record<string, Case> = {
    'status: free': { args: () => ['--status'] },
    'status: held, two waiting': { args: () => ['--status'], setup: (r) => { lock(r.heavy, `dev-b@x:1:${nowS() - 60}:1200`); mkdirSync(join(r.heavy, 'queue')); writeFileSync(join(r.heavy, 'queue/000000000002-1-lead@x'), ''); writeFileSync(join(r.heavy, 'queue/0000000000001-1-tester@x'), ''); } },
    'status: the runs in the order they start, and those with no turn (060)': { args: () => ['--status'], live: () => [sleeper(30)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); for (const [n, waited, quiet] of [['000000000001', 5, 0], ['000000000002', 1000, 0], ['0000000000003', 5, 0], ['0000000000004', 5, 300]] as const) { const f = join(r.heavy, `queue/${n}-${r.live[0]}-w${Number(n)}@x`); writeFileSync(f, `060 ${nowS() - waited}\n`); utimesSync(f, nowS() - quiet, nowS() - quiet); } } },
    'a poll of half a second, as sleep takes it': { args: () => ['lead', 'T-1', '--', 'echo', 'ran'], env: { SQUAD_HEAVY_POLL: '.5' }, live: () => [sleeper(8)], setup: (r) => lock(r.heavy, `dev-b@x:${r.live[0]}:${nowS()}:1200`) },
    'an exit code hidden by echo: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false >x.log 2>&1; echo EXIT=$?'] },
    'an exit code of a pipe hidden by echo: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false | tail -3; echo s=${PIPESTATUS[0]}; tail -1 x.log'] },
    'a batch with a hidden exit code: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), 'true\nfalse; echo rc=$?\n') },
    'an exit code saved and echoed: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; rc=$?; echo rc=$rc'] },
    'an exit code with the word exit in the text: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "rc=$? (exit status)"'] },
    'an exit code in a text with a ; or a |: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "rc=$?; see | the log"'] },
    'an exit code in a text with a $( ) that has quotes: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'for c in false; do $c; e=$?; echo "$c -> $e $(grep -E "x" /dev/null | tail -1)"; done'] },
    'an exit code in a text with a $( ) that ends in another command: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "rc=$? $(tail -1 x.log | tr -d x)"'] },
    'an exit code after the word exit in a text: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "exit $?"'] },
    'an exit code in a text of a batch step with a ;: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), "false; rc=$?; printf '%s; end\\n' $rc\n") },
    'an exit code in a text with exit before it: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "tests done (exit $?)"'] },
    'an exit code in a text with an exit after a ;: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "rc=$?; exit 1 means failed"'] },
    'an exit code and an exit in a second text: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', "false; echo rc=$?; echo 'then exit 1; exit 2'"] },
    'an exit code before a sed whose script has a ;: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', "false; echo rc=$?; sed -n '1p;2p' x.log"] },
    'an exit code before a sed whose script has a |: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo rc=$?; sed "s|a|b|" x.log'] },
    'an exit code before a sed whose script has a ;, in a batch step: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), "false; echo rc=$?; sed -n '1p;2p' x.log\n") },
    'an exit code hidden in the text of a bash -c: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), `bash -c 'false; echo "a; b" rc=$?'\n`) },
    'an exit code hidden in a bash -c with escaped quotes: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), 'bash -c "false; echo \\"rc=\\$?; end\\""\n') },
    'an exit code in a case that only echoes: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; case $? in 0) echo pass ;; *) echo fail ;; esac'] },
    'an exit code in a case on lines of its own: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false\ncase $? in\n  0) echo pass ;;\n  *) echo fail ;;\nesac >r.log'] },
    'an exit code after a ||: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false || echo rc=$?'] },
    'an exit code on a new line: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false\necho $?'] },
    'an exit code in the else of an if: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'if false; then echo ok; else echo rc=$?; fi'] },
    'an exit code before a cat of its log: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo rc=$? >exit.log; cat exit.log'] },
    'an exit code is read, a grep decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo $? | grep -qx 1'] },
    'an exit code is read, a test around it decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'test "$(false; echo $?)" = 1'] },
    'an exit code is read, a last [ decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; a=$?; echo a=$a; [ $a = 0 ]'] },
    'an exit code before a tail of its log: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo rc=$?; grep -E "x" log | tail -5'] },
    'an exit code in a group with its output in a file: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '{ false; echo rc=$?; } >log 2>&1'] },
    'an exit code that is only saved: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; rc=$?'] },
    'an exit code before a clean-up: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo rc=$?; rm -f x.log'] },
    'an exit code is read, an exit in an if decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; if [ $? -ne 0 ]; then echo bad; exit 1; fi; echo ok'] },
    'an exit code is read, a last (( decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; rc=$?; ((rc==0))'] },
    'an exit code is read, a pipe with pipefail decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-o', 'pipefail', '-c', 'false; echo rc=$?; false | tail -5'] },
    'a batch step that a grep decides: runs (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), 'false; echo $? | grep -qx 1\n') },
    'an exit code that is echoed and kept: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '(exit 3); rc=$?; echo rc=$rc; exit $rc'] },
    'an exit code in a text, an exit with a computed code: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'true; echo "rc=$?"; exit $(echo 4)'] },
    'an exit code in a case that ends with a false: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; case $? in 0) echo pass ;; *) false ;; esac'] },
    'an exit code is read, a last [ with quotes decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; a="$?"; echo "a=$a"; [ "$a" = "0" ]'] },
    'an exit code in quotes after an exit: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; exit "$?"'] },
    'an echo of $? before an exit: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'true; echo rc=$?; exit 4'] },
    'an echo of $? in a run that is only a report: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "exit=$? (report only)"; true'] },
    'exit $? after an echo has the code of the echo: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "rc=$?"; exit $?'] },
    'exit $? after an echo and a &&: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo "rc=$?" && exit $?'] },
    'the code of an echo is saved, then used to exit: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo rc=$?; rc=$?; exit $rc'] },
    'exit with PIPESTATUS after an echo: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false | tail -1; echo s=${PIPESTATUS[0]}; exit ${PIPESTATUS[0]}'] },
    'an exit $? in a guard before the test: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'cd . || exit $?; false; echo rc=$?'] },
    'an exit code saved from a $( ) that hides it: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'rc=$(false >x.log 2>&1; echo $?)'] },
    'an exit code saved from a $( ) in quotes that hides it: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'rc="$(false >x.log 2>&1; echo $?)"'] },
    'a group that hides it, with a tee behind: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '{ false; echo rc=$?; } 2>&1 | tee x.log'] },
    'a group that hides it, with all its output in a file: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '{ false; echo rc=$?; } &>x.log'] },
    'a batch step that is one bash -c with a $( ) that hides it: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), "bash -o pipefail -c 'rc=$(false; echo $?)'\n") },
    'the code of an echo in a second name, and an exit with the code of the test: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '(exit 3); rc=$?; echo "$rc"; log_rc=$?; exit "$rc"'] },
    'the code of an echo, and a last true: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo a; rc=$?; true'] },
    'the code of an echo in a second name, and an exit with that name: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; rc=$?; echo "$rc"; log_rc=$?; exit "$log_rc"'] },
    'the code of an echo, copied to another name: refused (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'false; echo a; rc=$?; code=$rc; exit $code'] },
    'exit $? after the test: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '(exit 3); exit $?'] },
    'exit with PIPESTATUS after a pipe: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '(exit 3) | tail -1; exit ${PIPESTATUS[0]}'] },
    'an exit $? in a guard behind the test: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'true || exit $?; echo ok'] },
    'a $( ) that passes on the code of the test: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'a=$?; out=$(exit 3)'] },
    'an exit code from a $( ), a last [ decides: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', 'rc=$(false; echo $?); [ $rc = 0 ]'] },
    'a group with its output in a file, then && without spaces: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '{ false; echo rc=$?; } >x.log&&false'] },
    'a group with its output in a file, then ; without spaces: runs (061)': { args: () => ['lead', 'T-1', '--', 'bash', '-c', '{ false; echo rc=$?; } >x.log;false'] },
    'a batch step with exit $? after an echo: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), 'false; echo rc=$?; exit $?\n') },
    'a batch step with a group that hides it and a tee behind: refused (061)': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), '{ false; echo rc=$?; } 2>&1 | tee x.log\n') },
    'the time limit is named (061)': { args: () => ['lead', 'T-1', '--', 'sleep', '30'], env: { SQUAD_HEAVY_LIMIT_SECONDS: '2' } },
    'usage: nothing': { args: () => [] },
    'usage: a seat only': { args: () => ['lead'] },
    'usage: an unknown option': { args: () => ['lead', 'T-1', '--bogus', '--', 'true'] },
    'usage: a wrong limit': { args: () => ['lead', '--limit', '0', '--', 'true'] },
    'usage: a batch that is no file': { args: () => ['lead', '--batch', 'nofile'] },
    'usage: two tasks': { args: () => ['lead', 'T-1', 'T-2', '--', 'true'] },
    'usage: a wrong task id': { args: () => ['lead', 'bad id', '--', 'true'] },
    'usage: no command': { args: () => ['lead', '--'] },
    'an unknown seat': { args: () => ['nobody', '--', 'true'] },
    'a run: its output, its exit code': { args: () => ['lead', 'T-1', '--', 'sh', '-c', 'echo out; echo err >&2; exit 3'] },
    'a non-ASCII argument': { args: () => ['lead', '--', 'printf', '%s\n', 'café'] },
    'a batch with a non-ASCII step': { args: (r) => ['lead', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), "printf '%s\\n' café\n") },
    "a dev's run, the repository under a non-ASCII path": { prefix: 'café-sqts-', args: () => ['dev-a', 'T-1', '--', 'sh', '-c', 'pwd; ls'], setup: (r) => { worktree(r.repo, 'dev-a'); } },
    'a command that does not exist': { args: () => ['lead', '--', 'no-such-command-x'] },
    'the time limit': { args: () => ['lead', '--', 'sleep', '30'], env: { SQUAD_HEAVY_LIMIT_SECONDS: '2' } },
    'hung: no output, no CPU': { args: () => ['lead', '--', 'sleep', '30'], env: { SQUAD_SILENT_SECONDS: '3' } },
    'a lock whose owner is gone': { args: () => ['lead', '--', 'true'], setup: (r) => lock(r.heavy, `dev-b@x:999999:${nowS() - 60}:1200`) },
    'a lock over its time': { args: () => ['lead', '--', 'true'], live: () => [sleeper(60)], setup: (r) => { lock(r.heavy, `dev-b@x:${r.live[0]}:${nowS() - 2000}:60`); writeFileSync(join(r.heavy, 'lock.pgid'), '999999 x\n'); } },
    'a waiter, then the lock is free': { args: () => ['lead', 'T-1', '--', 'echo', 'ran'], live: () => [sleeper(6)], setup: (r) => lock(r.heavy, `dev-b@x:${r.live[0]}:${nowS()}:1200`) },
    'the tester goes before an earlier waiter': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(6)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); writeFileSync(join(r.heavy, `queue/000000000000-${r.live[0]}-lead@x`), ''); } },
    'the tester waits for a dev that has waited 15 minutes (060)': { args: () => ['tester', '--', 'echo', 'second'], live: () => [sleeper(12)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, `060 ${nowS() - 1000}\n`); } },
    'the tester does not wait for a dev that has waited less (060)': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, `060 ${nowS() - 800}\n`); } },
    'the tester does not wait for a waiter of an older squad (060)': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, ''); utimesSync(f, nowS() - 1000, nowS() - 1000); } },
    'the tester does not wait for a dev that no longer polls: killed with its pid used again, or suspended (060)': { args: () => ['tester', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/000000000000-${r.live[0]}-dev-b@x`); writeFileSync(f, `060 ${nowS() - 1000}\n`); utimesSync(f, nowS() - 300, nowS() - 300); } },
    'a lead does not wait for a tester that no longer polls (060)': { args: () => ['lead', '--', 'echo', 'first'], live: () => [sleeper(60)], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); const f = join(r.heavy, `queue/0000000000000-${r.live[0]}-tester@x`); writeFileSync(f, `060 ${nowS() - 1000}\n`); utimesSync(f, nowS() - 300, nowS() - 300); } },
    'a waiter whose process is gone is cleared': { args: () => ['lead', '--', 'true'], setup: (r) => { mkdirSync(join(r.heavy, 'queue')); writeFileSync(join(r.heavy, 'queue/000000000001-999999-dev-b@x'), ''); } },
    '--sample': { args: () => ['lead', 'T-7', '--sample', '--', 'echo', 'shard={shard}', '$SQUAD_SHARD'] },
    '--sample without {shard}': { args: () => ['lead', 'T-7', '--sample', '--', 'echo', 'all'] },
    '{shard} without --sample': { args: () => ['lead', '--', 'echo', '{shard}'] },
    'a batch: a flaky step runs once more': { args: (r) => ['lead', 'T-1', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), '# the checks\necho one\n\ntest -f m || { touch m; exit 1; }\necho three\n') },
    'a batch: a step that fails twice': { args: (r) => ['lead', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), 'exit 4\necho two\n') },
    'a batch with no command': { args: (r) => ['lead', '--batch', join(r.repo, 'checks')], setup: (r) => writeFileSync(join(r.repo, 'checks'), '# none\n') },
    "a dev's run in its snapshot": { args: () => ['dev-a', 'T-1', '--', 'sh', '-c', 'pwd; ls'], setup: (r) => { worktree(r.repo, 'dev-a'); } },
    "a dev's worktree with a change": { args: () => ['dev-a', '--', 'true'], setup: (r) => { const wt = worktree(r.repo, 'dev-a'); writeFileSync(join(wt, 'a.txt'), 'y\n'); writeFileSync(join(wt, 'new.txt'), 'n\n'); } },
    "a dev's run with --limit": { args: () => ['dev-a', '--limit', '5', '--', 'true'] },
    "a dev with no worktree": { args: () => ['dev-a', '--', 'true'] },
    "a candidate's run: its receipt": {
      args: (r) => ['tester', 'CANDIDATE-1', '--batch', join(r.repo, '.team/tasks/CANDIDATE-1.checks')],
      setup: (r) => {
        const wt = worktree(r.repo, 'tester');
        const sha = gitc(wt, 'rev-parse', 'HEAD').stdout.trim();
        mkdirSync(join(r.repo, '.team/tasks')); mkdirSync(join(r.repo, '.team/candidates'));
        const checks = 'echo a\nexit 2\n';
        writeFileSync(join(r.repo, '.team/tasks/CANDIDATE-1.checks'), checks);
        writeFileSync(join(r.repo, '.team/candidates/CANDIDATE-1'), `sha=${sha}\nchecks=${createHash('sha256').update(checks).digest('hex')}\n`);
      },
    },
    "a candidate's run that changes the worktree: no receipt": {
      args: (r) => ['tester', 'CANDIDATE-1', '--batch', join(r.repo, '.team/tasks/CANDIDATE-1.checks')],
      setup: (r) => {
        const sha = gitc(worktree(r.repo, 'tester'), 'rev-parse', 'HEAD').stdout.trim(), checks = 'echo changed >>a.txt\ngit checkout -q a.txt\n';
        mkdirSync(join(r.repo, '.team/tasks')); mkdirSync(join(r.repo, '.team/candidates'));
        writeFileSync(join(r.repo, '.team/tasks/CANDIDATE-1.checks'), checks);
        writeFileSync(join(r.repo, '.team/candidates/CANDIDATE-1'), `sha=${sha}\nchecks=${createHash('sha256').update(checks).digest('hex')}\n`);
      },
    },
    'a candidate built with a list that hides an exit code: refused (061)': {
      args: (r) => ['tester', 'CANDIDATE-1', '--batch', join(r.repo, '.team/tasks/CANDIDATE-1.checks')],
      setup: (r) => {
        const sha = gitc(worktree(r.repo, 'tester'), 'rev-parse', 'HEAD').stdout.trim(), checks = 'false; echo $?\n';
        mkdirSync(join(r.repo, '.team/tasks')); mkdirSync(join(r.repo, '.team/candidates'));
        writeFileSync(join(r.repo, '.team/tasks/CANDIDATE-1.checks'), checks);
        writeFileSync(join(r.repo, '.team/candidates/CANDIDATE-1'), `sha=${sha}\nchecks=${createHash('sha256').update(checks).digest('hex')}\n`);
      },
    },
    "a candidate's run with another check list": {
      args: (r) => ['tester', 'CANDIDATE-1', '--batch', join(r.repo, 'other')],
      setup: (r) => { worktree(r.repo, 'tester'); mkdirSync(join(r.repo, '.team/candidates')); writeFileSync(join(r.repo, '.team/candidates/CANDIDATE-1'), 'sha=x\nchecks=y\n'); writeFileSync(join(r.repo, 'other'), 'true\n'); },
    },
  };
  let runs = 0;
  const chosen = Object.entries(cases).filter(([n]) => n.includes(process.env.ONLY ?? '')); // ONLY: a part of the case names, to run fewer
  assert.ok(chosen.length > 0, `no case name holds ONLY=${process.env.ONLY}`);
  for (const [name, c] of chosen) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit\n${t.err}\n---\n${b.err}`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    assert.deepEqual(t.files, b.files, `${name}: files`);
    if (name.includes('no receipt')) { assert.match(t.err, /no receipt for CANDIDATE-1/, t.err); assert.notEqual(t.code, 0); }
    if (name.startsWith('status: the runs in the order')) { assert.match(b.out, /^queue: w2@x w3@x w1@x\nno turn, it no longer polls: w4@x$/m, name); continue; }
    if (name.endsWith(': refused (061)')) { assert.equal(b.code, 1, name); assert.match(b.err, /would count as passed/, name); assert.deepEqual(b.events, [], name); assert.doesNotMatch(JSON.stringify(b.files), /checks\.[0-9]/, `${name}: no copy of the list stays`); }
    if (/(grep|around it) decides: runs \(061\)$/.test(name)) assert.equal(b.code, 0, `${name}: ${b.err}`);
    if (/(last \[|in an if|last \(\(|with pipefail) decides: runs \(061\)$/.test(name)) { assert.equal(b.code, 1, name); assert.ok(b.events.some((e) => / HEAVY_END rc=1 /.test(e)), `${name}: it ran (${b.err})`); }
    if (name === 'an exit code that is echoed and kept: runs (061)') assert.equal(b.code, 3, name);
    if (name === 'an echo of $? before an exit: runs (061)' || name.includes('an exit with a computed code: runs')) assert.equal(b.code, 4, name);
    const code = CODES[name.replace(/: runs \(061\)$/, '')];
    if (code !== undefined) { assert.equal(b.code, code, name); assert.ok(b.events.some((e) => e.includes(` HEAVY_END rc=${code} `)), `${name}: it ran (${b.err})`); }
    if (name.startsWith('a candidate built with a list')) assert.match(b.err, /CANDIDATE-1 was built with this list, so a changed list is refused too: build a new candidate with a corrected list\. The command: /, name);
    else if (name.endsWith(': refused (061)')) assert.doesNotMatch(b.err, /was built with this list/, name);
    if (name === 'hung: no output, no CPU') { assert.ok(b.events.some((e) => / HUNG /.test(e)), b.events.join(' | ')); assert.ok(b.events.some((e) => / HEAVY_END rc=124 /.test(e) && !e.includes('stopped=limit')), b.events.join(' | ')); }
    if (name === 'the time limit is named (061)') assert.ok(b.events.some((e) => / HEAVY_END rc=124 .* stopped=limit$/.test(e)), `${name}: ${b.events.join(' | ')}`);
    if (name.includes('only a report')) assert.equal(b.code, 0, name);
    if (name.endsWith('(060)')) { // beyond parity: what the lane really did; the tester must wait only for a due, live, new-squad dev
      const waited = b.events.some((e) => e.includes('HEAVY_WAIT')), started = b.events.some((e) => e.includes('HEAVY_START')), ended = b.events.some((e) => e.includes('HEAVY_END rc=0'));
      assert.equal(b.code, 0, name);
      assert.ok(started && ended, `${name}: the run started and ended with rc=0 (${b.events.join(' | ')})`);
      assert.equal(waited, name.includes('waits for a dev that has waited 15 minutes'), `${name}: HEAVY_WAIT only where the tester must wait for a due dev`);
    }
    runs += b.events.filter((x) => x.includes('HEAVY_END')).length;
  }
  if (!process.env.ONLY) assert.ok(runs >= 10, `bash ran ${runs} steps in these cases`); // the full run is not empty
});

// The stale cleanup stops the run's group when its leader is the recorded one: the start time from ps has spaces
test('a stale lock whose run still lives: its group is stopped, as in bash', () => {
  const alive = (pid: string): boolean => /^[^Z]/.test(spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).stdout.trim()); // a zombie has ended
  for (const who of ['bash', 'ts'] as const) {
    let leader = '';
    try {
      const o = run(who, { args: () => ['lead', '--', 'true'], setup: (r) => {
        const c = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' }); c.unref(); leader = String(c.pid); // a group of its own, as a run's
        const start = spawnSync('ps', ['-o', 'lstart=', '-p', leader], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' } }).stdout.replace(/ +/g, ' ').trim();
        assert.match(start, / /);
        symlinkSync(`dev-b@x:999999:${nowS() - 60}:1200`, join(r.heavy, 'lock')); writeFileSync(join(r.heavy, 'lock.cmd'), '@abc1234 (20 min): npm test\n');
        writeFileSync(join(r.heavy, 'lock.pgid'), `${leader} ${start}\n`);
      } });
      assert.equal(alive(leader), false, `${who}: the run's group was stopped (exit ${o.code}: ${o.out}${o.err}${o.events.join('\n')})`);
    } finally { if (leader !== '') spawnSync('kill', ['-9', leader]); }
  }
});

// lines of bash with squad's functions, in a team of their own
function lib(body: string, env: Record<string, string> = {}): { out: string; err: string; code: number | null } {
  const repo = teamRepo(CONF, '');
  try {
    const r = spawnSync('bash', [driver(body)], { cwd: repo, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C', ...env } });
    return { out: r.stdout, err: r.stderr, code: r.status };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

test('the clock jumps forward and is set back: the run waits 15 seconds, not until that time (060)', () => {
  for (const cmd of ['bash', 'ts'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'clock-')), clock = join(dir, 'ahead'); writeFileSync(clock, '0');
    try {
      waiting(cmd, { CLOCK: clock, SQUAD_HEAVY_QUIET: '3' }, (w) => {
        w.start('lead');
        writeFileSync(clock, '600'); spawnSync('sleep', ['4']); writeFileSync(clock, '0'); // under the 1500 s after which the lock is cleared
        rmSync(join(w.heavy, 'lock'));
        w.until('the run starts', () => / lead T-1 HEAVY_END rc=0 /.test(w.log()), 60);
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('the order of any queue is the same in both programs, at the exact limits and with damaged files too (060)', () => {
  let seed = 60; const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!;
  const now = 1_800_000_000, dir = mkdtempSync(join(tmpdir(), 'orders-')), want: string[] = [];
  const texts = [`060 ${now - 899}\n`, `060 ${now - 900}\n`, `060 ${now - 901}\n`, `060 ${now}\n`, `060 ${now + 50}\n`, '', '\n', '060', '060 \n', '060 08\n', '060 0999\n', `060 0${now - 900}\n`, '060 1234567890123\n', '060 x\n', '060 -5\n', `060 ${now - 900} 7\n`, `  060\t${now - 900}  \n`, '061 5\n', 'junk\n', `060${now - 900}\n`];
  const beats = [0, 119, 120, 121, 5000, -30], seats = ['dev-a@x', 'tester@my repo', 'dev-b@a-b', 'café@x'];
  try {
    for (let i = 0; i < 300; i++) {
      const q = join(dir, String(i), 'queue'), all: { name: string; text: string; beatAge: number }[] = []; mkdirSync(q, { recursive: true });
      for (let n = rnd(6); n > 0; n--) {
        const name = `${pick(['', '0'])}${String(i * 10 + n).padStart(12, '0')}-${1 + rnd(9)}-${pick(seats)}`, text = pick(texts), beatAge = pick(beats);
        writeFileSync(join(q, name), text); utimesSync(join(q, name), now - beatAge, now - beatAge);
        all.push({ name: Buffer.from(name, 'utf8').toString('latin1'), text: text.split('\n')[0]!, beatAge });
      }
      want.push(`${i}: ${heavyOrder(all, now).join('|')}`);
    }
    const r = lib(`date() { echo ${now}; }\nfor i in $(seq 0 299); do HEAVY_DIR=${dir}/$i; o=$(heavy_order); printf '%s: %s\\n' "$i" "$(printf '%s' "$o" | tr '\\n' '|')"; done\n`);
    assert.equal(r.code, 0, r.err); assert.equal(r.err, '');
    assert.deepEqual(r.out.trimEnd().split('\n'), want);
    assert.ok(want.filter((l) => l.includes('|')).length > 100);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the poll and the quiet limit are read as bash reads them (060)', () => {
  const polls = ['', '5', '.5', '0.2', '1', '9', '9.5', '10', '12.5', '300', '08', '5m', 'x', '-1'], quiets = ['', '120', '21', '20', '3', '0', '300', '1h', '-5'];
  for (const [p, q] of [...polls.map((x) => [x, '']), ...quiets.flatMap((x) => [['1', x], ['5', x]])] as [string, string][]) {
    const r = lib('echo "$HEAVY_POLL $HEAVY_QUIET $HEAVY_WOKE"\n', { SQUAD_HEAVY_POLL: p, SQUAD_HEAVY_QUIET: q });
    const [poll, quiet, woke] = r.out.trim().split(' ');
    assert.deepEqual([pollSeconds(p), quietSeconds(q, pollSeconds(p)), wokeSeconds(quietSeconds(q, pollSeconds(p)))], [Number(poll), Number(quiet), Number(woke)], `poll '${p}', quiet '${q}': ${r.out}${r.err}`);
  }
  assert.deepEqual(['.5', '5m', '300'].map(pollSeconds), [0.5, 5, 10]);
  assert.ok(wokeSeconds(120) + pollSeconds('300') < 120, 'a run sees the sleep before a waiter that polled up to one poll earlier looks quiet to it');
});

test('heavy_status: a run that joins the queue while the status is read is not called silent (060)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'joins-'));
  try {
    mkdirSync(join(dir, 'queue'));
    const r = lib(`eval "real_$(declare -f heavy_order)"; heavy_order() { real_heavy_order; echo "060 $(date +%s)" >"$HEAVY_DIR/queue/000000000009-$$-new@x"; }\nheavy_status\n`, { SQUAD_HEAVY_DIR: dir });
    assert.equal(readdirSync(join(dir, 'queue')).length, 1, r.err); assert.equal(r.out, 'lock: free\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('heavyOrder: the order of the waiting runs (060)', () => {
  const dev = '000000000005-1-dev-a@x', dev2 = '000000000012-1-dev-b@x', early = '0000000000003-1-tester@x', later = '0000000000009-1-tester@x';
  const next = (names: string[], late: string[], beatAge = 0): string => heavyOrder([...names].sort().map((name) => ({ name, text: `060 ${late.includes(name) ? 100 : 101}`, beatAge })), 1000)[0] ?? '';
  assert.equal(next([dev, dev2, later], []), later); // 899 s: not yet
  assert.equal(next([dev, dev2], []), dev);
  assert.equal(next([dev, dev2, later], [dev2]), dev2);
  assert.equal(next([dev, dev2, later], [dev, dev2, later]), dev);
  assert.equal(next([dev, dev2, early], [dev, dev2, early]), early);
  assert.equal(next([dev], [dev], 120), dev); assert.equal(next([dev], [dev], 121), '');
});

// Every case above writes the other waiter's file by hand: this one reads the file squad-ts writes for itself
// what a waiting run itself does, in both programs: the cases above write the files of the other waiters by hand
interface Waiting { start: (seat: string) => number; q: string; heavy: string; log: () => string; until: (what: string, f: () => boolean, seconds?: number) => void }
// CLOCK names a file with the seconds that the clock of the run is ahead
const BASH_CLOCK = 'date() { if [ "$*" = +%s ]; then echo $(($(command date +%s) + $(cat "$CLOCK"))); else command date "$@"; fi; }\n';
const NODE_CLOCK = `data:text/javascript,${encodeURIComponent("import { readFileSync } from 'node:fs'; const now = Date.now; Date.now = () => now() + 1000 * Number(readFileSync(process.env.CLOCK, 'utf8'));")}`;
function waiting(cmd: 'bash' | 'ts', env: Record<string, string>, f: (w: Waiting) => void): void {
  const repo = teamRepo(CONF, ''), heavy = join(repo, '..', `${repo.split('/').pop()}-heavy`), pids: number[] = [];
  const log = (): string => readFileSync(join(repo, '.team/events.log'), 'latin1');
  const until = (what: string, ok: () => boolean, seconds = 30): void => { for (const end = Date.now() + seconds * 1000; Date.now() < end;) { if (ok()) return; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } assert.fail(`${cmd}: ${what}\n${log()}`); };
  try {
    mkdirSync(heavy); if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    symlinkSync(`dev-b@x:${sleeper(120)}:${nowS()}:1200`, join(heavy, 'lock')); writeFileSync(join(heavy, 'lock.cmd'), '@abc1234 (20 min): npm test\n');
    const e = { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1', ...env };
    f({ q: join(heavy, 'queue'), heavy, log, until, start: (seat) => {
      const c = cmd === 'bash' ? spawn('bash', [driver(`${env.CLOCK ? BASH_CLOCK : ''}cmd_heavy ${seat} T-1 -- true\n`)], { cwd: repo, stdio: 'ignore', env: e }) : spawn('node', [...(env.CLOCK ? ['--import', NODE_CLOCK] : []), TS, 'heavy', seat, 'T-1', '--', 'true'], { cwd: repo, stdio: 'ignore', env: e });
      pids.push(c.pid!); until(`${seat} waits`, () => new RegExp(` ${seat} T-1 HEAVY_WAIT `).test(log())); return c.pid!;
    } });
  } finally {
    for (const p of pids) { try { process.kill(p, 'SIGKILL'); } catch { /* it has ended */ } }
    for (const d of [repo, heavy, `${repo}-team`]) rmSync(d, { recursive: true, force: true });
  }
}

test('a waiting run writes its arrival, and each poll makes its file fresh again (060)', () => {
  for (const cmd of ['bash', 'ts'] as const) waiting(cmd, {}, (w) => {
    w.start('lead');
    const f = join(w.q, readdirSync(w.q)[0]!), text = readFileSync(f, 'utf8'), age = (): number => nowS() - Math.floor(lstatSync(f).mtimeMs / 1000);
    assert.match(text, /^060 [0-9]{10}\n$/, cmd); assert.ok(Math.abs(Number(text.slice(4)) - nowS()) < 60, `${cmd}: ${text}`);
    utimesSync(f, nowS() - 300, nowS() - 300);
    w.until('the next poll touches the file', () => age() < 60);
    assert.equal(readFileSync(f, 'utf8'), text, `${cmd}: the arrival stays`);
    rmSync(join(w.heavy, 'lock'));
    w.until('the run starts and ends', () => / lead T-1 HEAVY_END rc=0 /.test(w.log()));
  });
});

test('a poll that is too long, or no number, and a quiet limit under the poll: the run still starts (060)', () => {
  for (const cmd of ['bash', 'ts'] as const) for (const env of [{ SQUAD_HEAVY_POLL: '300' }, { SQUAD_HEAVY_POLL: '5m' }, { SQUAD_HEAVY_POLL: '5', SQUAD_HEAVY_QUIET: '3' }]) waiting(cmd, env, (w) => {
    w.start('lead');
    rmSync(join(w.heavy, 'lock'));
    w.until(`the run starts with ${JSON.stringify(env)}`, () => / lead T-1 HEAVY_END rc=0 /.test(w.log())); // within 30 s
  });
});

test('after a sleep of the machine the run that is due still goes first (060)', () => {
  for (const cmd of ['bash', 'ts'] as const) waiting(cmd, { SQUAD_HEAVY_QUIET: '3' }, (w) => {
    const lead = w.start('lead'), due = join(w.q, readdirSync(w.q)[0]!), tester = w.start('tester');
    writeFileSync(due, `060 ${nowS() - 1000}\n`);
    for (const p of [lead, tester]) process.kill(p, 'SIGSTOP');
    rmSync(join(w.heavy, 'lock'));
    spawnSync('sleep', ['5']);
    process.kill(tester, 'SIGCONT'); spawnSync('sleep', ['5']); process.kill(lead, 'SIGCONT'); // the tester wakes first, for more than one poll
    w.until('both runs end', () => (w.log().match(/HEAVY_END rc=0 /g) ?? []).length === 2, 120);
    assert.deepEqual([...w.log().matchAll(/ (\S+) T-1 HEAVY_START /g)].map((m) => m[1]), ['lead', 'tester'], cmd);
  });
});

// The cases above have the tester run and another waiter by hand: here squad-ts itself is the one that has waited too long
test('a squad-ts run that has waited 15 minutes starts before a tester that waits (060)', () => {
  const repo = teamRepo(CONF, ''), heavy = join(repo, '..', `${repo.split('/').pop()}-heavy`), q = join(heavy, 'queue');
  const log = (): string => readFileSync(join(repo, '.team/events.log'), 'latin1'), pause = (): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); };
  let child: ReturnType<typeof spawn> | undefined;
  try {
    mkdirSync(heavy); symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const tester = sleeper(60);
    symlinkSync(`dev-b@x:${tester}:${nowS()}:1200`, join(heavy, 'lock')); writeFileSync(join(heavy, 'lock.cmd'), '@abc1234 (20 min): npm test\n');
    child = spawn('node', [TS, 'heavy', 'lead', 'T-1', '--', 'true'], { cwd: repo, stdio: 'ignore', env: { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1' } });
    for (let i = 0; i < 200 && !/ lead T-1 HEAVY_WAIT /.test(log()); i++) pause();
    const mine = readdirSync(q)[0]!, other = join(q, `0000000000000-${tester}-tester@x`);
    writeFileSync(other, `060 ${nowS()}\n`); // it came first and is a tester, but has not waited 15 minutes
    writeFileSync(join(q, mine), `060 ${nowS() - 1000}\n`);
    rmSync(join(heavy, 'lock'));
    for (let i = 0; i < 200 && !/ lead T-1 HEAVY_END rc=0 /.test(log()); i++) pause();
    assert.match(log(), / lead T-1 HEAVY_END rc=0 /); assert.ok(existsSync(other), 'the tester still waits');
  } finally {
    child?.kill('SIGKILL');
    for (const d of [repo, heavy, `${repo}-team`]) rmSync(d, { recursive: true, force: true });
  }
});

test('the hidden exit code rule: long commands end soon, and only ASCII spaces are spaces (061)', () => {
  const chains = [`false; echo $?; ${'>1'.repeat(40)}x`, `false; echo $?; ${'>a '.repeat(40)}x`, `{ false; echo $?; }${'>12'.repeat(40)}|`, `{ false; echo $?; }${' >>'.repeat(40)}|`, `{ false; echo $?; }${' >a'.repeat(40)}|`, `false; echo $?; bash ${'-c '.repeat(200)}x`, `${'false; '.repeat(300)}echo $?`];
  const cases = [...chains, 'false; echo $?; \u00a0echo x', 'false; { echo $?; }>log 2>&1', 'false; { echo $?; } >log 2>&1', 'false; >log 2>&1 echo $?'];
  const t = Date.now();
  const n = cases.map((c) => (hidesExit(c) ? 1 : 0));
  assert.ok(Date.now() - t < 2000, `squad-ts took ${Date.now() - t} ms`);
  const fn = /^only_succeeds\(\) \{[^]*?^hides_exit\(\) \{[^]*?^\}/m.exec(readFileSync(join(import.meta.dirname, '../../src/heavy.sh'), 'latin1'))![0];
  const b = spawnSync('bash', ['-c', `${fn}\nfor c in "$@"; do if hides_exit "$c"; then echo 1; else echo 0; fi; done`, 'x', ...cases], { encoding: 'latin1', timeout: 20_000, env: { ...process.env, LC_ALL: 'C' } });
  assert.deepEqual(b.stdout.trim().split('\n').map(Number), n);
  assert.deepEqual(n.slice(-3), [1, 1, 1]);
});
