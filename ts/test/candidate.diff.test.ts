// Differential test of `squad candidate` (ticket 048e): bin/squad and squad-ts on copies of one git team built with fixed
// dates, so both build the same commits. One commit from the base and the lead's approved task commits; --from/--without
// rebuilds an earlier candidate without a failed task, which goes back to its dev. Compared too: the candidate branches,
// the worktrees, and the record.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compare, day, run, type Case } from './cmdlib.ts';

const GIT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_AUTHOR_DATE: '2026-12-07T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-07T10:00:00Z', GIT_CONFIG_NOSYSTEM: '1' };
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester codex tester\n';
const git = (cwd: string, ...a: string[]): string => {
  const r = spawnSync('git', a, { cwd, env: { ...process.env, ...GIT }, encoding: 'latin1' });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const BRIEF = (c: string) => `# ${c}\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | ${c} passes |\n`;

// base, then T-1, T-2 and T-3 from it, and T-4 branched from T-3; returns the heads
function repoSetup(repo: string, conflict = false): Record<string, string> {
  git(repo, 'checkout', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'a\n'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'branch', 'team/integration');
  git(repo, 'worktree', 'add', '-q', `${repo}-team/integration`, 'team/integration');
  const heads: Record<string, string> = {};
  for (const [t, from] of [['T-1', 'team/integration'], ['T-2', 'team/integration'], ['T-3', 'team/integration'], ['T-4', 'task/T-3']] as const) {
    git(repo, 'switch', '-q', '-c', `task/${t}`, from);
    const f = conflict && t === 'T-2' ? 'T-1.txt' : `${t}.txt`;
    writeFileSync(join(repo, f), `${t}\n`); git(repo, 'add', f); git(repo, 'commit', '-qm', t);
    heads[t] = git(repo, 'rev-parse', 'HEAD');
  }
  git(repo, 'switch', '-q', 'main');
  writeFileSync(join(repo, '.git/info/exclude'), '.team/\n', { flag: 'a' });
  return heads;
}
let heads: Record<string, string> = {};
const approve = (ts: string[], h = heads) => ts.map((t) => `${day(50)} lead ${t} APPROVE head=${h[t]}\n`).join('');
const probe = (repo: string): string => `${git(repo, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/candidate/')}\nworktrees: ${git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length}`;
const files = (extra: Record<string, string> = {}) => () => ({ 'tasks/CANDIDATE-1.md': BRIEF('CANDIDATE-1'), 'tasks/CANDIDATE-1.checks': '# all\nnpm test\n', ...extra });
// the lead's approvals are written after the branches exist: they name the heads of this copy
const c = (args: string[], o: Partial<Case> & { ap?: string[]; conflict?: boolean; extra?: string } = {}): Case => ({
  args: ['candidate', ...args], env: GIT, probe, files: files(),
  setup: (repo) => { heads = repoSetup(repo, o.conflict); writeFileSync(join(repo, '.team/events.log'), approve(o.ap ?? []) + (o.extra ?? '')); }, ...o,
});
// a team where CANDIDATE-1 (T-1, T-2, T-3 or T-3 and T-4) was built, ran and failed; its record from bash's own build
function built(tasks: string[], fail = '') {
  return (repo: string): void => {
    heads = repoSetup(repo);
    mkdirSync(join(repo, '.team/tasks'), { recursive: true });
    writeFileSync(join(repo, '.team/tasks/CANDIDATE-1.md'), BRIEF('CANDIDATE-1'));
    writeFileSync(join(repo, '.team/tasks/CANDIDATE-1.checks'), 'npm test\n');
    writeFileSync(join(repo, '.team/events.log'), approve(tasks));
    const r = spawnSync('bash', [join(import.meta.dirname, '../../bin/squad'), 'candidate', 'CANDIDATE-1', ...tasks], { cwd: repo, env: { ...process.env, ...GIT }, encoding: 'latin1' });
    assert.equal(r.status, 0, r.stderr);
    mkdirSync(join(repo, '.team/receipts/CANDIDATE-1'), { recursive: true });
    writeFileSync(join(repo, '.team/receipts/CANDIDATE-1/receipt'), 'failed=2 log=step2.log\nfailed=3 log=step3.log\n');
    if (fail) writeFileSync(join(repo, '.team/events.log'), `${fail}\n`, { flag: 'a' });
  };
}

test('squad candidate: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'no arguments': c([]),
    'a bad name': c(['CAND-1', 'T-1']),
    'only the name': c(['CANDIDATE-1']),
    'an unknown option': c(['CANDIDATE-1', '-x', 'T-1']),
    '--from with tasks': c(['CANDIDATE-2', 'T-1', '--from', 'CANDIDATE-1', '--without', 'T-2']),
    '--without alone': c(['CANDIDATE-2', '--without', 'T-2']),
    'two approved tasks: built': c(['CANDIDATE-1', 'T-1', 'T-2'], { ap: ['T-1', 'T-2'] }),
    'a task the lead has not approved': c(['CANDIDATE-1', 'T-1', 'T-2'], { ap: ['T-1'] }),
    'a task changed after its approval': c(['CANDIDATE-1', 'T-1'], { extra: `${day(50)} lead T-1 APPROVE head=0000000\n` }),
    'a task with no branch': c(['CANDIDATE-1', 'T-9'], { ap: ['T-1'] }),
    'a bad task id': c(['CANDIDATE-1', 'T/1']),
    'no brief': c(['CANDIDATE-1', 'T-1'], { ap: ['T-1'], files: () => ({}) }),
    'no check list': c(['CANDIDATE-1', 'T-1'], { ap: ['T-1'], files: () => ({ 'tasks/CANDIDATE-1.md': BRIEF('CANDIDATE-1'), 'tasks/CANDIDATE-1.checks': '# nothing\n\n' }) }),
    'a check that exits with the code of its echo': c(['CANDIDATE-1', 'T-1'], { ap: ['T-1'], files: files({ 'tasks/CANDIDATE-1.checks': 'npm test; echo "rc=$?"; exit $?\n' }) }),
    'a check that hides its exit code': c(['CANDIDATE-1', 'T-1'], { ap: ['T-1'], files: files({ 'tasks/CANDIDATE-1.checks': 'npm test\nnpm run e2e; echo rc=$?\n' }) }),
    'a number in use': c(['CANDIDATE-1', 'T-1'], { ap: ['T-1'], files: files({ 'receipts/CANDIDATE-1/receipt': 'x\n', 'candidates/CANDIDATE-3': 'x\n' }) }),
    'a branch named candidate: git cannot make candidate/CANDIDATE-1': (() => { const k = c(['CANDIDATE-1', 'T-1'], { ap: ['T-1'] }); const before = k.setup!; return { ...k, setup: (repo: string) => { before(repo); git(repo, 'branch', 'candidate'); } }; })(),
    'a task that does not merge cleanly': c(['CANDIDATE-1', 'T-1', 'T-2'], { ap: ['T-1', 'T-2'], conflict: true }),
    '--from --without: rebuilt without T-2': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-2'], env: GIT, probe, setup: built(['T-1', 'T-2']) },
    '--from --without: a task that is not in it': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-9'], env: GIT, probe, setup: built(['T-1', 'T-2']) },
    '--from --without: every task goes back': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1', '--without', 'T-2'], env: GIT, probe, setup: built(['T-1', 'T-2']) },
    '--from a candidate never built': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-7', '--without', 'T-2'], env: GIT, probe, setup: built(['T-1', 'T-2']) },
    '--from --without a task another was branched from': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-3'], env: GIT, probe, setup: built(['T-1', 'T-3', 'T-4']) },
    'a task withdrawn after its approval': c(['CANDIDATE-1', 'T-1', 'T-2'], { ap: ['T-1', 'T-2'], extra: `${day(40)} lead T-2 WITHDRAWN\n` }),
    'a task the tester failed after its approval': c(['CANDIDATE-1', 'T-1'], { ap: ['T-1'], extra: `${day(40)} tester T-1 FAIL\n` }),
    'a task that is merged already': { ...c(['CANDIDATE-1', 'T-1', 'T-2'], { ap: ['T-1', 'T-2'], extra: `${day(40)} lead T-2 MERGE sha=x\n` }), setup: (repo) => { c([], { ap: ['T-1', 'T-2'], extra: `${day(40)} lead T-2 MERGE sha=x\n` }).setup!(repo); git(`${repo}-team/integration`, 'merge', '-q', '--ff-only', 'task/T-2'); } },
    'an approved task whose commit is in the base, with no MERGE of it': { ...c(['CANDIDATE-1', 'T-3', 'T-1'], { ap: ['T-1', 'T-3'] }), setup: (repo) => { c([], { ap: ['T-1', 'T-3'] }).setup!(repo); git(`${repo}-team/integration`, 'merge', '-q', '--ff-only', 'task/T-4'); } },
    '--from: a kept task that was withdrawn': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1'], env: GIT, probe, setup: built(['T-1', 'T-2'], `${day(5)} lead T-2 WITHDRAWN`) },
    '--from: a kept task that was merged is left out': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1'], env: GIT, probe, setup: built(['T-1', 'T-2', 'T-3'], `${day(5)} lead T-2 MERGE abc`) },
    '--from: a copied check hides its exit code': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1'], env: GIT, probe, setup: (repo) => { built(['T-1', 'T-2'], '')(repo); writeFileSync(join(repo, '.team/tasks/CANDIDATE-1.checks'), 'npm test; echo $?\n'); } },
    '--from: every kept task was merged': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1'], env: GIT, probe, setup: built(['T-1', 'T-2'], `${day(5)} lead T-2 MERGE abc`) },
    '--from, a task approved again on another commit': { args: ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-2'], env: GIT, probe,
      setup: (repo) => { built(['T-1', 'T-2'])(repo); writeFileSync(join(repo, '.team/events.log'), `${day(5)} lead T-1 APPROVE head=${heads['T-2']}\n`, { flag: 'a' }); } },
  };
  const { effects, refused } = compare(cases, CONF, assert);
  // what must happen, whatever the two programs agree on
  const says: Record<string, RegExp> = { 'a check that hides its exit code': /a failed test would count as passed.*The check: npm run e2e; echo rc=\$\?/, 'a task withdrawn after its approval': /T-2 has a WITHDRAWN/, 'a task the tester failed after its approval': /T-1 has a FAIL/, 'a task that is merged already': /T-2 is merged already/, 'an approved task whose commit is in the base, with no MERGE of it': /^CANDIDATE-1 is /,
    '--from: a kept task that was withdrawn': /T-2 has a WITHDRAWN/, '--from: a kept task that was merged is left out': /T-2 is merged since CANDIDATE-1 was built: left out\.[\s\S]*, with T-3\./, '--from: a copied check hides its exit code': /the list comes from CANDIDATE-1\.checks: write a list for CANDIDATE-2: /, '--from: every kept task was merged': /CANDIDATE-1 has no task left/ };
  for (const [name, re] of Object.entries(says).filter(([n]) => n.includes(process.env.ONLY ?? ''))) { const o = run('bash', cases[name]!, CONF); assert.match(o.out + o.err, re, name); if (name.startsWith('an approved task')) assert.equal(o.code, 0, o.err); }
  if (!process.env.ONLY) assert.ok(effects >= 4 && refused >= 12, `bash made ${effects} effects and refused ${refused} calls`); // the test is not empty
});
