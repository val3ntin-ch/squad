// Differential test of a team's life (ticket 048e): bash's bin/squad and squad-ts, `up` (a new team, a resume, a
// missing pane, the refusals, from outside herdr), `brief`, `down`, `clean` and `timed`, on two copies of the same
// repository with the smoke test's herdr stand-in. squad-ts names itself where bash names bin/squad: compared as PROG.
// Compared: exit, stdout, stderr, the herdr calls, the events, the team's files and the worktrees.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync , renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HOME_WT = resolve(import.meta.dirname, '../..');
const SQ = join(HOME_WT, 'bin/squad');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(HOME_WT, 'test/smoke.sh'), 'utf8'))![1]!;
const SMALL = readFileSync(join(HOME_WT, 'presets/small.conf'), 'utf8');

interface Case { refuse?: string; codexRules?: boolean; steps: string[][]; name?: string; conf?: string; commit?: boolean; env?: Record<string, string>; ws?: boolean; panes?: string[]; agents?: Record<string, string>; outside?: boolean; dirty?: boolean; files?: Record<string, string> }
interface Out { code: (number | null)[]; out: string; err: string; herdr: string; events: string[]; files: string[] }

function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    if (r === '.runtime' || r === '.lock.db' || r === 'events.log') return [];
    if (r.endsWith('.lock')) return [`${r} (a lock left behind)`]; // its text names a process: compared by its presence
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [`${r} -> ${readlinkSync(join(root, r))}`];
    if (st.isDirectory()) return [`${r}/`, ...walk(root, r)];
    return [`${r}: ${readFileSync(join(root, r), 'latin1')}`];
  });
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-up-')));
  const repo = join(root, c.name ?? 'proj');
  const L = (x: string): string => Buffer.from(x, 'utf8').toString('latin1'); // a path as the output's latin1-held bytes
  const norm = (s: string): string => s.replaceAll(cmd === 'ts' ? 'run: squad-ts permissions' : 'run: squad permissions', 'PERMISSIONS').replaceAll(`${process.execPath} ${TS}`, 'PROG').replaceAll(`'${process.execPath}' '${TS}'`, "'PROG'").replaceAll(SQ, 'PROG')
    .replaceAll(L(repo), 'REPO').replaceAll(repo, 'REPO').replaceAll(root, 'ROOT').replace(/ sock=\S*/g, '').replace(/ at [0-9]{2}:[0-9]{2};/g, ' at HH:MM;').replace(/\b[0-9a-f]{7,40}\b/g, 'SHA')
    .replace(/^.*: line [0-9]+: +[0-9]+ Killed(: 9)? .*\n/gm, ''); // bash's own report of the group it killed, macOS and Linux forms (bash only: ticket 051)
  try {
    mkdirSync(join(root, 'bin')); mkdirSync(join(root, 'home'));
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    writeFileSync(join(root, 'bin/codex'), '#!/bin/sh\n'); chmodSync(join(root, 'bin/codex'), 0o755);
    if (c.codexRules) { // as 'squad permissions' leaves them
      const r = cmd === 'bash' ? ['bash', SQ] : [process.execPath, TS];
      spawnSync(r[0]!, [r[1]!, 'permissions'], { env: { ...process.env, HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'home/.claude'), CODEX_HOME: join(root, 'home/.codex'), PATH: `${root}/bin:/usr/bin:/bin:${process.env.PATH}` } });
    }
    if (c.refuse) { // herdr refuses this pane name ('split': every split)
      renameSync(join(root, 'bin/herdr'), join(root, 'bin/herdr-real'));
      writeFileSync(join(root, 'bin/herdr'), `#!/bin/sh\ncase "$1 $2 $4" in "pane rename ${c.refuse}") exit 1 ;; esac\n[ "$1 $2 ${c.refuse}" != "pane split split" ] || exit 1\nexec "$(dirname "$0")/herdr-real" "$@"\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    }
    const env = { ...process.env, LC_ALL: 'C', HOME: join(root, 'home'), XDG_CONFIG_HOME: '', CLAUDE_CONFIG_DIR: join(root, 'home/.claude'), CODEX_HOME: join(root, 'home/.codex'),
      PATH: `${root}/bin:/usr/bin:/bin:${process.env.PATH}`, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
      MOCK_LOG: join(root, 'log'), SQUAD_NO_ATTACH: '1', SQUAD_HEAVY_DIR: join(root, 'heavy'), ...(c.outside ? {} : { HERDR_ENV: '1' }),
      MOCK_AGENTS: JSON.stringify({ result: { agents: Object.entries(c.agents ?? {}).map(([name, w], i) => ({ name, agent_status: 'idle', pane_id: `w1:p${i + 1}`, workspace_id: w })) } }),
      ...(c.ws ? { MOCK_WS: JSON.stringify({ result: { workspaces: [{ label: 'proj team', workspace_id: 'w1' }] } }), MOCK_PANES: JSON.stringify({ result: { panes: (c.panes ?? []).map((l, i) => ({ label: l, pane_id: `w1:p${i + 1}` })) } }) } : {}),
      ...c.env } as Record<string, string>;
    spawnSync('git', ['init', '-q', repo]);
    if (c.commit !== false) spawnSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'first'], { env });
    if (c.conf !== undefined) { mkdirSync(join(repo, '.team')); writeFileSync(join(repo, '.team/team.conf'), c.conf); writeFileSync(join(repo, '.team/events.log'), ''); if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime')); }
    for (const [f, text] of Object.entries(c.files ?? {})) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); }
    const code: (number | null)[] = []; let out = '', err = '';
    for (const s of c.steps) {
      if (s[0] === 'FRESH-TALK') { assert.equal(existsSync(join(repo, '.team/seats/plan-gpt.session')), false, `${cmd}: the old conversation`); continue; }
      if (s[0] === 'FIXED') { writeFileSync(join(`${repo}-team`, 'fixed'), ''); continue; }
      if (s[0] === 'DIRTY') { writeFileSync(join(`${repo}-team`, 'dev-a', 'x.txt'), 'x'); continue; }
      const r = cmd === 'bash' ? spawnSync('bash', [SQ, ...s], { cwd: repo, encoding: 'latin1', env, timeout: 300_000 })
        : spawnSync(process.execPath, [TS, ...s], { cwd: repo, encoding: 'latin1', env, timeout: 300_000 });
      code.push(r.status); out += r.stdout; err += r.stderr;
    }
    const herdr = existsSync(join(root, 'log')) ? norm(herdrLog(readFileSync(join(root, 'log'), 'latin1'))) : '';
    const events = existsSync(join(repo, '.team/events.log')) ? readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '').map((l) => norm(l.slice(20))) : [];
    const wt = (spawnSync('git', ['-C', repo, 'worktree', 'list'], { encoding: 'latin1' }).stdout ?? '').split('\n').map((l) => l.replace(/\s+/g, ' '));
    const files = [...walk(join(repo, '.team')), ...wt.map((l) => `worktree: ${l}`)].map(norm);
    return { code, out: norm(out), err: norm(err), herdr, events, files };
  } finally { spawnSync('git', ['-C', repo, 'worktree', 'prune']); rmSync(root, { recursive: true, force: true }); rmSync(`${repo}-team`, { recursive: true, force: true }); }
}

test("a team's life: squad-ts does what bash does", () => {
  const smallSeats = ['lead', 'dev-a', 'tester', 'planner', 'plan-gpt'];
  const FULL = { ws: true, panes: [...smallSeats, 'watch', 'report'] };
  const agents = (l: Record<string, unknown>[]): Record<string, string> => ({ MOCK_AGENTS: JSON.stringify({ result: { agents: l.map((a) => ({ agent_status: 'idle', workspace_id: 'w1', ...a })) } }) });
  // the last conversation of each seat, as Claude Code and Codex keep them
  const talks = {
    'proj/.team/seats/lead.session': 'id-lead\n', 'proj/.team/seats/lead.sessions': 'id-lead\n', 'home/.claude/projects/p/id-lead.jsonl': '{"type":"user"}\n',
    'proj/.team/seats/dev-a.session': 'id-empty\n', 'proj/.team/seats/dev-a.sessions': 'id-dev\nid-empty\n', 'home/.claude/projects/p/id-dev.jsonl': '{"type":"user"}\n', 'home/.claude/projects/p/id-empty.jsonl': '{}\n',
    'proj/.team/seats/tester.sessions': 'id-old\n', 'proj/.team/seats/tester.floor': '1\n', 'home/.claude/projects/p/id-old.jsonl': '{"type":"user"}\n',
    'proj/.team/seats/plan-gpt.session': 'id-gpt\n', 'home/.codex/sessions/2026/rollout-x-id-gpt.jsonl': '{}\n',
  };
  const cases: Record<string, Case> = {
    'up: seats resume their conversations (Claude, one after an empty one, one behind its floor, Codex)': { steps: [['up']], conf: SMALL, files: talks },
    'up: a Codex seat with its own folders resumes': { steps: [['up']], conf: SMALL.replace(/^seat plan-gpt .*$/m, '$& --add-dir /opt/two --add-dir=/opt/one'), files: talks },
    'up: a Codex seat with a folder that starts with a dash resumes (058)': { steps: [['up']], conf: SMALL.replace(/^seat plan-gpt .*$/m, '$& --add-dir=-work'), files: talks },
    'up: a Codex seat whose line ends in a bare --add-dir: only that seat is refused (058)': { steps: [['up']], conf: SMALL.replace(/^seat plan-gpt .*$/m, '$& --add-dir'), files: talks },
    'up: a Codex seat whose --add-dir has no folder: only that seat is refused (058)': { steps: [['up']], conf: SMALL.replace(/^seat plan-gpt .*$/m, '$& --add-dir='), files: talks },
    'up: the resume of the Codex seat fails: only that seat stays stopped, the seats after it start (058)': { steps: [['up']], conf: `${SMALL}seat observer claude observer -\n`, files: talks, env: { MOCK_FAIL_RESUME: 'plan-gpt' } },
    "up: a Codex seat with writable_roots of its own resumes: squad's list is the last (058)": { steps: [['up']], conf: SMALL.replace(/^seat plan-gpt .*$/m, '$& -c sandbox_workspace_write.writable_roots=["/old/one"]'), files: talks },
    'up: the lead runs, but its restart note was not sent': { steps: [['up']], conf: SMALL, ...FULL, agents: Object.fromEntries(smallSeats.map((x) => [x, 'w1'])),
      files: { ...Object.fromEntries(smallSeats.map((x) => [`proj/.team/.briefed/${x}`, ''])), 'proj/.team/seats/lead.resumed': '' }, env: { MOCK_PANE_TEXT: 'Claude Code\n❯ ' } },
    'up: the resume of one seat fails': { steps: [['up']], conf: SMALL, files: talks, env: { MOCK_FAIL_RESUME: 'dev-a' } },
    'up --fresh dev-a: only that seat starts a new conversation': { steps: [['up', '--fresh', 'dev-a']], conf: SMALL, files: talks },
    'up: an agent without a name in the pane of a seat, the key left out as herdr 0.9.5 does': { steps: [['up']], conf: SMALL, ...FULL, env: agents([{ agent: 'claude', pane_id: 'w1:p1' }, ...smallSeats.slice(1).map((name, i) => ({ name, pane_id: `w1:p${i + 2}` }))]) },
    'up --fresh, then up: a Codex seat does not resume the conversation from before': { steps: [['up', '--fresh'], ['FRESH-TALK'], ['up']], conf: SMALL, files: talks },
    "up: a dev's setup fails; the next up runs it again": { steps: [['up'], ['FIXED'], ['up'], ['up']], conf: SMALL.replace(/^setup.*$/m, 'setup echo ran; case $PWD in */dev-a) test -e ../fixed ;; esac') },
    'up: the setup fails inside a pipe': { steps: [['up'], ['up']], conf: SMALL.replace(/^setup.*$/m, 'setup test -e ../fixed | cat') },
    "up: the setup reads squad's folders": { steps: [['up']], conf: SMALL.replace(/^setup.*$/m, 'setup test -d "$REPO/.team" && test -d "$WT_ROOT/integration" && test -d "$TEAM_DIR" && test -d "$GIT_COMMON/objects" && test -n "$TEAM_BASE" && sh -c \'test -z "$REPO$GIT_COMMON"\'') },
    'up: the setup fails; the next up runs it again, in that worktree only': { steps: [['up'], ['FIXED'], ['up'], ['up']], conf: SMALL.replace(/^setup.*$/m, 'setup echo ran; test -e ../fixed') },
    'up: the watch pane is gone': { steps: [['up']], conf: SMALL, ws: true, panes: [...smallSeats, 'report'], agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])) },
    'up: the observe pane is gone': { steps: [['up']], conf: `${SMALL}seat observer claude observer -\n`, ws: true, panes: [...smallSeats, 'observer', 'watch', 'report'], agents: Object.fromEntries([...smallSeats, 'observer'].map((s) => [s, 'w1'])) },
    'up: a pane whose program runs': { steps: [['up']], conf: SMALL, ...FULL, agents: { lead: 'w1' }, env: { MOCK_BUSY_PANES: 'w1:p2' } },
    'up: the name of a seat is taken': { steps: [['up']], conf: SMALL, env: { MOCK_TAKEN: 'dev-a' } },
    'up: a shell that is still starting': { steps: [['up']], conf: SMALL, env: { MOCK_BUSY: '2' } },
    'up: verify_hook on': { steps: [['up']], conf: SMALL.replace('verify_hook off', 'verify_hook on') },
    'up: a Gemini seat': { steps: [['up']], conf: SMALL.replace(/^seat plan-gpt .*$/m, 'seat plan-gpt gemini critic -') },
    'up: a new team (init, worktrees, layout, starts, brief)': { steps: [['up']] },
    'up: the small team, its workspace running with every seat': { steps: [['up']], conf: SMALL, ws: true, panes: [...smallSeats, 'watch', 'report'], agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])) },
    'up: herdr restored every seat without its options (066)': { steps: [['up']], conf: SMALL, ...FULL, files: talks, agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])), env: { MOCK_CMDLINE: 'claude codex --resume x' } },
    'up: herdr restored every seat, and squad up runs in a pane of that workspace (066)': { steps: [['up']], conf: SMALL, ...FULL, files: talks, agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])), env: { MOCK_CMDLINE: 'claude codex --resume x', HERDR_PANE_ID: 'w1:p7' } },
    'up: herdr restored every seat, and one is at work (066)': { steps: [['up']], conf: SMALL, ...FULL, files: talks, env: { ...agents(smallSeats.map((name, i) => ({ name, pane_id: `w1:p${i + 1}`, ...(name === 'dev-a' ? { agent_status: 'working' } : {}) }))), MOCK_CMDLINE: 'claude codex --resume x' } },
    'up: only the lead runs, without its options (066)': { steps: [['up']], conf: SMALL, ...FULL, files: talks, agents: { lead: 'w1' }, env: { MOCK_CMDLINE: 'claude codex --resume x' } },
    'up: the workspace runs, two panes missing': { steps: [['up']], conf: SMALL, ws: true, panes: ['lead', 'dev-a', 'tester'], agents: { lead: 'w1' } },
    'up: a Codex seat, its rules in place (061)': { steps: [['up']], conf: SMALL, codexRules: true },
    'up: a Codex seat, no rules (061)': { steps: [['up']], conf: SMALL },
    'up: from outside herdr, no rules (061)': { steps: [['up']], conf: SMALL, outside: true },
    'up: headless, the terminal has the note (061)': { steps: [['up']], conf: SMALL, env: { SQUAD_HEADLESS: '1' } },
    'up: no rules, and no Codex seat (061)': { steps: [['up']], conf: SMALL.replace(/^seat plan-gpt .*$/m, 'seat plan-gpt claude critic -') },
    'up: mission layout': { steps: [['up']], conf: SMALL, env: { MOCK_WIDTH: '240' } },
    'up: focus layout, --fresh': { steps: [['up', '--fresh']], conf: SMALL, env: { MOCK_WIDTH: '100' } },
    'up: no commit yet': { steps: [['up']], conf: SMALL, commit: false },
    'up --fresh nosuch': { steps: [['up', '--fresh', 'nosuch']], conf: SMALL },
    'up: an agent of that name in another workspace': { steps: [['up']], conf: SMALL, agents: { lead: 'w9' } },
    'up: a start fails': { steps: [['up']], conf: SMALL, env: { MOCK_FAIL: 'dev-a', MOCK_PANE_TEXT: 'Do you trust the files in this folder?' } },
    'up: from outside herdr': { steps: [['up']], conf: SMALL, outside: true },
    'brief: the mark of a clear that a stopped watch left holds nothing back': { steps: [['brief']], conf: SMALL, ws: true, panes: smallSeats, agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])),
      files: { 'proj/.team/observer/.lead-clear': `going 250600 ${Math.floor(Date.now() / 1000) + 3600} sess-1 b\n` } },
    'brief': { steps: [['brief']], conf: SMALL, ws: true, panes: smallSeats, agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])) },
    'brief: a non-ASCII socket path is kept as its bytes': { steps: [['brief']], conf: SMALL, ws: true, panes: smallSeats, agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])), env: { HERDR_SOCKET_PATH: '/tmp/café.sock' } },
    'down: the workspace closes': { steps: [['down']], conf: SMALL, ws: true },
    'down: no workspace': { steps: [['down']], conf: SMALL },
    'clean: after up, one worktree with a change': { steps: [['up'], ['DIRTY'], ['clean']], conf: SMALL },
    'clean: no worktrees': { steps: [['clean']], conf: SMALL },
    'up: the watch pane is gone, herdr refuses its name': { refuse: 'watch', steps: [['up']], conf: SMALL, ws: true, panes: [...smallSeats, 'report'], agents: Object.fromEntries(smallSeats.map((s) => [s, 'w1'])) },
    'up: the observe pane is gone, herdr refuses its name': { refuse: 'observe', steps: [['up']], conf: `${SMALL}seat observer claude observer -\n`, ws: true, panes: [...smallSeats, 'observer', 'watch', 'report'], agents: Object.fromEntries([...smallSeats, 'observer'].map((s) => [s, 'w1'])) },
    'up: the observe pane is gone, herdr refuses the split': { refuse: 'split', steps: [['up']], conf: `${SMALL}seat observer claude observer -\n`, ws: true, panes: [...smallSeats, 'observer', 'watch', 'report'], agents: Object.fromEntries([...smallSeats, 'observer'].map((s) => [s, 'w1'])) },
    'timed: a command that ends': { steps: [['timed', '5', '--', 'sh', '-c', 'echo hi; exit 3']] },
    'timed: one stopped at its time': { steps: [['timed', '1', '--', 'sleep', '30']] },
    'timed: one that ignores TERM': { steps: [['timed', '1', '--', 'sh', '-c', 'trap "" TERM; sleep 30']] },
    'timed: a non-ASCII argument': { steps: [['timed', '5', '--', 'printf', '%s\n', 'café']] },
    'help: -h or --help changes nothing; herdr passes it on': { steps: [['up', '--help'], ['plan', '-h'], ['done', '--help'], ['herdr', '--help']] },
    'help under a non-ASCII home: the user team file path as its bytes': { steps: [['help'], ['up', '--help'], ['no-such-command']], env: { HOME: '/tmp/café-home' } },
    'up, then clean, in a repository under a non-ASCII path': { steps: [['up'], ['clean']], conf: SMALL, name: 'projé' },
    'timed: bad seconds, no command': { steps: [['timed', 'x', '--', 'true'], ['timed', '5', '--'], ['timed']] },
  };
  let started = 0, notes = 0;
  for (const [name, c] of Object.entries(cases).filter(([n]) => n.includes(process.env.ONLY ?? ''))) { // ONLY: a part of the case names, to run fewer
    const b = run('bash', c);
    const t = run('ts', c);
    assert.deepEqual(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr calls`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    assert.deepEqual(t.files, b.files, `${name}: files`);
    if (b.herdr.includes('agent prompt lead squad restarted')) { notes += 1; assert.match(b.herdr, /agent prompt lead squad restarted .* first follow "After a restart" in \S*lead\.md\./, name); }
    if (name === 'up: herdr restored every seat without its options (066)') { assert.deepEqual(b.code, [0], b.err); assert.match(b.herdr, /workspace close w1\n[^]*workspace create /); assert.match(b.out, /  resumed lead \(claude, conversation id-lead\)[^]*  resumed plan-gpt \(codex, conversation id-gpt\)/); assert.doesNotMatch(b.out, /runs without its squad options/); assert.ok(b.events.some((e) => /^squad - RESTART resumed: lead dev-a plan-gpt/.test(e)), b.events.join('\n')); }
    else if (name.endsWith('(066)')) { assert.doesNotMatch(b.herdr, /workspace (close|create)/, name); assert.match(b.out, /  lead runs without its squad options/, name); if (name.includes('in a pane')) assert.match(b.out, /Run 'squad up' from a terminal outside herdr: it starts them all again/); }
    if (name.startsWith('brief: the mark')) { assert.match(b.herdr, /agent prompt lead /); assert.doesNotMatch(b.files.join('\n'), /\.lead-clear/); }
    if (name === 'up: the observe pane is gone') { assert.match(b.herdr, /pane run \S+ PROG watch --observe\n/); assert.match(b.out, /added the observe pane/); }
    if (name === 'up: the observe pane is gone, herdr refuses its name') { assert.deepEqual(b.code, [0]); assert.match(b.herdr, /pane close /); assert.doesNotMatch(b.herdr, /watch --observe/); }
    if (name === 'up: the observe pane is gone, herdr refuses the split') { assert.deepEqual(b.code, [0]); assert.match(b.err, /observe pane did not start/); assert.doesNotMatch(b.herdr, /pane (rename|run|close)  /); }
    if (name === 'up: the watch pane is gone, herdr refuses its name') { assert.deepEqual(b.code, [0]); assert.match(b.err, /refused the name of the watch pane/); }
    if (name.startsWith('up: the watch pane is gone')) assert.match(b.herdr, /pane run \S+ PROG watch\n/);
    if (name.startsWith("up: a dev's setup")) { assert.deepEqual(b.code, [1, 0, 0]); assert.equal((b.out.match(/running setup in dev-a\n/g) ?? []).length, 2); assert.equal((b.out.match(/running setup in integration\n/g) ?? []).length, 1); }
    if (name.startsWith('up: the setup fails inside a pipe')) { assert.deepEqual(b.code, [1, 1]); continue; }
    if (name.startsWith('up: the setup fails')) { assert.deepEqual(b.code, [1, 0, 0]); assert.equal((b.out.match(/running setup in integration\n/g) ?? []).length, 2); }
    if (name.endsWith('(058)') && name.includes('only that seat is refused')) { // the malformed seat's option stays as it is (codex refuses it) and is no writable root; every other seat starts
      assert.deepEqual(b.code, [0], name);
      assert.match(b.herdr, /agent start plan-gpt .* resume id-gpt .* -c sandbox_workspace_write\.writable_roots=\["[^"]*\.team","[^"]*\.git"\]/, name);
      assert.match(b.herdr, /agent start plan-gpt .* --add-dir(=)?( |\n)/, name);
      for (const seat of smallSeats.filter((x) => x !== 'plan-gpt')) assert.match(b.herdr, new RegExp(`agent start ${seat} `), `${name}: ${seat} started`);
    }
    if (name.endsWith('(061)')) assert.equal(/^note     Codex seats will ask before these squad commands: .*timed 90 -- squad git push; PERMISSIONS, then start the team again \(a running Codex keeps the rules it started with\)$/m.test(b.out), name.includes('no rules (061)'), name);
    if (name.startsWith('up: the resume of the Codex seat fails')) { // the other seats come up; the seat that failed stays stopped, and says so
      assert.deepEqual(b.code, [1], name);
      assert.deepEqual(b.events.filter((e) => e.includes('RESUME_FAILED')).map((e) => e.split(' ')[0]), ['plan-gpt'], `${name}: RESUME_FAILED of that seat only`);
      for (const seat of ['lead', 'dev-a', 'tester', 'planner', 'observer']) assert.match(b.herdr, new RegExp(`agent start ${seat} `), `${name}: ${seat} started`);
      assert.equal((b.herdr.match(/agent start plan-gpt /g) ?? []).length, 1, `${name}: no fresh start in its place`);
    }
    if (name.startsWith("up: a Codex seat with writable_roots of its own")) { // a later -c of the same key replaces an earlier one (codex 0.180.0): squad's must be the last, and name the team and git folders
      const line = b.herdr.split('\n').find((l) => l.includes('agent start plan-gpt ')) ?? '';
      const roots = [...line.matchAll(/writable_roots=(\[[^\]]*\])/g)].map((m) => m[1]!);
      assert.equal(roots.length, 2, `${name}: the seat's own and squad's (${line})`);
      assert.equal(roots[0], '["/old/one"]', `${name}: the seat's own first`);
      assert.match(roots[1]!, /^\["[^"]*\.team","[^"]*\.git"\]$/, `${name}: squad's last, the team and git folders`);
    }
    started += (b.herdr.match(/agent start /g) ?? []).length;
  }
  if (!process.env.ONLY) assert.ok(started >= 10, `bash started ${started} agents`); // the test is not empty
  if (!process.env.ONLY) assert.ok(notes >= 2, `${notes} resumed leads got their note`);
});
