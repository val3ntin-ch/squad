// Defects found by the audit of 22 Dec 2026 where squad-ts does better than bash, or where a stand-in has to fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\n';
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
  const gh = `#!/bin/sh\ncase "$2" in list) echo '[{"databaseId":4711,"headSha":"abc","conclusion":"failure","status":"completed","createdAt":"2026-12-01T02:00:00Z","url":"https://example.test/4711"}]' ;; *) echo '{"jobs":[{"name":"unit","conclusion":"failure","url":"https://example.test/j"}]}' ;; esac\n`;
  team(`${CONF}nightly_workflow n.yml\n`, '', { gh, herdr: '#!/bin/sh\nkill -9 $PPID\n' }, (repo, run) => {
    assert.equal(run(['nightly']).signal, 'SIGKILL'); // at its first herdr call
    writeFileSync(`${repo}-bin/herdr`, NO_HERDR);
    assert.equal(run(['nightly']).status, 0);
    assert.equal(read(join(repo, '.team/events.log')).split(' NIGHTLY FAIL run=4711 ').length - 1, 1, 'logged once');
    assert.match(leadLines(repo), /The nightly run of .* failed: 1 failed job: unit/);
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
    ask('second'); for (let i = 0; i < 100 && told(log).length < 2; i++) sleepMs(50);
    assert.equal(told(log).length, 2, read(log));
    assert.match(told(log)[1]!, /second/);
    for (let i = 0; i < 60 && existsSync(join(repo, '.team/observer/.watchdog/.telling-wait-dev-a')); i++) sleepMs(100); // the detached tellers end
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

test('two inits of a new repository at the same moment both end well', () => {
  team(CONF, '', {}, (repo) => {
    const ln = `'${process.execPath}' '${TS}' init`;
    for (let i = 0; i < 6; i++) {
      rmSync(join(repo, '.team'), { recursive: true, force: true });
      const r = spawnSync('bash', ['-c', `${ln} & a=$!; ${ln} & b=$!; wait $a; x=$?; wait $b; echo "exit $x $?"`], { cwd: repo, encoding: 'latin1', env: { ...process.env, HOME: `${repo}-bin` } });
      assert.doesNotMatch(r.stderr, /EEXIST/);
      assert.match(r.stdout, /exit 0 0\n$/, r.stderr);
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
