// End-to-end differential test of `squad merge` (ticket 048c): bin/squad and squad-ts run on two copies of the same team,
// each built the same way with fixed git dates, so both have the same commits. The candidate is built by bash's own
// `squad candidate`; the runner's receipt is written here (`squad heavy` takes a machine-wide lock). Compared: exit
// code, stdout, stderr, the lines added to events.log, where the branches point, and the integration worktree's files.
// squad-ts writes its intent (MERGE_INTENT) and an id on CANDIDATE_MERGED; bash has neither: they are taken out first.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASH, D, TS, sh, team, tsTeam, type Team } from './mergeteam.ts';

interface Scenario { readonly name: string; readonly args?: readonly string[]; readonly before?: (t: Team) => void }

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
const SCENARIOS: readonly Scenario[] = [
  { name: 'the tested candidate is promoted' },
  { name: 'no argument', args: [] },
  { name: 'a task id, not a candidate', args: ['T-1'] },
  { name: 'a candidate with no record', args: ['CANDIDATE-7'] },
  { name: 'a malformed candidate name', args: ['CANDIDATE-1x'] },
  { name: 'no PASS of the tester', before: (t) => { const p = join(t.repo, '.team/events.log'); writeFileSync(p, readFileSync(p, 'latin1').replace(/^.* PASS build=.*\n/m, '')); } },
  { name: 'a FAIL after the PASS', before: (t) => appendFileSync(join(t.repo, '.team/events.log'), `${D} tester CANDIDATE-1 FAIL\n`) },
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
];

for (const s of SCENARIOS) {
  test(`merge: ${s.name}`, () => {
    const b = run(['bash', BASH], s);
    const n = run(['node', TS], s);
    assert.deepEqual(n, b);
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
  for (const [line, why] of [['tester CANDIDATE-1 FAIL late', /has not logged PASS/], ['lead T-1 CHANGES late', /newest verdict on T-1/]] as const) {
    const t = tsTeam(team());
    try {
      const log = join(t.repo, '.team/events.log'), git = sh(t.repo, t.env, 'sh', '-c', 'command -v git');
      const base = sh(t.I, t.env, 'git', 'rev-parse', 'HEAD');
      // the last check before the intent: the verdict comes now
      writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"read-tree -n "*) echo '${D} ${line}' >>'${log}' ;; esac\nexec '${git}' "$@"\n`, { mode: 0o755 });
      const r = spawnSync('node', [TS, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
      assert.equal(r.status, 1, `${line}: ${r.stdout}`);
      assert.match(r.stderr, why);
      assert.equal(sh(t.I, t.env, git, 'rev-parse', 'HEAD'), base);
      assert.doesNotMatch(readFileSync(log, 'latin1'), /MERGE_INTENT/);
    } finally { rmSync(t.root, { recursive: true, force: true }); }
  }
});
