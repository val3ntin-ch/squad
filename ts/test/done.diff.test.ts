// Differential test of `squad done` (ticket 048e): bin/squad and squad-ts on copies of one team. A seat's last step: its
// rules (who may report what), the gates (acceptance rows, the dev check, done_check runs, a candidate's receipt), the
// commit a verdict covers, the event, the kept notice and the line to the lead (or why it is held).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Out, compare, day, nowS, run, type Case } from './cmdlib.ts';

const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nseat rev codex reviewer dev-a\nowner_name Maria\n';
const AGENTS = (lead: string) => JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: lead }, { name: 'dev-a', agent_status: 'idle' }, { name: 'tester', agent_status: 'idle' }, { name: 'rev', agent_status: 'idle' }] } });
const env = (lead = 'idle', more: Record<string, string> = {}) => ({ MOCK_AGENTS: AGENTS(lead), ...more });
const open = () => `${day(40)} dev-a T-1 DISPATCH round=1\n`;
const BRIEF = '# T-1\n\n## Acceptance\n| # | What |\n|---|---|\n| 1 | a |\n| 2 | b |\n\n## Dev check\nRun `true` first.\n';
const BRIEF_FAILING_CHECK = BRIEF.replace('`true`', '`echo broken; exit 3`');
const report = (r1: string, r2: string, extra = '') => `# Report\n\n## Acceptance\n| # | Result | Evidence |\n|---|---|---|\n| 1 | ${r1} | x |\n| 2 | ${r2} | y |\n${extra}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const CHECKS = '# fast\nnpm test\n';
const CBRIEF = '# CANDIDATE-1\n## Acceptance\n| # | x |\n|---|---|\n| 1 | the checks pass |\n';
const record = (extra = '') => `sha=abc123\nchecks=${sha(CHECKS)}\nbrief=${sha(CBRIEF)}\ntask=T-1:x\ntask=T-2:y\n${extra}`;
const receipt = (rec: string, steps = '1', step1 = '0') => `build=${sha(rec)}\nsha=abc123\nchecks=${sha(CHECKS)}\nsteps=${steps}\nstep1=${step1}\nfailed=1 log=step1.log\n`;
const cand = (extra: Record<string, string> = {}) => { const rec = record(); return { 'candidates/CANDIDATE-1': rec, 'receipts/CANDIDATE-1/receipt': receipt(rec), 'tasks/CANDIDATE-1.checks': CHECKS, 'tasks/CANDIDATE-1.md': CBRIEF, 'reports/CANDIDATE-1-test.md': 'RESULT: PASS\n## Acceptance\n| 1 | pass | ok |\n', ...extra }; };
const clog = () => `${day(50)} lead CANDIDATE-1 CANDIDATE sha=abc123 tasks=T-1 T-2\n${day(40)} tester CANDIDATE-1 DISPATCH round=1\n`;
test('squad done: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'too few arguments': { args: ['done', 'dev-a', 'T-1'] },
    'a bad task id': { args: ['done', 'dev-a', 'x/y', 'DONE'] },
    'a bad status': { args: ['done', 'dev-a', 'T-1', 'done'] },
    '--task with no id': { args: ['done', 'tester', 'CANDIDATE-1', 'FAIL', '--task'] },
    'no such seat': { args: ['done', 'dev-z', 'T-1', 'DONE'] },
    'another seat reports': { args: ['done', 'dev-a', 'T-1', 'DONE'], role: 'tester' },
    "a dev reports a candidate's PASS": { args: ['done', 'dev-a', 'CANDIDATE-1', 'PASS'] },
    'a dev gives a verdict': { args: ['done', 'dev-a', 'T-1', 'APPROVE'] },
    'DONE with no brief: told': { args: ['done', 'dev-a', 'T-1', 'DONE'], role: 'dev-a', log: open, env: env() },
    'DONE, the lead shows a dialog: held': { args: ['done', 'dev-a', 'T-1', 'DONE'], role: 'dev-a', log: open, env: env('blocked') },
    'DONE, herdr cannot be reached': { args: ['done', 'dev-a', 'T-1', 'DONE'], role: 'dev-a', log: open, env: env('idle', { MOCK_FAIL_PROMPT: 'lead' }) },
    'DONE, the brief has no rows': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': '# T-1\nno table\n', 'reports/T-1-dev.md': 'x\n' }) },
    'DONE, no report': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF }) },
    'DONE, the heading of the rows names the task (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass').replace('## Acceptance', '**Acceptance (T-1):**') }) },
    'DONE, no heading above the rows (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-dev.md': report('pass', 'pass').replace('## Acceptance', 'Results') }) },
    'DONE, the last run was stopped and every row says pass (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, the last run was stopped and a row says so (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'inconclusive') }) },
    'DONE, a run after the stopped one failed (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(6)} dev-a T-1 HEAVY_END rc=1 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, dispatched again after the stopped run (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 DISPATCH round=2\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, a run after the stopped one passed (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, the run that passed has sample= in its own command (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m env sample=full step=2/9 npm test\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, only a sample passed after the stopped run (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m sample=1/5 npm test\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, only a report passed after the stopped run, it ends in true (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m bash -c npm test; echo $?; true\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, only a report passed after the stopped run, it ends in a tab and true (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m bash -c npm test; echo $?;\ttrue\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, only a report passed after the stopped run, it ends in exit, a tab and 0 (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m bash -c npm test; echo $?; exit\t0\t\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, only a report passed after the stopped run, it hides the failure with || true (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m npm test || true\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, only a report passed after the stopped run, it ends in exit 0 (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m bash -c { npm test; exit 0; }\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, a batch passed whole after the stopped run, its last step is a report (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m step=1/2 npm test\n${day(6)} dev-a T-1 HEAVY_END rc=0 3m step=1/2\n${day(5)} dev-a T-1 HEAVY_START sha=? limit=20m step=2/2 bash -c npm audit; true\n${day(4)} dev-a T-1 HEAVY_END rc=0 3m step=2/2\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, a batch after the stopped run failed, its last step passed (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m step=1/2 npm test\n${day(6)} dev-a T-1 HEAVY_END rc=1 3m step=1/2\n${day(5)} dev-a T-1 HEAVY_START sha=? limit=20m step=2/2 npm test\n${day(4)} dev-a T-1 HEAVY_END rc=0 3m step=2/2\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, a batch after the stopped run passed after a rerun (061)': { args: ['done', 'dev-a', 'T-1', 'DONE'], env: env(), log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n${day(7)} dev-a T-1 HEAVY_START sha=? limit=20m step=1/2 npm test\n${day(6)} dev-a T-1 HEAVY_END rc=1 1m step=1/2\n${day(5)} dev-a T-1 HEAVY_START sha=? limit=20m step=1/2 npm test\n${day(4)} dev-a T-1 HEAVY_END rc=0 1m step=1/2\n${day(3)} dev-a T-1 HEAVY_START sha=? limit=20m step=2/2 npm test\n${day(2)} dev-a T-1 HEAVY_END rc=0 3m step=2/2\n`, files: () => ({ 'tasks/T-1.md': BRIEF.replace(/## Dev check[\s\S]*/, ''), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    "a tester's PASS, its last run was stopped (061)": { args: ['done', 'tester', 'T-1', 'PASS'], env: env(), log: () => `${day(40)} tester T-1 DISPATCH round=1\n${day(9)} tester T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} tester T-1 HEAVY_END rc=124 20m stopped=limit\n`, files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-test.md': `RESULT: PASS\n${report('pass', 'pass')}` }) },
    "a tester's PASS, a run of another seat was stopped (061)": { args: ['done', 'tester', 'T-1', 'PASS'], env: env(), log: () => `${day(40)} tester T-1 DISPATCH round=1\n${day(9)} dev-a T-1 HEAVY_START sha=? limit=20m npm test\n${day(8)} dev-a T-1 HEAVY_END rc=124 20m stopped=limit\n`, files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-test.md': `RESULT: PASS\n${report('pass', 'pass')}` }) },
    'DONE, a row missing': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-dev.md': '## Acceptance\n| 1 | pass | x |\n' }) },
    'DONE, a row failed': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-dev.md': report('**PASS**', 'not met') }) },
    'DONE, a row with no valid result': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-dev.md': report('pass', 'maybe') }) },
    'DONE, a row pending, the dev check passes': { wt: ['dev-a'], args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-dev.md': report('`met`', 'pending — later') }) },
    'DONE, the dev check fails': { wt: ['dev-a'], args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF_FAILING_CHECK, 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, the dev check prints 2 MiB and passes': { wt: ['dev-a'], args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF.replace('`true`', "`head -c 2097152 /dev/zero | tr '\\0' x`"), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, the dev check fails: both streams in order, a last line with no newline': { wt: ['dev-a'], args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF.replace('`true`', '`echo a; echo b >&2; echo c; printf d >&2; exit 1`'), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, the dev check fails with no output': { wt: ['dev-a'], args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF.replace('`true`', '`exit 1`'), 'reports/T-1-dev.md': report('pass', 'pass') }) },
    'DONE, a done_check with no run': { args: ['done', 'dev-a', 'T-1', 'DONE'], conf: `${CONF}done_check npm  run   lint\ndone_check yarn knip\n`, log: open, env: env() },
    'DONE, a done_check ran on another commit': { args: ['done', 'dev-a', 'T-1', 'DONE'], conf: `${CONF}done_check npm run lint\n`, log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=0123456 limit=20 npm run lint\n${day(8)} dev-a T-1 HEAVY_END rc=0\n`, env: env() },
    'DONE, a done_check ran only as a sample': { args: ['done', 'dev-a', 'T-1', 'DONE'], conf: `${CONF}done_check npm run lint\n`, log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20 sample=10 npm run lint\n${day(8)} dev-a T-1 HEAVY_END rc=0\n`, env: env() },
    'DONE, a done_check ran whole, as a batch step': { args: ['done', 'dev-a', 'T-1', 'DONE'], conf: `${CONF}done_check npm run lint\n`, log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20 waited=3 in=a step=2 bash -c npm run lint\n${day(8)} dev-a T-1 HEAVY_END rc=0\n`, env: env() },
    'DONE, a done_check ran whole, as a batch step with pipefail': { args: ['done', 'dev-a', 'T-1', 'DONE'], conf: `${CONF}done_check npm run lint\n`, log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20 waited=3 in=a step=2 bash -o pipefail -c npm run lint\n${day(8)} dev-a T-1 HEAVY_END rc=0\n`, env: env() },
    'DONE after a sent-back candidate: the reviewer next': { args: ['done', 'dev-a', 'T-1', 'DONE'], log: () => `${clog()}${day(30)} lead T-1 SENT_BACK from=CANDIDATE-1\n${day(20)} dev-a T-1 DISPATCH round=2\n`, env: env() },
    'BLOCKED': { args: ['done', 'dev-a', 'T-1', 'BLOCKED'], log: open, env: env() },
    'the lead reports: no line': { args: ['done', 'lead', 'T-1', 'WITHDRAWN'], log: open, env: env() },
    'a reviewer verdict, its report names no commit': { args: ['done', 'rev', 'T-1', 'CHANGES'], log: open, env: env(), files: () => ({ 'reports/T-1-review-1.md': 'Reviewed: nothing\n', 'seats/rev.review': 'T-1 /nowhere\n' }) },
    // review of the typescript branch: awk compares row numbers as numbers; sed's . matches a CR; bash's read keeps a CR
    'DONE, the report numbers its rows 01 and 02': { wt: ['dev-a'], args: ['done', 'dev-a', 'T-1', 'DONE'], log: open, env: env(), files: () => ({ 'tasks/T-1.md': BRIEF, 'reports/T-1-dev.md': report('pass', 'pass').replace('| 1 |', '| 01 |').replace('| 2 |', '| 02 |') }) },
    // a real commit on task/T-1 (the same in both copies: fixed dates), named on a line that ends in CR
    'a reviewer verdict, its report has CRLF lines': { args: ['done', 'rev', 'T-1', 'CHANGES'], log: open, env: env(), setup: (repo) => {
      const e = { ...process.env, GIT_AUTHOR_DATE: '2026-12-01T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T10:00:00Z' };
      spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'T-1'], { env: e });
      spawnSync('git', ['-C', repo, 'branch', 'task/T-1']);
      const sha = spawnSync('git', ['-C', repo, 'rev-parse', '--short=7', 'task/T-1'], { encoding: 'utf8' }).stdout.trim();
      mkdirSync(join(repo, '.team/reports'), { recursive: true }); mkdirSync(join(repo, '.team/seats'), { recursive: true });
      writeFileSync(join(repo, '.team/reports/T-1-review-1.md'), `Reviewed: task/T-1 @ ${sha} (looks fine)\r\n`);
      writeFileSync(join(repo, '.team/seats/rev.review'), 'T-1 /nowhere\n');
    } },
    'DONE, a done_check line with a CR': { args: ['done', 'dev-a', 'T-1', 'DONE'], conf: `${CONF}done_check npm run lint\r\n`, log: () => `${open()}${day(9)} dev-a T-1 HEAVY_START sha=? limit=20 npm run lint\n${day(8)} dev-a T-1 HEAVY_END rc=0\n`, env: env() },
    'the lead\'s verdict, a review file that is a dangling link': { args: ['done', 'lead', 'T-1', 'APPROVE'], log: open, env: env(), setup: (repo) => { // the newest review is taken by its time: the first one is an hour older
      const d = join(repo, '.team/reports'), old = Date.now() / 1000 - 3600;
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'T-1-review-1.md'), 'Reviewed: task/T-1 @ abc1234\n'); utimesSync(join(d, 'T-1-review-1.md'), old, old);
      symlinkSync('/no/such/file', join(d, 'T-1-review-2.md'));
    } },
    'a reviewer verdict, no report yet': { args: ['done', 'rev', 'T-1', 'APPROVE'], log: open, env: env() },
    'a contract': { args: ['done', 'tester', 'T-1', 'CONTRACT'], log: () => `${day(40)} tester T-1 DISPATCH round=1 contract=1\n`, env: env(), files: () => ({ 'reports/T-1-contract.md': 'tests\n' }) },
    "a candidate's PASS, all agrees": { args: ['done', 'tester', 'CANDIDATE-1', 'PASS'], log: clog, env: env(), files: () => cand() },
    "a candidate's PASS, no RESULT line": { args: ['done', 'tester', 'CANDIDATE-1', 'PASS'], log: clog, env: env(), files: () => cand({ 'reports/CANDIDATE-1-test.md': 'all fine\n' }) },
    "a candidate's PASS, the brief changed": { args: ['done', 'tester', 'CANDIDATE-1', 'PASS'], log: clog, env: env(), files: () => cand({ 'tasks/CANDIDATE-1.md': `${CBRIEF}more\n` }) },
    "a candidate's PASS, a check failed": { args: ['done', 'tester', 'CANDIDATE-1', 'PASS'], log: clog, env: env(), files: () => { const rec = record(); return cand({ 'receipts/CANDIDATE-1/receipt': receipt(rec, '1', '2') }); } },
    "a candidate's PASS, no record": { args: ['done', 'tester', 'CANDIDATE-1', 'PASS'], log: clog, env: env(), files: () => ({ 'tasks/CANDIDATE-1.md': CBRIEF, 'reports/CANDIDATE-1-test.md': 'RESULT: PASS\n' }) },
    "a candidate's FAIL naming its task": { args: ['done', 'tester', 'CANDIDATE-1', 'FAIL', '--task', 'T-2'], log: clog, env: env(), files: () => cand() },
    "a candidate's FAIL naming another task": { args: ['done', 'tester', 'CANDIDATE-1', 'FAIL', '--task', 'T-9'], log: clog, env: env(), files: () => cand() },
    '--task on a DONE': { args: ['done', 'dev-a', 'T-1', 'DONE', '--task', 'T-2'], log: open, env: env() },
  };
  const { effects, refused } = compare(cases, CONF, assert);
  if (!process.env.ONLY || process.env.ONLY === '(061)') { // beyond parity: a heading that names the task is read, and a refusal names the heading
    const ok = run('bash', cases['DONE, the heading of the rows names the task (061)']!, CONF), no = run('bash', cases['DONE, no heading above the rows (061)']!, CONF);
    assert.equal(ok.code, 0, ok.err);
    const [all, said, again] = ['DONE, the last run was stopped and every row says pass (061)', 'DONE, the last run was stopped and a row says so (061)', 'DONE, a run after the stopped one passed (061)'].map((n) => run('bash', cases[n]!, CONF)) as [Out, Out, Out];
    for (const r of [all, run('bash', cases['DONE, a run after the stopped one failed (061)']!, CONF)]) { assert.notEqual(r.code, 0); assert.match(r.err, /was stopped before it ended/); }
    for (const k of ['DONE, only a sample passed after the stopped run (061)', 'DONE, a batch after the stopped run failed, its last step passed (061)', ...Object.keys(cases).filter((n) => n.startsWith('DONE, only a report passed'))]) { const r = run('bash', cases[k]!, CONF); assert.notEqual(r.code, 0, k); assert.match(r.err, /was stopped before it ended.* A --sample, a batch with a failed step and a run that is only a report .* do not count/, k); }
    const last = run('bash', cases['DONE, a batch passed whole after the stopped run, its last step is a report (061)']!, CONF); assert.equal(last.code, 0, last.err);
    const own = run('bash', cases['DONE, the run that passed has sample= in its own command (061)']!, CONF); assert.equal(own.code, 0, own.err);
    const batch = run('bash', cases['DONE, a batch after the stopped run passed after a rerun (061)']!, CONF); assert.equal(batch.code, 0, batch.err);
    const round2 = run('bash', cases['DONE, dispatched again after the stopped run (061)']!, CONF); assert.equal(round2.code, 0, round2.err);
    const pass = run('bash', cases["a tester's PASS, its last run was stopped (061)"]!, CONF), other = run('bash', cases["a tester's PASS, a run of another seat was stopped (061)"]!, CONF);
    assert.notEqual(pass.code, 0); assert.match(pass.events.join('\n'), /tester T-1 PASS_REFUSED .*was stopped before it ended/); assert.equal(other.code, 0, other.err);
    assert.equal(said.code, 0, said.err); assert.equal(again.code, 0, again.err);
    assert.notEqual(no.code, 0); assert.match(no.err, /under the heading "## Acceptance"/);
  }
  if (!process.env.ONLY) assert.ok(effects >= 15 && refused >= 15, `bash made ${effects} effects and refused ${refused} calls`); // the test is not empty
});

test('a report while the lead is being cleared is held, with the reason', () => {
  for (const cmd of ['bash', 'ts'] as const) {
    const o = run(cmd, { args: ['done', 'dev-a', 'T-1', 'DONE'], role: 'dev-a', log: open, env: env(), files: () => ({ 'observer/.lead-clear': `going 250600 ${nowS()} sess-1 b\n` }) }, CONF);
    assert.match(o.out + o.err, /held: lead is being cleared/, cmd);
    assert.doesNotMatch(o.herdr, /agent prompt lead/, cmd);
    assert.match(o.kept.join('\n'), /observer\/\.notices\//, cmd);
  }
});
