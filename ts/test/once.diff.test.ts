// test_once (ticket 064): each task is tested once, in its candidate. bin/squad and squad-ts on copies of one team: the
// lead's APPROVE without a PASS of the tester, a candidate of at most 2 tasks, and the report of each task at its PASS.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASH, D, TS, sh, team, tsTeam, type Team } from './mergeteam.ts';

interface Out { code: number | null; out: string; err: string }
type Run = (role: string, ...args: string[]) => Out;
// the same steps on a team of each program: what `f` returns must be equal
function both<R>(f: (t: Team, run: Run) => R): R {
  const [b, n] = [BASH, TS].map((prog) => {
    const t = prog === TS ? tsTeam(team()) : team();
    const clean = (s: string): string => s.replaceAll(t.root, 'ROOT').replace(/tokens=\S+/g, 'tokens');
    try {
      return f(t, (role, ...args) => {
        const r = spawnSync(prog === TS ? process.execPath : 'bash', [prog, ...args], { cwd: t.repo, env: { ...t.env, TEAM_ROLE: role }, encoding: 'latin1', timeout: 60_000 });
        return { code: r.status, out: clean(r.stdout), err: clean(r.stderr) };
      });
    } finally { rmSync(t.root, { recursive: true, force: true }); }
  }) as [R, R];
  assert.deepEqual(n, b);
  return b;
}
const conf = (t: Team, line: string): void => appendFileSync(join(t.repo, '.team/team.conf'), `${line}\n`);
const log = (t: Team): string => readFileSync(join(t.repo, '.team/events.log'), 'latin1');
const table = (rows: readonly string[]): string => `## Acceptance\n| # | Result | Evidence |\n|---|---|---|\n${rows.map((r, i) => `| ${i + 1} | ${r} | x |\n`).join('')}`;

test('the candidate\'s PASS needs a report of each of its tasks for its commit, every row passed', () => {
  // each case: what T-2's report says (undefined: none), and what the refusal says ('' none)
  const cases: Record<string, { once?: boolean; brief?: string; report?: (sha: string) => string; why: RegExp | '' }> = {
    'every row passed': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: '' },
    'the branch\'s name and the whole commit': { report: (s) => `Task: T-2  Tested: \`candidate/CANDIDATE-1 @ ${s}\`\n${table(['pass', 'pass'])}`, why: '' },
    'no report': { why: /T-2 is tested in CANDIDATE-1, and its report is missing/ },
    'a report of another commit': { report: () => `Tested: CANDIDATE-1 @ 1234567\n${table(['pass', 'pass'])}`, why: /does not say that it tested this candidate/ },
    'a report of another candidate': { report: (s) => `Tested: CANDIDATE-11 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /does not say that it tested this candidate/ },
    'a report of the task alone': { report: (s) => `Tested: task/T-2 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /does not say that it tested this candidate/ },
    'a row without a result': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass'])}`, why: /row 2 of T-2 is without a result/ },
    'a pending row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pending'])}`, why: /row 2 of T-2 is pending/ },
    'a failed row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['fail', 'pass'])}`, why: /row 1 of T-2 is fail .*report FAIL with --task T-2/ },
    'a brief without rows': { brief: '# T-2\n', report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass'])}`, why: /T-2\.md has no acceptance rows/ },
    'without the setting no report is asked': { once: false, why: '' },
  };
  for (const [name, c] of Object.entries(cases)) {
    const r = both((t, run) => {
      if (c.once !== false) conf(t, 'test_once on');
      const sha = /^sha=(.*)$/m.exec(readFileSync(join(t.repo, '.team/candidates/CANDIDATE-1'), 'latin1'))![1]!, dir = join(t.repo, '.team/reports');
      mkdirSync(dir, { recursive: true });
      for (const k of ['T-1', 'T-2']) writeFileSync(join(t.repo, `.team/tasks/${k}.md`), `# ${k}\n${table(['a', 'b'])}`);
      if (c.brief) writeFileSync(join(t.repo, '.team/tasks/T-2.md'), c.brief);
      writeFileSync(join(dir, 'T-1-test.md'), `Tested: CANDIDATE-1 @ ${sha.slice(0, 7)}\n${table(['pass', 'pass'])}`);
      if (c.report) writeFileSync(join(dir, 'T-2-test.md'), c.report(sha));
      writeFileSync(join(dir, 'CANDIDATE-1-test.md'), `RESULT: PASS\n${table(['pass', 'pass', 'pass'])}`);
      const o = run('tester', 'done', 'tester', 'CANDIDATE-1', 'PASS');
      return { ...o, passed: (log(t).match(/ tester CANDIDATE-1 PASS /g) ?? []).length };
    });
    if (c.why === '') { assert.equal(r.code, 0, `${name}: ${r.err}`); assert.equal(r.passed, 2, name); }
    else { assert.equal(r.code, 1, name); assert.match(r.err, c.why, name); assert.equal(r.passed, 1, `${name}: only the PASS of the fixture`); }
  }
});

