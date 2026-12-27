// Differential test of the lead's clear (ticket 041a): bash's `lead_clear_tick` and `squad-ts _tick lead-clear` on two
// copies of the same team. After a merge, a lead whose last model call held more than lead_clear_tokens writes
// HANDOFF.md, then gets /clear and one line to go on. Compared: exit, the herdr calls, the observer's files, the new events.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const BASE = 'seat lead claude lead\nseat dev-a claude dev\nnotify_os off\n', CONF = `${BASE}lead_clear_tokens 200000\n`;
const D = '2026-12-01 10:00:00';
const agents = (lead: string): string => `{"result":{"agents":[{"name":"lead","agent_status":"${lead}","pane_id":"w1:p1"},{"name":"dev-a","agent_status":"working","pane_id":"w1:p2"}]}}`;
const call = (id: string, read: number): string => `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T10:00:00.000Z', message: { id, model: 'claude-opus-5-6', usage: { input_tokens: 10, cache_read_input_tokens: read, cache_creation_input_tokens: 500, output_tokens: 90 } } })}\n`;
const DAY = 86400;

// The lead's pane: an empty prompt, and the first line of a new conversation above it
const PANE = 'Claude Code\n> [squad] Your conversation was cleared; the work goes on.\n❯ ';
const CLEARS = '[ "$3 $4" != "lead /clear" ] || echo sess-2 >"$SESSION"'; // as Claude Code's hook does at a /clear

// The first herdr call of a tick starts this in the background: it acts once the lead's mark is `going`
const onceGoing = (act: string): string => `{ mkdir "$ROOT/hooked" && { n=0; until grep -q '^going' .team/observer/.lead-clear || [ $((n += 1)) -gt 400 ]; do sleep 0.05; done; ${act}; }; } >/dev/null 2>&1 &`;

// codex: the text of the lead's Codex session. hook: runs at each herdr call. files: under .team, @60 in a text is the time 60 seconds before the run; age: seconds before now (default: 2 days); tick: bash's function and squad-ts's word for it
interface Case { log: string; session?: string; files?: Record<string, string>; age?: Record<string, number>; conf?: string; env?: Record<string, string>; now?: string; tick?: readonly [string, string]; lock?: boolean; codex?: string; hook?: string }
interface Out { code: number | null; herdr: string; sent: string; files: string[]; events: string[] }

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const repo = teamRepo(c.conf ?? CONF, c.log);
  const root = join(repo, '..', `${repo.split('/').pop()}-bin`);
  const [fn, word] = c.tick ?? ['lead_clear_tick', 'lead-clear'];
  const now = Math.floor(Date.now() / 1000);
  try {
    for (const d of ['bin', 'heavy', 'claude/projects/p/sess-1/subagents']) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR.replace('\n', () => `\n${c.hook ?? ''}\n`)}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(join(repo, '.team/seats'), { recursive: true });
    writeFileSync(join(repo, '.team/seats/lead.session'), `${c.now ?? 'sess-1'}\n`);
    if (c.session !== undefined) writeFileSync(join(root, `claude/projects/p/${c.now ?? 'sess-1'}.jsonl`), c.session.replace(/@iso(\d+)/g, (_, ago) => new Date((now - Number(ago)) * 1000 + 999).toISOString()));
    if (c.codex !== undefined) { mkdirSync(join(root, 'codex/sessions'), { recursive: true }); writeFileSync(join(root, 'codex/sessions/rollout-x-sess-1.jsonl'), c.codex); }
    writeFileSync(join(root, 'claude/projects/p/sess-1/subagents/a.jsonl'), call('sub', 900000)); // a subagent's context is not the lead's
    for (const [n, text] of Object.entries(c.files ?? {})) {
      const f = join(repo, '.team', n); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text.replace(/@(-?\d+)/, (_, ago) => String(now - Number(ago))));
      const at = now - (c.age?.[n] ?? 2 * DAY); utimesSync(f, at, at);
    }
    if (c.lock) { mkdirSync(join(repo, '.team/observer'), { recursive: true }); symlinkSync(String(process.pid), join(repo, '.team/observer/.lead-clear.tick')); }
    const e = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), MOCK_AGENTS: agents('idle'), MOCK_PANE_TEXT: PANE,
      MOCK_ON_PROMPT: CLEARS, SESSION: join(repo, '.team/seats/lead.session'), SQUAD_HEAVY_DIR: join(root, 'heavy'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CODEX_HOME: join(root, 'codex'), ROOT: root, MOCK_PANE_FILE: join(root, 'pane'),
      SQUAD_MODEL_WAIT: '0', SQUAD_CLEAR_WAIT: '1', ...c.env };
    const r = cmd === 'bash'
      ? spawnSync('bash', [driver(`${fn}\n`)], { cwd: repo, encoding: 'latin1', env: e })
      : spawnSync('node', [TS, ...(word === 'watch' ? ['watch', '--once'] : ['_tick', word])], { cwd: repo, encoding: 'latin1', env: e });
    const flat = (s: string): string => s.split(repo).join('REPO');
    const herdr = existsSync(join(root, 'log')) ? flat(herdrLog(readFileSync(join(root, 'log'), 'latin1'))) : '';
    const sent = herdr.split('\n').filter((l) => l.includes('agent prompt lead')).join('\n');
    const obs = join(repo, '.team/observer');
    const files = existsSync(obs) ? readdirSync(obs).sort().filter((n) => n.startsWith('.lead') && lstatSync(join(obs, n)).isFile())
      .map((n) => `${n}: ${readFileSync(join(obs, n), 'latin1').replace(/\b[0-9]{10}\b/, (x) => (Number(x) >= now ? 'NOW' : `@${now - Number(x)}`)).trimEnd()}`) : [];
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(c.log.split('\n').filter((l) => l !== '').length).map((l) => l.slice(20));
    return { code: r.status, herdr, sent, files, events };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

