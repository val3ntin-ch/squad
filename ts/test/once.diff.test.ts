// test_once (ticket 064): each task is tested once, in its candidate. bin/squad and squad-ts on copies of one team: the
// lead's APPROVE without a PASS of the tester, a candidate of at most 2 tasks, and the report of each task at its PASS.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

test('the candidate\'s PASS needs a report of each of its tasks for its commit, every row passed', () => {
  // each case: what T-2's report says (undefined: none), and what the refusal says ('' none)
  const cases: Record<string, { once?: boolean; now?: boolean; brief?: string; report?: (sha: string) => string; first?: (sha: string) => string; noResult?: boolean; runs?: string[]; open?: [string, string]; locale?: string; why: RegExp | '' }> = {
    'every row passed': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: '' },
    'the branch\'s name and the whole commit': { report: (s) => `Task: T-2  Tested: \`candidate/CANDIDATE-1 @ ${s}\`\n${table(['pass', 'pass'])}`, why: '' },
    'no report': { why: /T-2 is tested in CANDIDATE-1, and its report is missing/ },
    'a report of another commit': { report: () => `Tested: CANDIDATE-1 @ 1234567\n${table(['pass', 'pass'])}`, why: /does not say that it tested this candidate: test every row on this commit and write the report new, with the line 'Tested: CANDIDATE-1 @ / },
    'a report of another candidate': { report: (s) => `Tested: CANDIDATE-11 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /does not say that it tested this candidate/ },
    'a report of the task alone': { report: (s) => `Tested: task/T-2 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /does not say that it tested this candidate/ },
    'a row without a result': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass'])}`, why: /row 2 of T-2 is without a result/ },
    'open rows: the lead is told each of them': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pending', 'unavailable', 'pass', 'inconclusive'])}`, why: '', open: ['T-2:1(pending) T-2:2(unavailable) T-2:4(inconclusive)', 'T-2:1,T-2:2,T-2:4'] },
    'open rows in both tasks': { first: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pending', 'pass'])}`, report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'unavailable'])}`, why: '', open: ['T-1:1(pending) T-2:2(unavailable)', 'T-1:1,T-2:2'] },
    'the heading of a table of numbers says Failed': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n| Suite | Failed | Passed |\n|---|:-:|---|\n| unit | 0 | 12 |\n`, why: '' },
    'a failed row below a letter that is cut in half (macOS)': { locale: 'en_US.UTF-8', report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}caf\xe9\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a failed row with another label at the end, with no line after it': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | fail | x |`, why: /row with no number of T-2 is fail/ },
    'a failed row with another label, and a line of dashes right below it': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | fail | x |\n---\n`, why: /row with no number of T-2 is fail/ },
    'the same as the only row of its table': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n| C1 | fail | x |\n---\n`, why: /row with no number of T-2 is fail/ },
    'a failed row with another label above a row of dashes': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | fail | x |\n| - | - | - |\n`, why: /row with no number of T-2 is fail/ },
    'open rows with another label: the lead is told, once for each result': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | pending | x |\n| C2 | Pending (needs a device) | x |\n| 1.1 | unavailable | x |\n`, why: '', open: ['T-2:other(pending) T-2:other(unavailable)', 'T-2:other,T-2:other'] },
    'an open row with another label, and a failed one': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | pending | x |\n| C2 | fail | x |\n`, why: /row with no number of T-2 is fail/ },
    'a blocked row with another label': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | blocked | x |\n`, why: /row with no number of T-2 is unknown/ },
    'a table whose heading says Pending': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n| Suite | Pending |\n|---|---|\n| unit | 0 |\n`, why: '' },
    'a row with another label in the table of the rows, its result "error"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | error | x |\n`, why: /row with no number of T-2 is unknown/ },
    'a row with another label in the table of the rows, its result "3 failed"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | 3 failed | x |\n`, why: /row with no number of T-2 is unknown/ },
    'a row with another label in the table of the rows, its result "not passed"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | not passed | x |\n`, why: /row with no number of T-2 is unknown/ },
    'a row with another label in the table of the rows, its result "not run"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | not run | x |\n`, why: /row with no number of T-2 is unknown/ },
    'a row with another label in the table of the rows, its result ""': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 |  | x |\n`, why: /row with no number of T-2 is unknown/ },
    'the same in a table of its own with a Result column': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n| Row | Result |\n|---|---|\n| C1 | error |\n`, why: /row with no number of T-2 is unknown/ },
    'rows with other labels that passed, and a line of the table with no label': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | pass | x |\n| C2 | pass | x |\n| | more about C2 | |\n`, why: '' },
    'row 0 of the brief has no result, and a row with another label passed': { brief: '# T-2\n## Acceptance\n| 0 | a |\n| 1 | b |\n', report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass'])}| C1 | pass | x |\n`, why: /row 0 of T-2 is without a result/ },
    'row 0 is there twice': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 0 | pass | x |\n| 0 | pass | x |\n`, why: /row 0 of T-2 is listed 2 times/ },
    'a line with one pipe is no row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| fail\n| pending\n`, why: '' },
    'lines of code with their numbers': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n~~~\n  41 | it(x)\n> 42 | expect(y)\n   3 | pass(z)\n~~~\n`, why: '' },
    'an open row and a failed one': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pending', 'fail'])}`, why: /row 2 of T-2 is fail/ },
    'an open row that is there twice': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pending', 'pass'])}| 1 | pass | x |\n`, why: /row 1 of T-2 is listed 2 times/ },
    'a stopped run that a row calls inconclusive': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'inconclusive'])}`, runs: ['tester T-2 HEAVY_END rc=124 25m'], why: '', open: ['T-2:2(inconclusive)', 'T-2:2'] },
    'a failed row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['fail', 'pass'])}`, why: /row 1 of T-2 is fail .*report FAIL with --task T-2/ },
    'a row twice, passed and failed': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 1 | fail | x |\n`, why: /row 1 of T-2 is listed 2 times \(pass, fail\)/ },
    'a failed row that the brief does not have (from the contract)': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass', 'fail'])}`, why: /row 3 of T-2 is fail/ },
    'a retest written below, now failed': { report: (s) => `Tested: task/T-2 @ 1234567\n${table(['pass', 'pass'])}\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'fail'])}`, why: /row 2 of T-2 is fail/ },
    'a retest written below, now passed': { report: (s) => `Tested: CANDIDATE-1 @ 1234567\n${table(['pass', 'fail'])}\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: '' },
    'a failed row written as "| **3** | fail | x |"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| **3** | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a failed row written as "  | 3 | fail | x |"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}  | 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a failed row written as "> | 3. | fail | x |"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}> | 3. | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a failed row written as "3 | fail | x"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}3 | fail | x\n`, why: /row 3 of T-2 is fail/ },
    'a failed row written as "| #3 | fail | x |"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| #3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'CRLF, a row written as "| **3** | fail | x |"': { report: (s) => (`Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| **3** | fail | x |\n`).replaceAll('\n', '\r\n'), why: /row 3 of T-2 is fail/ },
    'CRLF, a row written as "  | 3 | fail | x |"': { report: (s) => (`Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}  | 3 | fail | x |\n`).replaceAll('\n', '\r\n'), why: /row 3 of T-2 is fail/ },
    'CRLF, a row written as "> | 3. | fail | x |"': { report: (s) => (`Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}> | 3. | fail | x |\n`).replaceAll('\n', '\r\n'), why: /row 3 of T-2 is fail/ },
    'CRLF, a row written as "3 | fail | x"': { report: (s) => (`Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}3 | fail | x\n`).replaceAll('\n', '\r\n'), why: /row 3 of T-2 is fail/ },
    'CRLF, a row written as "| 3: | FAIL: timeout | x |"': { report: (s) => (`Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 3: | FAIL: timeout | x |\n`).replaceAll('\n', '\r\n'), why: /row 3 of T-2 is unknown/ },
    'a row with another label that failed: "| C1 | fail | x |"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| C1 | fail | x |\n`, why: /row with no number of T-2 is fail/ },
    'a row with another label that failed: "| Row 3 | failed | x |"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| Row 3 | failed | x |\n`, why: /row with no number of T-2 is fail/ },
    'a row with another label that failed: "| 1.1 | fail | x |"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 1.1 | fail | x |\n`, why: /row with no number of T-2 is fail/ },
    'other tables, and a row 1.1 beside row 11': { brief: `# T-2\n${table(Array(11).fill('a'))}`, report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(Array(11).fill('pass'))}| 1.1 | pass | x |\n\n| Check | Failures |\n|---|---|\n| unit | 0 failed |\ncat x | fail\n`, why: '' },
    'a table of dates is no row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n| 2026-01-02 | run |\n10:32 | run\n`, why: '' },
    'a partial retest on the same commit, which leaves out a failed row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass', 'fail'])}\nTested: CANDIDATE-1 @ ${s}\n${table(['pass', 'pass'])}`, why: /row 1 of T-2 is listed 2 times/ },
    'the result is "## RESULT: FAIL"': { report: (s) => `RESULT: PASS\n## RESULT: FAIL\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /is not 'RESULT: PASS'/ },
    'the result is "- RESULT: FAIL"': { report: (s) => `RESULT: PASS\n- RESULT: FAIL\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /is not 'RESULT: PASS'/ },
    'the result is "> Result: FAIL"': { report: (s) => `RESULT: PASS\n> Result: FAIL\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /is not 'RESULT: PASS'/ },
    'the result is "__RESULT: FAIL__"': { report: (s) => `RESULT: PASS\n__RESULT: FAIL__\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /is not 'RESULT: PASS'/ },
    'no result line': { noResult: true, report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /is not 'RESULT: PASS'/ },
    'a run of a command of its own was stopped': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, runs: ['tester T-2 HEAVY_END rc=124 25m'], why: /a run for T-2 was stopped before it ended, and no run of tester for T-2 passed after it/ },
    'it passed when it ran again': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, runs: ['tester T-2 HEAVY_END rc=124 25m', 'tester T-2 HEAVY_END rc=0 1m'], why: '' },
    'it was stopped before this candidate was built': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, runs: ['tester T-2 HEAVY_END rc=124 25m', 'lead CANDIDATE-1 CANDIDATE sha=a base=b tasks=T-1 T-2'], why: '' },
    'a run of its dev was stopped': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, runs: ['dev-a T-2 HEAVY_END rc=124 25m'], why: '' },
    'the first task has a failed row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, first: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['fail', 'pass'])}`, why: /row 1 of T-1 is fail/ },
    'the report of the first task is about another commit': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, first: () => `Tested: CANDIDATE-1 @ 1234567\n${table(['pass', 'pass'])}`, why: /T-1-test\.md does not say that it tested this candidate/ },
    'every row passed, and the result is FAIL': { report: (s) => `RESULT: FAIL\nTask: T-2  Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /the last RESULT line of .*T-2-test\.md is not 'RESULT: PASS'/ },
    'the result line is not filled in': { report: (s) => `RESULT: PASS | FAIL\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /is not 'RESULT: PASS'/ },
    'the result line is another word': { report: (s) => `RESULT: PASS-WITH-FAILURES\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: /is not 'RESULT: PASS'/ },
    'the result line has a note': { report: (s) => `RESULT: PASS (retest)\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: '' },
    'a title with the word, and a failed row under a deeper heading': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n# T-2 acceptance test\n${table(['pass', 'pass'])}\n### More\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'row numbers with a zero, one failed': { brief: '# T-2\n## Acceptance\n| 01 | a |\n| 02 | b |\n', report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n## Acceptance\n| 01 | fail | x |\n| 02 | pass | x |\n`, why: /row 1 of T-2 is fail/ },
    'the result was FAIL, and is PASS in the retest below': { report: (s) => `**RESULT:** FAIL\nTested: CANDIDATE-1 @ 1234567\n${table(['pass', 'fail'])}\n**RESULT: PASS**\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: '' },
    'the commit is named under a heading, then a bold line, and a failed row under a deeper heading': { report: (s) => `## Result\nTested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass']).replace('## Acceptance', '**Acceptance**')}\n### Rows from the contract\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'no heading, a bold line, and a failed row under a heading below it': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass']).replace('## Acceptance', '**Acceptance**')}\n### Rows from the contract\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a numbered table of other values: no result, so refused': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n## Evidence\n| 1 | 3.2 px |\n`, why: /row 1 of T-2 is listed 2 times \(pass, unknown\)/ },
    'a row of the contract with the result "FAIL: timeout"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 3 | FAIL: timeout | x |\n`, why: /row 3 of T-2 is unknown/ },
    'a row of the contract with the result "failed."': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 3 | failed. | x |\n`, why: /row 3 of T-2 is unknown/ },
    'a row of the contract with the result "blocked"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 3 | blocked | x |\n`, why: /row 3 of T-2 is unknown/ },
    'a row of the contract with the result "3 failed"': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 3 | 3 failed | x |\n`, why: /row 3 of T-2 is unknown/ },
    'a row of the contract with the result ""': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}| 3 |  | x |\n`, why: /row 3 of T-2 is unknown/ },
    'row 1 passed, and failed in a second table': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n## Retest\n| 1 | failed, regression |\n`, why: /row 1 of T-2 is listed 2 times/ },
    'a failed row in a table with no heading at all': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n## Notes\n| 3 | failed | x |\n`, why: /row 3 of T-2 is fail/ },
    'a newer run of another candidate below, with every row passed': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\nstopped\nTested: CANDIDATE-2 @ 1234567\n${table(['pass', 'pass'])}`, why: /does not say that it tested this candidate/ },
    'a brief without rows': { brief: '# T-2\n', report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass'])}`, why: /T-2\.md has no acceptance rows/ },
    'a second table below, with a failed row': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n## Acceptance of the contract rows\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'the same with no line between': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}## Acceptance\n\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'one more row below an empty line, failed': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'one more row under a deeper heading of the section, failed': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n### Rows from the contract\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'the section starts with a bold line, one more row under a heading below it': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n## Result\n${table(['pass', 'pass']).replace('## Acceptance', '**Acceptance**')}\n### More\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a numbered table of the brief under its next heading is no acceptance row, as everywhere in squad': { brief: `# T-2\n${table(['a', 'b'])}\n### Visual\n| 3 | c |\n`, report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}`, why: '' },
    'a failed row below a comment in a code block': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n${'```'}sh\n# run the suite\n${'```'}\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a failed row below a code block in a longer one': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n${'````'}\n${'```'}sh\n# run\n${'```'}\n# more\n${'````'}\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a failed row below a block on one line and a real one': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n${'```'}cmd${'```'}\n~~~\n# run\n~~~\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'a failed row below a line that starts with # and is no heading': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)}\n${table(['pass', 'pass'])}\n#123 is open\n| 3 | fail | x |\n`, why: /row 3 of T-2 is fail/ },
    'CRLF, with text after the commit': { report: (s) => `Tested: CANDIDATE-1 @ ${s.slice(0, 12)} (retest)\r\n${table(['pass', 'pass']).replaceAll('\n', '\r\n')}`, why: '' },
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
      writeFileSync(join(dir, 'T-1-test.md'), `RESULT: PASS\nTested: CANDIDATE-1 @ ${sha.slice(0, 7)}\n${table(['pass', 'pass'])}`);
      const text = c.report?.(sha), full = (x: string): string => /result:/i.test(x) || c.noResult ? x : `RESULT: PASS\n${x}`;
      if (text !== undefined) writeFileSync(join(dir, 'T-2-test.md'), full(text), 'latin1');
      if (c.first !== undefined) writeFileSync(join(dir, 'T-1-test.md'), full(c.first(sha)));
      writeFileSync(join(dir, 'CANDIDATE-1-test.md'), `RESULT: PASS\n${table(['pass', 'pass', 'pass'])}`);
      if (c.runs) appendFileSync(join(t.repo, '.team/events.log'), c.runs.map((e) => `${D} ${e}\n`).join(''));
      if (c.locale) t.env.LC_ALL = c.locale;
      const o = run('tester', 'done', 'tester', 'CANDIDATE-1', 'PASS');
      if (name === 'every row passed') { // the record with once=on is one that squad merge takes
        const m = run('lead', 'merge', 'CANDIDATE-1'); assert.equal(m.code, 0, m.err);
        assert.equal(sh(t.repo, t.env, 'git', 'rev-parse', 'team/integration'), sha); assert.equal((log(t).match(/ T-[12] MERGE /g) ?? []).length, 2);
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
    const head = sh(t.repo, t.env, 'git', 'rev-parse', 'task/T-1');
    appendFileSync(join(t.repo, '.team/events.log'), ['dev-a T-1 DISPATCH round=1', 'dev-a T-1 DONE', ...events(head)].map((e) => `${D} ${e}\n`).join(''));
    return { ...run('lead', 'done', 'lead', 'T-1', 'APPROVE'), illegal: (log(t).match(/ T-1 ILLEGAL_TRANSITION .*/g) ?? []) };
  });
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
  for (const e of [bad, back]) for (const seat of [true, false]) assert.match(approve(true, (h) => [review(h), e], seat).err, /the dev's DONE after the tester's FAIL/, `${e} ${seat}`);
  assert.match(approve(true, (h) => [review(h), bad, 'dev-a T-1 DONE']).err, /a reviewer's verdict of /);
  assert.equal(approve(true, (h) => [bad, 'dev-a T-1 DONE', review(h), back]).code, 0, 'the SENT_BACK of a candidate that the dev has answered already');
  assert.match(approve(true, (h) => [bad, 'dev-a T-1 DONE', review(h), 'lead T-1 SENT_BACK from=CANDIDATE-10']).err, /the dev's DONE after the tester's FAIL/);
  for (const e of [bad, back]) assert.match(approve(true, (h) => [review(h), e, 'dev-a T-1 DONE', review(h), 'tester CANDIDATE-9 PASS', back]).err, /the dev's DONE after the tester's FAIL/, `${e}: sent back again from that candidate, which passed when it ran again`);
  assert.match(approve(true, (h) => [review(h), back, 'dev-a T-1 DONE', review(h), back]).err, /the dev's DONE after the tester's FAIL/, 'sent back twice from one candidate');
  assert.equal(approve(true, (h) => [review(h), 'tester CANDIDATE-9 CANDIDATE_FAIL task=T-11']).code, 0, 'another task');
  // only the dev's DONE or a PASS of this commit ends a FAIL
  assert.match(approve(true, (h) => ['tester T-1 FAIL', 'tester T-1 PASS head=1234567', review(h)]).err, /the dev's DONE after the tester's FAIL/);
  assert.match(approve(true, (h) => ['tester T-1 FAIL', 'tester T-1 PASS', review(h)]).err, /the dev's DONE after the tester's FAIL/);
  assert.match(approve(true, (h) => ['tester T-1 FAIL', 'rev-gpt T-1 DONE', review(h)]).err, /the dev's DONE after the tester's FAIL/);
  assert.equal(approve(true, (h) => ['tester T-1 FAIL', `tester T-1 PASS head=${h}`, review(h)]).code, 0);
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
  // three tasks that were approved with the setting, which is off by now
  const later = both((t, run) => {
    sh(t.repo, t.env, 'git', 'branch', 'task/T-3', 'task/T-1');
    for (const k of ['T-1', 'T-2', 'T-3']) appendFileSync(join(t.repo, '.team/events.log'), `${D} lead ${k} APPROVE head=${sh(t.repo, t.env, 'git', 'rev-parse', `task/${k}`)} once=on\n`);
    return run('lead', 'candidate', 'CANDIDATE-2', 'T-1', 'T-2', 'T-3');
  });
  assert.equal(later.code, 1); assert.match(later.err, /a candidate has at most 2 tasks/);
  // each program writes the setting into the record: the check of the PASS follows it
  const record = (once: boolean) => both((t, run) => {
    if (once) conf(t, 'test_once on');
    writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.md'), `# CANDIDATE-2\n${table(['a'])}`); writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.checks'), 'true\n');
    const r = run('lead', 'candidate', 'CANDIDATE-2', 'T-1', 'T-2');
    return { ...r, record: readFileSync(join(t.repo, '.team/candidates/CANDIDATE-2'), 'latin1') };
  });
  assert.match(record(true).record, /^once=on$/m); assert.doesNotMatch(record(false).record, /^once=/m);
});

