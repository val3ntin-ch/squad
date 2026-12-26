// Defects found by the audit of the whole program on 23 Dec 2026, most of them equal in bash and in squad-ts: a
// comparison of the two cannot see them, so each test says what must happen and runs both programs.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inputLine, screenLook } from '../src/core/seat.ts';
import { driver, teamRepo } from './bashlib.ts';
import { day, nowS, run as runCmd, type Case } from './cmdlib.ts';

const ROOT = join(import.meta.dirname, '../..');
const TS = join(ROOT, 'ts/dist/squad-ts.mjs');
const BOTH = ['bash', 'ts'] as const;
type Who = (typeof BOTH)[number];
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nnotify_os off\n';
const l1 = (s: string): string => Buffer.from(s, 'utf8').toString('latin1');
const program = (who: Who): [string, string] => (who === 'bash' ? ['bash', join(ROOT, 'bin/squad')] : [process.execPath, TS]);

// squad heavy in a team whose repository folder has this prefix; returns the exit code, the output and the events
function heavy(who: Who, args: (repo: string) => string[], o: { prefix?: string; env?: Record<string, string>; setup?: (repo: string, dir: string) => void; after?: (repo: string) => void } = {}): { code: number | null; all: string; events: string; dir: string[] } {
  const repo = teamRepo(CONF, '', o.prefix), dir = `${repo}-heavy`;
  try {
    mkdirSync(dir);
    if (who === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    o.setup?.(repo, dir);
    const [p, script] = program(who);
    const r = spawnSync(p, [script, 'heavy', ...args(repo)], { cwd: repo, encoding: 'latin1', timeout: 60_000,
      env: { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: dir, SQUAD_HEAVY_POLL: '1', SQUAD_STOP_GRACE: '1', SQUAD_WATCH_TICK: '1', ...o.env } });
    if (r.status === 0) o.after?.(repo);
    return { code: r.status, all: `${r.stdout}${r.stderr}`, events: readFileSync(join(repo, '.team/events.log'), 'latin1'), dir: readdirSync(dir) };
  } finally { for (const d of [repo, dir, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
}

for (const who of BOTH) {
  test(`${who}: a batch step whose first command fails in a pipe is a failed step`, () => {
    const r = heavy(who, (repo) => ['lead', 'T-1', '--batch', join(repo, 'checks')], { setup: (repo) => writeFileSync(join(repo, 'checks'), 'true\n(exit 3) | cat\n') });
    assert.equal(r.code, 3, r.all);
  });

  test(`${who}: a repository name with a colon: a live run of it keeps its lock`, () => {
    const c = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' }); c.unref();
    try {
      // the lock as a run of this repository writes it, read back by the program itself
      const held = heavy(who, () => ['lead', '--', 'sh', '-c', 'readlink "$SQUAD_HEAVY_DIR/lock"'], { prefix: 'a:b-' });
      const val = /lead@.*:[0-9]+:[0-9]+:[0-9]+/.exec(held.all)?.[0] ?? '';
      assert.notEqual(val, '', held.all);
      const live = val.replace(/:[0-9]+:([0-9]+:[0-9]+)$/, `:${c.pid}:$1`);
      const r = heavy(who, () => ['--status'], { prefix: 'a:b-', setup: (_repo, dir) => symlinkSync(live, join(dir, 'lock')) });
      assert.doesNotMatch(r.all, /free/);
      const w = teamRepo(CONF, '', 'a:b-'), dir = `${w}-heavy`;
      try {
        mkdirSync(dir); symlinkSync(live, join(dir, 'lock'));
        if (who === 'ts') symlinkSync('squad-ts', join(w, '.team/.runtime'));
        const [p, script] = program(who);
        // it ends itself or says that it waits: then it has judged the lock
        spawnSync('sh', ['-c', '"$@" & n=0; while kill -0 $! 2>/dev/null && ! grep -q HEAVY_WAIT .team/events.log && [ $n -lt 600 ]; do sleep 0.1; n=$((n + 1)); done; kill $! 2>/dev/null; wait', 'sh', p, script, 'heavy', 'lead', '--', 'true'],
          { cwd: w, timeout: 90_000, env: { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: dir, SQUAD_HEAVY_POLL: '1' } });
        const events = readFileSync(join(w, '.team/events.log'), 'latin1');
        assert.match(events, /HEAVY_WAIT/); assert.doesNotMatch(events, /HEAVY_STALE|HEAVY_START/);
        assert.ok(readdirSync(dir).includes('lock'), 'the lock of the live run is still there');
      } finally { for (const d of [w, dir]) rmSync(d, { recursive: true, force: true }); }
    } finally { spawnSync('kill', ['-9', String(c.pid)]); }
  });

  test(`${who}: a stale lock written in another time zone: the group of its run is stopped`, () => {
    const c = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' }); c.unref();
    try {
      const start = spawnSync('ps', ['-o', 'lstart=', '-p', String(c.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' } }).stdout.replace(/ +/g, ' ').trim();
      heavy(who, () => ['lead', '--', 'true'], { env: { TZ: 'Asia/Tokyo' }, setup: (_repo, dir) => {
        symlinkSync(`dev-b@x:999999:${nowS() - 60}:1200`, join(dir, 'lock')); writeFileSync(join(dir, 'lock.pgid'), `${c.pid} ${start}\n`);
      } });
      assert.doesNotMatch(spawnSync('ps', ['-o', 'stat=', '-p', String(c.pid)], { encoding: 'utf8' }).stdout.trim(), /^[^Z]/);
    } finally { spawnSync('kill', ['-9', String(c.pid)]); }
  });

  test(`${who}: a stale lock of an older squad (the start in local time): the group of its run is stopped`, () => {
    const c = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' }); c.unref();
    try {
      const local = { LC_ALL: 'C', TZ: 'Asia/Tokyo' };
      const start = spawnSync('ps', ['-o', 'lstart=', '-p', String(c.pid)], { encoding: 'utf8', env: { ...process.env, ...local } }).stdout.replace(/ +/g, ' ').trim();
      heavy(who, () => ['lead', '--', 'true'], { env: local, setup: (_repo, dir) => {
        symlinkSync(`dev-b@x:999999:${nowS() - 60}:1200`, join(dir, 'lock')); writeFileSync(join(dir, 'lock.pgid'), `${c.pid} ${start}\n`);
      } });
      assert.doesNotMatch(spawnSync('ps', ['-o', 'stat=', '-p', String(c.pid)], { encoding: 'utf8' }).stdout.trim(), /^[^Z]/);
    } finally { spawnSync('kill', ['-9', String(c.pid)]); }
  });

  test(`${who}: a done_check that ran as a step of a batch counts for DONE`, () => {
    const [p, script] = program(who);
    let done = '';
    const r = plain(who, ['heavy', 'dev-a', 'T-1', '--batch', 'checks'], { conf: `${CONF}done_check true\n`,
      setup: (repo) => { const g = (...a: string[]): void => { spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]); };
        g('commit', '-q', '--allow-empty', '-m', 'first'); g('worktree', 'add', '-q', '--detach', `${repo}-team/dev-a`);
        writeFileSync(join(repo, 'checks'), 'true\n'); writeFileSync(join(repo, '.team/events.log'), `${day(9)} dev-a T-1 DISPATCH round=1\n`); },
      after: (repo, env) => { const d = spawnSync(p, [script, 'done', 'dev-a', 'T-1', 'DONE'], { cwd: repo, encoding: 'latin1', env }); done = `${d.stdout}${d.stderr}`; } });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(done, /done_check/);
    assert.match(done, /./);
  });
}

// the task text needs more rows than the last six of the seat's narrow pane: its prompt mark is above them
const DISPATCH: Case = { args: ['dispatch', 'dev-a', 'T-1'], files: () => ({ 'tasks/T-1.md': '# T-1\n' }) };
const screen = (rule: string): string => `case "$4" in /*) ;; *) { printf 'Claude Code\\n${rule}❯ %s\\n' "$4"; for i in 1 2 3 4 5 6; do echo "  row $i of the task text"; done; printf '${rule}  ? for shortcuts\\n'; } >"$MOCK_PANE_FILE" ;; esac`;
for (const who of BOTH) for (const [frame, rule] of [['a frame', '────────────────\\n'], ['no frame', '']] as const) {
  test(`${who}: a long task text that stays in the input line (${frame}) gets one Enter, and is not taken for a start`, () => {
    const d = mkdtempSync(join(tmpdir(), 'sqts-pane-'));
    try {
      const env = { MOCK_DYNAMIC: '1', MOCK_NEVER_WORK: '1', MOCK_PANE_FILE: join(d, 'pane'), MOCK_ON_PROMPT: screen(rule), SQUAD_DISPATCH_WAIT: '4' };
      const r = runCmd(who, { ...DISPATCH, env }, CONF.replace(/^seat tester.*\n/m, ''));
      assert.equal(r.herdr.split('\n').filter((l) => /send-keys dev-a enter/i.test(l)).length, 1, r.herdr);
      assert.ok(r.events.some((e) => e.includes('T-1 DISPATCH_NOT_STARTED')), r.events.join('\n'));
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
}

// a pane of 24 columns: the first 40 characters of the task stand on more than one row
const narrow = (fold: string): string => `case "$4" in /*) ;; *) { printf 'Claude Code\\n────────────────\\n'; printf '❯ %s\\n' "$4" | ${fold} | sed '2,$s/^/  /'; printf '────────────────\\n  ? for shortcuts\\n'; } >"$MOCK_PANE_FILE" ;; esac`;
for (const who of BOTH) for (const [at, fold] of [['between words', 'fold -s -w 24'], ['inside a word', 'fold -w 9']] as const) test(`${who}: a task text that a narrow pane wraps early (${at}) gets its Enter too`, () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-pane-'));
  try {
    const env = { MOCK_DYNAMIC: '1', MOCK_NEVER_WORK: '1', MOCK_PANE_FILE: join(d, 'pane'), MOCK_ON_PROMPT: narrow(fold), SQUAD_DISPATCH_WAIT: '4' };
    const r = runCmd(who, { ...DISPATCH, env }, CONF.replace(/^seat tester.*\n/m, ''));
    assert.equal(r.herdr.split('\n').filter((l) => /send-keys dev-a enter/i.test(l)).length, 1, r.herdr);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

for (const who of BOTH) for (const [name, text, on, enters] of [
  ['words that stand joined in the output are no sent text', 'go test', `case "$4" in /*) ;; *) printf 'Claude Code\\nBuild folder: /work/gotest\\n❯ \\n' >"$MOCK_PANE_FILE" ;; esac`, 0],
  ['a text that starts with 40 blanks gets its Enter', `${' '.repeat(40)}run tests`, screen('────────────────\\n'), 1],
] as const) test(`${who}: a dispatch with a text of its own: ${name}`, () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-pane-'));
  try {
    const env = { MOCK_DYNAMIC: '1', MOCK_NEVER_WORK: '1', MOCK_PANE_FILE: join(d, 'pane'), MOCK_ON_PROMPT: on, SQUAD_DISPATCH_WAIT: '4' };
    const r = runCmd(who, { ...DISPATCH, args: [...DISPATCH.args, text], env }, CONF.replace(/^seat tester.*\n/m, ''));
    assert.ok(r.herdr.includes(text), r.herdr);
    assert.equal(r.herdr.split('\n').filter((l) => /send-keys dev-a enter/i.test(l)).length, enters, r.herdr);
    assert.ok(r.events.some((e) => e.includes('T-1 DISPATCH_NOT_STARTED')), r.events.join('\n'));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the input line: every row of a long text, one row of an empty prompt, no submitted text above the output', () => {
  const rule = '─'.repeat(12);
  assert.equal(inputLine(l1(`a\n${rule}\n❯ one\n  2\n  3\n  4\n  5\n  6\n  7\n${rule}\n  status`)), l1('❯ one\n  2\n  3\n  4\n  5\n  6\n  7'));
  assert.equal(inputLine(l1(`❯ sent\n\n⏺ done\n${rule}\n❯ \n${rule}\n  status`)), l1('❯ '));
  assert.equal(inputLine(l1(`${rule}\n❯ look at @src/\n${rule}\n  1\n  2\n  3\n  4\n  5\n  6`)), l1('❯ look at @src/')); // a list or a long status below the box
  assert.equal(inputLine(l1('❯ \n  status')), l1('❯ '));
  assert.equal(inputLine(l1('❯ sent\n\n⏺ 1\n2\n3\n4\n5\n6\n7')), '');
  assert.equal(screenLook(l1('Claude Code\n❯\u00a0/clear')), '0 -');
});

test('bash: a command after a no-break space in the input line is no free prompt, in each locale', () => {
  const repo = teamRepo(CONF, '');
  try {
    for (const LC_ALL of ['C', 'en_US.UTF-8']) {
      const r = spawnSync('bash', [driver("screen_look $'Claude Code\\n\\342\\235\\257\\302\\240/clear'\nscreen_look $'Claude Code\\n\\342\\235\\257\\302\\240'\n")], { cwd: repo, encoding: 'latin1', env: { ...process.env, LC_ALL } });
      assert.equal(r.stdout, '0 -\n0 c\n', `${LC_ALL}: ${r.stderr}`);
    }
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

for (const who of BOTH) {
  test(`${who}: a task that another candidate merged is not sent back from the failed one`, () => {
    const r = runCmd(who, { args: ['candidate', 'CANDIDATE-3', '--from', 'CANDIDATE-1', '--without', 'T-1'],
      log: () => `${day(50)} lead CANDIDATE-1 CANDIDATE sha=a base=b tasks=T-1\n${day(40)} lead T-1 MERGE abc\n${day(40)} lead CANDIDATE-2 CANDIDATE_MERGED abc\n` }, CONF);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /T-1 is merged/);
    assert.deepEqual(r.events, []);
    // merged before CANDIDATE-1 was built (its second round): it can go back
    const again = runCmd(who, { args: ['candidate', 'CANDIDATE-3', '--from', 'CANDIDATE-1', '--without', 'T-1'],
      log: () => `${day(60)} lead T-1 MERGE abc\n${day(50)} lead CANDIDATE-1 CANDIDATE sha=a base=b tasks=T-1\n` }, CONF);
    assert.equal(again.code, 0, again.err);
    assert.match(again.events.join('\n'), /T-1 SENT_BACK from=CANDIDATE-1/);
  });

  test(`${who}: plans of two features at the same moment get two numbers`, async () => {
    const repo = teamRepo('seat lead claude lead\nseat planner claude planner\nnotify_os off\n', ''), bin = `${repo}-bin`;
    try {
      mkdirSync(bin); if (who === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
      writeFileSync(join(bin, 'herdr'), `#!/bin/sh\ncase "$1 $2" in "agent list") echo '{"result":{"agents":[{"name":"planner","agent_status":"idle"}]}}' ;; "agent read") printf 'Claude Code\\n❯ \\n' ;; *) echo '{}' ;; esac\n`);
      chmodSync(join(bin, 'herdr'), 0o755);
      const [p, script] = program(who), goals = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'];
      const env = { ...process.env, LC_ALL: 'C', PATH: `${bin}:${process.env.PATH}` };
      await Promise.all(goals.map((g) => new Promise<void>((res) => { spawn(p, [script, 'plan', g, '--feature'], { cwd: repo, env, stdio: 'ignore' }).on('exit', () => res()); })));
      const plans = readdirSync(join(repo, '.team/plan')).filter((n) => /^F-[0-9]+\.md$/.test(n)).map((n) => readFileSync(join(repo, '.team/plan', n), 'latin1'));
      assert.equal(plans.length, goals.length);
      for (const g of goals) assert.equal(plans.filter((t) => t.includes(g)).length, 1, `one plan holds ${g}`);
    } finally { for (const d of [repo, bin]) rmSync(d, { recursive: true, force: true }); }
  });

  test(`${who}: an install path with a space and a quotation mark: the commands it writes run`, () => {
    const top = mkdtempSync(join(tmpdir(), 'sqts-path-')), home = join(top, 'a "b'), repo = teamRepo('', '');
    try {
      rmSync(join(repo, '.team'), { recursive: true });
      for (const d of ['bin', 'templates', 'presets', 'ts/dist']) cpSync(join(ROOT, d), join(home, d), { recursive: true });
      const [p, script] = who === 'bash' ? ['bash', join(home, 'bin/squad')] : [process.execPath, join(home, 'ts/dist/squad-ts.mjs')];
      mkdirSync(join(top, 'path')); writeFileSync(join(top, 'path/codex'), '#!/bin/sh\n'); chmodSync(join(top, 'path/codex'), 0o755);
      const env = { ...process.env, LC_ALL: 'C', HOME: join(top, 'home'), XDG_CONFIG_HOME: join(top, 'home/.config'), CODEX_HOME: join(top, 'codex'), CLAUDE_CONFIG_DIR: join(top, 'claude'), PATH: `${top}/path:${process.env.PATH}` };
      mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.HOME, { recursive: true });
      const init = spawnSync(p, [script, 'init'], { cwd: repo, encoding: 'latin1', env });
      assert.equal(init.status, 0, init.stderr);
      const line = /^.*herdr agent .*$/m.exec(readFileSync(join(repo, '.team/roles/lead.md'), 'latin1').split('\n').filter((l) => l.includes(top)).join('\n'))?.[0] ?? '';
      assert.match(line, who === 'bash' ? /'[^']*\/a "b\/bin\/squad' herdr agent / : /'[^']*\/a "b\/ts\/dist\/squad-ts\.mjs' herdr agent /);
      spawnSync(p, [script, 'permissions'], { cwd: repo, encoding: 'latin1', env });
      const rules = readFileSync(join(top, 'codex/rules/default.rules'), 'latin1').split('\n').filter(Boolean);
      assert.ok(rules.length > 5);
      for (const r of rules) {
        const words = JSON.parse(/pattern=(\[.*\]), decision=/.exec(r)![1]!) as string[]; // a Codex string is written as a JSON one
        const self = who === 'bash' ? [`${realHome(home)}/bin/squad`] : [process.execPath, `${realHome(home)}/ts/dist/squad-ts.mjs`];
        if (words.includes('timed')) assert.deepEqual(words, [...self, 'timed', '90', '--', ...self, 'git', 'push']);
        else assert.equal(words.at(-2), self.at(-1));
      }
    } finally { for (const d of [top, repo]) rmSync(d, { recursive: true, force: true }); }
  });
}
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(ROOT, 'test/smoke.sh'), 'utf8'))![1]!;
const realHome = (d: string): string => spawnSync('pwd', ['-P'], { cwd: d, encoding: 'latin1' }).stdout.trim();

test('bash: the hooks of a seat name squad also when its install path has a quote', () => {
  const repo = teamRepo(CONF, '');
  try {
    const home = "/x/it's a/squad";
    const r = spawnSync('bash', [driver('find_repo; load_conf; SQUAD_HOME=$ODD; f=$(write_seat_settings 1); cat "$f"\n')], { cwd: repo, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C', ODD: home } });
    const commands = [...r.stdout.matchAll(/"command": ("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!) as string).filter((c) => c !== 'command');
    assert.ok(commands.length >= 2, `${r.stdout}${r.stderr}`);
    for (const c of commands) assert.equal(spawnSync('sh', ['-c', `set -- ${c}\nprintf %s "$1"`], { encoding: 'latin1' }).stdout, `${home}/bin/squad`, c);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('squad-ts: the settings of a seat name the program and the team by their real paths, also with a letter outside ASCII', () => {
  const home = mkdtempSync(join(tmpdir(), 'sqts-caf\u00e9-'));
  try {
    mkdirSync(join(home, 'ts/dist'), { recursive: true });
    for (const d of ['templates', 'presets']) symlinkSync(join(ROOT, d), join(home, d));
    const program = join(home, 'ts/dist/squad-ts.mjs'); cpSync(TS, program);
    let seen = '';
    runCmd('ts', { args: ['up'], conf: `${CONF}seat observer claude observer\n`, prefix: 'caf\u00e9-', program, repoFiles: () => ({ 'a.txt': 'a\n' }), bin: { claude: '#!/bin/sh\n' }, env: { SQUAD_NO_ATTACH: '1' },
      probe: (repo) => {
        const files = ['.team/seats/dev-a.settings.json', '.team/seats/observer.settings.json', '../dev-a'].map((f) => (f === '../dev-a' ? `${repo}-team/dev-a/.claude/settings.local.json` : join(repo, f)));
        for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/"command": "(.*seat-hook Stop)"/g)) { seen += 'x'; assert.ok(m[1]!.includes('caf\u00e9-') && existsSync(/'([^']*squad-ts\.mjs)'/.exec(m[1]!)![1]!), `${f}: ${m[1]}`); }
        const edit = /"Edit\(\/(.*)\/observer\/\*\*\)"/.exec(readFileSync(files[1]!, 'utf8'))![1]!;
        assert.ok(existsSync(edit), edit);
        return '';
      } }, CONF);
    assert.equal(seen, 'xxx');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// macOS has no second file system that a test may write to: there only with OTHER_FS=<a folder on one>
const SHM = process.env.OTHER_FS ?? '/dev/shm', other = existsSync(SHM) && statSync(SHM).dev !== statSync(tmpdir()).dev;
for (const who of BOTH) test(`${who}: a candidate's step log is kept when the heavy folder is on another file system`, { skip: !other }, () => {
  const d = mkdtempSync(join(SHM, 'sqts-'));
  try {
    let log = '';
    const r = heavy(who, () => ['tester', 'CANDIDATE-1', '--batch', '.team/tasks/CANDIDATE-1.checks'], { env: { SQUAD_HEAVY_DIR: d },
      setup: (repo) => {
        const git = (...a: string[]): string => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).stdout.trim();
        git('commit', '-q', '--allow-empty', '-m', 'first'); git('worktree', 'add', '-q', '--detach', `${repo}-team/tester`);
        const checks = 'echo hello\n';
        for (const f of ['tasks', 'candidates']) mkdirSync(join(repo, '.team', f));
        writeFileSync(join(repo, '.team/tasks/CANDIDATE-1.checks'), checks);
        writeFileSync(join(repo, '.team/candidates/CANDIDATE-1'), `sha=${git('rev-parse', 'HEAD')}\nchecks=${createHash('sha256').update(checks).digest('hex')}\n`);
      },
      after: (repo) => { log = readFileSync(join(repo, '.team/receipts/CANDIDATE-1/step-1.log'), 'utf8'); } });
    assert.equal(r.code, 0, r.all); assert.match(r.events, /HEAVY_END rc=0/); assert.match(log, /hello/);
    assert.deepEqual(readdirSync(d).filter((f) => /log/.test(f)), []);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('bash: no command for a pane or a file is written with the bare install path', () => {
  const src = readdirSync(join(ROOT, 'src')).map((f) => readFileSync(join(ROOT, 'src', f), 'utf8')).join('\n');
  assert.deepEqual(src.split('\n').filter((l) => /"\$SQUAD_HOME\/bin\/squad (watch|report|herdr-line)/.test(l) || /sq="\$SQUAD_HOME/.test(l)), []);
});

for (const who of BOTH) {
  test(`${who}: a pass counts as finished only by the number that starts its line in passes.log`, () => {
    const from = (passes: string): string => {
      const r = runCmd(who, { args: ['watch', '--once', '--observe'], conf: `${CONF}seat observer claude observer\n`,
        log: () => `${day(90)} dev-a T-1 DISPATCH round=1\n${day(80)} dev-a T-1 BLOCKED x\n`,
        files: () => ({ 'observer/.pass': '3\n', 'observer/.last-pass': `${nowS() - 7200}\n`, 'observer/.last-marks': '0\n', 'observer/.last-work': '0\n', 'observer/.last-line': '1 0\n', 'observer/passes.log': passes }),
        env: { MOCK_DYNAMIC: '1', SQUAD_MODEL_WAIT: '0' } }, CONF);
      return /new from line ([0-9]+)/.exec(r.herdr)?.[1] ?? r.herdr;
    };
    assert.equal(from('pass 2: first pass: 3 min\n'), '1'); // pass 3 has no line: its lines again
    assert.equal(from('pass 2: x\n**Pass #03** ok\n'), '2');
  });
}

for (const who of BOTH) {
  test(`${who}: up goes on when herdr refuses the name of a pane, and the seats get no suggested prompts`, () => {
    const herdr = `#!/bin/sh\ncase "$1 $2 $4" in "pane rename dev-a") exit 1 ;; esac\nexec "$(dirname "$0")/herdr-real" "$@"\n`;
    const r = runCmd(who, { args: ['up'], conf: CONF, repoFiles: () => ({ 'a.txt': 'a\n' }), bin: { herdr, 'herdr-real': `${HERDR}\n`, claude: '#!/bin/sh\n' }, env: { SQUAD_NO_ATTACH: '1' } }, CONF);
    assert.match(r.herdr, /agent start dev-a/, `${r.out}${r.err}`);
    const settings = r.kept.filter((x) => /^seats\/[a-z-]+\.settings\.json: /.test(x));
    assert.ok(settings.length >= 3, r.kept.join("\n"));
    for (const x of settings) assert.equal((JSON.parse(x.slice(x.indexOf(': ') + 2)) as Record<string, unknown>).promptSuggestionEnabled, false);
  });

  test(`${who}: an idle clock that cannot be read starts now`, () => {
    const r = runCmd(who, { args: ['watch', '--once'], files: () => ({ 'observer/.idle/dev-a': '' }), env: { MOCK_DYNAMIC: '1' } }, CONF);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.herdr, /has had no task/);
    assert.ok(r.kept.includes('observer/.idle/dev-a: NOW\n'), r.kept.join('\n'));
  });
}

// one command in a plain team folder, without the stand-in herdr
function plain(who: Who, args: string[], o: { input?: string; conf?: string; setup: (repo: string, bin: string) => void; after?: (repo: string, env: NodeJS.ProcessEnv) => void }): { code: number | null; err: string; bin: (f: string) => string } {
  const repo = teamRepo(o.conf ?? CONF, ''), bin = `${repo}-bin`;
  try {
    mkdirSync(bin);
    if (who === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    o.setup(repo, bin);
    const [p, script] = program(who);
    const env = { ...process.env, LC_ALL: 'C', HOME: bin, XDG_CACHE_HOME: '', SQUAD_HEAVY_DIR: join(bin, 'heavy'), PATH: `${bin}:${process.env.PATH}` };
    const r = spawnSync(p, [script, ...args], { cwd: repo, encoding: 'latin1', input: o.input ?? '', timeout: 120_000, env });
    o.after?.(repo, env);
    const files = new Map(['calls', '.cache/squad/claude-usage.json'].map((f) => { try { return [f, readFileSync(join(bin, f), 'latin1')]; } catch { return [f, '']; } }));
    return { code: r.status, err: `${r.stdout}${r.stderr}`, bin: (f) => files.get(f) ?? '' };
  } finally { for (const d of [repo, bin, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
}

for (const who of BOTH) {
  test(`${who}: the status line of a seat does not share its temporary file with the other seats`, () => {
    const r = plain(who, ['statusline'], { input: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 12, resets_at: 1 } } }),
      setup: (_repo, bin) => mkdirSync(join(bin, '.cache/squad/claude-usage.json.tmp'), { recursive: true }) }); // another seat's, still there
    assert.match(r.bin('.cache/squad/claude-usage.json'), /"p5":12/);
  });
}

for (const who of BOTH) {
  test(`${who}: squad decisions says that there is no DECISIONS.md`, () => {
    for (const args of [['decisions'], ['decisions', '--check']]) {
      const r = runCmd(who, { args }, CONF);
      assert.equal(r.code, 1);
      assert.match(r.err, /there is no .*DECISIONS\.md/);
    }
  });
}

test('bash: the report starts no process for each decision', () => {
  const calls = (n: number): number => {
    const r = plain('bash', ['report'], { setup: (repo, bin) => {
      for (const c of ['sed', 'awk']) { writeFileSync(join(bin, c), `#!/bin/sh\necho x >>"${join(bin, 'calls')}"\nPATH=\${PATH#*:}; exec ${c} "$@"\n`); chmodSync(join(bin, c), 0o755); }
      writeFileSync(join(repo, '.team/DECISIONS.md'), Array.from({ length: n }, (_, i) => `## D-${i + 1} Title ${i + 1}\n- Status: to test\n- Decision: **a** & b\n- See: the page\n`).join('\n')); } });
    assert.equal(r.code, 0);
    return r.bin('calls').split('\n').length;
  };
  assert.equal(calls(12), calls(1));
});
