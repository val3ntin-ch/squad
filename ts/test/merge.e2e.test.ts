// End-to-end differential test of `squad merge` (ticket 048c): bin/squad and squad-ts run on two copies of the same team,
// each built the same way with fixed git dates, so both have the same commits. The candidate is built by bash's own
// `squad candidate`; the runner's receipt is written here (`squad heavy` takes a machine-wide lock). Compared: exit
// code, stdout, stderr, the lines added to events.log, where the branches point, and the integration worktree's files.
// squad-ts writes its intent (MERGE_INTENT) and an id on CANDIDATE_MERGED; bash has neither: they are taken out first.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineId } from '../src/shell/mutex.ts';
import { moveBranch } from '../src/shell/merge.ts';
import type { Permit } from '../src/shell/ledger.ts';
import { BASH, D, TS, sh, team, tsTeam, type Team } from './mergeteam.ts';

interface Scenario { readonly name: string; readonly args?: readonly string[]; readonly before?: (t: Team) => void; readonly says?: RegExp }

interface Result { code: number | null; out: string; err: string; events: string; refs: string; files: string; lock: boolean }

function run(prog: readonly string[], s: Scenario): Result {
  const t = team();
  try {
    s.before?.(t);
    if (prog[0] === 'node') tsTeam(t);
    const log = join(t.repo, '.team/events.log');
    const before = readFileSync(log, 'latin1').length;
    const r = spawnSync(prog[0]!, [...prog.slice(1), 'merge', ...(s.args ?? ['CANDIDATE-1'])], { cwd: t.repo, env: t.env, encoding: 'latin1', timeout: 60_000 });
    const norm = (x: string) => x.replaceAll(t.root, '<root>');
    const events = readFileSync(log, 'latin1').slice(before).split('\n')
      .filter((l) => l !== '' && !/ MERGE_INTENT(_ENDED)? /.test(l))
      .map((l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, 'DATE ').replace(/ id=\S+/, '')).join('\n');
    const refs = sh(t.repo, t.env, 'git', 'for-each-ref', '--format=%(refname) %(objectname)') + '\n'
      + sh(t.I, t.env, 'git', 'rev-parse', 'HEAD') + ' ' + spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: t.I, encoding: 'latin1' }).stdout.trim();
    const files = sh(t.I, t.env, 'git', 'status', '--porcelain', '--untracked-files=all') + '\n' + sh(t.I, t.env, 'git', 'ls-files');
    return { code: r.status, out: norm(r.stdout), err: norm(r.stderr), events, refs, files, lock: existsSync(join(t.repo, '.team/.candidate.lock')) };
  } finally { rmSync(t.root, { recursive: true, force: true }); }
}

