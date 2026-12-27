// Differential test of the watch's ready tick (ticket 061): bash's `ready_tick` and `squad-ts _tick ready` on two copies of
// the same team, with the smoke test's herdr stand-in. Approved work that waits with no candidate in test is told to the lead.
// Compared: exit, the herdr calls, the tick's file; and in each case whether the lead was told, and of which tasks.
import './env.ts';
import { herdrLog } from './herdrlog.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { driver, teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
const TEAM = 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\nnotify_os off\n';
const TWO = `${TEAM}seat dev-b codex dev\n`;
const DRIVE = driver('ready_tick; ready_tick || true\n'); // two looks: the second must not tell the lead again
// a pipe takes the place of the tick's file right after bash has looked at its type
const SWAP = driver('[() { local rc=0; builtin [ "$@" || rc=$?; case "$1 $2" in "-L "*/.ready) rm -f "$2"; mkfifo "$2" ;; esac; return $rc; }; ready_tick\n');
const p2 = (n: number): string => String(n).padStart(2, '0');
const ago = (min: number): string => { const d = new Date(Date.now() - min * 60_000); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; };

interface Case { log: string; told: string; conf?: string; ownerWait?: boolean; ready?: (key: string) => string; deaf?: boolean; file?: (key: string) => string; last?: boolean; dir?: boolean; pipe?: boolean; waitPipe?: boolean; link?: boolean; loop?: boolean; cleared?: boolean }

