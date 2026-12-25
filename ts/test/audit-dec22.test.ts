// Defects found by the audit of 22 Dec 2026 where squad-ts does better than bash, or where a stand-in has to fail.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { troubleHint } from '../src/core/look.ts';
import { repairIntent } from '../src/core/merge.ts';
import { intentLostText, noticeAgainText } from '../src/core/watch.ts';
import { lostText } from '../src/core/watch-a.ts';
import { selfPath } from '../src/shell/self.ts';
import { teamRepo } from './bashlib.ts';
import { sh as mustRun, team as mergeTeam, tsTeam } from './mergeteam.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nnotify_os off\n'; // no real macOS notification from a test
const read = (f: string): string => (existsSync(f) ? readFileSync(f, 'latin1') : '');

// a team of squad-ts with stand-ins on PATH, removed at the end
function team(conf: string, log: string, bins: Record<string, string>, f: (repo: string, run: (args: string[], env?: Record<string, string>) => ReturnType<typeof spawnSync>) => void): void {
  const repo = teamRepo(conf, log), bin = `${repo}-bin`;
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(bin);
    for (const [n, text] of Object.entries(bins)) { writeFileSync(join(bin, n), text); chmodSync(join(bin, n), 0o755); }
    f(repo, (args, env = {}) => spawnSync(process.execPath, [TS, ...args], { cwd: repo, encoding: 'latin1', timeout: 60_000, env: { ...process.env, TEAM_ROLE: '', LC_ALL: 'C', PATH: `${bin}:${process.env.PATH}`, ...env } }));
  } finally { for (const d of [repo, bin, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
}
const leadLines = (repo: string): string => { const d = join(repo, '.team/observer/.lead-lines'); return existsSync(d) ? readdirSync(d).map((n) => read(join(d, n))).join('') : ''; };
// the lines a watch would send: no claim, no line being written
const openLines = (repo: string): string[] => { const d = join(repo, '.team/observer/.lead-lines'); return existsSync(d) ? readdirSync(d).filter((n) => !n.startsWith('.')) : []; };
const GH_FAILED = `#!/bin/sh\ncase "$2" in list) echo '[{"databaseId":4711,"headSha":"abc","conclusion":"failure","status":"completed","createdAt":"2026-12-01T02:00:00Z","url":"https://example.test/4711"}]' ;; *) echo '{"jobs":[{"name":"unit","conclusion":"failure","url":"https://example.test/j"}]}' ;; esac\n`;
const NO_HERDR = '#!/bin/sh\nexit 1\n';

test('a reader that leaves early (| head -1): no stack trace', () => {
  team(CONF, Array.from({ length: 6000 }, (_, i) => `2026-12-01 10:00:00 dev-a T-${i} DONE x\n`).join(''), {}, (repo) => {
    const r = spawnSync('bash', ['-c', `'${process.execPath}' '${TS}' state --check | head -1`], { cwd: repo, encoding: 'latin1' });
    assert.match(r.stdout, /^\S/);
    assert.equal(r.stderr, '');
  });
});

test('feedback in a UTF-8 locale is cut at a character, as cut does on macOS', () => {
  team(CONF, '', { herdr: NO_HERDR }, (repo, run) => {
    const r = run(['feedback', `${'a'.repeat(79)}ăb`], { LC_ALL: 'en_US.UTF-8' });
    assert.equal(r.status, 0, String(r.stderr));
    const line = readFileSync(join(repo, '.team/events.log'));
    assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(line));
    assert.match(line.toString('utf8'), /FEEDBACK F-1 a{79}ă\n$/);
  });
});

test('a consult whose answer cannot be written: the lead is told', () => {
  const codex = '#!/bin/sh\nfor a; do [ "$p" = -o ] && o=$a; p=$a; done\necho answer >"$o"; f=${o%.tmp}; rm "$f"; mkdir "$f"\n'; // the answer's file became a folder
  team(CONF, '', { herdr: NO_HERDR, codex }, (repo, run) => {
    assert.equal(run(['consult', 'q']).status, 0);
    for (let i = 0; i < 100 && leadLines(repo) === ''; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    assert.match(leadLines(repo), /consult 1 failed \(EISDIR/);
    assert.match(read(join(repo, '.team/events.log')), / CONSULT_FAILED n=1 /);
  });
});

test('init that stops at a system error still says what it did before', () => {
  team(CONF, '', {}, (repo, run) => {
    symlinkSync('/nonexistent/x', join(repo, '.team/DECISIONS.md'));
    const r = run(['init']);
    assert.equal(r.status, 1);
    assert.match(String(r.stdout), /Setting up /);
    assert.match(String(r.stderr), /^squad: cannot copyfile [^\n]+\n$/);
  });
});

test('a failed nightly run is told also when squad is killed while it tells', () => {
  team(`${CONF}nightly_workflow n.yml\n`, '', { gh: GH_FAILED, herdr: '#!/bin/sh\nkill -9 $PPID\n' }, (repo, run) => {
    assert.equal(run(['nightly']).signal, 'SIGKILL'); // at its first herdr call
    writeFileSync(`${repo}-bin/herdr`, NO_HERDR);
    assert.equal(run(['nightly']).status, 0);
    assert.equal(run(['_tick', 'lead-lines']).status, 0); // the watch gives the line of a killed sender back
    assert.equal(openLines(repo).length, 1);
    assert.equal(read(join(repo, '.team/events.log')).split(' NIGHTLY FAIL run=4711 ').length - 1, 1, 'logged once');
    assert.match(leadLines(repo), /The nightly run of .* failed: 1 failed job: unit/);
  });
});

test('a failed nightly run: while squad sends its line, no watch can send the same line', () => {
  // each herdr call of the send lists the lines that a watch would take now (the owner's notification comes after it)
  const herdr = '#!/bin/sh\n[ "$1" != notification ] || exit 1\nls "$REPO/.team/observer/.lead-lines" >>"$SEEN" 2>/dev/null\necho call >>"$SEEN"\nexit 1\n';
  team(`${CONF}nightly_workflow n.yml\n`, '', { gh: GH_FAILED, herdr }, (repo, run) => {
    const seen = `${repo}-bin/seen`;
    assert.equal(run(['nightly'], { REPO: repo, SEEN: seen }).status, 0);
    assert.match(read(seen), /^call\n(call\n)*$/);
    assert.equal(openLines(repo).length, 1, 'not sent: the line waits for the watch');
  });
});

test('candidate --from killed while git builds: no copied brief stays behind', () => {
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const git = `#!/bin/sh\ncase " $* " in *" worktree add "*" --detach "*) [ -z "$KILL" ] || kill -9 $PPID ;; esac\nexec '${real}' "$@"\n`;
  team(CONF, '', { git, herdr: NO_HERDR }, (repo, run) => {
    const g = (...a: string[]): string => { const r = spawnSync(real, ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    g('commit', '-q', '--allow-empty', '-m', 'base'); g('branch', 'team/integration'); g('worktree', 'add', '-q', `${repo}-team/integration`, 'team/integration');
    const heads: string[] = [];
    for (const t of ['T-1', 'T-2']) { g('switch', '-q', '-c', `task/${t}`, 'team/integration'); g('commit', '-q', '--allow-empty', '-m', t); heads.push(g('rev-parse', 'HEAD')); }
    const base = g('rev-parse', 'team/integration');
    for (const d of ['tasks', 'candidates']) mkdirSync(join(repo, '.team', d), { recursive: true });
    writeFileSync(join(repo, '.team/tasks/CANDIDATE-1.md'), '# CANDIDATE-1\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | passes |\n');
    writeFileSync(join(repo, '.team/tasks/CANDIDATE-1.checks'), 'npm test\n');
    writeFileSync(join(repo, '.team/candidates/CANDIDATE-1'), `base=${base}\nsha=${base}\ntask=T-1:${heads[0]}\ntask=T-2:${heads[1]}\n`);
    writeFileSync(join(repo, '.team/events.log'), `${['T-1', 'T-2'].map((t, i) => `2026-12-01 10:00:00 lead ${t} APPROVE head=${heads[i]}\n`).join('')}2026-12-01 10:01:00 lead CANDIDATE-1 CANDIDATE sha=${base} base=${base} tasks=T-1 T-2\n`);
    const args = ['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', 'T-2'];
    const k = run(args, { KILL: '1' });
    assert.equal(k.signal, 'SIGKILL', String(k.stderr));
    assert.ok(!existsSync(join(repo, '.team/tasks/CANDIDATE-2.md')), 'no brief');
    assert.ok(!existsSync(join(repo, '.team/tasks/CANDIDATE-2.checks')), 'no check list');
    const r = run(args);
    assert.equal(r.status, 0, String(r.stderr));
    assert.match(read(join(repo, '.team/tasks/CANDIDATE-2.md')), /^# CANDIDATE-2\n/);
    assert.equal(read(join(repo, '.team/tasks/CANDIDATE-2.checks')), 'npm test\n');
  });
});

const sleepMs = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

test('heavy whose reader leaves early (| head -1): the run goes on to its recorded end and frees the lock', () => {
  team('seat lead claude lead\n', '', {}, (repo) => {
    const heavy = `${repo}-bin/heavy`; mkdirSync(heavy);
    const r = spawnSync('bash', ['-c', `'${process.execPath}' '${TS}' heavy lead T-1 -- sh -c 'for i in 1 2 3 4 5; do echo line $i; sleep 1; done; echo end >"$0"' '${repo}-bin/ran' 2>&1 | head -1`],
      { cwd: repo, encoding: 'latin1', env: { ...process.env, SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '0.2' } });
    assert.equal(r.stderr, '');
    assert.equal(read(`${repo}-bin/ran`), 'end\n', 'the command ran to its end');
    assert.match(read(join(repo, '.team/events.log')), / HEAVY_END .*rc=0/);
    assert.equal(lstatSync(join(heavy, 'lock'), { throwIfNoEntry: false }), undefined, 'the lock is free');
  });
});

// herdr's notification takes a while, as the real one does
const SLOW_HERDR = '#!/bin/sh\n[ "$1" = notification ] || exit 1\nprintf "%s\\n" "$*" >>"$TOLD"\nsleep 1.5\n';
const told = (f: string): string[] => read(f).split('\n').filter((l) => l !== '');

test('two processes that see the same dialog at once: the owner is told once', () => {
  team(CONF, '', { herdr: SLOW_HERDR }, (repo) => {
    const log = `${repo}-bin/told`, one = `'${process.execPath}' '${TS}' _owner-alert wait-dev-a 'dev-a waits' 'May I?'`;
    spawnSync('bash', ['-c', `${one} & sleep 0.5; ${one} & wait`], { cwd: repo, env: { ...process.env, TOLD: log, PATH: `${repo}-bin:${process.env.PATH}` } });
    assert.equal(told(log).length, 1, read(log));
    assert.equal(read(join(repo, '.team/observer/.watchdog/held-wait-dev-a')).split(' ')[0], '1');
    assert.ok(!existsSync(join(repo, '.team/observer/.watchdog/.telling-wait-dev-a')), 'no claim stays');
  });
});

test('a new dialog while the owner is told of the one before: the owner is told of both', () => {
  team(CONF, '', { herdr: SLOW_HERDR }, (repo) => {
    const log = `${repo}-bin/told`;
    const ask = (command: string): void => { spawnSync(process.execPath, [TS, 'seat-hook', 'PermissionRequest'], { cwd: repo, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), env: { ...process.env, TEAM_ROLE: 'dev-a', TOLD: log, PATH: `${repo}-bin:${process.env.PATH}` } }); };
    ask('first'); for (let i = 0; i < 100 && told(log).length < 1; i++) sleepMs(50);
    for (let i = 0; i < 4; i++) spawn(process.execPath, [TS, '_owner-alert', 'wait-dev-a', 'dev-a waits', 'first'], { cwd: repo, stdio: 'ignore', env: { ...process.env, TOLD: log, PATH: `${repo}-bin:${process.env.PATH}` } }); // looks that see the first dialog
    sleepMs(600);
    ask('second'); for (let i = 0; i < 100 && told(log).length < 2; i++) sleepMs(50);
    assert.equal(told(log).length, 2, read(log));
    assert.match(told(log)[1]!, /second/);
    for (let i = 0; i < 60 && existsSync(join(repo, '.team/observer/.watchdog/.telling-wait-dev-a')); i++) sleepMs(100); // the detached tellers end
  });
});

test('a dialog that ends while the owner is told of it leaves no mark', () => {
  team(CONF, '', { herdr: SLOW_HERDR }, (repo) => {
    const log = `${repo}-bin/told`, env = { ...process.env, TEAM_ROLE: 'dev-a', TOLD: log, PATH: `${repo}-bin:${process.env.PATH}` };
    const hook = (ev: string): void => { spawnSync(process.execPath, [TS, 'seat-hook', ev], { cwd: repo, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'x' } }), env }); };
    hook('PermissionRequest'); for (let i = 0; i < 100 && told(log).length < 1; i++) sleepMs(50);
    hook('PostToolUse'); sleepMs(2500); // the teller has ended
    const d = join(repo, '.team/observer/.watchdog');
    assert.deepEqual(readdirSync(d).filter((n) => n.includes('wait-dev-a')), []);
  });
});

test('report --live ends on Ctrl-C (raw mode gives a key, not a signal)', () => {
  const PTY = `import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[1], sys.argv[1:])
end = time.time() + 15; sent = False
while time.time() < end:
    if not select.select([fd], [], [], 0.5)[0]:
        if not sent: sent = True; os.write(fd, b'\\x03')
        continue
    try:
        if not os.read(fd, 4096): break
    except OSError: break
else: os.kill(pid, 9)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;
  team(CONF, '', { herdr: NO_HERDR }, (repo) => {
    const r = spawnSync('python3', ['-c', PTY, process.execPath, TS, 'report', '--live'], { cwd: repo, encoding: 'latin1', env: { ...process.env, PATH: `${repo}-bin:${process.env.PATH}` } });
    assert.equal(r.status, 130, r.stderr);
  });
});

test('up killed halfway has printed what it did so far', () => {
  team(CONF, '', { herdr: '#!/bin/sh\n[ "$1 $2" != "workspace create" ] || kill -9 $PPID\necho "{}"\n' }, (repo, run) => {
    spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base']);
    const r = run(['up'], { HERDR_ENV: '1', HERDR_SOCKET_PATH: '', HOME: `${repo}-bin` });
    assert.equal(r.signal, 'SIGKILL', String(r.stderr));
    assert.match(String(r.stdout), /Creating the team workspace\n$/);
  });
});

test('inits of a new repository at the same moment all end well, with the team.conf of one init', () => {
  team(CONF, '', {}, (repo) => {
    writeFileSync(join(repo, 'package-lock.json'), '{}');
    const init = `'${process.execPath}' '${TS}' init`, env = { ...process.env, HOME: `${repo}-bin` };
    const fresh = (cmd: string): { out: string; conf: string } => {
      rmSync(join(repo, '.team'), { recursive: true, force: true });
      const r = spawnSync('bash', ['-c', cmd], { cwd: repo, encoding: 'latin1', env });
      return { out: r.stdout + r.stderr, conf: read(join(repo, '.team/team.conf')) };
    };
    const one = fresh(init).conf;
    assert.match(one, /^setup npm ci$/m);
    for (let i = 0; i < 8; i++) {
      const r = fresh(`for i in 1 2 3; do (${init}; echo "exit $?") & done; wait`);
      assert.equal(r.out.split('exit 0\n').length - 1, 3, r.out);
      assert.equal(r.conf, one);
    }
  });
});

test('clean removes a worktree whose name is not ASCII', () => {
  team(CONF, '', {}, (repo, run) => {
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a]);
    g('commit', '-q', '--allow-empty', '-m', 'base'); g('worktree', 'add', '-q', '-b', 'x', `${repo}-team/dev-é`);
    const r = run(['clean']);
    assert.match(Buffer.from(String(r.stdout), 'latin1').toString(), /removed dev-é/);
    assert.ok(!existsSync(`${repo}-team/dev-é`));
  });
});

test("a child's output over 1 MB is read whole: the hook finds its agent at the end of a long process list", () => {
  team(CONF, '', {}, (repo) => {
    const ps = `#!/bin/sh\nawk 'BEGIN { x = sprintf("%1000s", ""); gsub(/ /, "x", x); for (i = 0; i < 1500; i++) print 900000 + i, 1, x }'\necho "$PPID 800000 node"\necho "800000 1 claude --append-system-prompt-file ${realpathSync(repo)}/.team/seats/dev-a.md"\n`;
    writeFileSync(`${repo}-bin/ps`, ps); chmodSync(`${repo}-bin/ps`, 0o755);
    spawnSync(process.execPath, [TS, 'seat-hook', 'SessionStart'], { cwd: repo, input: '{"source":"resume"}', env: { ...process.env, TEAM_ROLE: 'dev-a', PATH: `${repo}-bin:${process.env.PATH}` } });
    assert.doesNotMatch(read(join(repo, '.team/events.log')), /SEAT_NO_OPTIONS/);
  });
});

