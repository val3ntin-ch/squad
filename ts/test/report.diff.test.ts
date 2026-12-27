// Differential test of squad report (ticket 048e): bash's `squad report` (the HTML page), `--open` (the page, opened with
// `open` or `xdg-open`, here a stand-in that records its call) and `--live` (one frame of the text view: "q" on its input
// ends it after the first frame) against squad-ts's, on two copies of the same team. Compared: exit, stdout, stderr,
// report.html, the opener's call (a clock time, an age and the temporary names are left out).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { awkReadsUtf8, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQ = join(import.meta.dirname, '../../bin/squad');
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b codex dev\nseat tester claude tester\nseat rev-gpt codex reviewer dev-a,dev-b\nseat observer claude observer\nseat planner claude planner\nowner_name Maria\n';
const D = (hm: string): string => `2026-12-01 ${hm}:00`;
const LOG = [
  `${D('09:00')} lead T-1 DISPATCH round=1`, `${D('09:00')} dev-a T-1 DISPATCH round=1 u=10/20 c=5/6`,
  `${D('09:30')} dev-a T-1 HEAVY_START sha=abc limit=20m npm test`, `${D('09:35')} dev-a T-1 HEAVY_END rc=0 5m`,
  `${D('09:40')} dev-a T-1 DONE u=14/21 c=7/6`, `${D('09:41')} tester T-1 DISPATCH round=1 contract=1`, `${D('09:50')} tester T-1 CONTRACT`,
  `${D('09:51')} tester T-1 DISPATCH round=1`, `${D('10:05')} tester T-1 FAIL`, `${D('10:06')} rev-gpt T-1 DISPATCH round=1`,
  `${D('10:20')} rev-gpt T-1 CHANGES head=abc`, `${D('10:21')} dev-a T-1 DISPATCH round=2 u=?`, `${D('10:40')} dev-a T-1 DONE u=30/30`,
  `${D('10:41')} rev-gpt T-1 DISPATCH round=2`, `${D('10:50')} rev-gpt T-1 APPROVE head=def`, `${D('10:51')} lead T-1 APPROVE head=def`,
  `${D('11:00')} lead T-1 MERGE def`, `${D('11:01')} dev-b T-2 DISPATCH round=1 u=50/1 c=1/1`, `${D('11:02')} dev-b T-2 BLOCKED needs a key u=10/1 c=3/1`,
  `${D('11:03')} observer - OBSERVE pass`, `${D('11:04')} planner - PLAN_START a <new> plan & more`, `${D('11:05')} planner - PLAN_CRITIQUE x`,
  `${D('11:06')} dev-b T-2 DISPATCH_QUEUED sending id=1-1 intent=dispatch`, `${D('11:07')} tester CANDIDATE-1 DISPATCH round=1`, `${D('11:08')} lead T-3 SEEN`,
].join('\n') + '\n';
const TASKS = '| ID | Title | Owner | Status | Depends on |\n|---|---|---|---|---|\n| T-1 | The `login` page [ui] | dev-a | **merged** 1 Dec | |\n| T-2 | Keys | dev-b | dev | |\n| T-3 | A very long title that goes on and on beyond any reasonable width of a terminal pane | - | todo | |\n';
const DECISIONS = `# Decisions
<!-- a comment
## D-9 · in a comment
-->
## D-1 · Colours of the <header>
- Time: 1 Dec
- Question: which **colour**? See https://example.org/x?a=1
- Options: a, b
- Claude: a
- GPT: b, consult/1.md
- Sources: none
- Decision: blue & white
- Why: it reads
  well on both themes
- Status: to test
- See: the header, top left
## D-2 · Storage
- Status: provisional
- Decision: sqlite
## D-3: Done
- Status: final
## Notes
- Status: ignored
`;

