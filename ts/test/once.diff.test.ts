// test_once (ticket 064): each task is tested once, in its candidate. bin/squad and squad-ts on copies of one team: the
// lead's APPROVE without a PASS of the tester, a task that is sent back, and the results of each task at its PASS.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASH, D, TS, sh, team, tsTeam, type Team } from './mergeteam.ts';

interface Out { code: number | null; out: string; err: string }
type Run = (role: string, ...args: string[]) => Out;
// the same steps on a team of each program: what `f` returns must be equal
function both<R>(f: (t: Team, run: Run) => R, built = ''): R { // built: lines of team.conf when CANDIDATE-1 is built
  const [b, n] = [BASH, TS].map((prog) => {
    const t = prog === TS ? tsTeam(team(built)) : team(built);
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
const brief = (t: Team, n: number): void => { writeFileSync(join(t.repo, `.team/tasks/CANDIDATE-${n}.md`), `# CANDIDATE-${n}\n${table(['a'])}`); writeFileSync(join(t.repo, `.team/tasks/CANDIDATE-${n}.checks`), 'true\n'); };
const rev = (t: Team, ref: string): string => sh(t.repo, t.env, 'git', 'rev-parse', ref);
const addLog = (t: Team, text: string): void => appendFileSync(join(t.repo, '.team/events.log'), text);

const rows = (...results: string[]): string => results.map((r, i) => `${i + 1} ${r}\n`).join('');

test('the candidate\'s PASS needs the results of each of its tasks for its commit, no row failed', () => {
  // each case: what T-2-test.rows holds (undefined: no file), whole or below its first line, and what the refusal says ('' none)
  interface Case { contract?: string; locked?: string; once?: boolean; now?: boolean; brief?: string; file?: (sha: string) => string; body?: string; first?: string; runs?: string[]; open?: [string, string]; locale?: string; why: RegExp | '' }
  const head = /T-2-test\.rows: its first line does not name this candidate and its commit\. Write it new: 'CANDIDATE-1 @ [0-9a-f]{12}' on the first line/;
  const each = (why: (x: string) => RegExp | '', bodies: string[]): Record<string, Case> => Object.fromEntries(bodies.map((x) => [`below the two rows: ${JSON.stringify(x)}`, { body: `${rows('pass', 'pass')}${x}`, why: why(x) }]));
  const cases: Record<string, Case> = {
    'every row passed': { body: rows('pass', 'pass'), why: '' },
    'the whole commit': { file: (s) => `CANDIDATE-1 @ ${s}\n${rows('pass', 'pass')}`, why: '' },
    'CRLF, an empty line, no line break at the end': { file: (s) => `CANDIDATE-1 @ ${s.slice(0, 7)}\r\n\r\n1 pass\r\n2  pass`, why: '' },
    'no file': { why: /T-2 is tested in CANDIDATE-1, and \S*\/reports\/T-2-test\.rows is missing or cannot be read\. Write it new: / },
    'results that cannot be read': { locked: 'T-2-test.rows', body: rows('pass', 'pass'), why: /T-2-test\.rows is missing or cannot be read\. Write it new: / },
    'an empty file': { file: () => '', why: /row 1 has no result/ },
    'another commit': { file: () => `CANDIDATE-1 @ 1234567\n${rows('pass', 'pass')}`, why: head },
    'another candidate': { file: (s) => `CANDIDATE-11 @ ${s}\n${rows('pass', 'pass')}`, why: head },
    'a commit of six characters': { file: (s) => `CANDIDATE-1 @ ${s.slice(0, 6)}\n${rows('pass', 'pass')}`, why: head },
    'more text after the commit': { file: (s) => `CANDIDATE-1 @ ${s} T-1\n${rows('pass', 'pass')}`, why: head },
    'no first line': { file: () => rows('pass', 'pass'), why: head },
    'a row of the brief without a result': { body: rows('pass'), why: /row 2 has no result\. .*report FAIL with --task T-2\./ },
    'a failed row': { body: rows('fail', 'pass'), why: /T-2-test\.rows: row 1 failed\. .*report FAIL with --task T-2\./ },
    'a failed row below a letter that is cut in half (macOS)': { locale: 'en_US.UTF-8', body: `${rows('pass', 'pass')}caf\xe9 pass\n3 fail\n`, why: /line 4 is no <row> <result>/ },
    ...each(() => '', ['C1 pass\n1.1 pass\n', '\n   \n']),
    ...each((x) => (x.startsWith('2 ') ? /row 2 is there twice/ : /row (3|C1) failed/), ['3 fail\n', 'C1 fail', '2 fail\n', '2 pass\n']),
    ...each(() => /line 4 is no <row> <result>/, ['3 FAIL\n', '3 error\n', '3 pass (partly)\n', '3 pass\0fail\n', '3 pass\rfail\n', '3\n', '3\tfail\n', ' 3 fail\n', '| 3 | fail |\n', 'Result: FAIL\n', '<td>fail</td>\n', 'CANDIDATE-2 @ 1234567\n']),
    'open rows: the lead is told each of them': { body: `${rows('pending', 'unavailable', 'pass', 'inconclusive')}C1 pending\n`, why: '', open: ['T-2:1(pending) T-2:2(unavailable) T-2:4(inconclusive) T-2:C1(pending)', 'T-2:1,T-2:2,T-2:4,T-2:C1'] },
    'open rows in both tasks': { first: rows('pending', 'pass'), body: rows('pass', 'unavailable'), why: '', open: ['T-1:1(pending) T-2:2(unavailable)', 'T-1:1,T-2:2'] },
    'the first task has a failed row': { first: rows('fail', 'pass'), body: rows('pass', 'pass'), why: /T-1-test\.rows: row 1 failed/ },
    'a stopped run that a row calls inconclusive': { body: rows('pass', 'inconclusive'), runs: ['tester T-2 HEAVY_END rc=124 25m'], why: '', open: ['T-2:2(inconclusive)', 'T-2:2'] },
    'a run of a command of its own was stopped': { body: rows('pass', 'pass'), runs: ['tester T-2 HEAVY_END rc=124 25m'], why: /a run for T-2 was stopped before it ended, and no run of tester for T-2 passed after it/ },
    'it passed when it ran again': { body: rows('pass', 'pass'), runs: ['tester T-2 HEAVY_END rc=124 25m', 'tester T-2 HEAVY_END rc=0 1m'], why: '' },
    'it was stopped before this candidate was built': { body: rows('pass', 'pass'), runs: ['tester T-2 HEAVY_END rc=124 25m', 'lead CANDIDATE-1 CANDIDATE sha=a base=b tasks=T-1 T-2'], why: '' },
    'a run of its dev was stopped': { body: rows('pass', 'pass'), runs: ['dev-a T-2 HEAVY_END rc=124 25m'], why: '' },
    'row 0 of the brief has no result': { brief: '# T-2\n## Acceptance\n| 0 | a |\n| 1 | b |\n', body: rows('pass'), why: /row 0 has no result/ },
    'each row of the contract has a result': { contract: '| 1 | a |\n| 3 | b |\n| C1 | c |\n', body: `${rows('pass', 'pass', 'pass')}C1 pass\n`, why: '' },
    ...Object.fromEntries(([['| 1 | a |\n| 3 | added |\n', '3'], ['| 1 | a |\r\n| C1 | b |\r\n', 'C1'], ['| **3** | a |', '3'], ['| D | the dev check |\n', 'D'], ['| 1 | a |\n\n| # | Requirement |\n|---|---|\n| 5 | in a second table |\n', '5']] as const)
      .map(([contract, x]) => [`the contract added a row: ${JSON.stringify(contract)}`, { contract, body: rows('pass', 'pass'), why: new RegExp(`T-2-test\\.rows: row ${x} has no result\\. `) }])),
    ...Object.fromEntries(([['| Login works | a |\n', 'line 4 has no name of its own'], ['| 1 | a |\n| added 8 | b |\n', 'line 5 has no name of its own'], ['| | a |\n', 'line 4 has no name of its own'], ['| caf\xe9 | a |\n', 'line 4 has no name of its own'], ['| C1 | a |\n| C1 | b |\n', 'line 5 has no name of its own'],
      ['| 1 | a |\n\n| 5 | a table without heads |\n| 6 | b |\n', 'line 7 is no \\|---\\| line below the heads'], ['| 1 | a |\n\n| C1 | a table of one line |\n', 'line 6 has no \\|---\\| line below it'], ['| 1 | a |\n\n| C1 | the last line |', 'line 6 has no \\|---\\| line below it'], ['| 1 | a |\n\n| C1 | b |\n\nmore\n', 'line 6 has no \\|---\\| line below it'], ['', 'it has no table rows'],
      ['| 1 | a |\nC1 | b |\n', 'line 5 is text right below a table'], ['| 1 | a |\nC1\n', 'line 5 is text right below a table'], ['| 1 | a |\n\n# | Check\n---|---\nC1 | b\n', 'line 7 belongs to a table of another form'], ['| 1 | a |\n\n> | # | Check |\n> |---|---|\n> | C1 | b |\n', 'line 7 belongs to a table of another form'], ['| 1 | a |\n\n>> # | Check\n>> :-|-:\n>> C1 | b\n', 'line 7 belongs to a table of another form'], ['| 1 | a |\n\n- | # | Check |\n  |---|---|\n  | C1 | b |\n', 'line 8 is no \\|---\\| line below the heads'], ['| 1 | a |\n\n<td\n>C1</td>\n', 'line 6 belongs to a table of another form'], ['| 1 | a |\n\n<table>\n<tr><td>C1</td></tr>\n</table>\n', 'line 6 belongs to a table of another form']] as const)
      .map(([contract, x]) => [`a contract in another form: ${JSON.stringify(contract)}`, { contract, body: rows('pass', 'pass'), why: new RegExp(`PASS refused: \\S*/reports/T-2-contract\\.md: ${x}\\. Each row of its tables needs one word of its own in the first cell`) }])),
    'a row of the contract behind a tab': { contract: '| 1 | a |\n\t| C1 | b |\n', body: rows('pass', 'pass'), why: /row C1 has no result/ },
    'a pipe in the text of the contract is no table': { contract: '| 1 | a |\n\nI run `a | b` and `lint|test`.\n', body: rows('pass', 'pass'), why: '' },
    'a contract that cannot be read': { contract: '| C1 | a |\n', locked: 'T-2-contract.md', body: rows('pass', 'pass'), why: /T-2-contract\.md: it has no table rows/ },
    'the contract names no more rows': { contract: '| 1 | a |\n\nChanges I propose to the brief:\n- 7: a row\n', body: rows('pass', 'pass'), why: '' },
    'a brief without rows': { brief: '# T-2\n', body: rows('pass'), why: /T-2\.md has no acceptance rows/ },
    'without the setting no file is asked': { once: false, why: '' },
    'built before the setting came on: no file is asked': { once: false, now: true, why: '' },
    'built with the setting, which is off now: its files are asked': { now: false, why: /T-2 is tested in CANDIDATE-1, and \S* is missing/ },
  };
  for (const [name, c] of Object.entries(cases)) {
    if (c.locked && process.getuid?.() === 0) continue; // root reads it
    const r = both((t, run) => {
      if (c.now !== undefined) writeFileSync(join(t.repo, '.team/team.conf'), readFileSync(join(t.repo, '.team/team.conf'), 'utf8').replace(/^test_once .*\n/m, '') + (c.now ? 'test_once on\n' : ''));
      const sha = /^sha=(.*)$/m.exec(readFileSync(join(t.repo, '.team/candidates/CANDIDATE-1'), 'latin1'))![1]!, dir = join(t.repo, '.team/reports');
      mkdirSync(dir, { recursive: true });
      for (const k of ['T-1', 'T-2']) writeFileSync(join(t.repo, `.team/tasks/${k}.md`), `# ${k}\n${table(['a', 'b'])}`);
      if (c.contract !== undefined) writeFileSync(join(dir, 'T-2-contract.md'), `CONTRACT: T-2\n| # | Requirement | How I check it | Pass when |\n|---|:-:|---|---|\n${c.contract}`, 'latin1');
      if (c.brief) writeFileSync(join(t.repo, '.team/tasks/T-2.md'), c.brief);
      writeFileSync(join(dir, 'T-1-test.rows'), `CANDIDATE-1 @ ${sha.slice(0, 7)}\n${c.first ?? rows('pass', 'pass')}`);
      const text = c.file?.(sha) ?? (c.body === undefined ? undefined : `CANDIDATE-1 @ ${sha.slice(0, 12)}\n${c.body}`);
      if (text !== undefined) writeFileSync(join(dir, 'T-2-test.rows'), text, 'latin1');
      if (c.locked) chmodSync(join(dir, c.locked), 0);
      writeFileSync(join(dir, 'CANDIDATE-1-test.md'), `RESULT: PASS\n${table(['pass', 'pass', 'pass'])}`);
      if (c.runs) addLog(t, c.runs.map((e) => `${D} ${e}\n`).join(''));
      if (c.locale) t.env.LC_ALL = c.locale;
      const o = run('tester', 'done', 'tester', 'CANDIDATE-1', 'PASS');
      if (name === 'every row passed') { // the record with once=on is one that squad merge takes
        const m = run('lead', 'merge', 'CANDIDATE-1'); assert.equal(m.code, 0, m.err);
        assert.equal(rev(t, 'team/integration'), sha); assert.equal((log(t).match(/ T-[12] MERGE /g) ?? []).length, 2);
      }
      return { ...o, log: log(t).split('\n').filter((l) => / tester CANDIDATE-1 PASS /.test(l)).pop()?.slice(20) ?? '', passed: (log(t).match(/ tester CANDIDATE-1 PASS /g) ?? []).length };
    }, c.once === false ? '' : 'test_once on\n');
    if (c.why === '') { assert.equal(r.code, 0, `${name}: ${r.err}`); assert.equal(r.passed, 2, name); if (c.open) { assert.ok(r.out.includes(`(the tester left open: ${c.open[0]}. Look at each of them yourself before the merge)`), r.out); assert.ok(r.log.includes(` untested_rows=${c.open[1]} `), r.log); } else assert.doesNotMatch(r.out + r.log, /left open|untested_rows/, name); }
    else { assert.equal(r.code, 1, name); assert.match(r.err, c.why, name); assert.equal(r.passed, 1, `${name}: only the PASS of the fixture`); }
  }
});

test('the lead\'s APPROVE needs the reviewer\'s verdict and no PASS of the tester', () => {
  const approve = (once: boolean, events: (head: string) => string[], reviewer = true) => both((t, run) => {
    conf(t, `${reviewer ? 'seat rev-gpt codex reviewer dev-a' : ''}${once ? '\ntest_once on' : ''}`);
    const head = rev(t, 'task/T-1');
    addLog(t, ['dev-a T-1 DISPATCH round=1', 'dev-a T-1 DONE', ...events(head)].map((e) => `${D} ${e}\n`).join(''));
    const before = log(t).split('\n').length - 1;
    return { ...run('lead', 'done', 'lead', 'T-1', 'APPROVE'), saw: log(t).includes(` once=on seen=${before}\n`), illegal: (log(t).match(/ T-1 ILLEGAL_TRANSITION .*/g) ?? []) };
  });
  const needsDone = /the dev's DONE after the tester's FAIL/;
  const review = (h: string): string => `rev-gpt T-1 APPROVE head=${h}`;
  const whole = approve(true, (h) => ['rev-gpt T-1 DISPATCH round=1', review(h)]);
  assert.equal(whole.code, 0); assert.equal(whole.saw, true, 'the approval says how much of the log it saw'); assert.deepEqual(whole.illegal, [], 'the task table allows the way without a PASS');
  assert.equal(approve(true, () => [], false).code, 0, 'no reviewer seat: the review of the lead');
  const none = both((t, run) => { conf(t, 'test_once on'); rmSync(join(t.repo, '.team/events.log')); const o = run('lead', 'done', 'lead', 'T-9', 'APPROVE'); return { ...o, lines: log(t).split('\n').filter((l) => !/ILLEGAL/.test(l)).map((l) => l.slice(20)) }; });
  assert.equal(none.code, 0, none.err); assert.match(none.lines.join('\n'), /^lead T-9 APPROVE .*once=on seen=0\n$/, 'no log yet');
  assert.match(approve(true, () => ['tester T-1 FAIL'], false).err, /the dev's DONE after the tester's FAIL or the send-back of .*: dispatch the dev, then review its new commit\.$/m);
  assert.match(approve(false, (h) => [review(h)]).err, /APPROVE refused: the tester's PASS of/);
  assert.match(approve(true, () => []).err, /APPROVE refused: a reviewer's verdict of .*: dispatch the reviewer on it again\.$/m);
  assert.match(approve(true, () => [review('1234567')]).err, /APPROVE refused: a reviewer's verdict of/);
  assert.match(approve(true, (h) => [review(h), 'tester T-1 FAIL']).err, /APPROVE refused: the dev's DONE after the tester's FAIL or the send-back of .*: dispatch the dev, then the reviewer on its new commit\.$/m);
  assert.equal(approve(true, (h) => ['tester T-1 FAIL', 'dev-a T-1 DONE', review(h)]).code, 0);
  assert.match(approve(true, (h) => [review(h), 'tester T-1 FAIL', 'dev-a T-1 DONE']).err, /APPROVE refused: a reviewer's verdict of .*: dispatch the reviewer on it again\.$/m, 'the verdict from before the FAIL did not see it');
  assert.equal(approve(true, (h) => [review(h), 'tester T-1 FAIL', `tester T-1 PASS head=${h}`]).code, 0);
  // a candidate that failed on the task is a FAIL too, with a reviewer and without
  const bad = 'tester CANDIDATE-9 CANDIDATE_FAIL task=T-1', back = 'lead T-1 SENT_BACK from=CANDIDATE-9';
  for (const e of [bad, back]) for (const seat of [true, false]) assert.match(approve(true, (h) => [review(h), e], seat).err, needsDone, `${e} ${seat}`);
  assert.match(approve(true, (h) => [review(h), bad, 'dev-a T-1 DONE']).err, /a reviewer's verdict of /);
  assert.equal(approve(true, (h) => [bad, 'dev-a T-1 DONE', review(h), back, review(h)]).code, 0, 'the SENT_BACK of a candidate that the dev has answered already');
  assert.match(approve(true, (h) => [bad, 'dev-a T-1 DONE', review(h), back]).err, /APPROVE refused: a reviewer's verdict of/, 'squad candidate asks for a review after it too');
  assert.match(approve(true, (h) => [bad, 'dev-a T-1 DONE', review(h), 'lead T-1 SENT_BACK from=CANDIDATE-10']).err, needsDone);
  assert.match(approve(true, (h) => ['tester CANDIDATE-9 FAIL', bad, 'dev-a T-1 DONE', review(h), 'tester CANDIDATE-9 FAIL', back, review(h)]).err, needsDone, 'that candidate ran and failed again: the SENT_BACK is a new one');
  for (const e of [bad, back]) assert.match(approve(true, (h) => [review(h), e, 'dev-a T-1 DONE', review(h), 'tester CANDIDATE-9 PASS', back]).err, needsDone, `${e}: sent back again from that candidate, which passed when it ran again`);
  const rerun = 'tester CANDIDATE-9 PASS'; // it passes when it runs again: its own FAIL is over, a send-back is not
  assert.equal(approve(true, (h) => [bad, rerun, review(h)]).code, 0);
  assert.match(approve(true, () => [bad, rerun]).err, /APPROVE refused: a reviewer's verdict of/);
  for (const e of [[bad, back], [back, bad], ['tester T-1 FAIL', bad], [bad, back, rerun, bad]]) assert.match(approve(true, (h) => [...e, rerun, review(h)]).err, needsDone, `${e}`);
  assert.match(approve(true, (h) => [back, 'dev-a T-1 DONE', review(h), 'tester CANDIDATE-9 PASS', bad, review(h)]).err, needsDone, 'a PASS between them: the FAIL is a new one');
  assert.match(approve(true, () => [back, 'dev-a T-1 DONE', 'tester CANDIDATE-9 PASS', bad], false).err, needsDone, 'the same with no reviewer seat');
  assert.equal(approve(true, (h) => [back, 'dev-a T-1 DONE', bad, review(h)]).code, 0, 'the CANDIDATE_FAIL of a send-back that the dev has answered already');
  assert.match(approve(true, (h) => [back, 'dev-a T-1 DONE', review(h), `lead T-1 APPROVE head=${h}`, bad]).err, needsDone, 'that candidate fails after the new approval');
  assert.match(approve(true, (h) => [review(h), back, 'dev-a T-1 DONE', review(h), back]).err, needsDone, 'sent back twice from one candidate');
  assert.equal(approve(true, (h) => [review(h), 'tester CANDIDATE-9 CANDIDATE_FAIL task=T-11']).code, 0, 'another task');
  // no fix is needed: the way that the merge refusal names
  for (const e of [[bad, back], [bad], [back]]) {
    const alone = (h: string): string[] => [review(h), ...e, `tester T-1 PASS head=${h}`];
    assert.match(approve(true, alone).err, /APPROVE refused: a reviewer's verdict of/, `${e}`);
    assert.equal(approve(true, (h) => [...alone(h), review(h)]).code, 0, `${e}`);
  }
  // only the dev's DONE or a PASS of this commit ends a FAIL
  assert.match(approve(true, (h) => ['tester T-1 FAIL', 'tester T-1 PASS head=1234567', review(h)]).err, needsDone);
  assert.match(approve(true, (h) => ['tester T-1 FAIL', 'tester T-1 PASS', review(h)]).err, needsDone);
  assert.match(approve(true, (h) => ['tester T-1 FAIL', 'rev-gpt T-1 DONE', review(h)]).err, needsDone);
  assert.equal(approve(true, (h) => ['tester T-1 FAIL', `tester T-1 PASS head=${h}`, review(h)]).code, 0);
});

test('a candidate that is built with the setting says so in its record', () => {
  // each program writes the setting into the record: the check of the PASS follows it
  const record = (once: boolean) => both((t, run) => {
    if (once) conf(t, 'test_once on');
    brief(t, 2);
    const r = run('lead', 'candidate', 'CANDIDATE-2', 'T-1', 'T-2');
    return { ...r, record: readFileSync(join(t.repo, '.team/candidates/CANDIDATE-2'), 'latin1') };
  });
  assert.match(record(true).record, /^once=on$/m); assert.doesNotMatch(record(false).record, /^once=/m);
});

test('a candidate from before the setting, with more tasks: the ones that did not fail still go on', () => {
  const r = both((t, run) => {
    const ev = join(t.repo, '.team/events.log');
    for (const k of ['T-3', 'T-4']) { sh(t.repo, t.env, 'git', 'branch', `task/${k}`, 'task/T-1'); appendFileSync(ev, `${D} lead ${k} APPROVE head=${rev(t, `task/${k}`)}\n`); }
    brief(t, 2);
    assert.equal(run('lead', 'candidate', 'CANDIDATE-2', 'T-1', 'T-2', 'T-3', 'T-4').code, 0);
    conf(t, 'test_once on');
    const o = run('lead', 'candidate', 'CANDIDATE-3', '--from', 'CANDIDATE-2', '--without', 'T-2');
    return { ...o, back: / T-2 SENT_BACK from=CANDIDATE-2/.test(log(t)), record: readFileSync(join(t.repo, '.team/candidates/CANDIDATE-3'), 'latin1') };
  });
  assert.equal(r.code, 0, r.err); assert.equal(r.back, true); assert.match(r.record, /^once=on$/m, 'the rebuilt one asks for the results files too');
});

test('a task approved with the setting is tested in its candidate, also when the setting is off by then', () => {
  const r = both((t, run) => {
    const file = join(t.repo, '.team/team.conf'), before = readFileSync(file, 'utf8');
    conf(t, 'test_once on'); const ok = run('lead', 'done', 'lead', 'T-1', 'APPROVE'); writeFileSync(file, before);
    const record = (n: number, ...tasks: string[]): string => {
      brief(t, n);
      const o = run('lead', 'candidate', `CANDIDATE-${n}`, ...tasks); assert.equal(o.code, 0, o.err);
      return readFileSync(join(t.repo, `.team/candidates/CANDIDATE-${n}`), 'latin1');
    };
    const first = record(2, 'T-2', 'T-1'), rebuilt = record(4, '--from', 'CANDIDATE-2', '--without', 'T-2');
    // its checks passed and its brief is reported: only the results file of T-1 is missing
    const dir = join(t.repo, '.team/receipts/CANDIDATE-4'), h = (p: string): string => createHash('sha256').update(readFileSync(join(t.repo, '.team', p))).digest('hex');
    mkdirSync(dir, { recursive: true }); mkdirSync(join(t.repo, '.team/reports'), { recursive: true });
    writeFileSync(join(dir, 'receipt'), `build=${h('candidates/CANDIDATE-4')}\nsha=${/^sha=(.*)$/m.exec(rebuilt)![1]}\nchecks=${h('tasks/CANDIDATE-4.checks')}\nsteps=1\nstep1=0\n`);
    writeFileSync(join(t.repo, '.team/tasks/T-1.md'), `# T-1\n${table(['a'])}`);
    writeFileSync(join(t.repo, '.team/reports/CANDIDATE-4-test.md'), `RESULT: PASS\n${table(['pass'])}`);
    const pass = run('tester', 'done', 'tester', 'CANDIDATE-4', 'PASS');
    const without = record(3, 'T-2');
    // approved again with the setting off: the newest approval decides
    addLog(t, `${D} lead T-1 APPROVE head=${rev(t, 'task/T-1')}\n`);
    return { ok, with: first, rebuilt, pass, without, again: record(5, 'T-1') };
  });
  assert.equal(r.ok.code, 0, r.ok.err); assert.match(r.with, /^once=on$/m); assert.match(r.rebuilt, /^once=on$/m);
  assert.equal(r.pass.code, 1); assert.match(r.pass.err, /T-1 is tested in CANDIDATE-4, and \S* is missing/); assert.doesNotMatch(r.without, /^once=/m);
  assert.doesNotMatch(r.again, /^once=/m, 'the newest approval of T-1 was without the setting');
});

test('a task that was sent back: no text names a test run of the task alone with the setting', () => {
  const sent = (once: boolean, approved = '', failed = true, events = 'lead T-1 SENT_BACK from=CANDIDATE-1') => both((t, run) => {
    conf(t, `seat rev-gpt codex reviewer dev-a${once ? '\ntest_once on' : ''}`);
    const dir = join(t.repo, '.team/reports'); mkdirSync(dir, { recursive: true });
    for (const f of ['T-1-dev.md', 'T-1-contract.md', 'T-1-test.md']) writeFileSync(join(dir, f), table(['pass']));
    writeFileSync(join(t.repo, '.team/tasks/T-1.md'), `# T-1\n${table(['a'])}`);
    addLog(t, `${approved ? `${D} lead T-1 APPROVE head=${rev(t, 'task/T-1')} ${approved}\n` : ''}${failed ? `${D} tester CANDIDATE-1 FAIL\n` : ''}${D} ${events}\n`);
    t.env.MOCK_AGENTS = JSON.stringify({ result: { agents: ['lead', 'dev-a', 'tester', 'rev-gpt'].map((name, i) => ({ name, agent_status: 'idle', pane_id: `w1:p${i + 1}`, workspace_id: 'w1' })) } });
    const calls = (): string => readFileSync(t.env.MOCK_LOG!, 'latin1').replaceAll(t.root, 'ROOT');
    brief(t, 2);
    const refused = run('lead', 'candidate', 'CANDIDATE-2', 'T-1').err;
    Object.assign(t.env, { MOCK_DYNAMIC: '1', SQUAD_MODEL_WAIT: '0', SQUAD_DISPATCH_WAIT: '1', SQUAD_QUEUE_POLL: '1' });
    const dispatch = run('lead', 'dispatch', 'dev-a', 'T-1'), line = /T-1 was sent back[: ][^\n]*?update your report/.exec(calls())?.[0];
    const done = run('dev-a', 'done', 'dev-a', 'T-1', 'DONE'), hint = /This task was sent back from [^\n]*?next candidate/.exec(calls())?.[0];
    return { refused, codes: [dispatch.code, done.code], errs: [dispatch.err, done.err], line, hint };
  });
  const on = sent(true), off = sent(false);
  assert.deepEqual(on.codes, [0, 0], on.errs.join('')); assert.deepEqual(off.codes, [0, 0], off.errs.join(''));
  assert.match(on.refused, /T-1 was sent back to its dev, or failed in a candidate, .*approve it again after its dev's DONE and a new review/);
  assert.match(off.refused, /: dispatch the tester, then the reviewer first/);
  assert.match(sent(false, 'once=on').refused, /T-1 was sent back to its dev, .*approve it again/, 'approved with the setting, which is off now: APPROVE itself asks for the PASS');
  assert.match(on.line ?? '', /if ROOT\/repo\/\.team\/reports\/T-1-test\.md is about CANDIDATE-1, read its rows that are not pass; else, or when each row passed, ask the lead/);
  assert.match(off.line ?? '', /ask the lead what failed/);
  assert.equal(sent(true, '', false).line, 'T-1 was sent back by the lead from CANDIDATE-1, which passed its test: ask the lead which row is wrong, fix it, update your report');
  assert.match(sent(false, '', false).line ?? '', /its candidate CANDIDATE-1 failed/, 'without the setting: as before');
  const rerun = `tester CANDIDATE-1 CANDIDATE_FAIL task=T-1\n${D} tester CANDIDATE-1 PASS`;
  assert.equal(sent(true, '', false, rerun).hint, undefined, 'its candidate passed when it ran again'); assert.match(sent(false, '', false, rerun).hint ?? '', /from CANDIDATE-1: dispatch tester, then rev-gpt/, 'without the setting: as before');
  assert.match(on.hint ?? '', /: dispatch rev-gpt on it before the next candidate/);
  assert.match(off.hint ?? '', /: dispatch tester, then rev-gpt on it before the next candidate/);
});

test('a fix of a task that was sent back: the reviewer has to approve it before the next candidate', () => {
  const build = (...events: string[]) => both((t, run) => {
    conf(t, 'seat rev-gpt codex reviewer dev-a\ntest_once on'); brief(t, 2);
    addLog(t, events.map((e) => `${D} ${e.replace('HEAD', `head=${rev(t, 'task/T-2')}`)}\n`).join(''));
    return run('lead', 'candidate', 'CANDIDATE-2', 'T-2');
  });
  const sent = ['lead T-2 SENT_BACK from=CANDIDATE-1', 'dev-a T-2 DONE'], ok = ['rev-gpt T-2 APPROVE HEAD', 'lead T-2 APPROVE HEAD'], rerun = ['tester CANDIDATE-7 CANDIDATE_FAIL task=T-2', 'tester CANDIDATE-7 PASS'];
  assert.match(build(...sent, 'rev-gpt T-2 CHANGES HEAD', 'lead T-2 APPROVE HEAD').err, /T-2 was sent back from CANDIDATE-1, and no reviewer has approved its commit .*: dispatch the reviewer first/);
  assert.match(build(...sent, 'lead T-2 APPROVE HEAD', ...rerun).err, /T-2 was sent back from CANDIDATE-1, /, 'the send-back from another candidate stays');
  assert.match(build(...sent, 'rev-gpt T-2 CHANGES HEAD', 'lead T-2 APPROVE HEAD', 'tester CANDIDATE-1 PASS').err, /T-2 was sent back from CANDIDATE-1, /, 'a PASS of that candidate ends its FAIL, not the send-back');
  for (const e of [[...sent, ...ok], [...sent, ...ok, ...rerun], rerun, [...sent, ...ok, 'tester CANDIDATE-1 CANDIDATE_FAIL task=T-2', 'tester CANDIDATE-1 PASS']]) { const r = build(...e); assert.equal(r.code, 0, `${e}: ${r.err}`); }
});

test('a value of test_once that is not on or off is refused', () => {
  const r = both((t, run) => { conf(t, 'test_once maybe'); return run('lead', 'candidate', 'CANDIDATE-2', 'T-1'); });
  assert.notEqual(r.code, 0); assert.match(r.err, /'test_once' is on or off/);
});

test('a task sent back from a candidate that passed: that candidate does not merge until the lead approves the task again', () => {
  const back = (built: string, after: 'none' | 'approved' | 'again' | 'twice' | 'passed' | 'fixed') => both((t, run) => {
    brief(t, 2);
    const send = (): void => { const o = run('lead', 'candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1', '--without', 'T-2'); assert.equal(o.code, 0, o.err); };
    const pass = / tester CANDIDATE-1 PASS .*/.exec(log(t))![0], add = (e: string): void => addLog(t, `${D}${e}\n`);
    const ok = (o: Out): void => assert.equal(o.code, 0, o.err);
    // the way that the refusal names; the approval alone is refused
    const approve = (): void => { for (const k of ['T-1', 'T-2']) { assert.match(run('lead', 'done', 'lead', k, 'APPROVE').err, /the dev's DONE after the tester's FAIL or the send-back/); add(` dev-a ${k} DISPATCH round=2`); ok(run('dev-a', 'done', 'dev-a', k, 'DONE')); ok(run('lead', 'done', 'lead', k, 'APPROVE')); } };
    send(); send();
    if (after === 'fixed') for (const k of ['T-1', 'T-2']) sh(t.repo, t.env, 'git', 'update-ref', `refs/heads/task/${k}`, sh(t.repo, t.env, 'git', 'commit-tree', '-p', `task/${k}`, '-m', 'fix', `task/${k}^{tree}`).trim());
    // no fix is needed: the tester's PASS of the present commit ends the send-back, one of another commit does not
    if (after === 'passed') for (const k of ['T-1', 'T-2']) { add(` tester ${k} PASS head=1234567`); assert.equal(run('lead', 'done', 'lead', k, 'APPROVE').code, 1); add(` tester ${k} PASS head=${rev(t, `task/${k}`)}`); ok(run('lead', 'done', 'lead', k, 'APPROVE')); }
    else if (after !== 'none') { if (built !== '') approve(); if (after !== 'twice' && after !== 'fixed') add(pass); }
    if (after === 'again' || after === 'twice' || after === 'fixed') send();
    const sent = (log(t).match(/ T-2 SENT_BACK from=CANDIDATE-1/g) ?? []).length;
    return { ...run(built === '' ? 'dev-a' : after === 'passed' ? '' : 'lead', 'merge', 'CANDIDATE-1'), sent, merged: (log(t).match(/ T-[12] MERGE /g) ?? []).length };
  }, built);
  const on = 'test_once on\n', no = /merge refused: T-1 was sent back to its dev, or failed in a candidate, after the lead's approval\. Build a candidate without it, or with its fix; when it needs no fix, its dev reports DONE again, or the tester passes its commit alone; then it is reviewed again and you approve it again\./;
  const first = back(on, 'none'); assert.match(first.err, no); assert.deepEqual([first.code, first.sent, first.merged], [1, 1, 0]);
  const approved = back(on, 'approved'); assert.deepEqual([approved.code, approved.sent, approved.merged], [0, 1, 2], approved.err);
  const passed = back(on, 'passed'); assert.deepEqual([passed.code, passed.sent, passed.merged], [0, 1, 2], passed.err);
  for (const x of ['again', 'twice'] as const) { const again = back(on, x); assert.match(again.err, no, x); assert.deepEqual([again.code, again.sent, again.merged], [1, 2, 0], x); }
  const fixed = back(on, 'fixed'); assert.deepEqual([fixed.sent, fixed.merged], [1, 0], 'its fix is approved: that candidate does not send it back again');
  const failed = (built: string, id = 'T-2') => both((t, run) => {
    const file = join(t.repo, '.team/events.log'), fail = (): void => appendFileSync(file, `${D} tester CANDIDATE-1 FAIL\n`), sent = (): number => log(t).split(` ${id} SENT_BACK from=CANDIDATE-1`).length - 1;
    for (const f of [file, join(t.repo, '.team/candidates/CANDIDATE-1')]) writeFileSync(f, readFileSync(f, 'latin1').replaceAll('T-2', id), 'latin1');
    if (id !== 'T-2') sh(t.repo, t.env, 'git', 'branch', `task/${id}`, 'task/T-2');
    const send = (): number => { const o = run('lead', 'candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1', '--without', id); assert.equal(o.code, 0, o.err); return sent(); };
    writeFileSync(file, log(t).replace(/.* tester CANDIDATE-1 PASS .*\n/, ''), 'latin1'); // its PASS was refused
    const n = [send()]; fail(); n.push(send()); // the send-back can come before the tester's FAIL
    appendFileSync(file, ['T-1', id].map((k) => `${D} lead ${k} APPROVE head=${rev(t, `task/${k}`)}\n`).join(''));
    n.push(send()); fail(); n.push(send(), send());
    return n;
  }, built);
  assert.deepEqual(failed(on), [1, 1, 1, 2, 2], 'it failed, the same commit is approved again, it fails again');
  assert.deepEqual(failed(on, 'T.1'), [1, 1, 1, 2, 2], 'an ID with a dot is not the task T-1');
  assert.deepEqual(failed(''), [1, 1, 1, 1, 1], 'the same without the setting, as before');
  const off = back('', 'none'); assert.deepEqual([off.code, off.merged], [0, 2], off.err);
  assert.equal(back('', 'again').sent, 1, 'without the setting: once for one candidate, as before');
});

test('a task sent back from another candidate, or named in its FAIL: it is merged and built only after a new approval', () => {
  const go = (fixed: boolean, e = 'lead T-2 SENT_BACK from=CANDIDATE-11', off = false) => both((t, run) => {
    if (off) { addLog(t, `${D} lead T-2 APPROVE head=${rev(t, 'task/T-2')} once=on\n`); writeFileSync(join(t.repo, '.team/team.conf'), readFileSync(join(t.repo, '.team/team.conf'), 'utf8').replace(/^test_once .*\n/m, '')); } // approved with the setting, which is off now
    addLog(t, `${D} ${e.replace('SEEN', `${log(t).split('\n').length - 1}`).replace('HEAD', rev(t, 'task/T-2'))}\n`); brief(t, 2);
    if (/PASS/.test(e)) conf(t, 'seat rev-gpt codex reviewer dev-a');
    const b = run('lead', 'candidate', 'CANDIDATE-2', 'T-2'); if (/PASS/.test(e)) assert.equal(b.code, 0, b.err); if (!fixed) { assert.match(b.err, /T-2 (was sent back to its dev, or failed in a candidate, after the lead's approval: leave it out|has a FAIL after the lead's approval)/); assert.ok(!existsSync(join(t.repo, '.team/candidates/CANDIDATE-2'))); }
    if (fixed) addLog(t, `${D} dev-a T-2 DISPATCH round=2\n${D} dev-a T-2 DONE\n${D} lead T-2 APPROVE head=${rev(t, 'task/T-2')}${/T-2 FAIL/.test(e) ? ' once=on seen=999' : ''}\n`);
    if (fixed) assert.match(run('dev-a', 'merge', 'CANDIDATE-1').err, /merge refused: only lead merges CANDIDATE-1, after a look at each row that the tester left open/);
    return { ...run('lead', 'merge', 'CANDIDATE-1'), merged: (log(t).match(/ T-[12] MERGE /g) ?? []).length };
  }, 'test_once on\n');
  for (const e of ['lead T-2 SENT_BACK from=CANDIDATE-11', 'tester CANDIDATE-11 CANDIDATE_FAIL task=T-2']) { const no = go(false, e); assert.deepEqual([no.code, no.merged], [1, 0], e); assert.match(no.err, /merge refused: T-2 was sent back/); }
  assert.equal(go(false, 'lead T-2 SENT_BACK from=CANDIDATE-11', true).code, 1);
  assert.equal(go(false, `lead T-2 SENT_BACK from=CANDIDATE-11\n${D} dev-a T-2 DONE\n${D} rev-gpt T-2 APPROVE`).code, 1, 'only the approval of the lead ends it');
  // it failed while the lead approved: the approval did not see that line
  for (const e of ['tester CANDIDATE-11 CANDIDATE_FAIL task=T-2', 'tester T-2 FAIL', 'lead T-2 SENT_BACK from=CANDIDATE-11']) { const during = go(false, `${e}\n${D} lead T-2 APPROVE head=HEAD once=on seen=SEEN`); assert.deepEqual([during.code, during.merged], [1, 0], e); }
  const seen = go(true, 'tester T-2 FAIL'); assert.deepEqual([seen.code, seen.merged], [0, 2], seen.err);
  const failed = go(true, 'tester CANDIDATE-11 CANDIDATE_FAIL task=T-2'); assert.deepEqual([failed.code, failed.merged], [0, 2], failed.err);
  const r = go(true), again = go(true, `tester CANDIDATE-11 CANDIDATE_FAIL task=T-2\n${D} tester CANDIDATE-11 PASS`); assert.deepEqual([again.code, again.merged], [0, 2], again.err);
  assert.deepEqual([r.code, r.merged], [0, 2], r.err);
});
