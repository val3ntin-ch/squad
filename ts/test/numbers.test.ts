// A number that squad reads from a file must be a number before bash calculates with it (ticket 065): in $(( )) bash runs a
// command that stands in an array index. squad-ts runs nothing, but its number must be one too. The seats can write the team's folder and the test lane's, so each case puts such a
// text where squad keeps a number, runs the function that reads it, and looks whether the command ran.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  'the used share of a plan': `bar ${Q} 9999999999`,
};

test('a text that stands where squad keeps a number is never run as a command (065)', () => {
  const ran: string[] = [];
  for (const [name, body] of Object.entries(cases)) {
    const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-'));
    try {
      // RUN: a file name holds no slash
      const env = { ...process.env, LC_ALL: 'C', HOME: out, SQUAD_HEAVY_DIR: join(out, 'heavy'), RAN: join(out, 'ran'), RUN: 'ran' };
      const r = spawnSync('bash', [driver(`${STUBS}: >"$HOME/reached"; ${body} || true\n`)], { cwd: repo, encoding: 'utf8', env, timeout: 60_000 });
      assert.ok(existsSync(join(out, 'reached')), `${name}: the case started (${r.stderr})`);
      if (existsSync(join(out, 'ran')) || existsSync(join(repo, 'ran'))) ran.push(name);
      else assert.doesNotMatch(r.stderr, /syntax error|command not found|unbound variable/, name);
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
  }
  assert.deepEqual(ran, [], 'the command ran');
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