interface Case { args: string[]; stdin?: string; env?: Record<string, string>; setup?: (repo: string) => void }
interface Out { code: number | null; out: string; err: string; html: string; opened: string }

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const repo = teamRepo(CONF, LOG);
  const bin = join(repo, '..', `${repo.split('/').pop()}-bin`);
  const norm = (s: string): string => s.split(repo).join('REPO').replace(/sqts-[A-Za-z0-9]{6}/g, 'NAME').replace(/[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}(?!:)/g, 'BUILT')
    .replace(/\b[0-9]+h[0-9]{2}\b/g, 'AGO').replace(/\b[0-9]{2}:[0-9]{2}\b(?!:)/g, 'HH:MM').replace(/lock: ([^ ]+) [0-9]+m/g, 'lock: $1 Nm');
  try {
    mkdirSync(bin);
    writeFileSync(join(bin, 'open'), `#!/bin/sh\necho "open $*" >>"${join(bin, 'opened')}"\n`); chmodSync(join(bin, 'open'), 0o755);
    writeFileSync(join(bin, 'herdr'), '#!/bin/sh\nif [ -n "${MOCK_AGENTS:-}" ]; then printf "%s\\n" "$MOCK_AGENTS"; else exit 1; fi\n'); chmodSync(join(bin, 'herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    const t = join(repo, '.team');
    writeFileSync(join(t, 'TASKS.md'), TASKS);
    writeFileSync(join(t, 'DECISIONS.md'), DECISIONS);
    mkdirSync(join(t, 'consult')); writeFileSync(join(t, 'consult/1.md'), '# GPT says\n- pick **b**\n| a | b |\n|---|---|\n| 1 | 2 |\n');
    writeFileSync(join(t, 'FEEDBACK.md'), '## F-1\n- Status: open\n- the `button` is small\n');
    mkdirSync(join(t, 'observer')); writeFileSync(join(t, 'observer/NOW.md'), '# Pass 3 · 11:03\nLargest loss: the queue\n# Pass 2\nLargest loss: the queue\n# Pass 1\nLargest loss: idle\n');
    writeFileSync(join(t, 'observer/SUGGESTIONS.md'), '## S-1 Shorter briefs\n- Status: open\n## S-2 Old\n- Status: done\n');
    mkdirSync(join(t, 'reports'));
    writeFileSync(join(t, 'reports/T-1-test.md'), '# Test\n## Acceptance\n| # | Result |\n|---|---|\n| 1 | **met** |\n| 2 | not met: x |\n| 3 | pending |\n\nafter\n');
    writeFileSync(join(t, 'reports/T-1-contract.md'), 'c\n');
    c.setup?.(repo);
    const e: Record<string, string | undefined> = { ...process.env, LC_ALL: 'C', HOME: bin, PATH: `${bin}:${process.env.PATH}`, SQUAD_HEAVY_DIR: join(bin, 'heavy'), ...c.env };
    delete e.COLUMNS; Object.assign(e, c.env);
    const r = cmd === 'bash' ? spawnSync('bash', [SQ, 'report', ...c.args], { cwd: repo, encoding: 'latin1', env: e, input: c.stdin ?? '' })
      : spawnSync('node', [TS, 'report', ...c.args], { cwd: repo, encoding: 'latin1', env: e, input: c.stdin ?? '' });
    const html = existsSync(join(t, 'report.html')) ? readFileSync(join(t, 'report.html'), 'latin1') : '(none)';
    const opened = existsSync(join(bin, 'opened')) ? readFileSync(join(bin, 'opened'), 'latin1') : '';
    return { code: r.status, out: norm(r.stdout), err: norm(r.stderr), html: norm(html), opened: norm(opened) };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }); }
}