test('the lead\'s APPROVE needs the reviewer\'s verdict and no PASS of the tester', () => {
  const approve = (once: boolean, events: (head: string) => string[]) => both((t, run) => {
    conf(t, `seat rev-gpt codex reviewer dev-a${once ? '\ntest_once on' : ''}`);
    const head = sh(t.repo, t.env, 'git', 'rev-parse', 'task/T-1');
    appendFileSync(join(t.repo, '.team/events.log'), ['dev-a T-1 DISPATCH round=1', 'dev-a T-1 DONE', ...events(head)].map((e) => `${D} ${e}\n`).join(''));
    return run('lead', 'done', 'lead', 'T-1', 'APPROVE');
  });
  const review = (h: string): string => `rev-gpt T-1 APPROVE head=${h}`;
  assert.equal(approve(true, (h) => [review(h)]).code, 0);
  assert.match(approve(false, (h) => [review(h)]).err, /APPROVE refused: the tester's PASS of/);
  assert.match(approve(true, () => []).err, /APPROVE refused: a reviewer's verdict of/);
  assert.match(approve(true, () => [review('1234567')]).err, /APPROVE refused: a reviewer's verdict of/);
  assert.match(approve(true, (h) => [review(h), 'tester T-1 FAIL']).err, /APPROVE refused: the tester's PASS of/);
  assert.equal(approve(true, (h) => ['tester T-1 FAIL', 'dev-a T-1 DONE', review(h)]).code, 0);
});

test('a candidate has at most 2 tasks with the setting', () => {
  const build = (once: boolean) => both((t, run) => {
    if (once) conf(t, 'test_once on');
    sh(t.repo, t.env, 'git', 'branch', 'task/T-3', 'task/T-1');
    appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-3 APPROVE head=${sh(t.repo, t.env, 'git', 'rev-parse', 'task/T-3')}\n`);
    writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.md'), `# CANDIDATE-2\n${table(['a'])}`); writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.checks'), 'true\n');
    const r = run('lead', 'candidate', 'CANDIDATE-2', 'T-1', 'T-2', 'T-3');
    return { ...r, built: existsSync(join(t.repo, '.team/candidates/CANDIDATE-2')) };
  });
  const no = build(true);
  assert.equal(no.code, 1); assert.match(no.err, /a candidate has at most 2 tasks/); assert.equal(no.built, false);
  const yes = build(false); assert.equal(yes.code, 0, yes.err); assert.equal(yes.built, true);
});

test('a task sent back for a row: its dev reads the test report', () => {
  const line = (once: boolean) => both((t, run) => {
    if (once) conf(t, 'test_once on');
    mkdirSync(join(t.repo, '.team/reports'), { recursive: true });
    for (const f of ['test', 'contract']) writeFileSync(join(t.repo, `.team/reports/T-1-${f}.md`), 'x\n');
    appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-1 SENT_BACK from=CANDIDATE-1\n`);
    run('lead', 'dispatch', 'dev-a', 'T-1');
    return /T-1 was sent back[^\n]*/.exec(readFileSync(join(t.root, 'log'), 'latin1'))?.[0].replaceAll(t.root, 'ROOT');
  });
  assert.match(line(true) ?? '', /read the rows that failed in ROOT\/repo\/\.team\/reports\/T-1-test\.md/);
  assert.match(line(false) ?? '', /ask the lead what failed/);
});
