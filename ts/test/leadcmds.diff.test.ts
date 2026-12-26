// Differential test of the lead's short commands (ticket 048e): `squad seen`, `squad wait-owner` and `squad notify` of
// bin/squad and squad-ts on copies of one team (cmdlib.ts compares output, exit, herdr calls, events and files).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { compare, day, nowS, run, type Case } from './cmdlib.ts';

const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\nowner_name Maria\n';
const IDLE = JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: 'idle' }, { name: 'dev-a', agent_status: 'idle' }, { name: 'dev-b', agent_status: 'blocked' }] } });
const BUSY = JSON.stringify({ result: { agents: ['lead', 'dev-a', 'dev-b', 'dev-c', 'tester'].map((name) => ({ name, agent_status: 'idle' })) } });
const open = () => `${day(30)} dev-a T-1 DISPATCH round=1\n${day(20)} dev-b T-2 DISPATCH round=1\n`;

test('seen, wait-owner, notify: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'seen: the lead': { args: ['seen', 'T-1'], log: open },
    'seen: at a terminal': { args: ['seen', 'T-1'], log: open, role: '' },
    'seen: another seat': { args: ['seen', 'T-1'], role: 'dev-a', log: open },
    'seen: no task': { args: ['seen'], role: 'lead' },
    'seen: two tasks': { args: ['seen', 'T-1', 'T-2'], role: 'lead' },
    'seen: a bad task id': { args: ['seen', '../x'], role: 'lead' },
    'wait-owner: set': { args: ['wait-owner', 'the design\nof the page'], role: 'lead', log: open },
    'wait-owner: set again (an old reminder goes)': { args: ['wait-owner', 'prices'], role: 'lead', log: open, files: () => ({ 'owner-wait': `${nowS() - 9000} 1 ${nowS() - 9000}\nold\n`, 'owner-wait.reminded': `${nowS() - 100}\n` }) },
    'wait-owner: shown': { args: ['wait-owner', 'prices'], role: 'lead', env: { MOCK_NOTIFY: '{"result":{"reason":"shown"}}' } },
    'wait-owner: no text': { args: ['wait-owner'], role: 'lead' },
    'wait-owner: a dev': { args: ['wait-owner', 'x'], role: 'dev-a' },
    'wait-owner --done': { args: ['wait-owner', '--done'], role: 'lead', files: () => ({ 'owner-wait': `${nowS() - 600} 1 ${nowS() - 600}\nprices\n`, 'owner-wait.reminded': '1\n' }) },
    'wait-owner --done, none set': { args: ['wait-owner', '--done'], role: 'lead' },
    'notify: two seats at work, one shows a dialog': { args: ['notify', 'AGENTS.md, Tests', 'run only your block'], role: 'lead', log: open, env: { MOCK_AGENTS: IDLE }, unordered: true },
    'notify: no seat at work': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', env: { MOCK_AGENTS: IDLE } },
    'notify: herdr refuses the prompt': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', log: open, env: { MOCK_AGENTS: IDLE, MOCK_FAIL_PROMPT: 'dev-a' }, unordered: true },
    'notify: a seat with a run but no open task is told; the others are named (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', conf: `${CONF}seat dev-c claude dev\nseat tester claude tester\n`, log: open, env: { MOCK_AGENTS: BUSY }, files: () => ({ 'seats/tester.heartbeat': `${nowS()}\n`, 'seats/dev-c.background': `1 ${nowS()}\n` }) },
    'notify: a seat that waits for the lane with no open task is told (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', conf: `${CONF}seat tester claude tester\n`, log: open, env: { MOCK_AGENTS: BUSY },
      setup: (repo) => { const q = join(repo, '..', `${basename(repo)}-bin/heavy/queue`); mkdirSync(q, { recursive: true }); writeFileSync(join(q, `000000000001-${process.pid}-tester@${basename(repo)}`), `060 ${nowS()}\n`); } },
    'notify: a seat that works on a task it reported BLOCKED is told (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', log: () => `${open()}${day(10)} dev-b T-2 BLOCKED\n`, env: { MOCK_AGENTS: BUSY.replace('"dev-b","agent_status":"idle"', '"dev-b","agent_status":"working"') } },
    'notify: a seat at a dialog, on a task it reported BLOCKED, is named for later (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', log: () => `${open()}${day(10)} dev-b T-2 BLOCKED\n`, env: { MOCK_AGENTS: BUSY.replace('"dev-b","agent_status":"idle"', '"dev-b","agent_status":"blocked"') } },
    'notify: a dialog that herdr reports as idle, on a task the seat reported BLOCKED (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', log: () => `${open()}${day(10)} dev-b T-2 BLOCKED\n`, env: { MOCK_AGENTS: BUSY }, files: () => ({ 'seats/dev-b.owner-wait': `${nowS()} Bash 1 x\nAllow?\n` }) },
    'notify: herdr does not answer (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', log: () => `${open()}${day(10)} dev-b T-2 BLOCKED\n`, env: { MOCK_DOWN: '1' } },
    'notify: herdr answers with no list of agents (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', log: () => `${open()}${day(10)} dev-b T-2 BLOCKED\n`, env: { MOCK_AGENTS: 'starting' } },
    'notify: a seat with no open task that does not run is not named for later (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', conf: `${CONF}seat dev-c claude dev\n`, log: open, env: { MOCK_AGENTS: IDLE } },
    'notify: a seat that left team.conf with a task open is told (061)': { args: ['notify', 'AGENTS.md', 'a rule'], role: 'lead', log: () => `${open()}${day(10)} dev-c T-3 DISPATCH round=1\n`, env: { MOCK_AGENTS: BUSY } },
    'notify: one argument': { args: ['notify', 'AGENTS.md'], role: 'lead' },
  };
  const { effects, refused } = compare(cases, CONF, assert);
  const n = run('bash', cases['notify: a seat with a run but no open task is told; the others are named (061)']!, CONF);
  assert.match(n.out, /^told 3 seat\(s\) at work\.\nnot told, no open task and no run: dev-c\n/); assert.match(n.herdr, /agent prompt tester \[squad\] Rule changed/);
  const blocked = run('bash', cases['notify: a seat that works on a task it reported BLOCKED is told (061)']!, CONF);
  assert.match(blocked.out, /^told 2 seat\(s\) at work\.\n$/); assert.match(blocked.herdr, /agent prompt dev-b \[squad\] Rule changed/);
  for (const how of ['herdr does not answer', 'herdr answers with no list of agents']) {
    const down = run('bash', cases[`notify: ${how} (061)`]!, CONF);
    assert.match(down.out, /dev-b \(.*Send the rule again/); assert.doesNotMatch(down.out, /no open task and no run/); // squad cannot tell that it is not at work
  }
  const dialog = run('bash', cases['notify: a seat at a dialog, on a task it reported BLOCKED, is named for later (061)']!, CONF);
  assert.match(dialog.out, /nothing may be typed into the pane now\):.* dev-b \(dialog\)\. Send the rule again/); assert.doesNotMatch(dialog.out, /no open task and no run:.*dev-b/);
  const narrow = run('bash', cases['notify: a dialog that herdr reports as idle, on a task the seat reported BLOCKED (061)']!, CONF);
  assert.match(narrow.out, /nothing may be typed into the pane now\):.* dev-b \(dialog\)\. Send the rule again/); assert.doesNotMatch(narrow.out, /no open task and no run:.*dev-b/);
  const off = run('bash', cases['notify: a seat with no open task that does not run is not named for later (061)']!, CONF);
  assert.match(off.out, /not told, no open task and no run: dev-c\n/); assert.doesNotMatch(off.out, /into the pane now\):.*dev-c/);
  const gone = run('bash', cases['notify: a seat that left team.conf with a task open is told (061)']!, CONF);
  assert.match(gone.out, /^told 3 seat\(s\) at work\.\n$/); assert.match(gone.herdr, /agent prompt dev-c \[squad\] Rule changed/);
  const lane = run('bash', cases['notify: a seat that waits for the lane with no open task is told (061)']!, CONF);
  assert.match(lane.out, /^told 3 seat\(s\) at work\./); assert.match(lane.herdr, /agent prompt tester \[squad\] Rule changed/);
  if (!process.env.ONLY) assert.ok(effects >= 8 && refused >= 5, `bash made ${effects} effects and refused ${refused} calls`); // the test is not empty
});