const git = (t: Team, cwd: string, ...a: string[]) => sh(cwd, t.env, 'git', ...a);
// the record names another commit or base, with a receipt and a PASS for that record
const reseal = (t: Team, key: 'sha' | 'base' | 'checks', value: string): void => {
  const rec = join(t.repo, '.team/candidates/CANDIDATE-1'), receipt = join(t.repo, '.team/receipts/CANDIDATE-1/receipt'), log = join(t.repo, '.team/events.log');
  writeFileSync(rec, readFileSync(rec, 'latin1').replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`));
  const build = createHash('sha256').update(readFileSync(rec)).digest('hex'), sha = /^sha=(.*)$/m.exec(readFileSync(rec, 'latin1'))![1]!;
  writeFileSync(receipt, readFileSync(receipt, 'latin1').replace(/^build=.*$/m, `build=${build}`).replace(/^sha=.*$/m, `sha=${sha}`));
  writeFileSync(log, readFileSync(log, 'latin1').replace(/ PASS build=\S+/, ` PASS build=${build}`));
};
const SCENARIOS: readonly Scenario[] = [
  { name: 'the tested candidate is promoted' },
  { name: 'no argument', args: [] },
  { name: 'a task id, not a candidate', args: ['T-1'] },
  { name: 'a candidate with no record', args: ['CANDIDATE-7'] },
  { name: 'a malformed candidate name', args: ['CANDIDATE-1x'] },
  { name: 'no PASS of the tester', before: (t) => { const p = join(t.repo, '.team/events.log'); writeFileSync(p, readFileSync(p, 'latin1').replace(/^.* PASS build=.*\n/m, '')); } },
  { name: 'its list, passed before the rule, reads an exit code (061)', says: /merge refused: a check of CANDIDATE-1 reads the exit code of a test/, before: (t) => {
    const list = join(t.repo, '.team/tasks/CANDIDATE-1.checks'), sum = (): string => createHash('sha256').update(readFileSync(list)).digest('hex'), old = sum(), receipt = join(t.repo, '.team/receipts/CANDIDATE-1/receipt');
    writeFileSync(list, 'true; echo $?\n'); reseal(t, 'checks', sum()); writeFileSync(receipt, readFileSync(receipt, 'latin1').replace(old, sum())); } },
  { name: 'a FAIL after the PASS', before: (t) => appendFileSync(join(t.repo, '.team/events.log'), `${D} tester CANDIDATE-1 FAIL\n`) },
  { name: 'a task withdrawn after its approval', says: /T-2 has a WITHDRAWN after the lead's approval/, before: (t) => appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-2 WITHDRAWN\n`) },
  { name: 'a task the tester failed after its approval', says: /T-1 has a FAIL after the lead's approval/, before: (t) => appendFileSync(join(t.repo, '.team/events.log'), `${D} tester T-1 FAIL\n`) },
  { name: 'a candidate that is merged already', says: /T-1 is merged already\./, before: (t) => appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-1 MERGE sha=x\n`) },
  { name: 'withdrawn, then approved again', says: /is now CANDIDATE-1/, before: (t) => { const p = join(t.repo, '.team/events.log'), a = /^.* lead T-2 APPROVE .*\n/m.exec(readFileSync(p, 'latin1'))![0]; appendFileSync(p, `${D} lead T-2 WITHDRAWN\n${a}`); } },
  { name: 'a file of the integration worktree written again with the same content', says: /is now CANDIDATE-1/, before: (t) => utimesSync(join(t.I, 'a.txt'), 1, 1) },
  { name: 'a PASS for another build', before: (t) => { const p = join(t.repo, '.team/events.log'); writeFileSync(p, readFileSync(p, 'latin1').replace(/ PASS build=\S+/, ' PASS build=0000')); } },
  { name: 'the check list changed after the run', before: (t) => appendFileSync(join(t.repo, '.team/tasks/CANDIDATE-1.checks'), 'echo changed\n') },
  { name: 'the brief changed after the build', before: (t) => appendFileSync(join(t.repo, '.team/tasks/CANDIDATE-1.md'), 'more\n') },
  { name: 'no receipt', before: (t) => rmSync(join(t.repo, '.team/receipts/CANDIDATE-1/receipt')) },
  { name: 'a plain-file receipt from an older squad', before: (t) => { rmSync(join(t.repo, '.team/receipts/CANDIDATE-1'), { recursive: true }); writeFileSync(join(t.repo, '.team/receipts/CANDIDATE-1'), 'old\n'); } },
  { name: 'a receipt of a run that did not finish', before: (t) => { const p = join(t.repo, '.team/receipts/CANDIDATE-1/receipt'); writeFileSync(p, readFileSync(p, 'latin1').replace('steps=1', 'steps=0')); } },
  { name: 'a receipt with a failed check', before: (t) => { const p = join(t.repo, '.team/receipts/CANDIDATE-1/receipt'); writeFileSync(p, readFileSync(p, 'latin1').replace('step1=0', 'step1=2')); } },
  { name: 'a task changed after the candidate', before: (t) => { git(t, t.repo, 'switch', '-q', 'task/T-1'); writeFileSync(join(t.repo, 'T-1.txt'), 'late\n'); git(t, t.repo, 'commit', '-qam', 'late'); git(t, t.repo, 'switch', '-q', 'main'); } },
  { name: 'the lead changed its verdict', before: (t) => appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-2 CHANGES head=${git(t, t.repo, 'rev-parse', 'task/T-2')}\n`) },
  { name: 'the integration worktree is not on the team branch', before: (t) => git(t, t.I, 'switch', '-q', '--detach') },
  { name: 'a file in the way in the integration worktree', before: (t) => writeFileSync(join(t.I, 'T-2.txt'), 'mine\n') },
  { name: 'the base moved after the build', before: (t) => git(t, t.I, 'commit', '-q', '--allow-empty', '-m', 'moved') },
  { name: 'the candidate lacks an approved commit', says: /does not contain the approved commit of T-2/, before: (t) => reseal(t, 'sha', git(t, t.repo, 'rev-parse', 'task/T-1')) },
  { name: 'the candidate is not built on its base', says: /is not built on /, before: (t) => { git(t, t.I, 'commit', '-q', '--allow-empty', '-m', 'moved'); reseal(t, 'base', git(t, t.I, 'rev-parse', 'HEAD')); } },
  { name: 'another build or merge holds the candidate lock', says: /cannot create the lock/, before: (t) => { t.env.SQUAD_MUTEX_TRIES = '2'; writeFileSync(join(t.repo, '.team/.candidate.lock'), `${process.pid} ${machineId()} 1\n`); } },
];

