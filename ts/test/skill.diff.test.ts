// Differential test of team.conf's seat_skill (ticket 041b): the skill that a dispatch types before the task line,
// bash's `squad dispatch` against squad-ts. A skill that the seat cannot find: the plain line, and a warning.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { run, type Case, type Out } from './cmdlib.ts';

const SEATS = 'seat lead claude lead\nseat dev-a claude dev\nseat rev codex reviewer dev-a\nseat dev-g gemini dev\nnotify_os off\nplan optional\n';
const CONF = `${SEATS}seat_skill dev task /probe-dev\nseat_skill dev fix /probe-fix\nseat_skill reviewer task /probe-rev\n`;
const D = '2026-12-01 10:00:00';
const started = `${D} dev-a T-1 DISPATCH round=1\n${D} dev-a T-1 DONE\n`;
const S = 'SKILL.md', skill = '---\nname: x\n---\nx\n';
const HOME: Case['env'] = { MOCK_AGENTS: JSON.stringify({ result: { agents: ['lead', 'dev-a', 'rev', 'dev-g'].map((name) => ({ name, agent_status: 'idle' })) } }),
  MOCK_PANE_TEXT: 'Claude Code\n❯ ', SQUAD_MODEL_WAIT: '0', SQUAD_DISPATCH_WAIT: '1',
  MOCK_ON_PROMPT: 'case "$4" in /clear) ;; *) printf "%s\\n❯ \\n" "$4" >"$MOCK_PANE_FILE" ;; esac', MOCK_PANE_FILE: '.team/pane' };
const user = (dirs: string[]) => (repo: string): void => { for (const d of dirs) put(`${repo}-bin/home/${d}`); };
const put = (d: string): void => { mkdirSync(d, { recursive: true }); writeFileSync(`${d}/${S}`, skill); };
const all = user(['.claude/skills/probe-dev', '.claude/skills/probe-fix', '.agents/skills/probe-rev']);
// gawk only warns of a missing file, runs END and exits 2; BWK awk and mawk stop
const gawkLike = (r: string): void => { const f = `${r}-bin/bin/awk`; writeFileSync(f, `#!/bin/bash
f=\${!#}
case "$f" in */events.log) [ -e "$f" ] || { /usr/bin/awk "\${@:1:$#-1}" /dev/null; exit 2; } ;; esac
exec /usr/bin/awk "$@"
`); chmodSync(f, 0o755); };
const brief = (): Record<string, string> => ({ 'tasks/T-1.md': '# T-1\n' });