test('a candidate from before the setting, with more tasks: the ones that did not fail still go on', () => {
  const r = both((t, run) => {
    const ev = join(t.repo, '.team/events.log');
    for (const k of ['T-3', 'T-4']) { sh(t.repo, t.env, 'git', 'branch', `task/${k}`, 'task/T-1'); appendFileSync(ev, `${D} lead ${k} APPROVE head=${sh(t.repo, t.env, 'git', 'rev-parse', `task/${k}`)}\n`); }
    writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.md'), `# CANDIDATE-2\n${table(['a'])}`); writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.checks'), 'true\n');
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
      writeFileSync(join(t.repo, `.team/tasks/CANDIDATE-${n}.md`), `# CANDIDATE-${n}\n${table(['a'])}`); writeFileSync(join(t.repo, `.team/tasks/CANDIDATE-${n}.checks`), 'true\n');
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
    appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-1 APPROVE head=${sh(t.repo, t.env, 'git', 'rev-parse', 'task/T-1')}\n`);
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
    appendFileSync(join(t.repo, '.team/events.log'), `${approved ? `${D} lead T-1 APPROVE head=${sh(t.repo, t.env, 'git', 'rev-parse', 'task/T-1')} ${approved}\n` : ''}${failed ? `${D} tester CANDIDATE-1 FAIL\n` : ''}${D} lead T-1 SENT_BACK from=CANDIDATE-1\n`);
    t.env.MOCK_AGENTS = JSON.stringify({ result: { agents: ['lead', 'dev-a', 'tester', 'rev-gpt'].map((name, i) => ({ name, agent_status: 'idle', pane_id: `w1:p${i + 1}`, workspace_id: 'w1' })) } });
    const calls = (): string => readFileSync(t.env.MOCK_LOG!, 'latin1').replaceAll(t.root, 'ROOT');
    writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.md'), `# CANDIDATE-2\n${table(['a'])}`); writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.checks'), 'true\n');
    const refused = run('lead', 'candidate', 'CANDIDATE-2', 'T-1').err;
    Object.assign(t.env, { MOCK_DYNAMIC: '1', SQUAD_MODEL_WAIT: '0', SQUAD_DISPATCH_WAIT: '1', SQUAD_QUEUE_POLL: '1' });
    const dispatch = run('lead', 'dispatch', 'dev-a', 'T-1'), line = /T-1 was sent back[: ][^\n]*?update your report/.exec(calls())?.[0];
    const done = run('dev-a', 'done', 'dev-a', 'T-1', 'DONE'), hint = /This task was sent back from [^\n]*?next candidate/.exec(calls())?.[0];
    return { refused, codes: [dispatch.code, done.code], errs: [dispatch.err, done.err], line, hint };
  });
  const on = sent(true), off = sent(false);
  assert.deepEqual(on.codes, [0, 0], on.errs.join('')); assert.deepEqual(off.codes, [0, 0], off.errs.join(''));
  assert.match(on.refused, /T-1 was sent back from CANDIDATE-1, .*: dispatch the reviewer first/);
  assert.match(off.refused, /: dispatch the tester, then the reviewer first/);
  assert.match(sent(false, 'once=on').refused, /: dispatch the tester, then the reviewer first/, 'approved with the setting, which is off now: APPROVE asks for a PASS');
  assert.match(on.line ?? '', /if ROOT\/repo\/\.team\/reports\/T-1-test\.md is about CANDIDATE-1, read its rows that are not pass; else, or when each row passed, ask the lead/);
  assert.match(off.line ?? '', /ask the lead what failed/);
  assert.equal(sent(true, '', false).line, 'T-1 was sent back by the lead from CANDIDATE-1, which passed its test: ask the lead which row is wrong, fix it, update your report');
  assert.match(sent(false, '', false).line ?? '', /its candidate CANDIDATE-1 failed/, 'without the setting: as before');
  assert.match(on.hint ?? '', /: dispatch rev-gpt on it before the next candidate/);
  assert.match(off.hint ?? '', /: dispatch tester, then rev-gpt on it before the next candidate/);
});

