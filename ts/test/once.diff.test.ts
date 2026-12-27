// test_once (ticket 064): each task is tested once, in its candidate. bin/squad and squad-ts on copies of one team: the
// lead's APPROVE without a PASS of the tester, a task that is sent back, and the report of each task at its PASS.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const two = table(['pass', 'pass']);
const tested = (sha: string): string => `Tested: CANDIDATE-1 @ ${sha.slice(0, 12)}`;
const own = (...rows: string[]): string => `\n${[rows[0]!, rows[0]!.replace(/[^|]+/g, '---'), ...rows.slice(1)].map((r) => `| ${r} |\n`).join('')}`; // a table of its own
const below = (why: RegExp | '', cases: Record<string, string>): Record<string, { more: string; why: RegExp | '' }> => Object.fromEntries(Object.entries(cases).map(([k, more]) => [k, { more, why }]));
const row = (n: string) => (r: string): RegExp => new RegExp(`row ${n} of T-2 is ${r} .* one word \\(pass, fail, pending, unavailable or inconclusive\\) in the one Result column of its table; other figures go into a list\\.`), other = row('with no number'), row3 = row('3');

test('the candidate\'s PASS needs a report of each of its tasks for its commit, every row passed', () => {
  // each case: what T-2's report says (undefined: none), whole or below its Tested: line (more: also below the rows 1 and 2, passed), and what the refusal says ('' none)
  const cases: Record<string, { once?: boolean; now?: boolean; brief?: string; report?: (sha: string) => string; body?: string; more?: string; crlf?: true; first?: (sha: string) => string; noResult?: boolean; runs?: string[]; open?: [string, string]; locale?: string; why: RegExp | '' }> = {
    ...below('', {
      'every row passed': '',
      'rows with other labels that passed, and an empty line of the table': `| C1 | pass | x |\n| C2 | pass | x |\n| | | |\n`,
      'Result is the third column, every row passed': own('Row | Requirement | Result', 'C1 | a failed load | pass', '3 | fail text is red | pass'),
      'a Status column before the Result column': own('Row | Status | Result', 'C1 | blocked before | pass'),
      'a line with one pipe is no row': `\n| fail\n| pending\n`,
      'lines of code with their numbers': `\n~~~\n  41 | it(x)\n> 42 | expect(y)\n   3 | pass(z)\n~~~\n`,
    }),
    'the branch\'s name and the whole commit': { report: (s) => `Task: T-2  Tested: \`candidate/CANDIDATE-1 @ ${s}\`\n${two}`, why: '' },
    'no report': { why: /T-2 is tested in CANDIDATE-1, and its report is missing/ },
    'a report of another commit': { report: () => `Tested: CANDIDATE-1 @ 1234567\n${two}`, why: /does not say that it tested this candidate, or names another commit too: test every row on this commit and write the report new, with 'Tested: CANDIDATE-1 @ / },
    'a report of another candidate': { report: (s) => `Tested: CANDIDATE-11 @ ${s.slice(0, 12)}\n${two}`, why: /does not say that it tested this candidate/ },
    'a report of the task alone': { report: (s) => `Tested: task/T-2 @ ${s.slice(0, 12)}\n${two}`, why: /does not say that it tested this candidate/ },
    'a row without a result': { body: table(['pass']), why: /row 2 of T-2 is without a result/ },
    'open rows: the lead is told each of them': { body: table(['pending', 'unavailable', 'pass', 'inconclusive']), why: '', open: ['T-2:1(pending) T-2:2(unavailable) T-2:4(inconclusive)', 'T-2:1,T-2:2,T-2:4'] },
    'open rows in both tasks': { first: (s) => `${tested(s)}\n${table(['pending', 'pass'])}`, body: table(['pass', 'unavailable']), why: '', open: ['T-1:1(pending) T-2:2(unavailable)', 'T-1:1,T-2:2'] },
    'a failed row below a letter that is cut in half (macOS)': { locale: 'en_US.UTF-8', more: `caf\xe9\n| 3 | fail | x |\n`, why: row3('fail') },
    ...below(other('fail'), {
      'a failed row with another label at the end, with no line after it': `| C1 | fail | x |`,
      'a failed row with another label, and a line of dashes right below it': `| C1 | fail | x |\n---\n`,
      'an open row with another label, and a failed one': `| C1 | pending | x |\n| C2 | fail | x |\n`,
      'Result is the third column, a row failed': own('Row | Requirement | Result | Evidence', `C1 | a \\| b | fail | x`),
      'a failed row in a table with no heading, its evidence starts with "Result"': `\n| C1 | fail | Result 16 px |\n`,
      'a table with no pipes at its sides, a row failed': `\nRow | Requirement | Result\n---|---|---\nC1 | wraps | fail\n`,
      'Result is the first column, a row failed': own('Result | Check', 'fail | C1'),
    }),
    'open rows with another label: the lead is told, once for each result': { more: `| C1 | pending | x |\n| C2 | Pending (needs a device) | x |\n| 1.1 | unavailable | x |\n`, why: '', open: ['T-2:other(pending) T-2:other(unavailable)', 'T-2:other,T-2:other'] },
    // a table with a heading has one Result column: any other table refuses, whatever it says
    ...below(other('unknown'), Object.fromEntries(['Row | Requirement | Status;C1 | wraps | fail', 'Suite | Outcome;unit | 12 passed, 1 failed', 'Suite | Failed;unit | 0', 'Row | Result Chrome | Result Safari;C1 | pass | fail', 'Result before | Check | Result after;fail | C1 | pass', 'Result | PASS;Commit | abc'].map((x) => [`no single Result column: ${x}`, own(...x.split(';'))]))),
    'a table right below a command with a pipe': { more: `\ncat x | sort\nResult | Check\n---|---\nfail | C1\n`, why: other('fail') },
    'a heading that is a row, with no row below it': { more: `\n| C2 | pass |\n| C1 | fail |\n|---|---|\n`, why: other('unknown') },
    ...Object.fromEntries(['3 | error', 'C1 | not run', '1.1 | wraps'].map((x) => [`no table, one line: ${x}`, { more: `\n${x} | x\n`, why: x.startsWith('3') ? row3('unknown') : other('unknown') }])),
    'text with pipes': { more: `\n- step 8: 6 failed | 272 passed | 278\n2 failed | 7 passed\n`, why: '' },
    'no table, one line with a label and a result': { more: `\nC1 | fail | x\n`, why: other('fail') },
    ...Object.fromEntries(['pass (2 of 5 failed)', 'passed except Safari', '**pass**, partly'].map((x) => [`a pass with more text: ${x}`, { more: `| 3 | ${x} | x |\n`, why: row3('unknown') }])),
    'no heading, the second cell starts with pass': { more: `\n| C1 | pass criteria shown | fail |\n`, why: other('unknown') },
    'no Result column, a numbered row': { more: own('Row | Requirement | Status', '3 | wraps | pass'), why: row3('unknown') },
    'no heading, the result of a numbered row is the word Result': { more: `\n| 3 | Result | not tested yet |\n`, why: row3('unknown') },
    'no heading: the second cell is the result': { more: `\n| C1 | wraps | fail |\n`, why: other('unknown') },
    'a row with only a text after its empty result': { more: `| | | the check crashed |\n`, why: other('unknown') },
    'a row with no label, its result is another word': { more: `| | not run | x |\n`, why: other('unknown') },
    'a row with a label and no pipe at its start, right below the table': { more: `C1 | fail | x\n`, why: other('fail') },
    'a row with one cell and no pipe at its end': { more: `\n| Result |\n| --- |\n| fail\n`, why: other('fail') },
    'the same, and the heading too': { more: `\n| Result\n| ---\n| fail\n`, why: other('fail') },
    'a row with only its number': { more: `| 3\n`, why: row3('unknown') },
    ...below(other('unknown'), {
      'Result is the third column, a row ends before it': own('Row | Requirement | Result', 'C1 | wraps'),
      'a row whose first cell is empty has no result': own('Area | Row | Result', 'Login | C1 | pass', ' | C2 | '),
      'Result is the first column, a row has none': own('Result | Row', 'pass | C1', ' | C2'),
      'the heading only starts with Result': own('Row | Result on main | Now', 'C1 | pass | fail'),
      'the heading is Result (pass/fail)': own('Row | Result (pass/fail)', 'C1 | error'),
      'Result is the first column, a row has dashes for its result and its label': own('Result | Row | Evidence', '- | - | not tested yet'),
    }),
    ...Object.fromEntries(['error', 'not run', ''].map((x) => [`a row with another label in the table of the rows, its result "${x}"`, { more: `| C1 | ${x} | x |\n`, why: other('unknown') }])),
    'row 0 of the brief has no result, and a row with another label passed': { brief: '# T-2\n## Acceptance\n| 0 | a |\n| 1 | b |\n', body: `${table(['pass'])}| C1 | pass | x |\n`, why: /row 0 of T-2 is without a result/ },
    'the code of a failed test, with a mark below a line': { more: `\n  41|   expect(a).toBe(b)\n    |             ^\n  42|   })\n  43| })\n`, why: '' },
    'an open row in a table with no heading, its evidence starts with "result"': { more: `\n| C1 | pending | result for the owner |\n`, why: '', open: ['T-2:other(pending)', 'T-2:other'] },
    ...below(row3('fail'), {
      'Result is the first column, a numbered row failed and one is open': own('Result | Row | Evidence', 'pending | C1 | x', 'fail | 3 | x'),
      'one more row below an empty line, failed': `\n| 3 | fail | x |\n`,
      'a failed row below a block on one line and a real one': `\n${'```'}cmd${'```'}\n~~~\n# run\n~~~\n| 3 | fail | x |\n`,
    }),
    ...Object.fromEntries(['Failed check', 'Pass criteria'].map((x) => [`the heading is "Result | ${x}", a row failed`, { more: own(`Result | ${x}`, 'fail | C1'), why: other('fail') }])),
    'a stopped run that a row calls inconclusive': { body: table(['pass', 'inconclusive']), runs: ['tester T-2 HEAVY_END rc=124 25m'], why: '', open: ['T-2:2(inconclusive)', 'T-2:2'] },
    'a failed row': { body: table(['fail', 'pass']), why: /row 1 of T-2 is fail .*report FAIL with --task T-2/ },
    'a row twice, passed and failed': { more: `| 1 | fail | x |\n`, why: /row 1 of T-2 is listed 2 times \(pass, fail\)/ },
    'a failed row that the brief does not have (from the contract)': { body: table(['pass', 'pass', 'fail']), why: row3('fail') },
    'a retest written below, now failed': { report: (s) => `Tested: task/T-2 @ 1234567\n${two}\n${tested(s)}\n${table(['pass', 'fail'])}`, why: /T-2-test\.md does not say that it tested this candidate, or names another commit too: .* and no other Tested: line/ },
    ...Object.fromEntries(['Not Tested: CANDIDATE-1 @ SHA', 'Task: T-2 Not Tested: CANDIDATE-1 @ SHA', 'Tested: CANDIDATE-1 @ SHA\nTested: task T-2 @ 1234567', 'Tested: CANDIDATE-1 @ SHA\nTested: commit 1234567', 'Tested: CANDIDATE-1 @ SHA Tested: task/T-2 @ 1234567', 'Tested: CANDIDATE-1 @ SHAX'].map((x) => [`the line is "${x}"`, { report: (s: string) => `${x.replace('SHA', s.slice(0, 12))}\n${two}`, why: /does not say that it tested this candidate, or names another commit too/ }])),
    ...Object.fromEntries(['- Task: T-2 (round 2)  Tested: CANDIDATE-1 @ SHA (T-2 @ 1234567)', '>\t**Tested:** CANDIDATE-1 @ SHA. Not tested: a phone'].map((x) => [`the line is "${x}"`, { report: (s: string) => `${x.replace('SHA', s.slice(0, 12))}\n${two}`, why: '' }])),
    'a failed row above the Tested: line': { report: (s) => `${table(['pass', 'pass', 'fail'])}\n${tested(s)}\n${two}`, why: /row 1 of T-2 is listed 2 times/ },
    'another candidate was tested, and the line of this one is quoted below': { report: (s) => `Tested: CANDIDATE-2 @ 1234567\n${table(['fail', 'pass'])}\n\`\`\`\n${tested(s)}\n${two}\`\`\`\n`, why: /or names another commit too/ },
    'a retest written below, now passed': { report: (s) => `Tested: CANDIDATE-1 @ 1234567\n${table(['pass', 'fail'])}\n${tested(s)}\n${two}`, why: /or names another commit too/ },
    ...Object.fromEntries(['| **3** | fail | x |', '  | 3 | fail | x |', '> | 3. | fail | x |', '3 | fail | x', '| #3 | fail | x |'].map((x) => [`a failed row written as "${x}"`, { more: `${x}\n`, why: row3('fail') }])),
    ...Object.fromEntries(['| **3** | fail | x |', '  | 3 | fail | x |', '> | 3. | fail | x |', '3 | fail | x', '| 3: | FAIL: timeout | x |'].map((x) => [`CRLF, a row written as "${x}"`, { more: `${x}\n`, crlf: true, why: row3(x.includes('FAIL:') ? 'unknown' : 'fail') }])),
    ...Object.fromEntries(['| C1 | fail | x |', '| Row 3 | failed | x |', '| 1.1 | fail | x |'].map((x) => [`a row with another label that failed: "${x}"`, { more: `${x}\n`, why: other('fail') }])),
    'a line of a command with a pipe, and a row 1.1 beside row 11': { brief: `# T-2\n${table(Array(11).fill('a'))}`, body: `${table(Array(11).fill('pass'))}| 1.1 | pass | x |\n\ncat x | sort\n`, why: '' },
    'a partial retest on the same commit, which leaves out a failed row': { report: (s) => `${tested(s)}\n${table(['pass', 'pass', 'fail'])}\nTested: CANDIDATE-1 @ ${s}\n${two}`, why: /row 1 of T-2 is listed 2 times/ },
    ...Object.fromEntries(['## RESULT: FAIL', '- RESULT: FAIL', '> Result: FAIL', '__RESULT: FAIL__', '\tRESULT: FAIL', '1. RESULT: FAIL', '+ RESULT: FAIL', '- [x] Result: FAIL', '- [ ] RESULT: FAIL', 'Retest RESULT: FAIL', 'RESULT: PASS (first RESULT: FAIL)'].map((x) => [`the result is "${x}"`, { report: (s: string) => `RESULT: PASS\n${x}\n${tested(s)}\n${two}`, why: /needs 'RESULT: PASS'/ }])),
    'no result line': { noResult: true, more: '', why: /needs 'RESULT: PASS'/ },
    'a run of a command of its own was stopped': { more: '', runs: ['tester T-2 HEAVY_END rc=124 25m'], why: /a run for T-2 was stopped before it ended, and no run of tester for T-2 passed after it/ },
    'it passed when it ran again': { more: '', runs: ['tester T-2 HEAVY_END rc=124 25m', 'tester T-2 HEAVY_END rc=0 1m'], why: '' },
    'it was stopped before this candidate was built': { more: '', runs: ['tester T-2 HEAVY_END rc=124 25m', 'lead CANDIDATE-1 CANDIDATE sha=a base=b tasks=T-1 T-2'], why: '' },
    'a run of its dev was stopped': { more: '', runs: ['dev-a T-2 HEAVY_END rc=124 25m'], why: '' },
    'the first task has a failed row': { more: '', first: (s) => `${tested(s)}\n${table(['fail', 'pass'])}`, why: /row 1 of T-1 is fail/ },
    'the report of the first task is about another commit': { more: '', first: () => `Tested: CANDIDATE-1 @ 1234567\n${two}`, why: /T-1-test\.md does not say that it tested this candidate/ },
    'every row passed, and the result is FAIL': { report: (s) => `RESULT: FAIL\nTask: T-2  ${tested(s)}\n${two}`, why: /T-2-test\.md needs 'RESULT: PASS'/ },
    'the result line is not filled in': { report: (s) => `RESULT: PASS | FAIL\n${tested(s)}\n${two}`, why: /needs 'RESULT: PASS'/ },
    'the result line is another word': { report: (s) => `RESULT: PASS-WITH-FAILURES\n${tested(s)}\n${two}`, why: /needs 'RESULT: PASS'/ },
    'the result line has a note': { report: (s) => `RESULT: PASS (retest)\n${tested(s)}\n${two}`, why: '' },
    'row numbers with a zero, one failed': { brief: '# T-2\n## Acceptance\n| 01 | a |\n| 02 | b |\n', body: `## Acceptance\n| 01 | fail | x |\n| 02 | pass | x |\n`, why: /row 1 of T-2 is fail/ },
    'the result was FAIL, and is PASS in the retest below': { report: (s) => `**RESULT:** FAIL\n${tested(s)}\n${two}\n**RESULT: PASS**\n${tested(s)}\n${two}`, why: /needs 'RESULT: PASS'/ },
    'the result is FAIL, and a PASS is quoted below': { report: (s) => `RESULT: FAIL\n${tested(s)}\n${two}\n\`\`\`\nRESULT: PASS\n\`\`\`\n`, why: /needs 'RESULT: PASS'/ },
    'the commit is named under a heading, then a bold line, and a failed row under a deeper heading': { report: (s) => `## Result\n${tested(s)}\n${two.replace('## Acceptance', '**Acceptance**')}\n### Rows from the contract\n| 3 | fail | x |\n`, why: row3('fail') },
    'a numbered table of other values: no result, so refused': { more: `\n## Evidence\n| 1 | 3.2 px |\n`, why: /row 1 of T-2 is listed 2 times \(pass, unknown\)/ },
    ...Object.fromEntries(['FAIL: timeout', 'failed.', 'blocked', '3 failed', ''].map((x) => [`a row of the contract with the result "${x}"`, { more: `| 3 | ${x} | x |\n`, why: row3('unknown') }])),
    'a newer run of another candidate below, with every row passed': { body: `stopped\nTested: CANDIDATE-2 @ 1234567\n${two}`, why: /does not say that it tested this candidate/ },
    'a brief without rows': { brief: '# T-2\n', body: table(['pass']), why: /T-2\.md has no acceptance rows/ },
    'a numbered table of the brief under its next heading is no acceptance row, as everywhere in squad': { brief: `# T-2\n${table(['a', 'b'])}\n### Visual\n| 3 | c |\n`, more: '', why: '' },
    'CRLF, with text after the commit': { report: (s) => `${tested(s)} (retest)\r\n${two.replaceAll('\n', '\r\n')}`, why: '' },
    'without the setting no report is asked': { once: false, why: '' },
    'built before the setting came on: no report is asked': { once: false, now: true, why: '' },
    'built with the setting, which is off now: its reports are asked': { now: false, why: /T-2 is tested in CANDIDATE-1, and its report is missing/ },
  };
  for (const [name, c] of Object.entries(cases)) {
    const r = both((t, run) => {
      if (c.now !== undefined) writeFileSync(join(t.repo, '.team/team.conf'), readFileSync(join(t.repo, '.team/team.conf'), 'utf8').replace(/^test_once .*\n/m, '') + (c.now ? 'test_once on\n' : ''));
      const sha = /^sha=(.*)$/m.exec(readFileSync(join(t.repo, '.team/candidates/CANDIDATE-1'), 'latin1'))![1]!, dir = join(t.repo, '.team/reports');
      mkdirSync(dir, { recursive: true });
      for (const k of ['T-1', 'T-2']) writeFileSync(join(t.repo, `.team/tasks/${k}.md`), `# ${k}\n${table(['a', 'b'])}`);
      if (c.brief) writeFileSync(join(t.repo, '.team/tasks/T-2.md'), c.brief);
      writeFileSync(join(dir, 'T-1-test.md'), `RESULT: PASS\nTested: CANDIDATE-1 @ ${sha.slice(0, 7)}\n${two}`);
      const below = c.body ?? (c.more === undefined ? undefined : `${two}${c.more}`), said = c.report?.(sha) ?? (below === undefined ? undefined : `Tested: CANDIDATE-1 @ ${sha.slice(0, 12)}\n${below}`), text = c.crlf ? said?.replaceAll('\n', '\r\n') : said, full = (x: string): string => /result:/i.test(x) || c.noResult ? x : `RESULT: PASS\n${x}`;
      if (text !== undefined) writeFileSync(join(dir, 'T-2-test.md'), full(text), 'latin1');
      if (c.first !== undefined) writeFileSync(join(dir, 'T-1-test.md'), full(c.first(sha)));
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
    return { ...run('lead', 'done', 'lead', 'T-1', 'APPROVE'), illegal: (log(t).match(/ T-1 ILLEGAL_TRANSITION .*/g) ?? []) };
  });
  const needsDone = /the dev's DONE after the tester's FAIL/;
  const review = (h: string): string => `rev-gpt T-1 APPROVE head=${h}`;
  const whole = approve(true, (h) => ['rev-gpt T-1 DISPATCH round=1', review(h)]);
  assert.equal(whole.code, 0); assert.deepEqual(whole.illegal, [], 'the task table allows the way without a PASS');
  assert.equal(approve(true, () => [], false).code, 0, 'no reviewer seat: the review of the lead');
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
  for (const e of [[bad, back], [back, bad], ['tester T-1 FAIL', bad]]) assert.match(approve(true, (h) => [...e, rerun, review(h)]).err, needsDone, `${e}`);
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
  assert.equal(r.code, 0, r.err); assert.equal(r.back, true); assert.match(r.record, /^once=on$/m, 'the rebuilt one asks for the reports too');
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
    // its checks passed and its brief is reported: only the report of T-1 is missing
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
  assert.equal(r.pass.code, 1); assert.match(r.pass.err, /T-1 is tested in CANDIDATE-4, and its report is missing/); assert.doesNotMatch(r.without, /^once=/m);
  assert.doesNotMatch(r.again, /^once=/m, 'the newest approval of T-1 was without the setting');
});

test('a task that was sent back: no text names a test run of the task alone with the setting', () => {
  const sent = (once: boolean, approved = '', failed = true) => both((t, run) => {
    conf(t, `seat rev-gpt codex reviewer dev-a${once ? '\ntest_once on' : ''}`);
    const dir = join(t.repo, '.team/reports'); mkdirSync(dir, { recursive: true });
    for (const f of ['T-1-dev.md', 'T-1-contract.md', 'T-1-test.md']) writeFileSync(join(dir, f), table(['pass']));
    writeFileSync(join(t.repo, '.team/tasks/T-1.md'), `# T-1\n${table(['a'])}`);
    addLog(t, `${approved ? `${D} lead T-1 APPROVE head=${rev(t, 'task/T-1')} ${approved}\n` : ''}${failed ? `${D} tester CANDIDATE-1 FAIL\n` : ''}${D} lead T-1 SENT_BACK from=CANDIDATE-1\n`);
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
  for (const e of [[...sent, ...ok], [...sent, ...ok, ...rerun], rerun]) { const r = build(...e); assert.equal(r.code, 0, `${e}: ${r.err}`); }
});

test('a value of test_once that is not on or off is refused', () => {
  const r = both((t, run) => { conf(t, 'test_once maybe'); return run('lead', 'candidate', 'CANDIDATE-2', 'T-1'); });
  assert.notEqual(r.code, 0); assert.match(r.err, /'test_once' is on or off/);
});

test('a task sent back from a candidate that passed: that candidate does not merge until the lead approves the task again', () => {
  const back = (built: string, after: 'none' | 'approved' | 'again' | 'twice' | 'passed') => both((t, run) => {
    brief(t, 2);
    const send = (): void => { const o = run('lead', 'candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1', '--without', 'T-2'); assert.equal(o.code, 0, o.err); };
    const pass = / tester CANDIDATE-1 PASS .*/.exec(log(t))![0], add = (e: string): void => addLog(t, `${D}${e}\n`);
    const ok = (o: Out): void => assert.equal(o.code, 0, o.err);
    // the way that the refusal names; the approval alone is refused
    const approve = (): void => { for (const k of ['T-1', 'T-2']) { assert.match(run('lead', 'done', 'lead', k, 'APPROVE').err, /the dev's DONE after the tester's FAIL or the send-back/); add(` dev-a ${k} DISPATCH round=2`); ok(run('dev-a', 'done', 'dev-a', k, 'DONE')); ok(run('lead', 'done', 'lead', k, 'APPROVE')); } };
    send(); send();
    // no fix is needed: the tester's PASS of the present commit ends the send-back, one of another commit does not
    if (after === 'passed') for (const k of ['T-1', 'T-2']) { add(` tester ${k} PASS head=1234567`); assert.equal(run('lead', 'done', 'lead', k, 'APPROVE').code, 1); add(` tester ${k} PASS head=${rev(t, `task/${k}`)}`); ok(run('lead', 'done', 'lead', k, 'APPROVE')); }
    else if (after !== 'none') { if (built !== '') approve(); if (after !== 'twice') add(pass); }
    if (after === 'again' || after === 'twice') send();
    const sent = (log(t).match(/ T-2 SENT_BACK from=CANDIDATE-1/g) ?? []).length;
    return { ...run(built === '' ? 'dev-a' : after === 'passed' ? '' : 'lead', 'merge', 'CANDIDATE-1'), sent, merged: (log(t).match(/ T-[12] MERGE /g) ?? []).length };
  }, built);
  const on = 'test_once on\n', no = /merge refused: T-1 was sent back to its dev, or failed in a candidate, after the lead's approval\. Build a candidate without it, or with its fix; when it needs no fix, its dev reports DONE again, or the tester passes its commit alone; then it is reviewed again and you approve it again\./;
  const first = back(on, 'none'); assert.match(first.err, no); assert.deepEqual([first.code, first.sent, first.merged], [1, 1, 0]);
  const approved = back(on, 'approved'); assert.deepEqual([approved.code, approved.sent, approved.merged], [0, 1, 2], approved.err);
  const passed = back(on, 'passed'); assert.deepEqual([passed.code, passed.sent, passed.merged], [0, 1, 2], passed.err);
  for (const x of ['again', 'twice'] as const) { const again = back(on, x); assert.match(again.err, no, x); assert.deepEqual([again.code, again.sent, again.merged], [1, 2, 0], x); }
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
    addLog(t, `${D} ${e}\n`); brief(t, 2);
    if (/PASS/.test(e)) conf(t, 'seat rev-gpt codex reviewer dev-a');
    const b = run('lead', 'candidate', 'CANDIDATE-2', 'T-2'); if (/PASS/.test(e)) assert.equal(b.code, 0, b.err); if (!fixed) { assert.match(b.err, /T-2 was sent back to its dev, or failed in a candidate, after the lead's approval: leave it out/); assert.ok(!existsSync(join(t.repo, '.team/candidates/CANDIDATE-2'))); }
    if (fixed) addLog(t, `${D} dev-a T-2 DISPATCH round=2\n${D} dev-a T-2 DONE\n${D} lead T-2 APPROVE head=${rev(t, 'task/T-2')}\n`);
    if (fixed) assert.match(run('dev-a', 'merge', 'CANDIDATE-1').err, /merge refused: only lead merges CANDIDATE-1, after a look at each row that the tester left open/);
    return { ...run('lead', 'merge', 'CANDIDATE-1'), merged: (log(t).match(/ T-[12] MERGE /g) ?? []).length };
  }, 'test_once on\n');
  for (const e of ['lead T-2 SENT_BACK from=CANDIDATE-11', 'tester CANDIDATE-11 CANDIDATE_FAIL task=T-2']) { const no = go(false, e); assert.deepEqual([no.code, no.merged], [1, 0], e); assert.match(no.err, /merge refused: T-2 was sent back/); }
  assert.equal(go(false, 'lead T-2 SENT_BACK from=CANDIDATE-11', true).code, 1);
  assert.equal(go(false, `lead T-2 SENT_BACK from=CANDIDATE-11\n${D} dev-a T-2 DONE\n${D} rev-gpt T-2 APPROVE`).code, 1, 'only the approval of the lead ends it');
  const r = go(true), again = go(true, `tester CANDIDATE-11 CANDIDATE_FAIL task=T-2\n${D} tester CANDIDATE-11 PASS`); assert.deepEqual([again.code, again.merged], [0, 2], again.err);
  assert.deepEqual([r.code, r.merged], [0, 2], r.err);
});