test('a queued dispatch whose waiter cannot start (an error that Node throws): it is recorded as lost and the lead is told', () => {
  const herdr = `#!/bin/sh\ncase "$1 $2" in "agent list") echo '{"result":{"agents":[{"name":"dev-a","agent_status":"working","pane_id":"w1:p2"}]}}' ;; *) exit 1 ;; esac\n`;
  const preload = `import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module';
const s = cp.spawn; cp.spawn = (f, a, o) => { if (a.includes('_queue')) throw Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM', syscall: 'spawn' }); return s(f, a, o); }; syncBuiltinESMExports();`;
  team(CONF, '', { herdr }, (repo, run) => {
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a]);
    g('commit', '-q', '--allow-empty', '-m', 'base'); g('branch', 'team/integration'); g('worktree', 'add', '-q', '-b', 'dev-a', `${repo}-team/dev-a`);
    mkdirSync(join(repo, '.team/tasks'), { recursive: true });
    writeFileSync(join(repo, '.team/tasks/T-1.md'), '# T-1\n\n## Acceptance\n\n| # | Check |\n|---|---|\n| 1 | passes |\n');
    mkdirSync(join(repo, '.team/reports'), { recursive: true }); writeFileSync(join(repo, '.team/reports/T-1-contract.md'), 'contract\n');
    const r = run(['dispatch', 'dev-a', 'T-1'], { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(preload)}` });
    assert.match(read(join(repo, '.team/events.log')), / dev-a T-1 DISPATCH_LOST its waiter did not start/, `${r.stdout}${r.stderr}`);
    assert.match(String(r.stderr), /T-1 was not queued for dev-a/);
  });
});

test('merge whose reader leaves early (| head -1): the branch moves and the merge is on record', () => {
  const t = tsTeam(mergeTeam());
  try {
    spawnSync('bash', ['-c', `'${process.execPath}' '${TS}' merge CANDIDATE-1 | head -1`], { cwd: t.repo, env: t.env });
    const sha = /^sha=(.*)$/m.exec(read(join(t.repo, '.team/candidates/CANDIDATE-1')))![1];
    assert.equal(mustRun(t.repo, t.env, 'git', 'rev-parse', 'team/integration'), sha);
    assert.match(read(join(t.repo, '.team/events.log')), / CANDIDATE-1 CANDIDATE_MERGED /);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

// runs a command on a terminal of its own; what then happens to the terminal is the test's
const PTY = `import os, pty, sys, time
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
time.sleep(2)
if sys.argv[1] == 'close': os.close(fd)
else:
    os.write(fd, b'\\x03')
    try:
        while os.read(fd, 999): pass
    except OSError: pass
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

test('heavy on a terminal that closes, with a command that ignores the signals: the command ends and the lock is free', () => {
  team('seat lead claude lead\n', '', {}, (repo) => {
    const heavy = `${repo}-bin/heavy`; mkdirSync(heavy);
    writeFileSync(`${repo}-bin/cmd.sh`, 'trap "" TERM HUP\nfor i in $(seq 1 60); do echo line; sleep 0.3; done\necho end >"$1"\n');
    const r = spawnSync('python3', ['-c', PTY, 'close', process.execPath, TS, 'heavy', 'lead', 'T-1', '--', 'bash', `${repo}-bin/cmd.sh`, `${repo}-bin/ran`],
      { cwd: repo, encoding: 'latin1', env: { ...process.env, SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '0.2' } });
    assert.equal(r.status, 130, r.stderr);
    assert.equal(lstatSync(join(heavy, 'lock'), { throwIfNoEntry: false }), undefined, 'the lock is free');
    assert.equal(read(`${repo}-bin/ran`), '', 'the command was stopped');
  });
});

test('squad herdr: a reader that leaves early does not change the exit code; Ctrl-C reaches herdr once', () => {
  const herdr = `#!/bin/bash\nif [ "$1" = slow ]; then echo a; sleep 1; exit 0; fi\ntrap 'echo INT >>"$SEEN"' INT\nfor i in $(seq 1 15); do sleep 0.2; done\n`;
  team(CONF, '', { herdr }, (repo) => {
    const env = { ...process.env, SEEN: `${repo}-bin/seen`, PATH: `${repo}-bin:${process.env.PATH}` };
    const r = spawnSync('bash', ['-c', `'${process.execPath}' '${TS}' herdr slow | head -1; echo "exit \${PIPESTATUS[0]}"`], { cwd: repo, encoding: 'latin1', env });
    assert.equal(r.stdout, 'a\nexit 0\n');
    spawnSync('python3', ['-c', PTY, 'int', process.execPath, TS, 'herdr', 'wait'], { cwd: repo, env });
    assert.equal(read(env.SEEN), 'INT\n');
  });
});

test('up outside herdr: a signal ends the attached session too', () => {
  const herdr = '#!/bin/sh\ncase "$1 $2" in "session attach") echo $$ >"$SEEN"; exec sleep 30 ;; "session list") echo "{}" ;; *) exit 1 ;; esac\n';
  team(CONF, '', { herdr }, (repo) => {
    const seen = `${repo}-bin/seen`;
    const r = spawnSync('bash', ['-c', `'${process.execPath}' '${TS}' up >/dev/null 2>&1 & p=$!; for i in $(seq 1 100); do [ -s "$SEEN" ] && break; sleep 0.1; done; kill -TERM $p; wait $p; echo "exit $?"; sleep 0.3; kill -0 "$(cat "$SEEN")" 2>/dev/null && { echo left; kill "$(cat "$SEEN")"; }; true`],
      { cwd: repo, encoding: 'latin1', env: { ...process.env, HERDR_ENV: '', HOME: `${repo}-bin`, SEEN: seen, PATH: `${repo}-bin:${process.env.PATH}` } });
    assert.equal(r.stdout, 'exit 143\n', r.stderr);
  });
});

const BARE = /squad (done|heavy|dispatch|queue|merge|consult|notify|decisions|wait-owner|seen|candidate|plan|timed|nightly|herdr|state|up)\b/;
test('a command in a line that squad writes to a seat names the program', () => {
  const intent = { task: 'T-1', seat: 'dev-a', cand: 'CANDIDATE-1', sha: 'a'.repeat(40), id: '1' };
  const lines = [
    intentLostText(intent as unknown as Parameters<typeof intentLostText>[0], 'PROG'), noticeAgainText('x', 'T-1', '10:00', 'PROG'), lostText('dev-a', 'T-1', 1, 'PROG'),
    troubleHint('dead', 'dev-a', 'the owner', 15, 'PROG'), troubleHint('blocked', 'dev-a', 'the owner', 15, 'PROG'),
    repairIntent(intent as unknown as Parameters<typeof repairIntent>[0], 'lead', false, false, '', 'main', 'PROG').lead,
  ];
  for (const l of lines) { assert.match(l, /PROG [a-z]/, l); assert.doesNotMatch(l, BARE, l); }
  const dir = join(import.meta.dirname, '../src/shell');
  for (const f of readdirSync(dir)) for (const l of read(join(dir, f)).split('\n')) {
    if (/\b(tellLead|leadLine|leadKeep|seatSend)\(/.test(l)) assert.doesNotMatch(l, BARE, `${f}: ${l}`);
    if (/(intentLostText|noticeAgainText|lostText|repairIntent)\(/.test(l) && !l.startsWith('import')) assert.match(l, /sq\(\)/, `${f}: ${l}`);
  }
});

test('the program as a command: a word is quoted only when it needs it', () => {
  assert.equal(selfPath(['/usr/bin/node', '/r/ts/dist/squad-ts.mjs']), '/usr/bin/node /r/ts/dist/squad-ts.mjs');
  for (const w of ["/tmp/a copy/x.mjs", "/tmp/it's/x.mjs", '/tmp/$HOME/`x`;(y)', '/tmp/~x&*?[!|<>"#\\']) {
    assert.equal(spawnSync('sh', ['-c', `printf '%s\\n' ${selfPath(['a', w])}`], { encoding: 'utf8' }).stdout, `a\n${w}\n`);
  }
});

test("dispatch, the watch and notify: each herdr call goes to the team's own herdr; the lead's own words are typed as they are", () => {
  const agents = JSON.stringify({ result: { agents: ['lead', 'dev-a', 'tester'].map((name, i) => ({ name, agent_status: 'idle', pane_id: `w1:p${i + 1}`, workspace_id: 'w1' })) } });
  const herdr = `#!/bin/sh\nprintf '%s\\037%s\\036' "\${HERDR_SOCKET_PATH:-none}" "$*" >>"$LOG"\ncase "$1 $2" in "agent list") echo '${agents}' ;; "agent read") printf 'Claude Code\\n❯ \\n' ;; *) echo '{}' ;; esac\n`;
  const open = '2026-12-01 10:00:00 lead T-2 DISPATCH dev-a\n2026-12-01 10:01:00 dev-a T-2 DONE x\n2026-12-01 10:02:00 tester T-3 DISPATCH round=1\n';
  team(CONF, open, { herdr }, (repo, run) => {
    const log = `${repo}-bin/log`, sock = `${repo}-bin/team.sock`;
    writeFileSync(join(repo, '.team/herdr.sock'), `${sock}\n`);
    mkdirSync(join(repo, '.team/tasks'));
    writeFileSync(join(repo, '.team/tasks/T-1.md'), '# T-1\n');
    mkdirSync(join(repo, '.team/reports'));
    writeFileSync(join(repo, '.team/reports/T-1-contract.md'), '# T-1\n');
    const calls = (args: string[]): string[] => {
      rmSync(log, { force: true });
      run(args, { LOG: log, HERDR_SOCKET_PATH: '/nonexistent/other.sock', SQUAD_DISPATCH_WAIT: '1' });
      const l = read(log).split('\x1e').filter((x) => x !== '').map((x) => x.split('\x1f'));
      assert.ok(l.length > 0, `${args[0]} calls herdr`);
      for (const [s, a] of l) assert.equal(s, sock, `${args[0]}: ${a}`);
      return l.map((x) => x[1]!);
    };
    calls(['notify', 'AGENTS.md', 'a rule']);
    const text = 'Run squad heavy dev-a T-1 -- npm test, then fix the heading "squad report page"';
    assert.ok(calls(['dispatch', 'dev-a', 'T-1', text]).some((a) => a.startsWith('agent prompt dev-a ') && a.includes(text)));
    mkdirSync(join(repo, '.team/observer/.lead-lines'), { recursive: true });
    writeFileSync(join(repo, '.team/observer/.lead-lines/1'), 'a line that waits\n');
    assert.ok(calls(['_tick', 'lead-lines']).includes('agent prompt lead a line that waits'));
  });
});

test("a late alert of a dialog that ended says nothing and does not hide the next dialog's", () => {
  const herdr = '#!/bin/sh\n[ "$1" = notification ] && echo "$*" >>"$LOG"\necho "{}"\n';
  team(CONF, '', { herdr }, (repo, run) => {
    const log = `${repo}-bin/log`, at = Math.floor(Date.now() / 1000);
    mkdirSync(join(repo, '.team/seats'));
    writeFileSync(join(repo, '.team/seats/dev-a.owner-wait'), `${at} Bash 0 2\nthe new question\n`);
    run(['_wait-alert', 'dev-a', 'the old question', `${at - 5} Bash 0 1`], { LOG: log });
    assert.equal(read(log), '');
    run(['_wait-alert', 'dev-a', 'the new question', `${at} Bash 0 2`], { LOG: log });
    assert.match(read(log), /^notification show .*the new question/);
    assert.equal(read(log).trim().split('\n').length, 1);
  });
});