const merged = `${D} dev-a T-1 DISPATCH round=1\n${D} lead T-1 MERGE sha=abc\n`;
const big = call('a', 100) + call('b', 250000), small = call('a', 250000) + call('b', 90000);
// 250000 in, 600 out: as many as big
const tokenCount = (n: number): string => `${JSON.stringify({ timestamp: '2026-12-01T10:00:00.000Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: n, cached_input_tokens: n - 100, output_tokens: 600, total_tokens: n + 600 }, last_token_usage: { input_tokens: n, cached_input_tokens: n - 100, output_tokens: 600, total_tokens: n + 600 } } } })}\n`;
// a message that reached the lead some seconds before the run, and the mark of a compaction, as Claude Code writes them
const told = (ago: number, more: object = {}): string => `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'x' }, timestamp: `@iso${ago}`, ...more })}\n`;
const queued = (ago: number): string => `${JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'x' }, timestamp: `@iso${ago}` })}\n`;
// the last 2,000,000 bytes of it start at the second byte of a letter
const cutLetter = ((): string => {
  const end = `\n${call('a', 100)}${call('b', 250000)}`, text = 'ă'.repeat(1_100_000);
  return text + ((Buffer.byteLength(end) % 2) === 0 ? 'x' : '') + end;
})();
const compacted = `${JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'x' })}\n`;
const M = 'observer/.lead-clear';
const mark = (phase: string, ago = 120, key = 'b'): Record<string, string> => ({ [M]: `${phase} 250600 @${ago} sess-1 ${key}\n` });
const wrote = { ...mark('asked'), 'HANDOFF.md': 'next: T-2\n' }, later = { [M]: 120, 'HANDOFF.md': 60 };
const notice = { 'observer/.notices/dev-a-T-2': '1 1 dev-a DONE T-2\nx\n' };