function run(cmd: 'bash' | 'ts', c: Case, log: string): { code: number | null; herdr: string; file: string; kept: string[]; ran: boolean } {
  const repo = teamRepo(c.conf ?? TEAM, log), root = join(repo, '..', `${repo.split('/').pop()}-bin`), f = join(repo, '.team/observer/.ready'), kept = join(repo, '.team/observer/.lead-lines');
  try {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    if (c.ownerWait) writeFileSync(join(repo, '.team/owner-wait'), '1 1 1\nthe logo\n');
    if (c.waitPipe) spawnSync('mkfifo', [join(repo, '.team/owner-wait')]);
    if (c.ready) { mkdirSync(join(repo, '.team/observer'), { recursive: true }); writeFileSync(f, c.ready(`${log.slice(0, 19)} T-1`)); }
    if (c.dir) mkdirSync(f, { recursive: true });
    if (c.pipe) { mkdirSync(join(f, '..'), { recursive: true }); spawnSync('mkfifo', [f]); }
    if (c.link) { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(`${f}.other`, '1 0\nSECRET\n'); symlinkSync('.ready.other', f); }
    if (c.loop) { mkdirSync(join(f, '..'), { recursive: true }); symlinkSync('.ready', f); }
    if (c.cleared) { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(join(f, '../.lead-clear'), `going x ${Math.floor(Date.now() / 1000)} x\n`); }
    const env = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, MOCK_LOG: join(root, 'log'), ...(c.deaf ? { MOCK_FAIL_PROMPT: 'lead' } : {}) };
    const look = (...w: string[]) => { const [p = '', ...a] = w; return spawnSync(p, a, { cwd: repo, encoding: 'latin1', env, timeout: 30_000 }); };
    const r = cmd === 'bash' ? look('bash', DRIVE) : [1, 2].map(() => look('node', TS, '_tick', 'ready'))[1]!;
    const herdr = existsSync(join(root, 'log')) ? herdrLog(readFileSync(join(root, 'log'), 'latin1')).replaceAll(repo.split('/').pop()!, 'REPO').replaceAll(`${process.execPath} ${TS}`, 'squad') : ''; // squad-ts names itself
    return { code: r.status, herdr, file: existsSync(f) && !c.dir && !c.pipe ? readFileSync(f, 'latin1').replace(/ [0-9]{10}$/m, ' AT') : '', kept: existsSync(kept) ? readdirSync(kept) : [], ran: existsSync(join(repo, 'ran')) };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('approved work that waits with no candidate in test is told to the lead, by both programs', () => {
  const now = Math.floor(Date.now() / 1000), ok = (m: number, t = 'T-1'): string => `${ago(m)} lead ${t} APPROVE report=x head=abc\n`;
  const built = (m: number, n: number, tasks: string): string => `${ago(m)} lead CANDIDATE-${n} CANDIDATE sha=a base=b tasks=${tasks}\n`;
  const cases: Record<string, Case> = {
    'approved 11 min ago: told': { log: ok(11), told: 'T-1' },
    'approved 9 min ago: not yet': { log: ok(9), told: '' },
    'two tasks: both are named': { log: ok(30) + ok(1, 'T-2'), told: 'T-1 T-2' },
    'a candidate is in test: silent': { log: built(40, 1, 'T-9') + ok(30), told: '' },
    'that candidate merged 11 min ago: told': { log: built(40, 1, 'T-9') + ok(30) + `${ago(11)} lead T-9 MERGE a\n${ago(11)} lead CANDIDATE-1 CANDIDATE_MERGED a\n`, told: 'T-1' },
    'it merged 5 min ago: not yet': { log: built(40, 1, 'T-9') + ok(30) + `${ago(5)} lead CANDIDATE-1 CANDIDATE_MERGED a\n`, told: '' },
    'left out of a later candidate: the lead chose so, silent': { log: ok(90) + built(60, 1, 'T-9') + `${ago(50)} lead CANDIDATE-1 CANDIDATE_MERGED a\n`, told: '' },
    'withdrawn: silent': { log: ok(30) + `${ago(20)} lead T-1 WITHDRAWN\n`, told: '' },
    'sent back: silent': { log: ok(30) + `${ago(20)} lead T-1 CHANGES report=y\n`, told: '' },
    'the reviewer approved, the lead not yet: silent': { log: `${ago(30)} rev-gpt T-1 APPROVE report=x\n`, told: '' },
    'the team waits for the owner: silent': { log: ok(30), told: '', ownerWait: true },
    'a team without a tester builds no candidates: silent': { log: ok(30), told: '', conf: 'seat lead claude lead\nseat dev-a claude dev\nnotify_os off\n' },
    'its candidate failed: the tasks it took wait again': { log: ok(90) + ok(80, 'T-2') + built(60, 1, 'T-1 T-2') + `${ago(11)} tester CANDIDATE-1 FAIL\n`, told: 'T-1 T-2' },
    'an older candidate fails late on a task of the newest one: it still waits': { log: ok(90) + built(60, 1, 'T-1') + built(50, 2, 'T-1') + `${ago(40)} tester CANDIDATE-1 CANDIDATE_FAIL task=T-1\n${ago(12)} tester CANDIDATE-2 FAIL\n`, told: 'T-1' },
    'its candidate failed on one task: only the others wait': { log: ok(90) + ok(80, 'T-2') + built(60, 1, 'T-1 T-2') + `${ago(12)} tester CANDIDATE-1 FAIL\n${ago(12)} tester CANDIDATE-1 CANDIDATE_FAIL task=T-1\n${ago(11)} dev-a T-1 DISPATCH round=2\n`, told: 'T-2' },
    'built again from a failed candidate, which an approved task never joined: it still waits': { log: ok(90) + ok(80, 'T-2') + built(70, 1, 'T-1 T-2') + ok(60, 'T-9') + `${ago(50)} tester CANDIDATE-1 FAIL\n${ago(50)} tester CANDIDATE-1 CANDIDATE_FAIL task=T-1\n${ago(40)} lead CANDIDATE-2 CANDIDATE sha=a base=b from=CANDIDATE-1 without=T-1 tasks=T-2\n${ago(12)} lead T-2 MERGE a\n${ago(12)} lead CANDIDATE-2 CANDIDATE_MERGED a\n`, told: 'T-9' },
    'a candidate is replaced before its test ends, by one without its task: the task still waits': { log: ok(90) + ok(80, 'T-2') + built(60, 1, 'T-1') + built(50, 2, 'T-2') + `${ago(12)} lead T-2 MERGE a\n${ago(12)} lead CANDIDATE-2 CANDIDATE_MERGED a\n`, told: 'T-1' },
    'its candidate was withdrawn: they wait again': { log: ok(90) + built(60, 1, 'T-1') + `${ago(11)} lead CANDIDATE-1 WITHDRAWN\n`, told: 'T-1' },
    'a task left out of a candidate that failed: still left out': { log: ok(90) + ok(80, 'T-2') + built(60, 1, 'T-2') + `${ago(11)} tester CANDIDATE-1 FAIL\n`, told: 'T-2' },
    'the failed candidate is in test again: silent': { log: built(60, 1, 'T-9') + ok(50) + `${ago(40)} tester CANDIDATE-1 FAIL\n${ago(30)} tester CANDIDATE-1 DISPATCH round=2\n`, told: '' },
    'a newer candidate takes the same task and fails: it waits again': { log: ok(90) + built(60, 1, 'T-1') + built(40, 2, 'T-1') + `${ago(11)} tester CANDIDATE-2 FAIL\n`, told: 'T-1' },
    'a newer candidate with one task more fails: both wait': { log: ok(90) + built(60, 1, 'T-1') + ok(50, 'T-2') + built(40, 2, 'T-1 T-2') + `${ago(11)} tester CANDIDATE-2 FAIL\n`, told: 'T-1 T-2' },
    'withdrawn from the queue and sent again: in test, silent': { log: ok(60) + built(50, 1, 'T-1') + `${ago(40)} lead CANDIDATE-1 WITHDRAWN\n${ago(30)} tester CANDIDATE-1 DISPATCH round=1\n`, told: '' },
    'the tester gets the approved task: it still waits for a candidate': { log: ok(30) + `${ago(20)} tester T-1 DISPATCH round=1\n${ago(15)} tester T-1 PASS\n`, told: 'T-1' },
    'back with its dev after the approval: silent': { log: ok(30) + `${ago(20)} dev-a T-1 DISPATCH round=2\n`, told: '' },
    'left out by the second candidate after the one that took it: it still waits': { log: ok(90) + ok(80, 'T-2') + built(70, 1, 'T-1') + built(60, 2, 'T-2') + `${ago(50)} tester CANDIDATE-2 FAIL\n` + built(40, 3, 'T-2') + `${ago(12)} lead T-2 MERGE a\n${ago(12)} lead CANDIDATE-3 CANDIDATE_MERGED a\n`, told: 'T-1' },
    'two devs, back with the first: silent': { log: ok(30) + `${ago(20)} dev-a T-1 DISPATCH round=2\n`, told: '', conf: TWO },
    'two devs, back with the second: silent': { log: ok(30) + `${ago(20)} dev-b T-1 DISPATCH round=2\n`, told: '', conf: TWO },
    'a dispatch that is only announced: it still waits': { log: ok(30) + `${ago(20)} dev-a T-1 DISPATCH_QUEUED sending id=1-2 intent=dispatch\n${ago(19)} dev-a T-1 DISPATCH_FAILED id=1-2 intent=ended\n`, told: 'T-1' },
    'its candidate failed and it waits in its busy dev\'s queue: only the other is named': { log: ok(90) + ok(80, 'T-2') + built(60, 1, 'T-1 T-2') + `${ago(12)} tester CANDIDATE-1 FAIL\n${ago(11)} dev-a T-1 DISPATCH_QUEUED waits for dev-a to be free (busy)\n`, told: 'T-2' },
    'the only approved task waits in its dev\'s queue: silent': { log: ok(60) + `${ago(20)} dev-a T-1 DISPATCH_QUEUED waits for dev-a to be free (busy)\n`, told: '' },
    'its place in the queue is lost: it waits for a candidate again': { log: ok(60) + `${ago(30)} dev-a T-1 DISPATCH_QUEUED waits\n${ago(20)} dev-a T-1 DISPATCH_LOST its waiter stopped\n`, told: 'T-1' },
    'its place in the queue is dropped: it waits for a candidate again': { log: ok(60) + `${ago(30)} dev-a T-1 DISPATCH_QUEUED waits\n${ago(20)} dev-a T-1 DISPATCH_DROPPED already sent or done\n`, told: 'T-1' },
    'its queued dispatch failed: it waits for a candidate again': { log: ok(60) + `${ago(30)} dev-a T-1 DISPATCH_QUEUED waits\n${ago(20)} dev-a T-1 DISPATCH_FAILED not at its prompt\n`, told: 'T-1' },
    'its queued dispatch was sent and did not start: it waits for a candidate again': { log: ok(60) + `${ago(30)} dev-a T-1 DISPATCH_QUEUED waits\n${ago(20)} dev-a T-1 DISPATCH round=2\n${ago(19)} dev-a T-1 DISPATCH_NOT_STARTED no running turn\n`, told: 'T-1' },
    'moved to another busy dev, and the first copy is dropped: silent': { log: ok(60) + `${ago(30)} dev-a T-1 DISPATCH_QUEUED waits\n${ago(20)} dev-b T-1 DISPATCH_QUEUED waits\n${ago(19)} dev-a T-1 DISPATCH_DROPPED moved to dev-b\n`, told: '', conf: TWO },
    'queued for its dev, and approved again: it waits for a candidate': { log: ok(60) + `${ago(30)} dev-a T-1 DISPATCH_QUEUED waits\n` + ok(20), told: 'T-1' },
    'its test waits in the tester\'s queue: it waits for a candidate': { log: ok(60) + `${ago(20)} tester T-1 DISPATCH_QUEUED busy\n`, told: 'T-1' },
    'fixed and approved again while its candidate is in test, which then fails on the old commit: it waits': { log: ok(90) + built(60, 1, 'T-1') + `${ago(50)} lead T-1 CHANGES report=y\n${ago(49)} dev-a T-1 DISPATCH round=2\n${ago(40)} dev-a T-1 DONE\n` + ok(30) + `${ago(12)} tester CANDIDATE-1 FAIL\n${ago(12)} tester CANDIDATE-1 CANDIDATE_FAIL task=T-1\n`, told: 'T-1' },
    'approved again: in the order of the approvals that count': { log: ok(40) + ok(35, 'T-2') + `${ago(30)} lead T-1 CHANGES report=y\n` + ok(25), told: 'T-2 T-1' },
    'one more approval a minute after the line: the 30 minutes hold': { log: ok(60) + ok(1, 'T-2'), told: '', ready: (k) => `1 ${now - 60}\n${k}\n` },
    'one more approval after three lines: told again': { log: ok(600) + ok(1, 'T-2'), told: 'T-1 T-2', ready: (k) => `3 ${now - 1860}\n${k}\n` },
    'told 20 min ago: not again yet': { log: ok(60), told: '', ready: (k) => `1 ${now - 1200}\n${k}\n` },
    'told 31 min ago: again': { log: ok(60), told: 'T-1', ready: (k) => `1 ${now - 1860}\n${k}\n`, file: (k) => `2 AT\n${k}\n` },
    'told twice, 31 min ago: a third time': { log: ok(90), told: 'T-1', ready: (k) => `2 ${now - 1860}\n${k}\n`, file: (k) => `3 AT\n${k}\n` },
    'a candidate took the task after a line: the count ends': { log: ok(60) + built(5, 1, 'T-1'), told: '', ready: (k) => `2 ${now - 600}\n${k}\n`, file: () => '' },
    'that candidate failed 11 min ago, and no count is left: told': { log: ok(60) + built(30, 1, 'T-1') + `${ago(11)} tester CANDIDATE-1 FAIL\n`, told: 'T-1', last: true, file: (k) => `1 AT\n${k}\n` },
    'herdr refuses the line, and can have typed it: it counts, so the next look is silent': { log: ok(60), told: 'T-1', deaf: true, file: (k) => `1 AT\n${k}\n` },
    'the lead is being cleared: nothing is typed, kept or counted, so the next look reads the list again': { log: ok(60), told: '', cleared: true, file: () => '' },
    'the lead is being cleared at the second line: the first one stays counted': { log: ok(60), told: '', cleared: true, ready: (k) => `1 ${now - 1860}\n${k}\n`, file: (k) => `1 AT\n${k}\n` },
    'a link to itself stands there: the lead is told, and the count takes its place': { log: ok(60), told: 'T-1', loop: true, file: (k) => `1 AT\n${k}\n` },
    'its candidate fails on it while a send of it to its dev waits, and the send does not start: silent': { log: ok(90) + built(60, 1, 'T-1') + `${ago(30)} dev-a T-1 DISPATCH round=2\n${ago(20)} tester CANDIDATE-1 FAIL\n${ago(20)} tester CANDIDATE-1 CANDIDATE_FAIL task=T-1\n${ago(19)} dev-a T-1 DISPATCH_NOT_STARTED no running turn\n`, told: '' },
    'back with its dev, whose seat is cleared for a second send that fails: the task is with nobody, it waits': { log: ok(60) + `${ago(20)} dev-a T-1 DISPATCH round=2\n${ago(18)} dev-a T-1 DISPATCH_FAILED not at its prompt\n`, told: 'T-1' },
    'the tick file holds a command in place of a number: it does not run, the count starts again': { log: ok(60), told: 'T-1', ready: (k) => `1 BASH_VERSINFO[$(touch<TAB>ran)]\n${k}\n`.replace('<TAB>', '\t'), file: (k) => `1 AT\n${k}\n` },
    'the tick file holds a command in place of the count: it does not run': { log: ok(60), told: 'T-1', ready: (k) => `a[$(touch\${IFS}ran)] 0\n${k}\n`, file: (k) => `1 AT\n${k}\n` },
    'the tick file holds a number that bash reads as octal: the count starts again': { log: ok(60), told: 'T-1', ready: (k) => `1 0899999999\n${k}\n`, file: (k) => `1 AT\n${k}\n` },
    'the tick file holds a time ahead of the clock: the lead is told': { log: ok(60), told: 'T-1', ready: (k) => `0 9999999999\n${k}\n`, file: (k) => `1 AT\n${k}\n` },
    'the count cannot be stored: the lead is not told at each look': { log: ok(60), told: '', dir: true },
    'a pipe stands where the wait for the owner is kept: it is no wait, and nothing reads it': { log: ok(60), told: 'T-1', waitPipe: true, file: (k) => `1 AT\n${k}\n` },
    'a pipe stands where the count is kept: the tick ends': { log: ok(60), told: '', pipe: true },
    'a link to a file stands there: the lead is told, and the count takes its place': { log: ok(60), told: 'T-1', link: true, file: (k) => `1 AT\n${k}\n` },
    'sent back to its dev, which did not start: it still waits': { log: ok(60) + `${ago(20)} dev-a T-1 DISPATCH round=2\n${ago(19)} dev-a T-1 DISPATCH_NOT_STARTED no running turn\n`, told: 'T-1' },
    'sent back to its dev, which started; a later send fails: silent': { log: ok(60) + `${ago(20)} dev-a T-1 DISPATCH round=2\n${ago(18)} dev-a T-1 DONE report=x\n${ago(17)} dev-a T-1 DISPATCH_FAILED not at its prompt\n`, told: '' },
    'a link to a file stands there and the lead is being cleared: nothing of that file is written': { log: ok(60), told: '', link: true, cleared: true, file: () => '' },
    'a newer candidate is built before the send of an older one fails: the newer one is in test, silent': { log: ok(90) + built(60, 1, 'T-1') + `${ago(50)} tester CANDIDATE-1 FAIL\n${ago(40)} tester CANDIDATE-1 DISPATCH round=2\n` + built(30, 2, 'T-1') + `${ago(29)} tester CANDIDATE-1 DISPATCH_NOT_STARTED no running turn\n`, told: '' },
    'the same, and the newer one fails: its task waits': { log: ok(90) + built(60, 1, 'T-1') + `${ago(40)} tester CANDIDATE-1 DISPATCH round=1\n` + built(30, 2, 'T-1') + `${ago(29)} tester CANDIDATE-1 DISPATCH_NOT_STARTED no running turn\n${ago(11)} tester CANDIDATE-2 FAIL\n`, told: 'T-1' },
    'a failed candidate is sent again and does not start: its task waits': { log: ok(90) + built(60, 1, 'T-1') + `${ago(40)} tester CANDIDATE-1 FAIL\n${ago(30)} tester CANDIDATE-1 DISPATCH round=2\n${ago(29)} tester CANDIDATE-1 DISPATCH_FAILED could not send\n`, told: 'T-1' },
    'an approval whose task is no task id: it is not put into a command for the lead': { log: ok(60) + ok(50, 'T-2;touch${IFS}ran') + ok(50, '$(touch${IFS}ran)'), told: 'T-1' },
    'its candidate failed on it, and the next one takes it as it is and is withdrawn: it waits again': { log: ok(90) + ok(80, 'T-2') + built(60, 1, 'T-1 T-2') + `${ago(50)} tester CANDIDATE-1 FAIL\n${ago(50)} tester CANDIDATE-1 CANDIDATE_FAIL task=T-1\n` + built(40, 2, 'T-1').replace(' tasks=', ' from=CANDIDATE-1 without=T-2 tasks=') + `${ago(39)} lead T-2 WITHDRAWN\n${ago(11)} lead CANDIDATE-2 WITHDRAWN\n`, told: 'T-1' },
    'its candidate fails while a send of it to its dev waits, and the send does not start: it waits again': { log: ok(90) + built(60, 1, 'T-1') + `${ago(30)} dev-a T-1 DISPATCH round=2\n${ago(20)} tester CANDIDATE-1 FAIL\n${ago(19)} dev-a T-1 DISPATCH_NOT_STARTED no running turn\n`, told: 'T-1' },
    'an approval with no commit has no branch for a candidate: silent': { log: `${ago(60)} lead T-1 APPROVE report=x\n`, told: '' },
    'beside a task with a commit, only that one is named': { log: ok(60) + `${ago(50)} lead T-2 APPROVE report=x\n`, told: 'T-1' },
    'a candidate that failed, then passed in the same turn: it waits for its merge, silent': { log: ok(90) + built(60, 1, 'T-1') + `${ago(40)} tester CANDIDATE-1 FAIL\n${ago(30)} tester CANDIDATE-1 PASS\n`, told: '' },
    'a candidate that was withdrawn while it ran, and passed: silent': { log: ok(90) + built(60, 1, 'T-1') + `${ago(40)} lead CANDIDATE-1 WITHDRAWN\n${ago(30)} tester CANDIDATE-1 PASS\n`, told: '' },
    'it failed, passed and merged 5 min ago: another task waits its 10 minutes': { log: ok(90) + built(60, 1, 'T-1') + ok(50, 'T-2') + `${ago(40)} tester CANDIDATE-1 FAIL\n${ago(30)} tester CANDIDATE-1 PASS\n${ago(5)} lead T-1 MERGE a\n${ago(5)} lead CANDIDATE-1 CANDIDATE_MERGED a\n`, told: '' },
    'a candidate that passed and is not merged: silent': { log: ok(90) + built(60, 1, 'T-1') + `${ago(30)} tester CANDIDATE-1 PASS\n`, told: '' },
    'a time with more behind it: that text is not put into a command for the lead': { log: ok(60) + ok(50, 'T-2').replace(' lead', ';touch${IFS}ran lead'), told: 'T-1' },
    'one of two tasks of a candidate goes to its dev and does not start: the order stays': { log: `${ago(60)} lead CANDIDATE-1 CANDIDATE sha=a base=b tasks=T-1 T-2\n${ago(40)} lead CANDIDATE-1 WITHDRAWN\n${ago(30)} dev-a T-1 DISPATCH round=2\n${ago(29)} dev-a T-1 DISPATCH_NOT_STARTED no running turn\n`, told: 'T-1 T-2' },
    'a candidate takes a task between its dispatch and its failed start: the order is the candidate\'s': { log: ok(90) + ok(80, 'T-2') + `${ago(70)} dev-a T-1 DISPATCH round=2\n` + built(60, 1, 'T-2 T-1') + `${ago(50)} dev-a T-1 DISPATCH_NOT_STARTED no running turn\n${ago(40)} tester CANDIDATE-1 FAIL\n`, told: 'T-2 T-1' },
    'its dispatch does not start, and the watch logged a finding about the seat before that: it waits again': { log: ok(90) + `${ago(30)} dev-a T-1 DISPATCH round=2\n${ago(29)} dev-a T-1 SEAT_STOPPED rate_limit\n${ago(28)} dev-a T-1 DISPATCH_NOT_STARTED no running turn\n`, told: 'T-1' },
    'a line of a candidate with no tasks: its words are no tasks': { log: `${ago(60)} lead CANDIDATE-1 CANDIDATE sha=a base=b from=CANDIDATE-0\n${ago(50)} lead CANDIDATE-1 WITHDRAWN\n`, told: '' },
    'told three times: no more': { log: ok(600), told: '', ready: (k) => `3 ${now - 9000}\n${k}\n` },
  };
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c, c.log), t = run('ts', c, c.log);
    assert.equal(b.code, 0, name);
    const m = /agent prompt lead \[squad\] approved and in no candidate: (.*?) \(/.exec(b.herdr);
    assert.equal(m?.[1] ?? '', c.told, `${name}: what the lead was told (${b.herdr})`);
    assert.equal((b.herdr.match(/agent prompt lead/g) ?? []).length, c.told === '' ? 0 : 1, `${name}: the lines of two looks`);
    assert.deepEqual([b.ran, b.kept], [false, []], `${name}: nothing ran from the tick's file, no line is kept`);
    if (c.file !== undefined) assert.equal(b.file, c.file(`${(c.last ? c.log.trimEnd().split('\n').at(-1)! : c.log).slice(0, 19)} T-1`), `${name}: the tick's file`);
    assert.deepEqual(t, b, `${name}: squad-ts as bash`);
  }
});

test('a pipe that takes the place of the count after the look at its type does not hold the tick of bash (061)', () => {
  const repo = teamRepo(TEAM, `${ago(60)} lead T-1 APPROVE report=x head=abc\n`), f = join(repo, '.team/observer/.ready');
  try {
    mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, '1 1\nx\n');
    const r = spawnSync('bash', [SWAP], { cwd: repo, encoding: 'utf8', timeout: 20_000, env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(r.signal, null, 'it ended by itself'); assert.ok(lstatSync(f).isFIFO(), 'the pipe was put there');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
