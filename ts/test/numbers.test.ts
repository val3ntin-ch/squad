// A number that squad reads from a file must be a number before bash calculates with it (ticket 065): in $(( )) bash runs a
// command that stands in an array index. squad-ts runs nothing, but its number must be one too. The seats can write the team's folder and the test lane's, so each case puts such a
// text where squad keeps a number, runs the function that reads it, and looks whether the command ran.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nseat observer claude observer\nnotify_os off\n';
const LOG = '2026-11-01 10:00:00 dev-a T-1 DISPATCH round=1\n';
const X = 'BASH_VERSINFO[$(touch$IFS$RAN)]'; // an array that is always set (set -u); $IFS: a space would split the field
const Q = `'${X}'`;
// no herdr: a seat is idle, a message arrives
const STUBS = `herdr_team() { echo '{"result":{"agents":[],"workspaces":[]}}'; }; seat_state() { echo idle; }; seat_may_type() { :; }; seat_send() { :; }; tell_lead() { :; }; v_notify() { :; }; wait_ready() { :; }; pane_text() { :; }\nmkdir -p "$TEAM_DIR/seats" "$TEAM_DIR/observer/.watchdog" "$TEAM_DIR/observer/.notices" "$HEAVY_DIR/queue"\n`;
const cases: Record<string, string> = {
  'the heartbeat of a heavy run': `echo ${Q} >"$TEAM_DIR/seats/dev-a.heartbeat"; seat_busy dev-a`,
  'the time of the lead’s clear, before a message': `echo going 1 ${Q} x >"$TEAM_DIR/observer/.lead-clear"; lead_held`,
  'the time of the lead’s clear, in the watch': `echo going 1 ${Q} - x >"$TEAM_DIR/observer/.lead-clear"; lead_clear_tick_1`,
  'the time of the owner’s last alert': `echo 1 ${Q} >"$TEAM_DIR/observer/.watchdog/held-k"; owner_alert k title body`,
  'the count of the owner’s alerts': `echo ${Q} 0 >"$TEAM_DIR/observer/.watchdog/held-k"; owner_alert k title body`,
  'the time of a report that waits for the lead': `printf '%s 1 dev-a DONE T-1\\nline\\n' ${Q} >"$TEAM_DIR/observer/.notices/n"; notices_tick_1`,
  'the time of the owner’s last reminder': `printf '0 99 %s\\nthe logo\\n' ${Q} >"$TEAM_DIR/owner-wait"; owner_wait_tick`,
  'the time of the observer’s last pass': `echo ${Q} >"$TEAM_DIR/observer/.last-pass"; echo 0 >"$TEAM_DIR/observer/.last-marks"; observe_tick`,
  'the number of the observer’s last pass': `echo ${Q} >"$TEAM_DIR/observer/.pass"; observe_tick`,
  'the start of the run in the test lane': `ln -s 'x@m:'$$':'${Q}':1' "$HEAVY_DIR/lock"; heavy_clear_stale`,
  'the process of the run in the test lane': `ln -s 'x@m:'${Q}':1:1' "$HEAVY_DIR/lock"; heavy_clear_stale`,
  'the limit of the run in the test lane': `ln -s 'x@m:'$$':1:'${Q} "$HEAVY_DIR/lock"; heavy_clear_stale`,
  'the start of the run in the test lane, in herdr’s sidebar': `ln -s 'x@m:1:'${Q}':1' "$HEAVY_DIR/lock"; ui_sync`,
  'the start of the run in the test lane, in the live view': `ln -s 'x@m:1:'${Q}':1' "$HEAVY_DIR/lock"; report_text >/dev/null`,
  'the last arrival number of the test lane': `echo ${Q} >"$HEAVY_DIR/seq"; heavy_ticket`,
  'the place of the first dispatch in a queue': `d="$TEAM_DIR/seats/dev-a.pending"; mkdir -p "$d"; : >"$d/"'00,BASH_VERSINFO[$(touch$IFS$RUN)]'"-$$-T-1"; : >"$d/2-$$-T-2"; cmd_queue dev-a first T-2`,
  'the background work of a seat': `log_event dev-a T-9 DISPATCH round=1; echo 1 ${Q} >"$TEAM_DIR/seats/dev-a.background"; seat_busy dev-a`,
  'the time of a seat’s question': `echo ${Q} >"$TEAM_DIR/seats/dev-a.owner-wait"; owner_wait_open dev-a`,
  'the second look at a seat’s question': `echo 5 >"$TEAM_DIR/seats/dev-a.owner-wait"; echo 5 ${Q} >"$TEAM_DIR/seats/dev-a.owner-wait.free"; look_ready() { :; }; owner_wait_open dev-a`,
  'the time of a usage limit': `echo ${Q} 3pm >"$TEAM_DIR/seats/dev-a.limit"; limit_now dev-a`,
  'the time of a seat’s state': `echo idle ${Q} >"$TEAM_DIR/seats/dev-a.state"; seat_list >/dev/null`,
  'the time of a seat’s last restart': `echo ${Q} >"$TEAM_DIR/observer/.watchdog/restart-dev-a"; up_runs() { false; }; seat_restart 1 - why`,
  'the first line of an unfinished pass': `echo 3 ${Q} >"$TEAM_DIR/observer/.last-line"; echo 2 >"$TEAM_DIR/observer/.pass"; observe_tick`,
  'the first session that counts': `echo s1 >"$TEAM_DIR/seats/dev-a.sessions"; echo ${Q} >"$TEAM_DIR/seats/dev-a.floor"; echo '{"session_id":"s1","source":"resume"}' | session_id dev-a`,
  'the name of the newest consult': `mkdir -p "$TEAM_DIR/consult"; : >"$TEAM_DIR/consult/$PLAIN.md"; cmd_consult --wait q >/dev/null`,
  'the number of the newest feedback': `echo "## F-$PLAIN · x" >"$TEAM_DIR/FEEDBACK.md"; cmd_feedback text >/dev/null`,
  'the used share of a plan': `bar ${Q} 9999999999`,
};

