// Differential test of the seat rules: bash's input_line, screen_look, has_menu, look_ready, pane_ready, limit_text,
// limit_end, limit_now, wait_end, seat_now, seat_may_type, agents_read and seat_state against the core's seat.ts, on the
// same inputs. bash runs bin/squad without its command switch; `date +%s` is a stand-in function that prints NOW.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rng } from './gen.ts';
import { parseLog } from '../src/core/codec.ts';
import {
  agentsRead, hasMenu, inputLine, limitEnd, limitNow, limitText, lookReady, screenLook, seatMayType,
  seatNow, seatState, waitEnd, type LocalClock, type SeatFiles,
} from '../src/core/seat.ts';

const here = dirname(fileURLToPath(import.meta.url));
const PANES = join(here, '../../test/fixtures/panes');
const SCREENS = Number(process.env.DIFF_SCREENS ?? 800);

// a UTF-8 text as the latin1 string of its bytes: the core reads bytes, as bash does with LC_ALL=C
const b = (s: string): string => String.fromCharCode(...new TextEncoder().encode(s));
const pane = (f: string): string => readFileSync(join(PANES, f), 'latin1');

const CONF = `seat lead claude lead -
seat dev-a claude dev -
seat dev-b codex dev -
seat gem gemini dev -
`;
const KIND: Record<string, string> = { lead: 'claude', 'dev-a': 'claude', 'dev-b': 'codex', gem: 'gemini' };

const DRIVER = `. "$1"
set +e
find_repo; load_conf
herdr_team() { return 1; }
date() { if [ "$#" = 1 ] && [ "$1" = +%s ]; then echo "$NOW"; else command date "$@"; fi; }
rd() { IFS= read -r -d '' "$1" <"$2" || true; }
ok() { if "$@"; then s=0; else s=$?; fi; printf '#%s\\n' "$s"; }
case_screen() { local t; rd t "$1/text"
  ok input_line "$t"; ok screen_look "$t"; ok has_menu "$t"
  for k in claude codex gemini; do ok pane_ready "$k" "$t"; done
  ok limit_text "$t"; }
case_look() { local k l; rd k "$1/kind"; rd l "$1/look"; ok look_ready "$k" "$l"; }
case_end() { local a t; rd a "$1/at"; rd t "$1/text"; ok limit_end "$a" "$t"; }
case_limit() { rd NOW "$1/now"; TEAM_DIR=$1; ok limit_now s; }
case_wait() { local l; rd l "$1/line"; ok wait_end "$1/rec" "$l"
  if [ -e "$1/rec" ]; then printf 'rec '; cat "$1/rec"; fi; if [ -e "$1/rec.free" ]; then echo free; fi; }
case_seat() { local n a t f; rd NOW "$1/now"; rd n "$1/name"; rd a "$1/agents"; rd t "$1/text"; TEAM_DIR=$1; f=$1/seats/$n
  ok seat_now "$n" "$a" "$t"
  if [ -e "$f.owner-wait" ]; then echo wait; fi; if [ -e "$f.limit" ]; then echo limit; fi
  if [ -e "$f.owner-wait.free" ]; then printf 'free '; cat "$f.owner-wait.free"; fi; }
case_may() { local p; rd p "$1/purpose"; rd FAKE "$1/state"; ok seat_may_type "$p" x; }
seat_now_fake() { printf '%s\\n' "$FAKE"; }
case_state() { local j n c; rd j "$1/json"; rd n "$1/name"; rd c "$1/cached"; SEAT_JSON="" SEAT_LIST=""
  if [ "$c" = 1 ]; then agents_read "$j"; printf 'list %s\\n' "\${SEAT_JSON:+set|$SEAT_LIST}"; fi
  if out=$(seat_state "$j" "$n" 2>/dev/null); then printf '%s\\n#0\\n' "$out"; else echo '#fail'; fi; }
while IFS= read -r line; do
  if [ "\${line%% *}" = may ]; then seat_now() { seat_now_fake; }; fi
  "case_\${line%% *}" "\${line#* }"; printf '\\001\\n'
done
`;

