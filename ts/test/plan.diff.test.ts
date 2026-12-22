// Differential test of `squad consult` and `squad plan` (ticket 048e): bin/squad and squad-ts on copies of one team. Codex
// is an outside program: a stand-in on PATH records its arguments, its folder and its standard input in herdr's log, and
// writes a fixed answer to its -o file. Compared: those calls, the herdr calls, output, exit, events and files.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, type Case } from './cmdlib.ts';

const CODEX = `#!/usr/bin/env bash
o=""; prev=""; for a in "$@"; do [ "$prev" = -o ] && o=$a; prev=$a; done
{ printf 'codex'; printf ' [%s]' "$@"; printf ' cwd=%s stdin=[%s]\\n' "$PWD" "$(cat)"; } >>"$MOCK_LOG"
[ -z "$o" ] || [ -z "\${MOCK_CODEX_OUT+x}" ] || printf '%s' "$MOCK_CODEX_OUT" >"$o"
echo "codex says hello"
exit "\${MOCK_CODEX_RC:-0}"
`;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat planner claude planner\n';
const CRITIC = `${CONF}seat critic codex critic\n`;
const AG = (st = 'idle') => JSON.stringify({ result: { agents: ['lead', 'dev-a', 'planner', 'critic'].map((name) => ({ name, agent_status: name === 'lead' ? 'idle' : st })) } });
const cx = (env: Record<string, string> = {}): Partial<Case> => ({ bin: { codex: CODEX }, env: { MOCK_AGENTS: AG(), ...env } });
const PLAN = (src = 'https://docs.example/x', proof = 'p1.txt', res = 'Proven: yes') => `# Plan\n\nStatus: draft\n\n## Platform and versions\nnode 24\n\n## Feasibility\n| # | Claim | Source | Proof | Result |\n|---|---|---|---|---|\n| F-1 | it works \\| fast | ${src} | \`${proof}\` | ${res} |\n\n## Other\n`;
const CRIT = '# Critique\n- [x] F-1: why? Answer: because\n- [x] no item: GPT verified\nITEMS: 2\n';
const ANSWER = '- [ ] F-1: no official source\n- [ ] F-2: proof is empty\nITEMS: 2\n';

test('consult and plan: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'consult: no question': { args: ['consult'], ...cx() },
    'consult --wait: no question': { args: ['consult', '--wait'], ...cx() },
    'consult: another program': { args: ['consult', 'q'], conf: `${CONF}consult claude -p\n`, ...cx() },
    'consult --wait: an answer, two files named': { args: ['consult', '--wait', 'Which queue: A or B?', 'a.md', 'b.md'], ...cx({ MOCK_CODEX_OUT: 'Use A.\n' }), files: () => ({ 'consult/1.md': 'old\n', 'consult/3.md': 'old\n' }), wt: ['integration'] },
    'consult --wait: codex fails': { args: ['consult', '--wait', 'q'], ...cx({ MOCK_CODEX_OUT: 'x', MOCK_CODEX_RC: '3' }) },
    'consult --wait: no answer file': { args: ['consult', '--wait', 'q'], ...cx() },
    'consult in the background: the lead is told': { args: ['consult', 'Which DB?'], settle: true, ...cx({ MOCK_CODEX_OUT: 'SQLite.\n' }) },
    'consult in the background: it fails': { args: ['consult', 'Which DB?'], settle: true, ...cx({ MOCK_CODEX_RC: '1' }) },
    'plan: an unknown option': { args: ['plan', '--x'] },
    'plan: --feature with --check': { args: ['plan', '--check', '--feature'] },
    'plan: no goal': { args: ['plan'] },
    'plan: no planner': { args: ['plan', 'a goal'], conf: 'seat lead claude lead\n' },
    'plan: start, the draft from init gets its goal': { args: ['plan', 'build', 'a shop'], ...cx(), files: () => ({ 'PLAN.md': '# Plan\n(the goal: squad plan "<goal>")\nStatus: draft\n' }) },
    'plan: start, a new plan': { args: ['plan', 'a shop'], ...cx() },
    'plan: start, the plan exists': { args: ['plan', 'a shop'], ...cx(), files: () => ({ 'PLAN.md': PLAN() }) },
    'plan: a new feature after F-2': { args: ['plan', 'search', '--feature'], ...cx(), files: () => ({ 'plan/F-2.md': 'x\n', 'plan/F-10x.md': 'y\n' }) },
    'plan: the planner shows a dialog': { args: ['plan', 'a shop'], ...cx(), env: { MOCK_AGENTS: AG('blocked') } },
    'plan: the planner takes no prompt': { args: ['plan', 'a shop'], ...cx(), env: { MOCK_AGENTS: AG(), MOCK_FAIL_PROMPT: 'planner' } },
    'plan --check: complete': { args: ['plan', '--check'], files: () => ({ 'PLAN.md': PLAN(), 'plan/proofs/p1.txt': 'shown\n', 'plan/critique.md': CRIT }) },
    'plan --check: every problem': { args: ['plan', '--check'], files: () => ({ 'PLAN.md': PLAN('docs page', '../x.html', 'maybe').replace('node 24', 'a terminal tool'), 'plan/critique.md': '- [ ] F-1: open\n- [x] F-2: done\n- [x] F-3: Answer:\nITEMS: 3\n' }) },
    'plan --check F-1: no plan': { args: ['plan', '--check', 'F-1'] },
    'plan --check: no critique, an empty proof, an html mockup for a terminal': { args: ['plan', '--check'], files: () => ({ 'PLAN.md': PLAN('https://x', 'm.html').replace('node 24', 'herdr'), 'plan/proofs/m.html': '' }) },
    'plan --critique: no plan': { args: ['plan', '--critique'], ...cx() },
    'plan --critique: the critic seat': { args: ['plan', '--critique'], conf: CRITIC, ...cx(), files: () => ({ 'PLAN.md': PLAN(), 'plan/critique.md': 'old\n' }) },
    'plan --critique: the critic shows a dialog': { args: ['plan', '--critique', 'F-1'], conf: CRITIC, ...cx(), env: { MOCK_AGENTS: AG('blocked') }, files: () => ({ 'plan/F-1.md': PLAN() }) },
    'plan --critique: by GPT': { args: ['plan', '--critique'], ...cx({ MOCK_CODEX_OUT: `Here:\n${ANSWER}` }), files: () => ({ 'PLAN.md': PLAN() }) },
    'plan --critique: GPT finds nothing': { args: ['plan', '--critique'], ...cx({ MOCK_CODEX_OUT: 'ITEMS: 0\n' }), files: () => ({ 'PLAN.md': PLAN() }) },
    'plan --critique: GPT miscounts': { args: ['plan', '--critique'], ...cx({ MOCK_CODEX_OUT: '- [ ] a\nITEMS: 2\n' }), files: () => ({ 'PLAN.md': PLAN() }) },
    'plan --critique: GPT gives no count': { args: ['plan', '--critique'], ...cx({ MOCK_CODEX_OUT: '- [ ] a\n' }), files: () => ({ 'PLAN.md': PLAN() }) },
    'plan --critique: GPT fails': { args: ['plan', '--critique'], ...cx({ MOCK_CODEX_RC: '2' }), files: () => ({ 'PLAN.md': PLAN() }) },
    'plan --approve: an agent': { args: ['plan', '--approve'], role: 'planner' },
    'plan --approve: not a terminal': { args: ['plan', '--approve'], role: '' },
  };
  const { effects, refused } = compare(cases, CONF, assert);
  assert.ok(effects >= 15 && refused >= 15, `bash made ${effects} effects and refused ${refused} calls`); // the test is not empty
});