test('the role files of a team follow its test_once: on, off, and off when the line is missing', () => {
  // the program with a role file that has a section for each setting
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-home-'))), root = join(BASH, '../..');
  try {
    mkdirSync(join(home, 'ts/dist'), { recursive: true });
    for (const d of ['bin', 'templates', 'presets']) cpSync(join(root, d), join(home, d), { recursive: true });
    cpSync(TS, join(home, 'ts/dist/squad-ts.mjs'));
    appendFileSync(join(home, 'templates/roles/tester.md'), '<!-- test_once:on -->\nONCE-ON\n<!-- /test_once:on -->\n<!-- test_once:off -->\nONCE-OFF\n<!-- /test_once:off -->\n');
    for (const [line, want] of [['test_once on', ['ONCE-ON']], ['test_once off', ['ONCE-OFF']], ['', ['ONCE-OFF']]] as const) for (const prog of ['bash', 'ts']) {
      const t = prog === 'ts' ? tsTeam(team()) : team();
      try {
        conf(t, line);
        const r = spawnSync(prog === 'ts' ? process.execPath : 'bash', [join(home, prog === 'ts' ? 'ts/dist/squad-ts.mjs' : 'bin/squad'), '_render'], { cwd: t.repo, env: t.env, encoding: 'latin1', timeout: 60_000 });
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(readFileSync(join(t.repo, '.team/roles/tester.md'), 'latin1').match(/ONCE-\w+/g), want, `${prog}: '${line}'`);
      } finally { rmSync(t.root, { recursive: true, force: true }); }
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a value of test_once that is not on or off is refused', () => {
  const r = both((t, run) => { conf(t, 'test_once maybe'); return run('lead', 'candidate', 'CANDIDATE-2', 'T-1'); });
  assert.notEqual(r.code, 0); assert.match(r.err, /'test_once' is on or off/);
});

test('a task sent back from a candidate that passed: that candidate does not merge until the lead approves the task again', () => {
  const back = (built: string, after: 'none' | 'approved' | 'again' | 'twice') => both((t, run) => {
    writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.md'), `# CANDIDATE-2\n${table(['a'])}`); writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.checks'), 'true\n');
    const send = (): void => { const o = run('lead', 'candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-1', '--without', 'T-2'); assert.equal(o.code, 0, o.err); };
    const pass = / tester CANDIDATE-1 PASS .*/.exec(log(t))![0], add = (e: string): void => appendFileSync(join(t.repo, '.team/events.log'), `${D}${e}\n`);
    const ok = (o: Out): void => assert.equal(o.code, 0, o.err);
    // the way that the refusal names; the approval alone is refused
    const approve = (): void => { for (const k of ['T-1', 'T-2']) { assert.match(run('lead', 'done', 'lead', k, 'APPROVE').err, /the dev's DONE after the tester's FAIL or the send-back/); add(` dev-a ${k} DISPATCH round=2`); ok(run('dev-a', 'done', 'dev-a', k, 'DONE')); ok(run('lead', 'done', 'lead', k, 'APPROVE')); } };
    send(); send();
    if (after !== 'none') { if (built !== '') approve(); if (after !== 'twice') add(pass); }
    if (after === 'again' || after === 'twice') send();
    const sent = (log(t).match(/ T-2 SENT_BACK from=CANDIDATE-1/g) ?? []).length;
    return { ...run('lead', 'merge', 'CANDIDATE-1'), sent, merged: (log(t).match(/ T-[12] MERGE /g) ?? []).length };
  }, built);
  const on = 'test_once on\n', no = /merge refused: T-1 was sent back to its dev from CANDIDATE-1\. Build a candidate without it, or with its fix; when it needs no fix, its dev reports DONE again, then it is reviewed and you approve it again\./;
  const first = back(on, 'none'); assert.match(first.err, no); assert.deepEqual([first.code, first.sent, first.merged], [1, 1, 0]);
  const approved = back(on, 'approved'); assert.deepEqual([approved.code, approved.sent, approved.merged], [0, 1, 2], approved.err);
  for (const x of ['again', 'twice'] as const) { const again = back(on, x); assert.match(again.err, no, x); assert.deepEqual([again.code, again.sent, again.merged], [1, 2, 0], x); }
  const off = back('', 'none'); assert.deepEqual([off.code, off.merged], [0, 2], off.err);
  assert.equal(back('', 'again').sent, 1, 'without the setting: once for one candidate, as before');
});

test('a task sent back from another candidate, now fixed: this one merges', () => {
  const r = both((t, run) => {
    appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-2 SENT_BACK from=CANDIDATE-11\n${D} lead T-2 SENT_BACK from=CANDIDATE-0\n`);
    return { ...run('lead', 'merge', 'CANDIDATE-1'), merged: (log(t).match(/ T-[12] MERGE /g) ?? []).length };
  }, 'test_once on\n');
  assert.deepEqual([r.code, r.merged], [0, 2], r.err);
});
