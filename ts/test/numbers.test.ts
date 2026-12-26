// A number that squad reads from a file must be a number before bash calculates with it (ticket 065): in $(( )) bash runs a
// command that stands in an array index, and a sandboxed seat can write the team's folder. squad-ts runs no text from a file.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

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
  'the place of the first dispatch in a queue': `d="$TEAM_DIR/seats/dev-a.pending"; mkdir -p "$d"; : >"$d/"'00,BASH_VERSINFO[$(touch$IFS$RUN)]'"-$$-T-1"; : >"$d/2-$$-T-2"; cmd_queue dev-a first T-2`,
  'the background work of a seat': `log_event dev-a T-9 DISPATCH round=1; echo 1 ${Q} >"$TEAM_DIR/seats/dev-a.background"; seat_busy dev-a`,
  'the time of a seat’s question': `echo ${Q} >"$TEAM_DIR/seats/dev-a.owner-wait"; owner_wait_open dev-a`,
  'the second look at a seat’s question': `echo 5 >"$TEAM_DIR/seats/dev-a.owner-wait"; echo 5 ${Q} >"$TEAM_DIR/seats/dev-a.owner-wait.free"; look_ready() { :; }; owner_wait_open dev-a`,
  'the time of a usage limit': `echo ${Q} 3pm >"$TEAM_DIR/seats/dev-a.limit"; limit_now dev-a`,
  'the time of a seat’s state': `echo idle ${Q} >"$TEAM_DIR/seats/dev-a.state"; seat_list >/dev/null`,
  'the time of a seat’s last restart': `echo ${Q} >"$TEAM_DIR/observer/.watchdog/restart-dev-a"; up_runs() { false; }; seat_restart 1 - why`,
  'the first line of an unfinished pass': `echo 3 ${Q} >"$TEAM_DIR/observer/.last-line"; echo 2 >"$TEAM_DIR/observer/.pass"; observe_tick`,
  'the first session that counts': `echo s1 >"$TEAM_DIR/seats/dev-a.sessions"; echo ${Q} >"$TEAM_DIR/seats/dev-a.floor"; echo '{"session_id":"s1","source":"resume"}' | session_id dev-a`,
  'the time of the dialog that a seat shows already': `echo ${Q} Bash 0 1 >"$TEAM_DIR/seats/dev-a.owner-wait"; echo '{"tool_name":"Bash","tool_input":{"command":"ls"}}' | TEAM_ROLE=dev-a seat_hook PermissionRequest`,
  'the number of the newest plan of a feature': `mkdir -p "$TEAM_DIR/plan"; : >"$TEAM_DIR/plan/F-$PLAIN.md"; first_role() { echo lead; }; cmd_plan goal --feature >/dev/null`,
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

test('digits keeps a plain number and makes every other text 0 (065)', () => {
  const drive = driver('for x in 0 7 1767225600 "" 08 -1 1.5 "1 2" 0x10 a 12345678901234567890; do v=$x; w=5; digits v w; printf "%s " "$v$w"; done\n');
  const repo = teamRepo(CONF, LOG);
  try {
    const r = spawnSync('bash', [drive], { cwd: repo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(r.stdout, '05 75 17672256005 05 05 05 05 05 05 05 05 ', r.stderr);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