// bin/squad up to its command switch, a team with three kinds of agent, and the driver above
function setup(): { drive: string; lib: string; repo: string } {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-seat-'));
  const src = readFileSync(join(here, '../../bin/squad'), 'latin1');
  const cut = src.search(/^cmd=\$\{1:-help\}/m);
  assert.ok(cut > 0, 'bin/squad has its command switch');
  writeFileSync(join(dir, 'squad-lib'), src.slice(0, cut), 'latin1');
  writeFileSync(join(dir, 'drive.sh'), DRIVER);
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.team'), { recursive: true });
  spawnSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, '.team/team.conf'), CONF);
  return { drive: join(dir, 'drive.sh'), lib: join(dir, 'squad-lib'), repo };
}
const ENV = setup();

type Files = Record<string, string>; // a case's input files, as latin1 bytes
function runBash(fn: string, cases: readonly Files[], tz = 'UTC'): string[] {
  const root = mkdtempSync(join(tmpdir(), `sqts-${fn}-`));
  const lines = cases.map((c, i) => {
    const dir = join(root, String(i));
    for (const [name, body] of Object.entries(c)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), body, 'latin1');
    }
    mkdirSync(dir, { recursive: true });
    return `${fn} ${dir}`;
  });
  const r = spawnSync('bash', [ENV.drive, ENV.lib], {
    cwd: ENV.repo, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C', TZ: tz }, input: lines.join('\n') + '\n',
    maxBuffer: 1 << 28,
  });
  assert.equal(r.status, 0, `bash driver: ${r.stderr}`);
  const parts = r.stdout.split('\x01\n');
  parts.pop();
  assert.equal(parts.length, cases.length, `${fn}: one answer per case; stderr: ${r.stderr}`);
  return parts;
}

function compare(fn: string, cases: readonly Files[], ts: (c: Files) => string, tz?: string): void {
  const bash = runBash(fn, cases, tz);
  cases.forEach((c, i) => assert.equal(ts(c), bash[i], `${fn} case ${i}: ${JSON.stringify(c)}`));
}

const st = (ok: boolean): string => `#${ok ? 0 : 1}\n`;

