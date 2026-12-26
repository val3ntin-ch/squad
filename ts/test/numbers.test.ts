// A number that squad reads from a file must be a number before bash calculates with it (ticket 065): in $(( )) bash runs a
// command that stands in an array index, and a sandboxed seat can write the team's folder. squad-ts runs no text from a file.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';
import { parseConf } from '../src/core/conf.ts';
import { bar } from '../src/core/look.ts';
import { reminderDue } from '../src/core/watch-b.ts';
import { ownerAlert } from '../src/shell/alert.ts';
import { seatBusy } from '../src/shell/busy.ts';
import { candidateNext } from '../src/shell/candidate.ts';
import { leadHeld } from '../src/shell/seat.ts';
import { seatResumeId } from '../src/shell/start.ts';

const CONF = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nseat observer claude observer\nnotify_os off\n';
const LOG = '2026-11-01 10:00:00 dev-a T-1 DISPATCH round=1\n';
const X = 'BASH_VERSINFO[$(touch$IFS$RAN)]'; // an array that is always set (set -u); $IFS: a space would split the field
const Q = `'${X}'`;
// no herdr: a seat is idle, a message arrives
const STUBS = `herdr_team() { echo '{"result":{"agents":[],"workspaces":[]}}'; }; seat_state() { echo idle; }; seat_may_type() { :; }; seat_send() { :; }; tell_lead() { :; }; v_notify() { :; }; wait_ready() { :; }; pane_text() { :; }; detached() { "$@" >/dev/null 2>&1; }\nmkdir -p "$TEAM_DIR/seats" "$TEAM_DIR/observer/.watchdog" "$TEAM_DIR/observer/.notices" "$HEAVY_DIR/queue"\n`;
const cases: Record<string, string> = {
  'the heartbeat of a heavy run': `echo ${Q} >"$TEAM_DIR/seats/dev-a.heartbeat"; seat_busy dev-a`,
  'the time of the lead’s clear, before a message': `echo going 1 ${Q} x >"$TEAM_DIR/observer/.lead-clear"; lead_held`,
  'the time of the lead’s clear, in the watch': `echo going 1 ${Q} - x >"$TEAM_DIR/observer/.lead-clear"; lead_clear_tick_1`,
  'the time of the owner’s last alert': `echo 1 ${Q} >"$TEAM_DIR/observer/.watchdog/held-k"; owner_alert k title body`,
  'the count of the owner’s alerts': `echo ${Q} 0 >"$TEAM_DIR/observer/.watchdog/held-k"; OWNER_REPEATS=9; owner_alert k title body`,
  'the time of a report that waits for the lead': `printf '%s 1 dev-a DONE T-1\\nline\\n' ${Q} >"$TEAM_DIR/observer/.notices/n"; notices_tick_1`,
  'the time of the owner’s last reminder': `printf '0 99 %s\\nthe logo\\n' ${Q} >"$TEAM_DIR/owner-wait"; echo 0 >"$TEAM_DIR/owner-wait.reminded"; owner_wait_tick`,
  'the time of the observer’s last pass': `echo ${Q} >"$TEAM_DIR/observer/.last-pass"; echo 0 >"$TEAM_DIR/observer/.last-marks"; observe_tick`,
  'the number of the observer’s last pass': `echo ${Q} >"$TEAM_DIR/observer/.pass"; observe_tick`,
  'the background work of a seat': `log_event dev-a T-9 DISPATCH round=1; echo 1 ${Q} >"$TEAM_DIR/seats/dev-a.background"; seat_busy dev-a`,
  'the time of a seat’s question': `echo ${Q} >"$TEAM_DIR/seats/dev-a.owner-wait"; owner_wait_open dev-a`,
  'the second look at a seat’s question': `echo 5 >"$TEAM_DIR/seats/dev-a.owner-wait"; echo 5 ${Q} >"$TEAM_DIR/seats/dev-a.owner-wait.free"; look_ready() { :; }; owner_wait_open dev-a`,
  'the time of a usage limit': `echo ${Q} 3pm >"$TEAM_DIR/seats/dev-a.limit"; limit_now dev-a`,
  'the time of a seat’s state': `echo idle ${Q} >"$TEAM_DIR/seats/dev-a.state"; seat_list >/dev/null`,
  'the time of a seat’s last restart': `echo ${Q} >"$TEAM_DIR/observer/.watchdog/restart-dev-a"; up_runs() { false; }; seat_restart 1 - why`,
  'the first line of an unfinished pass': `echo 3 ${Q} >"$TEAM_DIR/observer/.last-line"; echo 2 >"$TEAM_DIR/observer/.pass"; observe_tick`,
  'the first session that counts': `echo s1 >"$TEAM_DIR/seats/dev-a.sessions"; echo ${Q} >"$TEAM_DIR/seats/dev-a.floor"; echo '{"session_id":"s1","source":"resume"}' | session_id dev-a`,
  'the time of the dialog that a seat shows already': `echo ${Q} Bash 0 1 >"$TEAM_DIR/seats/dev-a.owner-wait"; echo '{"tool_name":"Bash","tool_input":{"command":"ls"}}' | TEAM_ROLE=dev-a seat_hook PermissionRequest`,
  'the used share of a plan': `bar ${Q} 9999999999`,
};