test('squad report: squad-ts does what bash does', () => {
  const agents = JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: 'working' }, { name: 'dev-b', agent_status: 'blocked' }, { name: 'tester', agent_status: 'idle' }, { name: 'observer', agent_status: 'working' }, { name: 'planner', agent_status: 'working' }, { name: 'stranger', agent_status: 'blocked' }] } });
  const cases: Record<string, Case> = {
    'the page': { args: [] },
    'the live view, test_once on: the task that is done waits for its review': { args: ['--live'], stdin: 'q', env: { MOCK_AGENTS: agents.replace('observer', 'dev-a') }, setup: (r) => { appendFileSync(join(r, '.team/team.conf'), 'test_once on\n'); appendFileSync(join(r, '.team/events.log'), `${D('10:50')} dev-a T-9 DISPATCH round=1\n${D('10:55')} dev-a T-9 DONE\n`); } },
    'the page, opened': { args: ['--open'] },
    'the live view: one frame': { args: ['--live'], stdin: 'q', env: { MOCK_AGENTS: agents } },
    'the live view: a wide pane, the heavy lock': { args: ['--live'], stdin: 'q', env: { MOCK_AGENTS: agents, COLUMNS: '160' }, setup: (r) => { const h = join(r, '..', `${r.split('/').pop()}-bin`, 'heavy'); mkdirSync(h, { recursive: true }); symlinkSync(`dev-a@x:1:${Math.floor(Date.now() / 1000) - 600}:1200`, join(h, 'lock')); } },
    'the live view: herdr away, a narrow pane': { args: ['--live'], stdin: 'q', env: { COLUMNS: '60' } },
    'the page: no title, a tab in a title, a bad byte in a consult file': { args: [], env: { LC_ALL: 'en_US.UTF-8' }, setup: (r) => {
      writeFileSync(join(r, '.team/DECISIONS.md'), '## D-1\n- Time: noon\n- Status: to test\n- Decision: dd\n- See: the page\n## D-2 a\ttab\n- Status: final\n- GPT: consult/1.md\n## D-3 last\n- Status: final\n');
      writeFileSync(join(r, '.team/consult/1.md'), Buffer.from('bad \xff `x`\n', 'latin1')); } },
    'the page, a UTF-8 locale': { args: [], env: { LC_ALL: 'en_US.UTF-8' } },
    'the live view, a UTF-8 locale': { args: ['--live'], stdin: 'q', env: { MOCK_AGENTS: agents, LC_ALL: 'en_US.UTF-8', COLUMNS: '90' } },
    'an empty team': { args: [], setup: (r) => { for (const f of ['TASKS.md', 'DECISIONS.md', 'FEEDBACK.md', 'observer/NOW.md', 'observer/SUGGESTIONS.md', 'events.log']) rmSync(join(r, '.team', f)); } },
    'an empty team, live': { args: ['--live'], stdin: 'q', setup: (r) => { for (const f of ['TASKS.md', 'DECISIONS.md', 'FEEDBACK.md', 'observer/NOW.md', 'observer/SUGGESTIONS.md']) rmSync(join(r, '.team', f)); writeFileSync(join(r, '.team/events.log'), ''); } },
  };
  for (const [name, c] of Object.entries(cases)) {
    if (c.env?.LC_ALL === 'en_US.UTF-8' && !awkReadsUtf8()) continue; // bash's awk reads bytes here: see awkReadsUtf8
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.equal(t.html, b.html, `${name}: report.html`);
    assert.equal(t.opened, b.opened, `${name}: opened`);
  }
  const page = run('bash', cases['the page']!);
  assert.ok(page.html.includes('D-1') && page.html.includes('<td>T-1</td><td>yes</td>'), 'the page holds the decisions and the tasks'); // the test is not empty
  assert.match(run('bash', cases['the live view, test_once on: the task that is done waits for its review']!).out, /WAITS FOR REVIEW/i);
  const live = run('bash', cases['the live view: one frame']!);
  assert.match(live.out, /NEEDS YOU/); assert.match(live.out, /WAITS FOR MARIA/); assert.match(live.out, /the same for 2 passes/);
  assert.match(run('bash', cases['the page, opened']!).opened, /^open \S*REPO\/\.team\/report\.html\n$/);
});