test('a skill before the task line: squad-ts does what bash does', () => {
  // want: how the typed task line begins; warn: the seat has no such skill
  const cases: Record<string, Case & { want: RegExp; warn?: boolean }> = {
    'a first task': { args: ['dispatch', 'dev-a', 'T-1'], setup: all, want: /^\/probe-dev Task T-1 is yours\./ },
    "the lead's own text": { args: ['dispatch', 'dev-a', 'T-1', 'Do', 'it.'], setup: all, want: /^\/probe-dev Do it\./ },
    'a text that is a command already': { args: ['dispatch', 'dev-a', 'T-1', '/other', 'x'], setup: all, want: /^\/other x/ },
    'a text with |/ and |$ inside': { args: ['dispatch', 'dev-a', 'T-1', 'Run printf x |/usr/bin/wc |$PAGER'], setup: all, want: /^\/probe-dev Run printf x/ },
    'a text that ends with newlines': { args: ['dispatch', 'dev-a', 'T-1', 'Do it.\n\n'], setup: all, want: /^\/probe-dev Do it\./ },
    'a text that ends with newlines, no setting': { args: ['dispatch', 'dev-a', 'T-1', 'Do it.\n\n'], conf: SEATS, setup: all, want: /^Do it\./ },
    'a blank text: no skill hides that it is not taken': { args: ['dispatch', 'dev-a', 'T-1', ' '], setup: all, want: /^\s*$/ },
    'an empty text is no text': { args: ['dispatch', 'dev-a', 'T-1', ''], setup: all, want: /^\/probe-dev Task T-1 is yours\./ },
    'no events.log yet, an awk that reads on after a missing file (gawk)': { args: ['dispatch', 'dev-a', 'T-1'], setup: (r) => { all(r); rmSync(`${r}/.team/events.log`); gawkLike(r); }, want: /^\/probe-dev Task T-1 is yours\./ },
    'after a FAIL and then CHANGES': { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${started}${D} tester T-1 FAIL report=x\n${D} rev T-1 CHANGES report=x\n`, setup: all, want: /^\/probe-fix / },
    'after a FAIL and then a reviewer that approves': { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${started}${D} tester T-1 FAIL report=x\n${D} rev T-1 APPROVE report=x\n`, setup: all, want: /^\/probe-fix / },
    'a fixed FAIL, then CHANGES: no skill': { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${started}${D} tester T-1 FAIL report=x\n${D} dev-a T-1 DISPATCH round=2\n${D} dev-a T-1 DONE\n${D} rev T-1 CHANGES report=x\n`, setup: all, want: /^T-1 needs changes\.|^Task T-1/ },
    "another task's FAIL": { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${D} dev-b T-2 DISPATCH round=1\n${D} dev-b T-2 DONE\n${D} tester T-2 FAIL report=x\n`, setup: all, want: /^\/probe-dev Task T-1 is yours\./ },
    'a FAIL, then a PASS: no skill': { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${started}${D} tester T-1 FAIL report=x\n${D} tester T-1 PASS\n`, setup: all, want: /^(T-1|Task T-1) / },
    'a FAIL line with no date does not count': { args: ['dispatch', 'dev-a', 'T-1'], log: () => '10:00:00 tester T-1 FAIL report=x\n', setup: all, want: /^\/probe-dev / },
    'a text that starts with $': { args: ['dispatch', 'dev-a', 'T-1', '$other x'], setup: all, want: /^\$other x/ },
    'the skill is in the folder that CLAUDE_CONFIG_DIR names': { args: ['dispatch', 'dev-a', 'T-1'], env: { CLAUDE_CONFIG_DIR: 'cc' }, setup: (r) => put(`${r}/cc/skills/probe-dev`), want: /^\/probe-dev Task T-1/ },
    'a Codex seat does not look there': { args: ['dispatch', 'rev', 'T-1'], log: () => started, setup: (r) => put(`${r}/cc/skills/probe-rev`), env: { CLAUDE_CONFIG_DIR: 'cc', MOCK_PANE_TEXT: '› ' }, want: /^Review task T-1/, warn: true },
    "a Codex skill in the worktree where a reviewer works": { args: ['dispatch', 'rev', 'T-1'], log: () => started, setup: (r) => put(`${r}-team/integration/.agents/skills/probe-rev`), env: { MOCK_PANE_TEXT: '› ' }, want: /^\$probe-rev Review task T-1/ },
    'after a FAIL': { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${started}${D} tester T-1 FAIL report=x\n`, setup: all, want: /^\/probe-fix T-1 needs changes\.|^\/probe-fix Task T-1/ },
    'sent back from a candidate': { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${started}${D} lead T-1 APPROVE\n${D} lead T-1 SENT_BACK from=CANDIDATE-1 log=/x/step-1.log\n`, setup: all, want: /^\/probe-fix T-1 was sent back/ },
    'after a review with changes: no skill': { args: ['dispatch', 'dev-a', 'T-1'], log: () => `${started}${D} rev T-1 CHANGES report=x\n`, setup: all, want: /^T-1 needs changes\.|^Task T-1/ },
    'a reviewer on Codex': { args: ['dispatch', 'rev', 'T-1'], log: () => started, setup: all, env: { MOCK_PANE_TEXT: '› ' }, want: /^\$probe-rev Review task T-1/ },
    'an agent that types no skill': { args: ['dispatch', 'dev-g', 'T-1'], setup: all, want: /^Task T-1 is yours\./ },
    'the skill is not installed': { args: ['dispatch', 'dev-a', 'T-1'], want: /^Task T-1 is yours\./, warn: true },
    "the skill is in the seat's worktree": { args: ['dispatch', 'dev-a', 'T-1'], setup: (r) => put(`${r}-team/dev-a/.claude/skills/probe-dev`), want: /^\/probe-dev Task T-1/ },
    'a skill of another folder for Claude Code': { args: ['dispatch', 'dev-a', 'T-1'], env: { CLAUDE_CONFIG_DIR: '/nonexistent' }, setup: all, want: /^Task T-1 is yours\./, warn: true },
    'the setting stands before the seats': { args: ['dispatch', 'dev-a', 'T-1'], conf: `seat_skill dev task /probe-dev\n${SEATS}`, setup: all, want: /^\/probe-dev Task T-1/ },
    'no setting': { args: ['dispatch', 'dev-a', 'T-1'], conf: SEATS, setup: all, want: /^Task T-1 is yours\./ },
  };
  for (const c of Object.values(cases)) { c.files = brief; c.env = { ...HOME, ...c.env }; }
  const noId = (o: Out): Out => ({ ...o, events: o.events.map((e) => e.replace(/id=[0-9]+-\S+/, 'id=N')) }); // an intent's id is a process and a random number, which cmdlib takes for a time when it looks like one
  for (const [name, c] of Object.entries(cases)) {
    const looks = (o: Out): Out => (name.startsWith('a blank text') ? { ...o, herdr: [...new Set(o.herdr.split('\n'))].join('\n') } : o); // it waits a second for a start: the number of looks is the clock's
    const b = looks(noId(run('bash', c, CONF))), t = looks(noId(run('ts', c, CONF)));
    assert.deepEqual(t, b, name);
    const line = b.herdr.split('\n').filter((l) => / agent prompt /.test(l) && !l.endsWith(' /clear')).at(-1)?.replace(/^.* agent prompt \S+ /, '') ?? b.out + b.err;
    assert.match(line, c.want, name);
    if (name.startsWith('a text that ends with newlines')) assert.match(b.herdr, /Do it\.\n\n/, name);
    assert.equal(/no skill/.test(b.out + b.err), c.warn === true, `${name}: the warning`);
  }
});

test('a wrong seat_skill line is refused', () => {
  for (const l of ['seat_skill', 'seat_skill dev /x', 'seat_skill dev task x', 'seat_skill dev task /a;b', 'seat_skill lead task /x', 'seat_skill reviewer fix /x', 'seat_skill dev task /x y', 'seat_skill dev\u00a0task /x', 'seat_skill dev task /x\nseat_skill dev  task /y']) {
    const [b, t] = (['bash', 'ts'] as const).map((w) => run(w, { args: ['state', '--check'], conf: `${SEATS}${l}\n`, env: { LC_ALL: 'en_US.UTF-8' } }, SEATS));
    assert.match(b!.err, /seat_skill/, l); assert.notEqual(b!.code, 0, l); assert.equal(t!.err, b!.err, l); assert.equal(t!.code, b!.code, l);
  }
});