// Runs each case with this text in place of the number: the names of the cases in which <bad> holds
function casesWhere(text: string, bad: (ran: boolean, stderr: string) => boolean): string[] {
  const found: string[] = [];
  for (const [name, body] of Object.entries(cases)) {
    const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-'));
    try {
      mkdirSync(join(out, 'bin')); writeFileSync(join(out, 'bin/codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 }); // squad consult must start no real one
      // RUN: a file name holds no slash; PLAIN: a file name or a heading that squad reads with a digits pattern
      const env = { ...process.env, LC_ALL: 'C', PATH: `${out}/bin:${process.env.PATH}`, HOME: out, SQUAD_HEAVY_DIR: join(out, 'heavy'), RAN: join(out, 'ran'), RUN: 'ran', PLAIN: '08' };
      const r = spawnSync('bash', [driver(`${STUBS}: >"$HOME/reached"; ${body.replaceAll(X, text)} || true; : >"$HOME/ended"\n`)], { cwd: repo, encoding: 'utf8', env, timeout: 60_000 });
      assert.ok(existsSync(join(out, 'reached')), `${name}: the case started (${r.stderr})`);
      if (bad(existsSync(join(out, 'ran')) || existsSync(join(repo, 'ran')), r.stderr)) found.push(name);
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
  }
  return found;
}

test('a text that stands where squad keeps a number is never run as a command (065)', () => {
  assert.deepEqual(casesWhere(X, (ran) => ran), [], 'the command ran');
});

test('a number with a zero in front of it stops no function (065)', () => {
  assert.deepEqual(casesWhere('08', (_, err) => /value too great for base|syntax error|unbound variable|command not found/.test(err)), [], 'an error of the arithmetic');
});

test('a report with a damaged time is sent to the lead once, not at each look (065)', () => {
  const repo = teamRepo(CONF, LOG);
  try {
    const r = spawnSync('bash', [driver(`${STUBS}tell_lead() { echo told; }; n="$TEAM_DIR/observer/.notices"; printf -- '-5 1 dev-a DONE T-1\\nline\\n' >"$n/n"; : >"$n/.unsent-n"; notices_tick_1; notices_tick_1; [ -e "$n/.unsent-n" ] || echo sent\n`)], { cwd: repo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(r.stdout, 'told\nsent\n', r.stderr);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('the lock of the test lane with a path in place of a process empties no file (065)', () => {
  const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-'));
  try {
    const env = { ...process.env, LC_ALL: 'C', HOME: out, SQUAD_HEAVY_DIR: join(out, 'heavy') };
    spawnSync('bash', [driver(`${STUBS}echo mine >"$HOME/file"; mkdir "$HEAVY_DIR/stopped."; ln -s 'x@m:/../../file:1:1' "$HEAVY_DIR/lock"; heavy_clear_stale; [ -L "$HEAVY_DIR/lock" ] || : >"$HOME/cleared"\n`)], { cwd: repo, encoding: 'utf8', env, timeout: 60_000 });
    assert.equal(readFileSync(join(out, 'file'), 'utf8'), 'mine\n');
    assert.ok(existsSync(join(out, 'cleared')), 'the lock is cleared all the same');
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
});

// The seats can write the lane's folder, so each name in it can be a link to a file of the owner
const PROGRAMS = { bash: ['bash', join(import.meta.dirname, '../../bin/squad')], 'squad-ts': ['node', TS] } as const;
function lane(program: keyof typeof PROGRAMS, args: string[], setup: (heavy: string, file: string) => void, after: (heavy: string, r: ReturnType<typeof spawnSync>, file: string) => void, { seconds = 60, first = '', env = {} }: { seconds?: number; first?: string; env?: Record<string, string> } = {}): void {
  const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-')), heavy = join(out, 'heavy'), file = join(out, 'file');
  try {
    if (program === 'squad-ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(join(heavy, 'queue'), { recursive: true }); writeFileSync(file, 'mine\n'); setup(heavy, file);
    const [cmd, bin] = PROGRAMS[program];
    const r = spawnSync('sh', ['-c', `${first}exec "$@"`, 'sh', cmd, bin, 'heavy', 'lead', ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', HOME: out, SQUAD_HEAVY_DIR: heavy, SQUAD_HEAVY_POLL: '1', SQUAD_STOP_GRACE: '1', ...env }, timeout: seconds * 1000 });
    after(heavy, r, file);
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
}
for (const program of Object.keys(PROGRAMS) as (keyof typeof PROGRAMS)[]) {
  for (const name of ['stopped.999999', 'seq', 'lock.cmd', 'lock.pgid']) {
    test(`${program}: a link in place of ${name} of the test lane leaves its file as it was (065)`, () => lane(program, ['--', 'true'],
      (heavy, file) => { if (name.startsWith('stopped')) symlinkSync('x@m:999999:1:1', join(heavy, 'lock')); symlinkSync(file, join(heavy, name)); },
      (_, r, file) => { assert.equal(r.status, 0, String(r.stderr)); assert.equal(readFileSync(file, 'utf8'), 'mine\n'); }));
  }
  test(`${program}: a link in place of the output of a run leaves its file as it was (065)`, () => lane(program, ['--', 'sh', '-c', 'echo out; sleep 30'],
    () => {},
    (_, r, file) => { assert.match(String(r.stdout), /out/, String(r.stderr)); assert.equal(r.status, 124, String(r.stderr)); assert.equal(readFileSync(file, 'utf8'), 'mine\n'); },
    // the names hold the process of squad: this shell links them for its own, and then becomes squad
    { first: 'ln -s "$HOME/file" "$SQUAD_HEAVY_DIR/run.$$.log"; ', env: { SQUAD_HEAVY_LIMIT_SECONDS: '4' } }));
  test(`${program}: a link that comes in place of the stop mark during the run leaves its file as it was (065)`, () => lane(program, ['--', 'sh', '-c', 'for f in "$SQUAD_HEAVY_DIR"/run.*.log; do f=${f##*/run.}; ln -s "$HOME/file" "$SQUAD_HEAVY_DIR/stopped.${f%.log}"; done; sleep 30'],
    () => {},
    (_, r, file) => { assert.equal(r.status, 124, String(r.stderr)); assert.equal(readFileSync(file, 'utf8'), 'mine\n'); },
    { env: { SQUAD_HEAVY_LIMIT_SECONDS: '4' } }));
  test(`${program}: a link in place of the queue's folder removes no file of the folder it names (065)`, () => lane(program, ['--', 'true'],
    (heavy) => { const home = join(heavy, '../home'); mkdirSync(home); writeFileSync(join(home, 'key'), 'mine\n'); rmSync(join(heavy, 'queue'), { recursive: true }); symlinkSync(home, join(heavy, 'queue')); },
    (heavy, r) => { assert.equal(r.status, 0, String(r.stderr)); assert.equal(readFileSync(join(heavy, '../home/key'), 'utf8'), 'mine\n'); }));
  test(`${program}: a lock whose process is no number is stale at once (065)`, () => lane(program, ['--', 'true'],
    (heavy) => symlinkSync(`x@m:abc:${Math.floor(Date.now() / 1000)}:600`, join(heavy, 'lock')),
    (_, r) => assert.equal(r.status, 0, `${r.signal} ${r.stderr}`), { seconds: 20 }));
  test(`${program}: a lock with a damaged limit is not stale at once (065)`, () => lane(program, ['--', 'true'],
    (heavy) => symlinkSync(`x@m:${process.pid}:${Math.floor(Date.now() / 1000)}:abc`, join(heavy, 'lock')),
    (heavy) => assert.ok(readlinkSync(join(heavy, 'lock')).startsWith('x@m:'), 'the lock of a living owner stays'), { seconds: 5 }));
}

test('a group that a lane record names is signalled only when it is a number above 1 (065)', () => {
  // kill and pgrep are recorders: a real signal to group 0 or 1 would reach this test, or more
  const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-'));
  try {
    const env = { ...process.env, LC_ALL: 'C', HOME: out, SQUAD_HEAVY_DIR: join(out, 'heavy'), SQUAD_STOP_GRACE: '0' };
    const r = spawnSync('bash', [driver(`${STUBS}kill() { case "$*" in "-0 "*) return 1 ;; *) echo "kill $*" ;; esac; }; pgrep() { :; }; proc_start() { echo now; }
for g in 0 1 -1 01 a '' 4242; do echo "[$g]"; rm -f "$HEAVY_DIR/lock"; ln -s x@m:999999:1:1 "$HEAVY_DIR/lock"; echo "$g now" >"$HEAVY_DIR/lock.pgid"; heavy_clear_stale; done\n`)], { cwd: repo, encoding: 'utf8', env, timeout: 60_000 });
    assert.equal(r.stdout, '[0]\n[1]\n[-1]\n[01]\n[a]\n[]\n[4242]\nkill -TERM -- -4242\nkill -KILL -- -4242\n', r.stderr);
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
});

test('squad-ts: such a lock empties no file, and a damaged arrival number starts again (065)', () => {
  const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-')), heavy = join(out, 'heavy');
  try {
    mkdirSync(join(heavy, 'stopped.'), { recursive: true });
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    writeFileSync(join(out, 'file'), 'mine\n'); writeFileSync(join(heavy, 'seq'), `${X}\n`); symlinkSync('x@m:/../../file:1:1', join(heavy, 'lock'));
    const r = spawnSync('node', [TS, 'heavy', 'lead', '--', 'true'], { cwd: repo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', SQUAD_HEAVY_DIR: heavy }, timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(out, 'file'), 'utf8'), 'mine\n');
    assert.equal(readFileSync(join(heavy, 'seq'), 'utf8'), '1\n');
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
});

test('digits keeps a plain number and makes every other text 0 (065)', () => {
  const drive = driver('for x in 0 7 1767225600 "" 08 -1 1.5 "1 2" 0x10 a 12345678901234567890; do v=$x; w=5; digits v w; printf "%s " "$v$w"; done\n');
  const repo = teamRepo(CONF, LOG);
  try {
    const r = spawnSync('bash', [drive], { cwd: repo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(r.stdout, '05 75 17672256005 05 05 05 05 05 05 05 05 ', r.stderr);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