test('the lead is cleared after a merge when its conversation is large: squad-ts does what bash does', () => {
  type Want = 'typed' | 'nothing' | 'ask' | 'clear' | 'sent' | 'line' | 'done';
  // left: the mark that stays (its phase), '' for none
  const cases: Record<string, Case & { want: Want; left?: string }> = {
    'a merge and a large conversation: the handoff is asked for': { want: 'ask', log: merged, session: big },
    'a candidate merge counts too': { want: 'ask', log: `${D} lead CANDIDATE-1 CANDIDATE_MERGED sha=abc\n`, session: big },
    'a line cut in the middle is no call': { want: 'ask', log: merged, session: `${big}{"type":"assist` },
    'a small conversation': { want: 'nothing', log: merged, session: small },
    'no session file: not measured': { want: 'nothing', log: merged },
    'no merge yet': { want: 'nothing', log: `${D} dev-a T-1 DISPATCH round=1\n`, session: big },
    'no merge since the last clear': { want: 'nothing', log: merged, session: big, files: { 'observer/.lead-cleared': '1\n' } },
    'a new merge since the last clear': { want: 'ask', log: `${merged}${D} lead T-2 MERGE sha=abd\n`, session: big, files: { 'observer/.lead-cleared': '1\n' } },
    'the setting is 0: off': { want: 'nothing', log: merged, session: big, conf: `${BASE}lead_clear_tokens 0\n` },
    'no setting: off': { want: 'nothing', log: merged, session: big, conf: BASE },
    'the setting is higher': { want: 'nothing', log: merged, session: big, conf: `${BASE}lead_clear_tokens 300000\n` },
    'the setting is lower': { want: 'ask', log: merged, session: small, conf: `${BASE}lead_clear_tokens 80000\n` },
    'the lead works': { want: 'nothing', log: merged, session: big, env: { MOCK_AGENTS: agents('working') } },
    'the lead runs a heavy check': { want: 'nothing', log: merged, session: big, files: { 'seats/lead.heartbeat': '@0\n' } },
    'an agent with no clear command': { want: 'nothing', left: 'asked', log: merged, session: big, files: wrote, age: later, conf: CONF.replace('lead claude', 'lead gemini') },
    'a merge line with no date': { want: 'nothing', log: '10:00:00 lead T-1 MERGE sha=abc\n', session: big },
    'exactly the limit': { want: 'nothing', log: merged, session: big, conf: `${BASE}lead_clear_tokens 250600\n` },
    'a limit of seven digits': { want: 'nothing', log: merged, session: big, conf: `${BASE}lead_clear_tokens 1000000\n` },
    'a limit with a leading zero': { want: 'nothing', log: merged, session: big, conf: `${BASE}lead_clear_tokens 0300000\n` },
    'a long line after the last call': { want: 'ask', log: merged, session: `${big}{"type":"user","x":"${'x'.repeat(100000)}"}\n` },
    'a lead on Codex: not cleared': { want: 'nothing', log: merged, codex: tokenCount(250000), conf: CONF.replace('lead claude', 'lead codex'), env: { MOCK_PANE_TEXT: '› ' } },
    'a notice is open': { want: 'nothing', log: merged, session: big, files: notice },
    'a line for the lead is kept': { want: 'nothing', log: merged, session: big, files: { 'observer/.lead-lines/1-1-1': 'x\n' } },
    'the work is done: the owner may talk to the lead': { want: 'nothing', log: merged, session: big, files: { 'READY.md': 'x\n' } },
    'an old READY.md and an open task': { want: 'ask', log: merged, session: big, files: { 'READY.md': 'x\n', 'TASKS.md': '| T-9 | a | - | todo | |\n' } },
    'the question is not sent: asked again later': { want: 'nothing', left: '', log: merged, session: big, env: { MOCK_FAIL_PROMPT: 'lead' } },
    'asked, no handoff yet': { want: 'nothing', left: 'asked', log: merged, session: big, files: mark('asked') },
    'an old handoff does not count': { want: 'nothing', left: 'asked', log: merged, session: big, files: wrote, age: { [M]: 60, 'HANDOFF.md': 600 } },
    'asked 25 min ago, no handoff: waits': { want: 'nothing', left: 'asked', log: merged, session: big, files: mark('asked', 1500) },
    'asked over 30 min ago, no handoff: asked again': { want: 'ask', log: merged, session: big, files: mark('asked', 1900) },
    'asked at a time ahead of the clock, no handoff: asked again (065)': { want: 'ask', log: merged, session: big, files: mark('asked', -3600) },
    'asked, but another conversation runs now': { want: 'nothing', left: '', log: merged, now: 'sess-7', session: big, files: wrote, age: later },
    'the handoff is written: the clear, then the line': { want: 'clear', log: merged, session: big, files: wrote, age: later },
    'written at an earlier look, nothing since: the clear': { want: 'clear', log: merged, session: big, files: { ...mark('written'), 'HANDOFF.md': 'x\n' } },
    'the lead went on after the handoff: asked again at the next look': { want: 'nothing', left: '', log: merged, session: big, files: { ...mark('written', 120, 'a'), 'HANDOFF.md': 'x\n' } },
    'the lead went on and corrected the handoff: the clear': { want: 'clear', log: merged, session: big, files: { ...mark('written', 120, 'a'), 'HANDOFF.md': 'x\n' }, age: later },
    'a message came after the handoff, before any look: asked again at the next look': { want: 'nothing', left: '', log: merged, session: told(100) + big + told(30) + call('c', 250000), files: wrote, age: later },
    'a message came in the second of the handoff: asked again at the next look': { want: 'nothing', left: '', log: merged, session: big + told(60) + call('c', 250000), files: wrote, age: later },
    'a message was queued into the turn after the handoff: asked again at the next look': { want: 'nothing', left: '', log: merged, session: big + queued(30) + call('c', 250000), files: wrote, age: later },
    'only tool results and meta lines after the handoff: the clear': { want: 'clear', log: merged, session: told(100) + big + told(30, { message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } }) + told(20, { isMeta: true }), files: wrote, age: later },
    'the part that is read starts inside a letter (UTF-8)': { want: 'ask', log: merged, session: cutLetter, env: { LC_ALL: 'en_US.UTF-8' } },
    'compacted since its last call: not measured': { want: 'nothing', left: '', log: merged, session: big + compacted },
    'a call after a compaction counts': { want: 'ask', log: merged, session: small + compacted + big },
    'a /clear is stuck in its input line: no question is typed behind it': { want: 'nothing', left: '', log: merged, session: big, env: { MOCK_PANE_TEXT: 'Claude Code\n❯ /clear' } },
    'a text stands in its input line (the owner writes, or a suggested prompt): no question, the clear could not follow': { want: 'nothing', left: '', log: merged, session: big, env: { MOCK_PANE_TEXT: 'Claude Code\n❯ run the next candidate' } },
    'the handoff is written, a notice came less than 3 min after the question: the clear, the notice stays for the new conversation (067)': { want: 'clear', log: merged, session: big, files: { ...wrote, ...notice }, age: later },
    'the handoff is written, a line is kept: the clear (067)': { want: 'clear', log: merged, session: big, files: { ...wrote, 'observer/.lead-lines/1-1-1': 'x\n' }, age: later },
    'the handoff is written, a notice waits, asked 4 min ago: the clear waits (067)': { want: 'nothing', left: 'written', log: merged, session: big, files: { ...wrote, ...mark('asked', 240), ...notice }, age: later },
    'the handoff is written, the lead works: the clear waits': { want: 'nothing', left: 'asked', log: merged, session: big, files: wrote, age: later, env: { MOCK_AGENTS: agents('working') } },
    'the clear is refused and no new conversation comes': { want: 'nothing', left: 'going', log: merged, session: big, files: wrote, age: later, env: { MOCK_FAIL_PROMPT: 'lead' } },
    "the clear is typed but herdr's answer fails: the line goes out": { want: 'clear', log: merged, session: big, files: wrote, age: later, env: { MOCK_ON_PROMPT: `${CLEARS}; [ "$4" != /clear ] || exit 1` } },
    'the clear is typed, no new conversation yet: no line': { want: 'nothing', left: 'going', log: merged, session: big, files: wrote, age: later, env: { MOCK_ON_PROMPT: '' } },
    'the owner writes at the prompt: /clear is not typed behind it': { want: 'nothing', left: 'written', log: merged, session: big, files: wrote, age: later, env: { MOCK_PANE_TEXT: 'Claude Code\n❯ and for the login page I want' } },
    'the owner writes, a list of files stands below the input box': { want: 'nothing', left: 'written', log: merged, session: big, files: wrote, age: later, env: { MOCK_PANE_TEXT: 'Claude Code\n────────────────\n❯ look at @src/\n────────────────\n  @src/file0.ts\n  @src/file1.ts\n  @src/file2.ts\n  @src/file3.ts\n  @src/file4.ts\n  @src/file5.ts' } },
    'the owner writes, the first row of the text is empty': { want: 'nothing', left: 'written', log: merged, session: big, files: wrote, age: later, env: { MOCK_PANE_TEXT: 'Claude Code\n────────────────\n❯ \n  and for the login page\n────────────────\n  status' } },
    'the pane cannot be read: nothing is typed': { want: 'nothing', left: 'written', log: merged, session: big, files: wrote, age: later, env: { MOCK_PANE_TEXT: '' } },
    'an empty prompt in a frame, three rows of status: the clear': { want: 'typed', log: merged, session: big, files: wrote, age: later, env: { MOCK_PANE_TEXT: 'Claude Code\n────────────────\n❯ \n────────────────\n  1\n  2\n  3' } },
    'a notice comes just before the clear, asked 4 min ago: it waits': { want: 'nothing', left: 'written', log: merged, session: big, files: { ...wrote, ...mark('asked', 240) }, age: later, env: { SQUAD_MODEL_WAIT: '4' },
      hook: onceGoing('mkdir -p .team/observer/.notices; echo x >.team/observer/.notices/dev-a-T-2') },
    'the lead starts to work just before the clear: it waits': { want: 'nothing', left: 'written', log: merged, session: big, files: wrote, age: later, env: { SQUAD_MODEL_WAIT: '4', NEXT: call('c', 250000) },
      hook: onceGoing('printf "%s" "$NEXT" >>"$ROOT/claude/projects/p/sess-1.jsonl"') },
    'the prompt comes a moment after the clear: the line goes out in the same tick': { want: 'clear', log: merged, session: big, files: wrote, age: later,
      env: { MOCK_ON_PROMPT: `${CLEARS}; [ "$4" != /clear ] || { echo "❯ /clear" >"$ROOT/pane"; ( sleep 2; rm "$ROOT/pane" ) & }` } },
    'another message had a call, then the first line starts no turn: that call is kept': { want: 'sent', left: 'line', log: merged, now: 'sess-2', session: small, files: mark('going', 200), env: { MOCK_PANE_TEXT: 'Claude Code\n❯ ' } },
    'the first line starts no turn: not cleared yet': { want: 'sent', left: 'line', log: merged, session: big, files: wrote, age: later, env: { MOCK_PANE_TEXT: 'Claude Code\n❯ ' } },
    'a watch stopped before the clear: waits, then starts over': { want: 'nothing', left: 'going', log: merged, session: big, files: mark('going', 60) },
    'a watch stopped before the clear, 2 min ago': { want: 'nothing', left: '', log: merged, session: big, files: mark('going', 130) },
    'a watch stopped between the clear and the line: the line goes out': { want: 'line', log: merged, now: 'sess-2', files: mark('going', 600) },
    'another message came first in the new conversation: the line still goes out': { want: 'line', log: merged, now: 'sess-2', session: small, files: mark('going', 200) },
    'the new conversation is not at its prompt: the line waits': { want: 'nothing', left: 'going', log: merged, now: 'sess-2', files: mark('going', 60), env: { MOCK_PANE_TEXT: '❯ /clear' } },
    'the line did not start a turn: sent again': { want: 'line', log: merged, now: 'sess-2', files: mark('line', 60, '') },
    'another message had a call before the line, and the line did not start a turn: sent again': { want: 'line', log: merged, now: 'sess-2', session: small, files: mark('line', 60, 'b') },
    'another message had a call before the line, and the line started a turn: done': { want: 'done', log: merged, now: 'sess-2', session: small, files: mark('line', 60, 'a') },
    'the line started a turn: done, nothing sent again': { want: 'done', log: merged, now: 'sess-2', session: small, files: mark('line', 60, '') },
    'the line started a turn, the token count of the mark is damaged: done, with 0 (065)': { want: 'done', log: merged, now: 'sess-2', session: small, files: { [M]: 'line 08 @60 sess-1 \n' } },
    'the lead works on the line: done': { want: 'done', log: merged, now: 'sess-2', files: mark('line', 60, ''), env: { MOCK_AGENTS: agents('working') } },
  };
  for (const [name, { want, left, ...c }] of Object.entries(cases).filter(([n]) => n.includes(process.env.ONLY ?? ''))) { // ONLY: a part of the case names, to run fewer
    const b = run('bash', c), t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    const once = (s: string): string => (want === 'sent' || name.startsWith('the prompt comes a moment') || name.startsWith('an empty prompt in a frame') ? s.replace(/^((?:.*\n){1,2}?)\1+/gm, '$1') : s); // a look each second: their number is the clock's
    assert.equal(once(t.herdr), once(b.herdr), `${name}: herdr calls`);
    assert.deepEqual(t.files, b.files, `${name}: the observer's files`);
    assert.deepEqual(t.events, b.events, `${name}: events.log`);
    const phase = b.files.find((f) => f.startsWith('.lead-clear: '))?.split(' ')[1] ?? '';
    assert.equal(b.code, 0, `${name}: bash's exit`);
    if (left !== undefined) assert.equal(phase, left, `${name}: the mark`);
    if (left === 'written' && name.includes('4 min')) assert.match(b.files.join('\n'), /^\.lead-clear: written 250600 @24\d /m, `${name}: its time stays the question's`);
    if (want === 'nothing') { assert.doesNotMatch(b.sent, /was cleared/, name); assert.deepEqual(b.events, [], name); }
    if (want === 'nothing' && c.env?.MOCK_FAIL_PROMPT === undefined && c.env?.MOCK_ON_PROMPT === undefined) assert.equal(b.sent, '', name);
    if (want === 'ask') { assert.match(b.sent, /HANDOFF\.md/, name); assert.doesNotMatch(b.sent, /\/clear/, name); assert.match(b.files.join('\n'), c.conf?.includes('80000') ? /^\.lead-clear: asked 90600 NOW sess-1 b$/m : /^\.lead-clear: asked 250600 NOW sess-1 \S+$/m, name); }
    if (want === 'sent') assert.match(b.sent, /was cleared/, name);
    if (name.startsWith('another message had a call, then')) assert.deepEqual(b.files, ['.lead-clear: line 250600 NOW sess-1 b'], name);
    if (want === 'clear') assert.match(b.herdr, /agent prompt lead \/clear[\s\S]*agent prompt lead \[squad\] Your conversation was cleared/, name);
    if (want === 'typed') assert.match(b.sent, /\/clear/, name);
    if (want === 'sent') assert.deepEqual(b.events, [], name);
    if (want === 'line') { assert.doesNotMatch(b.sent, /\/clear/, name); assert.match(b.sent, /was cleared/, name); }
    if (want === 'done') assert.equal(b.sent, '', name);
    if (want === 'clear' || want === 'line' || want === 'done') { assert.deepEqual(b.events, [`lead - SEAT_CLEARED tokens=${name.includes('is damaged') ? 0 : 250600}`], name); assert.deepEqual(b.files, ['.lead-cleared: 1'], name); }
  }
});