// the clock that bash's limit_end uses: `date -r <epoch> +%Y-%m-%d` and day_epoch, run in the test's TZ. JS Date is not
// used: macOS date and JS Date resolve the repeated hour of a fall-back night to different epochs.
const dates = new Map<string, string | undefined>();
function date(...tries: string[][]): string | undefined {
  const key = `${process.env.TZ} ${JSON.stringify(tries)}`;
  if (!dates.has(key)) {
    let out: string | undefined;
    for (const args of tries) {
      const r = spawnSync('date', args, { encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' } });
      if (r.status === 0) { out = r.stdout.replace(/\n+$/, ''); break; }
    }
    dates.set(key, out);
  }
  return dates.get(key);
}
const CLOCK: LocalClock = {
  day: (e) => date(['-r', String(e), '+%Y-%m-%d'], ['-d', `@${e}`, '+%Y-%m-%d']),
  epoch(s) {
    const x = date(['-j', '-f', '%Y-%m-%d %H:%M:%S', s, '+%s'], ['-d', s, '+%s']);
    return x === undefined ? undefined : Number(x);
  },
};

// ---- screens: the shapes squad matches, from the code, the smoke test and the real panes ----
const LINES = [
  '❯ ', '❯', '❯ /clear', '❯ /model', '❯ /exit', '❯  ', '❯ Task T-860 is yours. Read .team/tasks/T-860.md',
  '› ', '›', '› /new', '› Write tests for @filename', '› Implement {feature}',
  '❯ 1. Yes', '  2. No', '  3. Yes, and always allow', '❯ 1. Default (recommended)', '  2. Opus', '❯ 9. Nine', '  10. Ten',
  '› 1. Yes, proceed', '  2. No, and tell Codex what to do differently', '│ ❯ 1. Postgres', '│   2. SQLite', '│ ❯ ',
  '❯ 1. Rebase on integration 2. Fix the lint', '❯ 1.5 half', '  2.5. a half row', '❯ 2.0. zero', '  3. three',
  '❯ 7.e1 x', '  71. seventy', '  2.No', '2. No',
  '─────────────────────────────────────────────', '──', '───', '────', '╌╌╌╌╌╌╌╌╌╌╌╌', ' ─ ─ ─ ─ ', '──x──', '╭──────╮', '╰──────╯',
  'Esc to cancel · Tab to amend', 'Esc  to cancel', 'Esc to ', 'Press enter\tto continue', 'Enter to submit answer', 'Enter to confirm · Esc to exit', 'Enter to select · ↑/↓ to navigate · Esc to', 'cancel', 'enter to submit | esc to cancel',
  'Press Enter to continue', 'Press enter to confirm or esc to cancel', 'Proceed? [y/N]', 'Overwrite? [Y/n]', 'ESC TO CANCEL',
  'Do you want to proceed?', 'Do you trust the files in this folder?', 'Trust this folder?', '❯ 1. Yes, proceed', '  2. No, exit',
  '✻ Working… (esc to interrupt)', '• Working (3s • esc to interrupt)', '✻ Cogitated for 8s · done 7:57 PM',
  "You've hit your Opus limit · resets Nov 20 at 9am", "You've hit your limit · resets 3pm", "You've hit your limit · resets 3pm (Europe/Bucharest)",
  "  ⎿  You've hit your session limit · resets 4:15am (UTC)", "You've hit your fast limit · resets in 5m", "You've hit your",
  'limit · resets 3:30am', "■ You've hit your usage limit. Upgrade to Pro or try again at 8:51 PM.", 'it resets 3pm',
  'Weekly limit reached', 'hit your weekly opus limit resets 10:30pm', 'HIT YOUR LIMIT · RESETS 11AM', 'you hit your monthly spend limit. resets x',
  'hit your hit your limit · resets 1am', 'hit your a b c d limit · resets 2am', 'hit your limit resets 12:15am and more words after it here',
  'Claude Code', '  Haiku 5.5  5h   —    7d ▓▓░░░  49%', '  ⏵⏵ auto mode on (shift+tab to cycle) · ←…', '  ⏎ send   ⌃J newline   ⌃C quit',
  '▌ Allow command?', '  1. Yes (y)', '', '   ', '\t', '│', '│ │', ' ☐ Colour', 'Which trial colour do you choose?', '\r', '❯ \r',
];
const JUNK = [' ', '\u0085', '\u0094', 'â', '\u0082', 'â\u0094', 'â\u0082\u0082', 'ÿ', '\u000b', '\u000c', '\t', ' ', 'â\u009d', 'À'];

function junkLine(r: () => number): string {
  let s = '';
  const n = Math.floor(r() * 12);
  for (let i = 0; i < n; i++) {
    const k = r();
    if (k < 0.4) s += JUNK[Math.floor(r() * JUNK.length)];
    else if (k < 0.7) s += String.fromCharCode(1 + Math.floor(r() * 255)).replace('\n', ' ');
    else s += b(LINES[Math.floor(r() * LINES.length)]!).slice(0, 1 + Math.floor(r() * 6));
  }
  return s;
}

function mixScreen(r: () => number): string {
  const out: string[] = [];
  const n = Math.floor(r() * 30);
  for (let i = 0; i < n; i++) {
    const k = r();
    if (k < 0.75) out.push(b(LINES[Math.floor(r() * LINES.length)]!));
    else if (k < 0.85) out.push(b(LINES[Math.floor(r() * LINES.length)]!) + junkLine(r));
    else out.push(junkLine(r));
  }
  if (r() < 0.3) { // a picker row and its next number, at any distance
    const at = Math.floor(r() * (out.length + 1));
    const m = Math.floor(r() * 12);
    out.splice(at, 0, b(`${r() < 0.5 ? '│ ' : ' '}${r() < 0.5 ? '❯' : '›'} ${m}. row`), ...Array.from({ length: Math.floor(r() * 3) }, () => 'x'), b(`  ${m + 1}. next`));
  }
  let t = out.join('\n');
  if (r() < 0.2) t += '\n'.repeat(1 + Math.floor(r() * 2));
  return t;
}

function lines(t: string): string[] { return t.split('\n'); }
function sedLine(t: string, n: number, s: string): string { const l = lines(t); l[n - 1] = b(s); return l.join('\n'); }
function fixtureScreens(): string[] {
  const idle = pane('idle.txt').replace(/\n+$/, '');
  const longq = pane('long-question.txt').replace(/\n+$/, '');
  const perm = pane('permission.txt').replace(/\n+$/, '');
  const esc = pane('after-escape.txt').replace(/\n+$/, '');
  return [
    idle, longq, perm, esc, pane('idle.txt'), lines(longq).slice(-8).join('\n'), lines(perm).slice(0, 26).join('\n'),
    sedLine(idle, 23, '  and did not run squad done, to allow the'), sedLine(idle, 24, '  Do you want to keep the old test too?'),
    sedLine(sedLine(idle, 23, '  To stop the check, press esc to'), 24, '  cancel the run. I stop here.'),
    sedLine(idle, 10, '❯ 1. Rebase on integration 2. Fix the lint'),
    b('Claude Code\n❯ /clear'), b(`I wrote the text: press esc to cancel.\n${Array.from({ length: 14 }, (_, i) => i + 1).join('\n')}\n❯ `),
    b('Claude Code\n❯ '), b('❯ '), b('› '), b('Trust this folder?'), b('Do you trust the files in this folder?'),
    b('Select model\n❯ 1. Default (recommended)\n  2. Opus'), b('❯ /clear'), b('✻ Working… (esc to interrupt)\n❯ '),
    b('Allow the playwright MCP server to run tool?  enter to submit | esc to cancel'),
    b('│ Which database should the migration use?\n│ ❯ 1. Postgres\n│   2. SQLite'),
    b("You've hit your Opus limit · resets Nov 20 at 9am\n❯ 1. Stop and wait for the reset\n  2. Upgrade"),
    b("⏺ it hit your limit · resets 1am\n  ⎿  You've hit your session limit · resets 3pm (Europe/Bucharest)\n❯ "),
    b("│ You've hit your\n│ limit · resets\n│ 3:30am (Europe/\n│ Bucharest)"), b("You've hit your limit"), '',
    b("⏺ dev-a's pane:\n  ⎿  You've hit your limit · resets 3pm\n❯ "), b("  ⎿  You've hit\n     your limit\n❯ "),
    b('Where?\n❯ 1. Here\n  2. There'), b('Claude Code\n❯ a note that is not sent yet'), '\n', '\n\n', b('❯ \n'),
    b('₂❯ x'), b('❯ 1.5 half\n  2.5. next'), b('❯ 1234567.5 x\n  1.23457e+06. y'), b('❯ 1234566. x\n  1234567. y'), '\u0094' + b('❯ '), b('a\n❯ 1. x\nb\nc\nd\ne\nf\n  2. y'), b('❯ \n1\n2\n3\n4\n5'), b('❯ \n1\n2\n3\n4'),
  ];
}

function screens(): string[] {
  const r = rng(4242);
  return [...fixtureScreens(), ...Array.from({ length: SCREENS }, () => mixScreen(r))];
}

test('screens: input_line, screen_look, has_menu, pane_ready and limit_text answer as bash', () => {
  const cases = screens().map((text) => ({ text }));
  compare('screen', cases, ({ text = '' }) => {
    const il = inputLine(text);
    return `${il === '' ? '' : `${il}\n`}#0\n${screenLook(text)}\n#0\n${st(hasMenu(text))}`
      + ['claude', 'codex', 'gemini'].map((k) => st(lookReady(k, screenLook(text)))).join('') + `${limitText(text)}\n#0\n`;
  });
});

test('look_ready: every kind and look', () => {
  const kinds = ['claude', 'codex', 'gemini', '', 'claude:0', 'codex:x', 'claudex'];
  const looks = ['0 c', '0 x', '0 -', '1 c', '1 x', '1 -', '', '0 c ', 'x', ':0 c'];
  const cases = kinds.flatMap((kind) => looks.map((look) => ({ kind, look })));
  compare('look', cases, ({ kind = '', look = '' }) => st(lookReady(kind, look)));
});

// ---- the end of a usage limit ----
const ENDS = [
  'resets 3am', 'resets 3 am (Europe/Bucharest)', 'resets 10:30pm', 'resets 22:30', 'resets 3:10am', 'resets 3:30am', 'resets 3pm',
  'resets 12am', 'resets 12:15am', 'resets 02:09', 'resets 22:13', 'resets nov 20 at 9am', 'resets monday 9am', 'resets tomorrow at 9am',
  'resets in 2:30', 'resets soon', 'resets 25:99', 'resets 13pm', 'resets', '', '-', 'resets 5am', 'resets 0am', 'resets 00:00', 'resets 23:59',
  'resets 9:5pm', 'resets 9:055pm', 'resets 112pm', 'resets 1:30:00', 'resets 12/3 9am', 'resets 3pm (in 2 days)', 'resets 10am(utc)',
  'resets 3 pm.', 'resets 3pmx', 'resets 3am3pm', 'Resets 3PM', 'resets 9am sun', 'resets x3pm', 'resets :3pm', 'resets 4-5 9am',
];
function endText(r: () => number): string {
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const h = String(Math.floor(r() * (r() < 0.8 ? 24 : 100)));
  const mm = pick(['00', '05', '30', '59', '60', '99', '5', '055']);
  const ap = pick(['am', 'pm', ' am', ' pm', '', 'AM', 'pmx', 'am.']);
  const pre = pick(['resets ', 'resets ', 'resets at ', 'resets tomorrow ', 'resets nov ', 'resets in ', 'resets mon ', 'x', 'resets 1/2 ', '']);
  const post = pick(['', '', ' (Europe/Bucharest)', '(UTC) 3pm', ' and', ':00', ' ', ' 2026-12-03']);
  return pick([`${pre}${h}${ap}${post}`, `${pre}${h}:${mm}${ap}${post}`, `${pre}${h}:${mm}${post}`, `${pre}${junkLine(r)}`]);
}
const ATS = [1774733400, 1772944200, 1700000000, 1698530400, 1774738800, 1774742400, 1792893600, 1792900800, 1767225599];

for (const tz of ['UTC', 'Europe/Bucharest', 'America/New_York']) {
  test(`limit_end in ${tz}: the same end for every text and time`, () => {
    process.env.TZ = tz;
    const r = rng(tz.length * 977);
    const cases: Files[] = [];
    for (const at of ATS) for (const text of ENDS) cases.push({ at: String(at), text: b(text) });
    for (let i = 0; i < 600; i++) {
      const base = ATS[Math.floor(r() * ATS.length)]!;
      const at = r() < 0.5 ? base + Math.floor((r() - 0.5) * 2 * 86400) : 1767225600 + Math.floor(r() * 31536000);
      cases.push({ at: String(at), text: b(endText(r)) });
    }
    compare('end', cases, ({ at = '', text = '' }) => `${limitEnd(Number(at), text, CLOCK)}\n#0\n`, tz);
  });
}

test('limit_now: a hook record of a limit, at any age', () => {
  process.env.TZ = 'Europe/Bucharest';
  const r = rng(99);
  const now = 1790000000;
  const cases: Files[] = [];
  const ages = [-3600, -61, -60, 0, 10, 3599, 3600, 3601, 18000, 90000];
  for (const age of ages) {
    for (const text of ['-', 'resets 3pm', 'resets 11pm', '', 'resets nov 20 at 9am']) {
      cases.push({ now: String(now), 'seats/s.limit': b(`${now - age} ${text}\n`) });
    }
  }
  for (const body of ['', '\n', `${now}`, `${now} -`, `  ${now}\t-  \n`, `x${now} -\n`, `${now}x -\n`, `-${now} -\n`, `${now}\n`, `${now} -\nmore\n`, '1.79e9 -\n', `${now}.5 -\n`, '99999999999999999999 -\n']) {
    cases.push({ now: String(now), 'seats/s.limit': body });
  }
  cases.push({ now: String(now) });
  for (let i = 0; i < 300; i++) {
    const n = now + Math.floor(r() * 86400);
    cases.push({ now: String(n), 'seats/s.limit': `${n - Math.floor((r() - 0.05) * 20000)} ${b(endText(r))}\n` });
  }
  // a test error (an epoch past 64 bits) is status 2 in bash; callers read only true or false
  const bash = runBash('limit', cases, 'Europe/Bucharest').map((o) => o.replace(/^#[1-9][0-9]*\n$/, '#1\n'));
  cases.forEach(({ now: n = '', 'seats/s.limit': rec }, i) => assert.equal(st(limitNow(rec, Number(n), CLOCK)), bash[i], `limit case ${i}: ${JSON.stringify(cases[i])}`));
});

test('wait_end: removes the record only when its first line is the one given', () => {
  const cases: Files[] = [
    { rec: '100 Bash 3 x\n', line: '100 Bash 3 x' }, { rec: '100 Bash 3 x\n', line: '100 Bash 4 x' },
    { rec: '100 Bash 3 x', line: '100 Bash 3 x' }, { rec: '100 a\n200 b\n', line: '100 a' }, { rec: '100 a\n200 b\n', line: '200 b' },
    { rec: '', line: '' }, { rec: '\n', line: '' }, { rec: ' 1 a \n', line: ' 1 a ' }, { rec: ' 1 a \n', line: '1 a' },
    { line: '100 a' }, { rec: '100 a\n', 'rec.free': '100 200\n', line: '100 a' }, { rec: '100 a\n', 'rec.free': '100 200\n', line: '1' },
    { rec: '1\r\n', line: '1\r' }, { rec: '1\n\n', line: '1' },
  ];
  compare('wait', cases, ({ rec, 'rec.free': free, line = '' }) => {
    const removed = waitEnd(rec, line);
    return st(removed) + (removed || rec === undefined ? '' : `rec ${rec}`) + (removed || free === undefined ? '' : 'free\n');
  });
});

// ---- seat_now: herdr's list, the screen and the seat's records ----
const LATER = ['DONE', 'PASS', 'FAIL', 'APPROVE', 'CHANGES', 'BLOCKED', 'CONTRACT', 'SEEN', 'WAIT_OWNER', 'MERGE', 'CANDIDATE', 'RULE', 'CONSULT'];
function seatLog(r: () => number, seat: string): string {
  const out: string[] = [];
  const n = Math.floor(r() * 12);
  for (let i = 0; i < n; i++) {
    const s = r() < 0.6 ? seat : 'lead';
    const ev = r() < 0.5 ? LATER[Math.floor(r() * LATER.length)]! : ['DISPATCH', 'SEAT_STALLED', 'NOTE', 'DONE_SWITCH'][Math.floor(r() * 4)]!;
    out.push(r() < 0.15 ? `10:00:0${i % 10} ${s} T-1 ${ev}` : `2026-12-01 10:00:0${i % 10} ${s} T-1 ${ev}`);
  }
  return out.length === 0 ? '' : out.join('\n') + '\n';
}
function agentsFor(r: () => number, name: string): string {
  const k = r();
  if (k < 0.05) return '';
  if (k < 0.08) return 'not json';
  if (k < 0.1) return '{"result":{}}';
  const status = ['idle', 'done', 'working', 'blocked', 'unknown', 'idle', 'done', 'working'][Math.floor(r() * 8)]!;
  const me = r() < 0.08 ? '' : r() < 0.05 ? `{"name":"${name}"},` : r() < 0.05 ? `{"name":"${name}","agent_status":null},` : `{"name":"${name}","agent_status":"${status}","pane_id":"w2:p3"},`;
  return `{"result":{"agents":[${me}{"name":"lead","agent_status":"working"}]}}`;
}
function seatCase(r: () => number, now: number): Files {
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const name = pick(['dev-a', 'dev-a', 'dev-b', 'dev-b', 'gem', 'ghost']);
  const c: Files = { now: String(now), name, agents: agentsFor(r, name), text: r() < 0.1 ? '' : pick([b('Claude Code\n❯ '), b('› '), b('❯ /clear'), b('Where?\n❯ 1. Here\n  2. There'), b('✻ Working… (esc to interrupt)\n❯ '), mixScreen(r)]) };
  const log = seatLog(r, name);
  if (log !== '') c['events.log'] = log;
  const f = `seats/${name}`;
  let at = now - pick([0, 5, 19, 20, 25, 119, 120, 121, 500]);
  if (r() < 0.6) {
    const nr = pick([String(Math.floor(r() * (lines(log).length + 1))), '0', 'x', '']);
    c[`${f}.owner-wait`] = pick([`${at} Bash ${nr} rm\n`, `${at} AskUserQuestion ${nr}\n`, `${at} Bash ${nr}`, `junk Bash ${nr}\n`, '', `${at}\n`]);
    if (c[`${f}.owner-wait`]!.startsWith('junk')) at = 0;
    if (r() < 0.6) c[`${f}.owner-wait.free`] = pick([`${at} ${now - pick([0, 9, 10, 30])}\n`, `${at + 1} ${now - 30}\n`, `${at} x\n`, `${at} ${now - 30}`, '']);
  }
  if (r() < 0.3) c[`${f}.background`] = pick([`1 ${at + 1}\n`, `1 ${at}\n`, `0 ${at - 5}\n`, `1 x\n`, `1 ${at + 1}`]);
  if (r() < 0.35) c[`${f}.limit`] = pick([`${now - pick([0, 5, 9, 10, 4000])} ${pick(['-', 'resets 3pm', 'resets 11pm'])}\n`, `${now - 5} -`, '', 'x -\n']);
  return c;
}

function seatTs(c: Files): string {
  const name = c.name ?? '';
  const f = `seats/${name}`;
  const files: SeatFiles = {};
  const read = (k: string): string | undefined => c[`${f}.${k}`];
  if (read('owner-wait') !== undefined) files.ownerWait = read('owner-wait')!;
  if (read('owner-wait.free') !== undefined) files.free = read('owner-wait.free')!;
  if (read('background') !== undefined) files.background = read('background')!;
  if (read('limit') !== undefined) files.limit = read('limit')!;
  const now = Number(c.now);
  const s = seatNow({ name, kind: KIND[name], agents: c.agents ?? '', text: c.text ?? '', now, files, log: parseLog(c['events.log'] ?? ''), clock: CLOCK });
  let wait = files.ownerWait !== undefined;
  let free = files.free;
  if (s.step.kind === 'mark') free = s.step.free;
  if (s.step.kind === 'unmark') free = undefined;
  if (s.step.kind === 'end') { wait = false; free = undefined; }
  const limit = files.limit !== undefined && !s.dropLimit;
  return `${s.state}\n#0\n${wait ? 'wait\n' : ''}${limit ? 'limit\n' : ''}${free === undefined ? '' : `free ${free}`}`;
}

test('seat_now: the state of a seat, and what it does to its records', () => {
  process.env.TZ = 'Europe/Bucharest';
  const r = rng(7);
  const cases = Array.from({ length: 500 }, (_, i) => seatCase(r, 1790000000 + i * 37));
  const now = 1790100000;
  const idle = { now: String(now), name: 'dev-a', agents: '{"result":{"agents":[{"name":"dev-a","agent_status":"idle"}]}}', text: b('Claude Code\n❯ ') };
  for (const ago of [5, 9, 10]) cases.push({ ...idle, 'seats/dev-a.owner-wait': `${now - 30} Bash 0 rm\n`, 'seats/dev-a.owner-wait.free': `${now - 30} ${now - ago}\n` });
  // 065: a dialog whose time is ahead of the clock or damaged, with an older turn end; a true one, with a turn end ahead of the clock
  for (const [at, end] of [[now + 3600, now - 10], ['08', now - 10], [now - 500, now + 61], [now - 500, now + 60]]) cases.push({ ...idle, text: b('Where?\n❯ 1. Here'), 'seats/dev-a.owner-wait': `${at} Bash 9 rm\n`, 'seats/dev-a.background': `0 ${end}\n` });
  cases.push({ ...idle, 'seats/dev-a.limit': `0${now} -\n` }); // a time with a zero in front is no time
  for (const ev of [...LATER, 'DISPATCH']) {
    cases.push({ ...idle, text: b('Where?\n❯ 1. Here'), 'seats/dev-a.owner-wait': `${now - 500} Bash 1 rm\n`, 'events.log': `2026-12-01 10:00:00 lead T-1 DONE\n2026-12-01 10:00:01 dev-a T-1 ${ev}\n` });
  }
  compare('seat', cases, seatTs, 'Europe/Bucharest');
});

test('seat_may_type: SEAT_TABLE allows a purpose in a state', () => {
  const purposes = ['message', 'task', 'command', 'enter', 'escape', '', 'other', 'ready'];
  const states = ['ready', 'busy', 'starting', 'stopped', 'limit', 'dialog', 'unknown', '', 'ready|busy', 'busy|starting', 'a b', '|'];
  const cases = purposes.flatMap((purpose) => states.map((state) => ({ purpose, state })));
  compare('may', cases, ({ purpose = '', state = '' }) => st(seatMayType(purpose, state)));
});

// ---- herdr's agent list ----
const JSONS = [
  '{"result":{"agents":[{"name":"dev-a","agent_status":"idle","pane_id":"w2:p2"},{"name":"lead","agent_status":"working"}]}}',
  '{"result":{"agents":[{"name":"dev-a"}]}}', '{"result":{"agents":[{"name":"dev-a","agent_status":null}]}}',
  '{"result":{"agents":[{"name":"dev-a","agent_status":false}]}}', '{"result":{"agents":[{"name":"dev-a","agent_status":true}]}}',
  '{"result":{"agents":[]}}', '{"result":{"agents":[{"name":"dev-a","agent_status":"x"},{"name":"dev-a","agent_status":"y"}]}}',
  '{"result":{"agents":[{"name":"lead","agent_status":"idle"},5]}}', '{"result":{"agents":[null,{"name":"dev-a","agent_status":"done"}]}}',
  '{"result":{"agents":{"a":{"name":"dev-a","agent_status":"idle"}}}}', '{"result":{"agents":null}}', '{"result":{}}', '{}', '[]', 'null',
  '"s"', '5', 'not json', '{', '', ' ', '\n', '{"result":{"agents":[]}} ', '\ufeff{"result":{"agents":[{"name":"dev-a","agent_status":"idle"}]}}',
  '{"result":{"agents":[{"name":"dev-a b","agent_status":"idle"}]}}', '{"result":{"agents":[{"name":"dev-a","agent_status":" idle  now "}]}}',
  '{"result":{"agents":[{"name":"dev-a","agent_status":"line\\none"}]}}', '{"result":{"agents":[{"name":"dev-a","agent_status":"a\\u00e9\\u2603"}]}}',
  '{"result":{"agents":[{"name":"dev-a","agent_status":""}]}}',
  '{"result":{"agents":[{"name":"dev-a","agent_status":"idle\\n\\n"}]}}', '{"result":{"agents":[{"name":5,"agent_status":"idle"}]}}',
  '{"result":{"agents":[{"agent_status":"idle"}]}}', '{"result":{"agents":[{"name":"dev-a","agent_status":{"a":[1,"b"],"c":{}}}]}}',
  '{"result":{"agents":[{"name":"dev-a","agent_status":[]}]}}', '{"result":{"agents":[{"name":"dev-a","agent_status":7}]}}',
  '{"result":{"agents":[{"name":"dev-a","agent_status":"working","name":"lead"}]}}', '{"result":[]}', '{"result":{"agents":"dev-a"}}',
  '{"result":{"agents":[{"name":"dev-a","agent_status":"idle"}]}}\n', '{"result":{"agents":[{"name":"dev-a","agent_status":"idle"}]',
];

const RAW = '{"result":{"agents":[{"name":"dev-a","agent_status":"x\xff\xe2\x94y"}]}}'; // bytes that are not UTF-8

test('seat_state and agents_read: herdr agents JSON to a status, or "off"', () => {
  const cases: Files[] = [];
  for (const json of [...JSONS.map(b), RAW]) for (const name of ['dev-a', 'lead', 'ghost', 'dev-a b']) for (const cached of ['0', '1']) cases.push({ json, name, cached });
  compare('state', cases, ({ json = '', name = '', cached }) => {
    let out = '';
    let read;
    if (cached === '1') {
      read = agentsRead(json);
      out += `list ${read !== undefined && read.json !== '' ? `set|${read.list}` : ''}\n`;
    }
    const s = seatState(json, name, read);
    return out + (s === undefined ? '#fail\n' : `${s}\n#0\n`);
  });
});

