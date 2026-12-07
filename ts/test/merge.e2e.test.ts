// End-to-end differential test of `squad merge` (ticket 048c): bin/squad and squad-ts run on two copies of the same team,
// each built the same way with fixed git dates, so both have the same commits. The candidate is built by bash's own
// `squad candidate`; the runner's receipt is written here (`squad heavy` takes a machine-wide lock). Compared: exit
// code, stdout, stderr, the lines added to events.log, where the branches point, and the integration worktree's files.
// squad-ts writes its intent (MERGE_INTENT) and an id on CANDIDATE_MERGED; bash has neither: they are taken out first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BASH = join(here, '../../bin/squad');
const TS = join(here, '../dist/squad-ts.mjs');
const HERDR = (() => {
  const m = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(here, '../../test/smoke.sh'), 'utf8'));
  assert.ok(m, 'test/smoke.sh has its herdr stand-in');
  return `${m[1]}\n`;
})();
const GIT_ENV = {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_AUTHOR_DATE: '2026-12-07T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-07T10:00:00Z', GIT_CONFIG_NOSYSTEM: '1',
};
const D = '2026-12-07 09:00:00';

export interface Team { readonly root: string; readonly repo: string; readonly I: string; readonly env: NodeJS.ProcessEnv }

function sh(cwd: string, env: NodeJS.ProcessEnv, cmd: string, ...args: string[]): string {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'latin1' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const hash = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

// A team whose CANDIDATE-1 (T-1 and T-2, approved by the lead) is built, run (one check, passed) and passed by the tester
export function team(): Team {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-merge-')));
  const repo = join(root, 'repo'); const I = join(root, 'repo-team/integration');
  mkdirSync(join(root, 'bin')); mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'bin/herdr'), HERDR); chmodSync(join(root, 'bin/herdr'), 0o755);
  const env = { ...process.env, ...GIT_ENV, PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), MOCK_LOG: join(root, 'log'), TEAM_ROLE: '', LC_ALL: 'C' };
  const git = (cwd: string, ...a: string[]) => sh(cwd, env, 'git', ...a);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'a\n'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'branch', 'team/integration');
  git(repo, 'worktree', 'add', '-q', I, 'team/integration');
  const heads: Record<string, string> = {};
  for (const t of ['T-1', 'T-2']) {
    git(repo, 'switch', '-q', '-c', `task/${t}`, 'team/integration');
    writeFileSync(join(repo, `${t}.txt`), `${t}\n`); git(repo, 'add', `${t}.txt`); git(repo, 'commit', '-qm', t);
    heads[t] = git(repo, 'rev-parse', 'HEAD');
  }
  git(repo, 'switch', '-q', 'main');
  const team = join(repo, '.team');
  mkdirSync(join(team, 'tasks'), { recursive: true });
  writeFileSync(join(repo, '.git/info/exclude'), '.team/\n', { flag: 'a' });
  writeFileSync(join(team, 'team.conf'), 'seat lead claude lead\nseat dev-a claude dev\nseat tester codex tester\n');
  writeFileSync(join(team, 'events.log'), Object.entries(heads).map(([t, h]) => `${D} lead ${t} APPROVE head=${h}\n`).join(''));
  writeFileSync(join(team, 'tasks/CANDIDATE-1.md'), '# CANDIDATE-1\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | the suite passes |\n');
  writeFileSync(join(team, 'tasks/CANDIDATE-1.checks'), 'true\n');
  sh(repo, env, 'bash', BASH, 'candidate', 'CANDIDATE-1', 'T-1', 'T-2');
  const rec = join(team, 'candidates/CANDIDATE-1');
  const sha = /^sha=(.*)$/m.exec(readFileSync(rec, 'latin1'))![1]!;
  mkdirSync(join(team, 'receipts/CANDIDATE-1'), { recursive: true });
  writeFileSync(join(team, 'receipts/CANDIDATE-1/receipt'), `build=${hash(rec)}\nsha=${sha}\nchecks=${hash(join(team, 'tasks/CANDIDATE-1.checks'))}\nsteps=1\nstep1=0\n`);
  appendFileSync(join(team, 'events.log'), `${D} tester CANDIDATE-1 PASS build=${hash(rec)}\n`);
  return { root, repo, I, env };
}

interface Scenario { readonly name: string; readonly args?: readonly string[]; readonly before?: (t: Team) => void }

interface Result { code: number | null; out: string; err: string; events: string; refs: string; files: string }

function run(prog: readonly string[], s: Scenario): Result {
  const t = team();
  try {
    s.before?.(t);
    const log = join(t.repo, '.team/events.log');
    const before = readFileSync(log, 'latin1').length;
    const r = spawnSync(prog[0]!, [...prog.slice(1), 'merge', ...(s.args ?? ['CANDIDATE-1'])], { cwd: t.repo, env: t.env, encoding: 'latin1', timeout: 60_000 });
    const norm = (x: string) => x.replaceAll(t.root, '<root>');
    const events = readFileSync(log, 'latin1').slice(before).split('\n')
      .filter((l) => l !== '' && !/ MERGE_INTENT /.test(l))
      .map((l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, 'DATE ').replace(/ id=\S+/, '')).join('\n');
    const refs = sh(t.repo, t.env, 'git', 'for-each-ref', '--format=%(refname) %(objectname)') + '\n'
      + sh(t.I, t.env, 'git', 'rev-parse', 'HEAD') + ' ' + spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: t.I, encoding: 'latin1' }).stdout.trim();
    const files = sh(t.I, t.env, 'git', 'status', '--porcelain', '--untracked-files=all') + '\n' + sh(t.I, t.env, 'git', 'ls-files');
    return { code: r.status, out: norm(r.stdout), err: norm(r.stderr), events, refs, files };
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
  const t = team();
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