type Ran = { ran: boolean; stderr: string };
// Runs each case with this text in place of the number, after <first>: the names of the cases in which <bad> holds
function casesWhere(text: string, bad: (r: Ran) => boolean, first = ''): string[] {
  const found: string[] = [];
  for (const [name, body] of Object.entries(cases)) {
    const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-'));
    try {
      const env = { ...process.env, LC_ALL: 'C', HOME: out, SQUAD_HEAVY_DIR: join(out, 'heavy'), RAN: join(out, 'ran') };
      const r = spawnSync('bash', [driver(`${STUBS}${first}\n${body.replaceAll(X, text)} || true; echo ended\n`)], { cwd: repo, encoding: 'utf8', env, timeout: 60_000 });
      assert.equal(r.error ?? r.signal, null, `${name}: ${r.stderr}`);
      // an arithmetic error ends the function, not always the script
      assert.ok(first !== '' || r.stdout.endsWith('ended\n'), `${name}: the case ran to its end (${r.stderr})`);
      if (bad({ ran: existsSync(join(out, 'ran')), stderr: r.stderr })) found.push(name);
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
  }
  return found;
}
const ARITHMETIC = /value too great for base|syntax error|unbound variable|command not found/;

test('a text that stands where squad keeps a number is never run as a command (065)', () => {
  assert.deepEqual(casesWhere(X, (r) => r.ran), [], 'the command ran');
});

test('a number with a zero in front of it stops no function (065)', () => {
  assert.deepEqual(casesWhere('08', (r) => ARITHMETIC.test(r.stderr)), [], 'an error of the arithmetic');
});

test('without digits each case fails: it reaches the line that calculates (065)', () => {
  assert.deepEqual(casesWhere('08', (r) => !ARITHMETIC.test(r.stderr), 'digits() { :; }'), [], 'no error without digits');
});

// What squad decides then, for a damaged time and for one far ahead of the clock (written once, it would hold for ever); a true time decides the other way
test('a damaged time, or one ahead of the clock, keeps no seat busy, holds no lead and silences no alert (065)', () => {
  const decide = [
    'echo "$V" >"$TEAM_DIR/seats/dev-a.heartbeat"; seat_busy dev-a && echo busy; rm -f "$TEAM_DIR/seats/dev-a.heartbeat"',
    'log_event dev-a T-9 DISPATCH round=1; echo "1 $V" >"$TEAM_DIR/seats/dev-a.background"; seat_busy dev-a && echo background',
    'echo "going 1 $V x" >"$TEAM_DIR/observer/.lead-clear"; lead_held && echo held',
    'echo "$V -" >"$TEAM_DIR/seats/dev-a.limit"; limit_now dev-a && echo limit',
    'echo "1 $V" >"$TEAM_DIR/observer/.watchdog/held-k"; owner_alert k title body',
    'echo "$V 0" >"$TEAM_DIR/observer/.watchdog/held-c"; owner_alert c count body',
    // the dialog stays: its time is not known; an older dialog, and the seat's turn end at that time
    'echo "$V Bash 9 1" >"$TEAM_DIR/seats/dev-a.owner-wait"; echo "0 $((NOW_T - 500))" >"$TEAM_DIR/seats/dev-a.background"; owner_wait_open dev-a && echo open',
    'echo "$((NOW_T - 300)) Bash 9 1" >"$TEAM_DIR/seats/dev-a.owner-wait"; echo "0 $V" >"$TEAM_DIR/seats/dev-a.background"; owner_wait_open dev-a && echo open; rm -f "$TEAM_DIR"/seats/dev-a.*',
    'look_ready() { :; }; OWNER_WAIT_AGAIN=0; echo "$V Bash 0 1" >"$TEAM_DIR/seats/dev-a.owner-wait"; owner_wait_open dev-a; owner_wait_open dev-a && echo dialog; rm -f "$TEAM_DIR"/seats/dev-a.*',
    'printf "%s 1 dev-a DONE T-1\\nline\\n" "$V" >"$TEAM_DIR/observer/.notices/n"; : >"$TEAM_DIR/observer/.notices/.owner-n"; notices_tick_1',
    'printf "0 99 %s\\nthe logo\\n" "$V" >"$TEAM_DIR/owner-wait"; REPO=/r/repo; owner_wait_tick',
  ].join('\n');
  // LATE: the notice goes out again, the owner is reminded; NOW: the time holds, as it must
  const LATE = 'open open told squad: repo still waits for you', NOW = 'busy background held limit open dialog';
  for (const [v, want] of [[X, `title count ${LATE}`], ['08', `title count ${LATE}`], ['999999999999', `title ${LATE}`], ['+61', `title ${LATE}`], ['+60', NOW], ['+0', NOW]] as const) {
    const repo = teamRepo(CONF, LOG), out = mkdtempSync(join(tmpdir(), 'sqts-ran-'));
    try {
      const env = { ...process.env, LC_ALL: 'C', HOME: out, SQUAD_HEAVY_DIR: join(out, 'heavy'), RAN: join(out, 'ran'), V: v };
      const r = spawnSync('bash', [driver(`${STUBS}v_notify() { echo "$1"; }; tell_lead() { echo told; }; set +e; NOW_T=$(date +%s); date() { case "$*" in +%s) echo "$NOW_T" ;; *) command date "$@" ;; esac; }; case "$V" in +*) V=$((NOW_T + V)) ;; esac\n${decide}\n`)], { cwd: repo, encoding: 'utf8', env });
      assert.equal(r.stdout.trim().split('\n').join(' '), want, `${v}: ${r.stderr}`);
    } finally { rmSync(repo, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
  }
});

// bash's answer of its functions, in the team of <repo>
const bash = (repo: string, body: string, env: Record<string, string> = {}): string => {
  const r = spawnSync('bash', [driver(`${STUBS}\n${body}`)], { cwd: repo, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C', ...env }, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr); return r.stdout;
};

test('the used share of a plan, the next candidate and the conversation to resume: both programs give the same (065)', () => {
  const repo = teamRepo(CONF, LOG), dir = join(repo, '.team'), parsed = parseConf(CONF); assert.ok(parsed.ok);
  const t = { teamDir: dir, conf: parsed.team }, home = process.env.HOME;
  try {
    for (const v of ['-5', 'abc', '08', '42.7', '100', '0']) assert.equal(bar(v, '9999999999', 1_800_000_000), bash(repo, `bar '${v}' 9999999999`), v);
    assert.equal(bash(repo, 'candidate_next'), ''); assert.equal(candidateNext(t, repo), '');
    for (const [n, next] of [['1000000000000001', '1'], ['08', '9'], ['99999999999999999999', '9'], ['999999999999999', '1000000000000000'], ['1000000000000000', '1000000000000002']] as const) {
      mkdirSync(join(dir, `receipts/CANDIDATE-${n}`), { recursive: true });
      assert.equal(bash(repo, 'candidate_next'), `${next}\n`, `bash: after ${n}`); assert.equal(candidateNext(t, repo), next, `after ${n}`);
    }
    mkdirSync(join(repo, 'h/.claude/projects/p'), { recursive: true }); mkdirSync(join(dir, 'seats'), { recursive: true });
    writeFileSync(join(repo, 'h/.claude/projects/p/one-1.jsonl'), '{"type":"user"}\n'); writeFileSync(join(dir, 'seats/dev-a.sessions'), 'one-1\n');
    process.env.HOME = join(repo, 'h');
    for (const [floor, id] of [['0', 'one-1'], ['08', 'one-1'], ['1', '']] as const) {
      writeFileSync(join(dir, 'seats/dev-a.floor'), `${floor}\n`);
      assert.equal(bash(repo, 'seat_resume_id 1', { CLAUDE_CONFIG_DIR: '' }).trim(), id, `bash: floor ${floor}`); assert.equal(seatResumeId(t, t.conf.seats[1]!), id, `floor ${floor}`);
    }
  } finally { process.env.HOME = home; rmSync(repo, { recursive: true, force: true }); }
});

test('squad-ts decides the same (065)', (c) => {
  const bin = mkdtempSync(join(tmpdir(), 'sqts-bin-')), path = process.env.PATH; writeFileSync(join(bin, 'herdr'), '#!/bin/sh\necho {}\n', { mode: 0o755 }); process.env.PATH = `${bin}:${path}`; // no real herdr
  c.after(() => { process.env.PATH = path; rmSync(bin, { recursive: true, force: true }); });
  const now = 1_800_000_000; c.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  for (const [v, holds] of [[X, false], ['08', false], [`0${now}`, false], ['999999999999', false], [`${now + 61}`, false], [`${now + 60}`, true], [`${now}`, true]] as const) {
    const repo = teamRepo(CONF, `${LOG}2026-11-01 10:00:01 dev-a T-9 DISPATCH round=1\n`), dir = join(repo, '.team'), parsed = parseConf(CONF);
    try {
      assert.ok(parsed.ok); const t = { teamDir: dir, conf: parsed.team };
      for (const d of ['seats', 'observer/.watchdog']) mkdirSync(join(dir, d), { recursive: true });
      const beat = join(dir, 'seats/dev-a.heartbeat'), held = join(dir, 'observer/.watchdog/held-k');
      writeFileSync(beat, `${v}\n`); assert.equal(seatBusy(t, repo, 'dev-a') === 'its heavy run', holds, `${v}: heartbeat`); rmSync(beat);
      writeFileSync(join(dir, 'seats/dev-a.background'), `1 ${v}\n`); assert.equal(seatBusy(t, repo, 'dev-a') !== '', holds, `${v}: background`);
      if (v === `${now}`) { // the whole value counts, as bash reads it
        writeFileSync(beat, `${v} x\n`); assert.notEqual(seatBusy(t, repo, 'dev-a'), 'its heavy run', 'a word after the heartbeat'); rmSync(beat);
        writeFileSync(join(dir, 'seats/dev-a.background'), `1 ${v} x\n`); assert.equal(seatBusy(t, repo, 'dev-a'), '', 'a word after the background time');
        writeFileSync(held, `1 ${v} x\n`); ownerAlert(t, 'k', 'title', 'body'); assert.equal(readFileSync(held, 'utf8'), `2 ${now}\n`, 'a word after the time of an alert');
      }
      for (const n of ['1000000000000000000', '08', X]) { writeFileSync(join(dir, 'seats/dev-a.background'), `${n} ${now}\n`); assert.equal(seatBusy(t, repo, 'dev-a'), '', `${n}: the count of background commands`); }
      writeFileSync(join(dir, 'observer/.lead-clear'), `going 1 ${v} x\n`); assert.equal(leadHeld(t), holds, `${v}: lead`);
      writeFileSync(held, `1 ${v}\n`); ownerAlert(t, 'k', 'title', 'body'); assert.equal(readFileSync(held, 'utf8') === `1 ${v}\n`, holds, `${v}: alert`);
      for (const n of [X, '08']) { writeFileSync(held, `${n} 0\n`); ownerAlert(t, 'k', 'title', 'body'); assert.equal(readFileSync(held, 'utf8'), `1 ${now}\n`, `${n}: the count of an alert`); }
      assert.equal(reminderDue({ at: '0', nr: '99', last: v, what: 'x' }, 0, now, 4), !holds, `${v}: reminder`);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  }
});

// A name or a heading with a number: zeros in front do not count, and one of more than 15 digits is no number (both programs count exactly up to there)
const MAX = '9223372036854775807';
for (const who of ['bash', 'ts']) {
  test(`${who}: the next number comes after the highest real one, next to a damaged name (065)`, () => {
    const repo = teamRepo('seat lead claude lead\nseat planner claude planner\nseat dev-a claude dev\nnotify_os off\n', LOG), bin = `${repo}-bin`, dir = join(repo, '.team');
    try {
      if (who === 'ts') symlinkSync('squad-ts', join(dir, '.runtime'));
      mkdirSync(bin);
      writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 }); // squad consult must start no real one
      writeFileSync(join(bin, 'herdr'), `#!/bin/sh\ncase "$1 $2" in "agent list") echo '{"result":{"agents":[{"name":"planner","agent_status":"idle"}]}}' ;; "agent read") printf 'Claude Code\\n❯ \\n' ;; *) echo '{}' ;; esac\n`, { mode: 0o755 });
      const run = (...args: string[]) => spawnSync(who === 'ts' ? process.execPath : 'bash', [join(import.meta.dirname, who === 'ts' ? '../dist/squad-ts.mjs' : '../../bin/squad'), ...args],
        { cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, LC_ALL: 'C', RUN: 'ran', PATH: `${bin}:${process.env.PATH}` } });
      for (const d of ['plan', 'consult', 'seats/dev-a.pending']) mkdirSync(join(dir, d), { recursive: true });
      for (const n of ['08', MAX]) { writeFileSync(join(dir, `plan/F-${n}.md`), ''); writeFileSync(join(dir, `consult/${n}.md`), ''); }
      writeFileSync(join(dir, 'FEEDBACK.md'), `## F-08 · x\n## F-${MAX} · x\n`);
      run('plan', 'goal', '--feature'); assert.ok(existsSync(join(dir, 'plan/F-9.md')), 'plan F-9');
      run('consult', '--wait', 'q'); assert.ok(existsSync(join(dir, 'consult/9.md')), 'consult 9');
      for (const n of [9, 10]) { // two in a row: an id never repeats
        const r = run('feedback', 'text'); assert.match(readFileSync(join(dir, 'FEEDBACK.md'), 'utf8'), new RegExp(`^## F-${n} · `, 'm'), r.stderr); }
      // the longest number that counts, and what comes after it
      const TOP = '999999999999999', NEXT = ['1000000000000000', '1000000000000001'];
      for (const f of [`plan/F-${TOP}.md`, `consult/${TOP}.md`]) writeFileSync(join(dir, f), '');
      appendFileSync(join(dir, 'FEEDBACK.md'), `## F-${TOP} · x\n`);
      for (const n of NEXT) {
        run('plan', `goal ${n}`, '--feature'); assert.ok(existsSync(join(dir, `plan/F-${n}.md`)), `plan F-${n}`);
        run('consult', '--wait', 'q'); assert.ok(existsSync(join(dir, `consult/${n}.md`)), `consult ${n}`);
        run('feedback', 'text'); assert.equal(readFileSync(join(dir, 'FEEDBACK.md'), 'utf8').split(`\n## F-${n} · `).length, 2, `feedback F-${n}, once`);
      }
      const q = join(dir, 'seats/dev-a.pending'), me = process.pid; // a waiter that lives
      let moves = 0;
      for (const [front, want] of [['000000000089', '000000000088'], ['01765000001', '005000000000'], ['000000000000', ''], ['0', ''], ['0,x', ''], ['', ''], ['00' + MAX, ''], ['00,BASH_VERSINFO[$(touch$IFS$RUN)]', '']]) {
        for (const f of [`${front}-${me}-T-1`, `01765000002-${me}-T-2`]) writeFileSync(join(q, f), `squad-request\0dev-a\0${f.slice(-3)}\0`);
        const r = run('queue', 'dev-a', 'first', 'T-2');
        // the order of the names is the order of the queue; before a damaged name nothing can go, and the command says so
        assert.deepEqual(readdirSync(q).sort(), want === '' ? [`${front}-${me}-T-1`, `01765000002-${me}-T-2`] : [`${want}-${me}-T-2`, `${front}-${me}-T-1`], `${front}: ${r.stderr}`);
        assert.equal(r.status, want === '' ? 1 : 0); if (want === '') { assert.match(r.stderr, /has a damaged name, so nothing can go before it/); assert.ok(!r.stderr.includes(`${front}-${me}`), 'the name itself is not shown: it can hold a command'); }
        assert.equal(readFileSync(join(dir, 'events.log'), 'utf8').split(' T-2 QUEUE_FIRST ').length - 1, want === '' ? 2 : moves += 1, 'the log says only what happened');
        assert.ok(!existsSync(join(repo, 'ran')), 'nothing ran');
        for (const f of readdirSync(q)) rmSync(join(q, f));
      }
    } finally { for (const d of [repo, bin]) rmSync(d, { recursive: true, force: true }); }
  });
}

test('a report with a damaged time is sent to the lead once, not at each look (065)', () => {
  const repo = teamRepo(CONF, LOG);
  try {
    const r = spawnSync('bash', [driver(`${STUBS}tell_lead() { echo told; }; n="$TEAM_DIR/observer/.notices"; printf -- '-5 1 dev-a DONE T-1\\nline\\n' >"$n/n"; : >"$n/.unsent-n"; notices_tick_1; notices_tick_1; [ -e "$n/.unsent-n" ] || echo sent\n`)], { cwd: repo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(r.stdout, 'told\nsent\n', r.stderr);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('digits keeps a plain number and makes every other text 0 (065)', () => {
  const drive = driver('for x in 0 7 1767225600 999999999999999999 "" 08 -1 1.5 "1 2" 0x10 a 1000000000000000000; do v=$x; w=5; digits v w; printf "%s " "$v$w"; done\n');
  const repo = teamRepo(CONF, LOG);
  try {
    const r = spawnSync('bash', [drive], { cwd: repo, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(r.stdout, '05 75 17672256005 9999999999999999995 05 05 05 05 05 05 05 05 ', r.stderr);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