// the lead acts on what this command prints: a candidate's line names its tasks as "tasks=T-1 T-2 T-3"
test('the command in the first line of a cleared lead finds a task in its candidate, wherever it stands', () => {
  const texts = [run('bash', { log: merged, now: 'sess-2', files: mark('going', 200) }).sent, ...['lead', 'observer'].map((r) => readFileSync(join(import.meta.dirname, `../../templates/roles/${r}.md`), 'utf8'))];
  for (const text of texts) {
    const cmd = /grep [^`]*?events\.log/.exec(text)![0];
    for (const [tasks, ids] of [['T-1 T-2 T-3', ['T-1', 'T-2', 'T-3']], ['T-1', ['T-1']]] as const) for (const id of ids) {
      const repo = teamRepo(CONF, `${D} lead CANDIDATE-1 CANDIDATE sha=a base=b tasks=${tasks}\n${D} lead T-11 MERGE\n${D} lead ${id} APPROVE\n`);
      const r = spawnSync('bash', ['-c', cmd.replace('<ID>', id).replace(/ (REPO|\$TEAM_DIR)\S*\/events\.log| \S*events\.log/, ' .team/events.log')], { cwd: repo, encoding: 'utf8' });
      rmSync(repo, { recursive: true, force: true });
      assert.deepEqual(r.stdout.split('\n').filter((l) => l !== '').map((l) => l.split(' ')[4] ?? ''), ['CANDIDATE', 'APPROVE'], `${id} in "${tasks}": ${cmd}`);
    }
  }
});

test('the number of merges is kept; a limit of eight digits is refused', () => {
  for (const cmd of ['bash', 'ts'] as const) {
    const two = run(cmd, { log: `${merged}${D} lead T-2 MERGE sha=abd\n`, now: 'sess-2', session: small, files: mark('line', 60, '') });
    assert.deepEqual(two.files, ['.lead-cleared: 2'], cmd);
    assert.notEqual(run(cmd, { log: merged, conf: `${BASE}lead_clear_tokens 10000000\n` }).code, 0, cmd);
  }
});

test('a cleared lead gets its line before a kept message', () => {
  for (const cmd of ['bash', 'ts'] as const) {
    const o = run(cmd, { log: merged, now: 'sess-2', files: { ...mark('going', 200), 'observer/.lead-lines/1-1-1': 'the nightly run failed\n' }, tick: ['cmd_watch --once', 'watch'] });
    assert.match(o.sent, /^[^\n]*was cleared/, cmd);
  }
});

test('from the question for the handoff to the first line, other messages to the lead wait; not longer than 3 minutes', () => {
  const kept = { 'observer/.lead-lines/1-1-1': 'the nightly run failed\n' }, tick = ['lead_lines_tick', 'lead-lines'] as const;
  for (const cmd of ['bash', 'ts'] as const) {
    for (const p of ['asked', 'written', 'going', 'line']) assert.equal(run(cmd, { log: merged, files: { ...kept, ...mark(p, 60) }, tick }).sent, '', `${cmd} ${p}`);
    for (const p of ['asked', 'written', 'going']) assert.match(run(cmd, { log: merged, files: { ...kept, ...mark(p, 200) }, tick }).sent, /nightly run failed/, `${cmd} ${p}`);
  }
});

test('the watch itself runs the clear; in bash one watch at a time', () => {
  const c: Case = { log: merged, session: big };
  for (const cmd of ['bash', 'ts'] as const) assert.match(run(cmd, { ...c, tick: ['cmd_watch --once', 'watch'] }).sent, /HANDOFF\.md/, cmd);
  assert.equal(run('bash', { ...c, lock: true }).sent, '', 'another watch holds the tick');
});
