// Differential test of the owner's feedback and the decision record (ticket 048e): `squad feedback` and
// `squad decisions [--check]` of bin/squad and squad-ts on copies of one team.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, type Case } from './cmdlib.ts';
import { awkReadsUtf8 } from './bashlib.ts';

const CONF = 'seat lead claude lead\nseat dev-a claude dev\nowner_name Maria\n';
const IDLE = (st: string) => JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: st }] } });
const D = (id: string, status: string, see = '') => `## ${id} · Which DB\n- Time: 1 Dec\n- Question: which\n- Options: a, b\n  or c\n- Claude: a\n- GPT: b\n- Sources: docs\n- Decision: a\n- Why: fast\n- Status: ${status}\n${see ? `- See: ${see}\n` : ''}\n`;

test('feedback and decisions: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'feedback: the first, the lead told': { args: ['feedback', 'the button is\ttoo small\nand blue'], env: { MOCK_AGENTS: IDLE('idle') } },
    'feedback: the lead shows a dialog': { args: ['feedback', 'a', 'b'], env: { MOCK_AGENTS: IDLE('blocked') } },
    'feedback: after F-7 and a pasted heading': { args: ['feedback', 'again'], env: { MOCK_AGENTS: IDLE('idle') }, files: () => ({ 'FEEDBACK.md': '# Feedback\n\n## F-7 · 2026-12-01 10:00\n\nx\n\n## F-12 notes\n' }) },
    'feedback --file': { args: ['feedback', '--file', 'note.txt'], env: { MOCK_AGENTS: IDLE('idle') }, repoFiles: () => ({ 'note.txt': 'from a file\nline two\n' }) },
    'feedback --file missing': { args: ['feedback', '--file', 'none.txt'] },
    'feedback: no text': { args: ['feedback'] },
    'feedback: only blanks': { args: ['feedback', '  \t '] },
    'decisions: none': { args: ['decisions'] },
    'decisions: a list, a UTF-8 locale (the whole · goes)': { args: ['decisions'], env: { LC_ALL: 'en_US.UTF-8' }, files: () => ({ 'DECISIONS.md': `# D\n${D('D-1', 'final, 2 Dec')}` }) },
    'decisions: a list': { args: ['decisions'], files: () => ({ 'DECISIONS.md': `# D\n<!-- ## D-0 · example\n-->\n${D('D-1', 'final, 2 Dec')}${D('D-2', 'provisional until the trial ends')}## Other\n` }) },
    'decisions: a tab in a title': { args: ['decisions'], files: () => ({ 'DECISIONS.md': D('D-1 a\tb', 'final, 2 Dec') }) },
    'decisions --check: all filled, logged once': { args: ['decisions', '--check'], log: () => '2026-12-01 10:00:00 lead - DECISION D-1 final,\n', files: () => ({ 'DECISIONS.md': D('D-1', 'final, 2 Dec') + D('D-2', 'to test on Friday', 'the trial log') }) },
    'decisions --check: a field empty, a bad status, no See': { args: ['decisions', '--check'], files: () => ({ 'DECISIONS.md': D('D-1', 'maybe').replace('- Why: fast', '- Why: ') + D('D-2', 'to test') }) },
  };
  if (!awkReadsUtf8()) for (const k of Object.keys(cases)) if (cases[k]!.env?.LC_ALL === 'en_US.UTF-8') delete cases[k]; // bash's awk reads bytes here
  const { effects, refused } = compare(cases, CONF, assert);
  assert.ok(effects >= 5 && refused >= 4, `bash made ${effects} effects and refused ${refused} calls`); // the test is not empty
});