for (const s of SCENARIOS) {
  test(`merge: ${s.name}`, () => {
    const b = run(['bash', BASH], s);
    const n = run(['node', TS], s);
    assert.deepEqual(n, b);
    if (s.says) assert.match(n.out + n.err, s.says);
  });
}

test('merge: the candidate is promoted and squad-ts wrote its intent and ended it', () => {
  const t = tsTeam(team());
  try {
    const r = spawnSync('node', [TS, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
    assert.equal(r.status, 0, r.stderr);
    const log = readFileSync(join(t.repo, '.team/events.log'), 'latin1');
    const intent = /^\S+ \S+ lead CANDIDATE-1 MERGE_INTENT id=(\S+) base=\S+ sha=\S+$/m.exec(log);
    assert.ok(intent, 'the intent line');
    assert.match(log, new RegExp(` lead CANDIDATE-1 CANDIDATE_MERGED \\S+ id=${intent[1]}$`, 'm'));
    assert.ok(log.indexOf('MERGE_INTENT') < log.indexOf(' lead T-1 MERGE '), 'the intent comes before the merge lines');
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: a verdict that changes while it checks the branch stops it', () => {
  for (const [line, why] of [['tester CANDIDATE-1 FAIL late', /has not logged PASS/], ['lead T-1 CHANGES late', /newest verdict on T-1/]] as const) for (const prog of [BASH, TS]) {
    const t = prog === TS ? tsTeam(team()) : team();
    try {
      const log = join(t.repo, '.team/events.log'), git = sh(t.repo, t.env, 'sh', '-c', 'command -v git');
      const base = sh(t.I, t.env, 'git', 'rev-parse', 'HEAD');
      // the last check before the intent: the verdict comes now
      writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"read-tree -n "*) echo '${D} ${line}' >>'${log}' ;; esac\nexec '${git}' "$@"\n`, { mode: 0o755 });
      const r = spawnSync(prog === TS ? 'node' : 'bash', [prog, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
      assert.equal(r.status, 1, `${line}: ${r.stdout}`);
      assert.match(r.stderr, why);
      assert.equal(sh(t.I, t.env, git, 'rev-parse', 'HEAD'), base);
      assert.doesNotMatch(readFileSync(log, 'latin1'), /MERGE_INTENT/);
    } finally { rmSync(t.root, { recursive: true, force: true }); }
  }
});

test('merge: git moves the branch only from the base, and only while each task is at its approved commit', async () => {
  const t = team();
  try {
    const rec = readFileSync(join(t.repo, '.team/candidates/CANDIDATE-1'), 'latin1'), of = (k: string): string => new RegExp(`^${k}=(.*)$`, 'm').exec(rec)![1]!;
    const at = (): string => git(t, t.I, 'rev-parse', 'team/integration');
    const move = (): Promise<boolean | undefined> => moveBranch({} as Permit, t.I, 'team/integration', of('base'), of('sha'), rec);
    git(t, t.repo, 'branch', '-f', 'task/T-2', of('base')); // a task branch moved after the checks
    assert.equal(await move(), false); assert.equal(at(), of('base'));
    git(t, t.repo, 'branch', '-f', 'task/T-2', /^task=T-2:(.*)$/m.exec(rec)![1]!);
    git(t, t.I, 'commit', '-q', '--allow-empty', '-m', 'moved'); // the base moved after the checks
    const moved = at();
    assert.equal(await move(), false); assert.equal(at(), moved);
    git(t, t.I, 'reset', '-q', '--hard', of('base'));
    assert.equal(await move(), true); assert.equal(at(), of('sha'));
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('candidate: another build or merge holds the lock: refused, nothing is built', () => {
  const [b, n] = [BASH, TS].map((prog) => {
    const t = prog === TS ? tsTeam(team()) : team();
    try {
      writeFileSync(join(t.repo, '.team/.candidate.lock'), `${process.pid} ${machineId()} 1\n`);
      writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.md'), readFileSync(join(t.repo, '.team/tasks/CANDIDATE-1.md'))); writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.checks'), 'true\n');
      const r = spawnSync(prog === TS ? 'node' : 'bash', [prog, 'candidate', 'CANDIDATE-2', 'T-1'], { cwd: t.repo, env: { ...t.env, SQUAD_MUTEX_TRIES: '2' }, encoding: 'latin1' });
      assert.match(r.stderr, /cannot create the lock/);
      assert.equal(existsSync(join(t.repo, '.team/candidates/CANDIDATE-2')), false);
      assert.equal(existsSync(join(t.repo, '.team/.candidate.lock')), true, "the other one's lock stays");
      return [r.status, r.stderr.replaceAll(t.root, 'ROOT')];
    } finally { rmSync(t.root, { recursive: true, force: true }); }
  });
  assert.deepEqual(n, b);
});
