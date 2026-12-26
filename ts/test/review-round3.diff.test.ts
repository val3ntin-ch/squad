// Defects that both programs had (review of the merged state, 22 Dec 2026): bash's squad and squad-ts refuse or say the same.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { driver } from './bashlib.ts';
import { queueLockHeld } from '../src/shell/busy.ts';
import { machineId } from '../src/shell/mutex.ts';
import { BASH, D, TS, sh, team, tsTeam, type Team } from './mergeteam.ts';

type Run = (args: string[], env?: Record<string, string>) => { code: number | null; out: string; err: string };
// the same steps on a team of each program; what `f` returns must be equal, with the team's folder as ROOT
function both(f: (t: Team, run: Run, log: () => string, cmd: string) => unknown): void {
  const [b, n] = [BASH, TS].map((prog) => {
    const t = prog === TS ? tsTeam(team()) : team();
    const clean = (s: string): string => s.replaceAll(t.root, 'ROOT');
    try {
      return f(t, (args, env = {}) => {
        const r = spawnSync(prog === TS ? process.execPath : 'bash', [prog, ...args], { cwd: t.repo, env: { ...t.env, ...env }, encoding: 'latin1', timeout: 60_000 });
        return { code: r.status, out: clean(r.stdout), err: clean(r.stderr) };
      }, () => readFileSync(join(t.repo, '.team/events.log'), 'latin1'), prog === TS ? `'${process.execPath}' '${TS}'` : `bash '${BASH}'`);
    } finally { rmSync(t.root, { recursive: true, force: true, maxRetries: 10 }); } // a waiter can still write its last line there
  });
  assert.deepEqual(n, b);
}
const brief2 = (t: Team): void => {
  writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.md'), '# CANDIDATE-2\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | the suite passes |\n');
  writeFileSync(join(t.repo, '.team/tasks/CANDIDATE-2.checks'), 'true\n');
};

test('a run under a task id does not open the task before its plan is approved', () => both((t, run) => {
  appendFileSync(join(t.repo, '.team/team.conf'), 'plan required\n');
  writeFileSync(join(t.repo, '.team/PLAN.md'), '# Plan\nStatus: draft\n');
  writeFileSync(join(t.repo, '.team/tasks/T-5.md'), '# T-5\n');
  appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-5 HEAVY_START sha=a true\n${D} lead T-5 HEAVY_END rc=0 1s\n`);
  const r = run(['dispatch', 'dev-a', 'T-5']);
  assert.match(r.err, /no task starts before/);
  // a task that was handed out goes on: its run counts
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DISPATCH round=1\n${D} dev-a T-5 HEAVY_START sha=a true\n`);
  assert.doesNotMatch(run(['dispatch', 'dev-a', 'T-5']).err, /no task starts before/);
  return r;
}));

test('the plan gate: only the seal of this very PLAN.md opens it', () => both((t, run) => {
  const seals = join(t.root, 'home/.config/squad/approvals'); mkdirSync(seals, { recursive: true });
  appendFileSync(join(t.repo, '.team/team.conf'), 'plan required\n');
  writeFileSync(join(t.repo, '.team/PLAN.md'), '# plan\n'); writeFileSync(join(t.repo, '.team/tasks/T-5.md'), '# T-5\n');
  const go = (plan: string) => {
    writeFileSync(join(seals, 'repo-PLAN.md.sha256'), `${createHash('sha256').update(plan).digest('hex')}\n`);
    return run(['dispatch', 'dev-a', 'T-5']).err;
  };
  const r = [go('# an older plan\n'), go('# plan\n')];
  assert.match(r[0]!, /approves the plan/); assert.doesNotMatch(r[1]!, /approves the plan/);
  return r[0];
}));

test('candidate: a task named twice is refused before the build', () => both((t, run, log) => {
  brief2(t);
  const r = run(['candidate', 'CANDIDATE-2', 'T-1', 'T-2', 'T-1']);
  assert.equal(r.code, 1);
  assert.match(r.err, /T-1 is named twice/);
  assert.doesNotMatch(log(), /CANDIDATE-2/);
  return r;
}));

test('candidate --from a merged candidate is refused: no merged task is sent back', () => both((_t, run, log) => {
  assert.equal(run(['merge', 'CANDIDATE-1']).code, 0);
  const r = [['T-1'], ['T-1', '--without', 'T-2']].map((w) => run(['candidate', 'CANDIDATE-2', '--from', 'CANDIDATE-1', '--without', ...w]));
  for (const x of r) { assert.equal(x.code, 1); assert.match(x.err, /CANDIDATE-1 is merged/); }
  assert.doesNotMatch(log(), /SENT_BACK/);
  return r;
}));

test("candidate: a merge that fails without a conflict shows git's reason and does not blame the task", () => both((t, run) => {
  brief2(t);
  mkdirSync(join(t.repo, '.git/hooks'), { recursive: true });
  writeFileSync(join(t.repo, '.git/hooks/commit-msg'), '#!/bin/sh\necho "the linter is not installed" >&2\nexit 1\n'); chmodSync(join(t.repo, '.git/hooks/commit-msg'), 0o755);
  const r = run(['candidate', 'CANDIDATE-2', 'T-1', 'T-2']);
  assert.equal(r.code, 1);
  assert.match(r.err, /the linter is not installed/);
  assert.doesNotMatch(r.err, /cleanly|send it back/);
  assert.equal(existsSync(join(t.root, 'repo-team/.build-CANDIDATE-2')), false);
  return r;
}));

test('candidate: a git hook that writes 2 MB to stderr stops no merge', () => both((t, run) => {
  brief2(t);
  mkdirSync(join(t.repo, '.git/hooks'), { recursive: true });
  writeFileSync(join(t.repo, '.git/hooks/commit-msg'), '#!/bin/sh\nhead -c 2097152 /dev/zero | tr "\\0" x >&2\n'); chmodSync(join(t.repo, '.git/hooks/commit-msg'), 0o755);
  assert.equal(run(['candidate', 'CANDIDATE-2', 'T-1', 'T-2']).code, 0);
}));

test('candidate --from: merged while the call waited for the lock: refused, nothing sent back', () => both((t, _run, log, cmd) => {
  brief2(t);
  return [['T-1'], ['T-1', '--without', 'T-2']].map((w) => {
    writeFileSync(join(t.repo, '.team/.candidate.lock'), `${process.pid} ${machineId()} 1\n`);
    const r = spawnSync('sh', ['-c', `${cmd} candidate CANDIDATE-2 --from CANDIDATE-1 --without ${w.join(' ')} & sleep 2; echo '${D} lead CANDIDATE-1 CANDIDATE_MERGED x' >>.team/events.log; rm .team/.candidate.lock; wait $!`], { cwd: t.repo, env: t.env, encoding: 'latin1' });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /CANDIDATE-1 is merged/);
    assert.doesNotMatch(log(), /SENT_BACK/);
    writeFileSync(join(t.repo, '.team/events.log'), log().replace(/.* CANDIDATE_MERGED x\n/, ''));
    return [r.status, r.stderr];
  });
}));

test('candidate: a conflict that git resolved before (rerere) is still a conflict', () => both((t, run) => {
  const git = (...a: string[]): string => sh(t.repo, t.env, 'git', ...a);
  git('config', 'rerere.enabled', 'true'); git('config', 'rerere.autoupdate', 'true');
  for (const k of ['T-8', 'T-9']) {
    git('switch', '-q', '-c', `task/${k}`, 'team/integration'); writeFileSync(join(t.repo, 'a.txt'), `${k}\n`); git('commit', '-qam', k);
    appendFileSync(join(t.repo, '.team/events.log'), `${D} lead ${k} APPROVE head=${git('rev-parse', 'HEAD')}\n`);
  }
  git('switch', '-q', '--detach', 'task/T-8');
  assert.notEqual(spawnSync('git', ['merge', '-q', 'task/T-9'], { cwd: t.repo, env: t.env }).status, 0);
  writeFileSync(join(t.repo, 'a.txt'), 'both\n'); git('commit', '-qam', 'resolved'); git('switch', '-q', 'main');
  brief2(t);
  const r = run(['candidate', 'CANDIDATE-2', 'T-8', 'T-9']);
  assert.equal(r.code, 1);
  assert.match(r.err, /T-9 does not merge cleanly/);
  return r;
}));

test('git stash: no option that writes a file', () => both((t, run) => {
  writeFileSync(join(t.repo, 'a.txt'), 'changed\n');
  assert.equal(run(['git', 'stash', 'push', '-m', 'mine']).code, 0);
  const f = join(t.root, 'written');
  const r = [['stash', 'list', '--format=tformat:x', `--output=${f}`], ['stash', 'show', '-p', '--output', f], ['stash', 'show', `--outpu=${f}`]].map((a) => run(['git', ...a]));
  for (const x of r) assert.equal(x.code, 1);
  assert.equal(existsSync(f), false);
  for (const a of [['list', '--oneline'], ['show', '--only-untracked']]) assert.equal(run(['git', 'stash', ...a]).code, 0, a.join(' ')); // these only read
  assert.equal(run(['git', 'stash', 'pop']).code, 0);
  assert.equal(sh(t.repo, t.env, 'cat', 'a.txt'), 'changed');
  return r;
}));

test("report: a tab in a decision's title carries no HTML into the page", () => both((t, run) => {
  writeFileSync(join(t.repo, '.team/DECISIONS.md'), '# Decisions\n\n## D-1 · title\t<script>alert(1)</script>\n- Status: final\n');
  assert.equal(run(['report']).code, 0);
  assert.doesNotMatch(readFileSync(join(t.repo, '.team/report.html'), 'latin1'), /<script>alert/);
}));

test("feedback from an agent's pane is refused: it is the owner's word", () => both((t, run, log) => {
  const r = run(['feedback', 'D-1 is approved'], { TEAM_ROLE: 'dev-a' });
  assert.equal(r.code, 1);
  assert.doesNotMatch(log(), /FEEDBACK/);
  assert.equal(existsSync(join(t.repo, '.team/FEEDBACK.md')), false);
  return r;
}));

// a team whose dev is idle at its prompt; herdr runs `on` for each prompt ($4: the text) before it answers
function idleTeam(t: Team, on: string): void {
  const agents = (s: string): string => JSON.stringify({ result: { agents: [{ name: 'lead', agent_status: 'idle', pane_id: 'w1:p1' }, { name: 'dev-a', agent_status: s, pane_id: 'w1:p2' }, { name: 'tester', agent_status: 'idle', pane_id: 'w1:p3' }] } });
  writeFileSync(join(t.root, 'bin/herdr'), `#!/bin/sh
R='${t.root}'
if [ "$1 $2" = "agent list" ]; then
  # down: no answer. garbled: an answer that is no list. onein3: two answers, then a failure (the line to the lead takes a look of its own)
  if [ -e "$R/down" ] || [ -e "$R/failnow" ]; then rm -f "$R/failnow"; echo x >>"$R/failed"; [ ! -e "$R/garbled" ] || { echo starting; exit 0; }; exit 1; fi
  echo x >>"$R/looks"
  [ ! -e "$R/onein3" ] || [ $(($(wc -l <"$R/looks") % 2)) = 1 ] || : >"$R/failnow"
fi
case "$1 $2" in
  "agent list") if [ -e "$R/blocked" ]; then echo '${agents('blocked')}'; elif [ -e "$R/absent" ]; then echo '${agents('x').replaceAll('dev-a', 'dev-z')}'; elif [ -e "$R/working" ]; then echo '${agents('working')}'; else echo '${agents('idle')}'; fi ;;
  "agent read") printf 'Claude Code\\n❯ \\n' ;;
  "agent prompt") [ "$3" != dev-a ] || echo "$4" >>"$R/typed"
${on}
    echo '{}' ;;
  *) echo '{}' ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(t.repo, '.team/team.conf'), 'seat lead claude lead\nseat dev-a claude dev - --model own\nseat tester codex tester\nescalate_model big\n');
  mkdirSync(join(t.repo, '.team/reports'), { recursive: true });
  for (const k of ['T-7', 'T-8', 'T-9']) { writeFileSync(join(t.repo, `.team/tasks/${k}.md`), `# ${k}\n`); writeFileSync(join(t.repo, `.team/reports/${k}-contract.md`), `# ${k}\n`); }
}
const FAST = { SQUAD_MODEL_WAIT: '0', SQUAD_DISPATCH_WAIT: '4', SQUAD_QUEUE_POLL: '1', SQUAD_DISPATCH_QUEUE_WAIT: '2' };
const typed = (t: Team): string => (existsSync(join(t.root, 'typed')) ? readFileSync(join(t.root, 'typed'), 'latin1') : '');

const count = (f: string): number => (existsSync(f) ? readFileSync(f, 'latin1').split('\n').length - 1 : 0);
const until = (done: () => boolean, secs = 40): void => { for (const end = Date.now() + secs * 1000; !done() && Date.now() < end;) spawnSync('sleep', ['0.1']); };
const TELL_LEAD = `    [ "$3" != lead ] || printf '%s\\n' "$4" >>"$R/lead"`;
// what the lead was told: its pane, and the lines kept for it while herdr took none
const said = (t: Team): string => {
  const kept = join(t.repo, '.team/observer/.lead-lines');
  return (existsSync(join(t.root, 'lead')) ? readFileSync(join(t.root, 'lead'), 'latin1') : '')
    + (existsSync(kept) ? readdirSync(kept).filter((f) => !f.startsWith('.')).map((f) => readFileSync(join(kept, f), 'latin1')).join('') : '');
};
const openTask = (t: Team): void => appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DISPATCH round=1\n`);
const free = (t: Team): void => { appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DONE\n`); rmSync(join(t.root, 'working'), { force: true }); };
const withdraw = (t: Team, log: () => string, id = 'T-7'): void => { // its waiter ends
  const end = new RegExp(` ${id} DISPATCH_(DROPPED|LOST)`);
  appendFileSync(join(t.repo, '.team/events.log'), `${D} lead ${id} WITHDRAWN\n`);
  until(() => end.test(log())); assert.equal(end.exec(log())?.[1], 'DROPPED', log());
};
const NO_TASK = /which has no open task but counts as busy/g;
const times = (t: Team, re: RegExp): number => [...said(t).matchAll(re)].length;

test('two dispatches of two tasks to one seat at once: the second waits, the seat gets one clear and one task', () => both((t, run, log, cmd) => {
  // the second dispatch comes while the first one clears the seat
  const second = `${cmd} dispatch dev-a T-8 'do T-8'`;
  idleTeam(t, `    case "$3:$4" in "dev-a:/clear") [ -e "$R/once" ] || { : >"$R/once"; ${second} >"$R/second" 2>&1; } ;; "dev-a:do T-7") : >"$R/working" ;; esac`);
  const r = run(['dispatch', 'dev-a', 'T-7', 'do T-7'], FAST);
  assert.equal(r.code, 0, r.err);
  assert.equal(typed(t), '/clear\ndo T-7\n');
  assert.match(readFileSync(join(t.root, 'second'), 'latin1'), /dev-a is busy: T-8 waits/);
  assert.match(log(), / dev-a T-8 DISPATCH_QUEUED/);
  assert.throws(() => readlinkSync(join(t.repo, '.team/seats/dev-a.dispatching')), /ENOENT/, 'the lock is free again');
  appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-8 WITHDRAWN\n`);
  for (const end = Date.now() + 20_000; !/ T-8 DISPATCH_(LOST|DROPPED)/.test(log()) && Date.now() < end;) spawnSync('sleep', ['0.2']); // the waiter ends before the folder goes
  spawnSync('sleep', ['1']);
  return [r.code, r.out];
}));

test("squad's own contract is refused before its send: the log says so, and the lead's next one is an answer", () => both((t, run, log) => {
  idleTeam(t, `    case "$3:$4" in "dev-a:do T-7"*) : >"$R/working"; sed '/^seat tester /d' "$R/repo/.team/team.conf" >"$R/c"; cat "$R/c" >"$R/repo/.team/team.conf" ;; esac`);
  rmSync(join(t.repo, '.team/reports/T-7-contract.md'), { force: true });
  const r = run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_CONTRACT_DEFERRED: '1' });
  assert.match(r.out, /the contract for T-7 could not be sent to tester/);
  assert.match(log(), / dev-a T-7 CONTRACT_DEFERRED .*\n(.*\n)*.* tester T-7 DISPATCH_LOST .* contract=1\n/);
  return [r.code, r.out];
}));

test('a queue log that cannot be opened: the call says that the task was not queued', () => both((t, run, log) => {
  idleTeam(t, ''); writeFileSync(join(t.root, 'working'), ''); mkdirSync(join(t.repo, '.team/seats/dev-a.queue.log'), { recursive: true });
  const r = run(['dispatch', 'dev-a', 'T-7', 'do T-7'], FAST);
  assert.equal(r.code, 1); assert.match(r.err, /T-7 was not queued for dev-a/); assert.match(log(), / dev-a T-7 DISPATCH_LOST its waiter did not start: not sent contract=0\n/);
  return r;
}));

test('the plan changes, or the lead withdraws the task, while the seat is cleared: the task is not typed', () => both((t, run, log) => {
  const plan = '# plan\n', seals = join(t.root, 'home/.config/squad/approvals');
  const r = [["echo changed >>\"$R/repo/.team/PLAN.md\"", /approves the plan/], [`echo '${D} lead T-7 WITHDRAWN' >>"$R/repo/.team/events.log"`, /not sent: T-7, withdrawn/]].map(([during, why]) => {
    idleTeam(t, `    [ "$3:$4" != dev-a:/clear ] || ${during as string}`); rmSync(join(t.root, 'typed'), { force: true });
    appendFileSync(join(t.repo, '.team/team.conf'), 'plan required\n'); writeFileSync(join(t.repo, '.team/PLAN.md'), plan); mkdirSync(seals, { recursive: true });
    writeFileSync(join(seals, 'repo-PLAN.md.sha256'), `${createHash('sha256').update(plan).digest('hex')}\n`);
    const x = run(['dispatch', 'dev-a', 'T-7', 'do T-7'], FAST);
    assert.equal(x.code, 1); assert.match(x.err, why as RegExp); assert.equal(typed(t), '/clear\n');
    return x;
  });
  assert.doesNotMatch(log(), /T-7 DISPATCH round/);
  return r;
}));

test("a seat's queue: first come, first served, but a candidate goes before a task", () => both((t, run, log) => {
  idleTeam(t, '');
  const pend = (seat: string): void => { mkdirSync(join(t.repo, `.team/seats/${seat}.pending`), { recursive: true }); writeFileSync(join(t.repo, `.team/seats/${seat}.pending/21000000000000000000-${process.pid}-T-1`), ''); }; // a waiter that lives
  pend('dev-a'); pend('tester');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], FAST).code, 0);
  assert.equal(run(['dispatch', 'tester', 'CANDIDATE-1', 'do C'], FAST).code, 0);
  until(() => / tester CANDIDATE-1 DISPATCH_(FAILED|LOST|NOT_STARTED)/.test(log())); spawnSync('sleep', ['2']);
  assert.equal(typed(t), '', 'T-1 waits before T-7'); assert.doesNotMatch(log(), / dev-a T-7 DISPATCH(_LOST|) /); withdraw(t, log);
  assert.match(log(), / tester CANDIDATE-1 DISPATCH_FAILED not at its prompt/, 'the candidate had its turn before T-1 (this stand-in shows no Codex prompt)');
}));

test("a refused /model after an escalated round: the mark stays and the log does not name the seat's own model", () => both((t, run, log) => {
  idleTeam(t, `    case "$3:$4" in "dev-a:/model own") [ -e "$R/again" ] || exit 1 ;; "dev-a:do T-"*) : >"$R/working" ;; esac`);
  mkdirSync(join(t.repo, '.team/seats'), { recursive: true }); writeFileSync(join(t.repo, '.team/seats/dev-a.escalated'), '');
  const r = run(['dispatch', 'dev-a', 'T-7', 'do T-7'], FAST);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(log(), /T-7 DISPATCH .*model=/);
  assert.equal(existsSync(join(t.repo, '.team/seats/dev-a.escalated')), true);
  writeFileSync(join(t.root, 'again'), ''); rmSync(join(t.root, 'working'));
  assert.equal(run(['dispatch', 'dev-a', 'T-8', 'do T-8'], FAST).code, 0);
  assert.match(log(), /T-8 DISPATCH .*model=own/);
  assert.equal(existsSync(join(t.repo, '.team/seats/dev-a.escalated')), false);
  return r;
}));

test('herdr types the task but answers too late: the pane decides, the dispatch is not logged as failed', () => { // bash has no limit
  const t = tsTeam(team());
  try {
    idleTeam(t, `    case "$3:$4" in "dev-a:do T-7") : >"$R/working"; exec sleep 15 ;; esac`);
    const r = spawnSync(process.execPath, [TS, 'dispatch', 'dev-a', 'T-7', 'do T-7'], { cwd: t.repo, env: { ...t.env, ...FAST, SQUAD_HERDR_LIMIT: '5' }, encoding: 'latin1', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(readFileSync(join(t.repo, '.team/events.log'), 'latin1'), /DISPATCH_(FAILED|LOST)/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('up --fresh from a terminal: the herdr session does not get the word', () => both((t, run) => {
  writeFileSync(join(t.root, 'bin/herdr'), `#!/bin/sh\ncase "$1 $2" in "session attach") echo "[$SQUAD_FRESH$SQUAD_FRESH_SEATS]" >'${t.root}/attach' ;; "workspace list") echo "[$SQUAD_FRESH$SQUAD_FRESH_SEATS]" >>'${t.root}/asked' ;; "session list") echo '{}' ;; esac\n`, { mode: 0o755 });
  for (const [args, inner] of [[['--fresh'], '[1]'], [['--fresh', 'dev-a'], '[ dev-a ]']] as const) {
    run(['up', ...args], { HERDR_ENV: '' });
    assert.equal(readFileSync(join(t.root, 'attach'), 'latin1'), '[]\n');
    assert.ok(readFileSync(join(t.root, 'asked'), 'latin1').includes(inner), 'the start itself has it');
  }
}));

test('clean and update-conf with no team folder: what bash says', () => both((t, run) => {
  rmSync(join(t.repo, '.team'), { recursive: true, force: true });
  const r = [run(['update-conf']), run(['clean'])];
  assert.match(r[0]!.err, /squad init/);
  assert.equal(existsSync(t.I), false, 'the worktree is removed');
  return r;
}));

test("a seat's lock whose owner is gone is cleared by one caller at a time", () => {
  const gone = String(spawnSync('true').pid), t = team(), l = join(t.repo, '.team/seats/dev-a.dispatching');
  const D1 = driver('queue_lock_held dev-a\n');
  const looks: Record<string, () => boolean> = {
    bash: () => spawnSync('bash', [D1], { cwd: t.repo, env: t.env }).status === 0,
    ts: () => queueLockHeld({ teamDir: join(t.repo, '.team') } as Parameters<typeof queueLockHeld>[0], 'dev-a'),
  };
  const at = (p: string): string | undefined => { try { return readlinkSync(p); } catch { return undefined; } };
  try {
    mkdirSync(join(t.repo, '.team/seats'), { recursive: true });
    for (const [who, held] of Object.entries(looks)) {
      symlinkSync(gone, l); symlinkSync(String(process.pid), `${l}.break`); // another caller clears it now
      assert.equal(held(), true, `${who}: not free yet`); assert.equal(at(l), gone, `${who}: its lock is left alone`);
      rmSync(`${l}.break`); symlinkSync(gone, `${l}.break`); // that caller was killed
      assert.equal(held(), true, who); assert.equal(held(), false, who);
      assert.equal(at(l), undefined, `${who}: cleared`); assert.equal(at(`${l}.break`), undefined, who);
    }
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

// 061: a seat that reported its task and left a shell behind kept a candidate waiting, and nobody was told
test('a task waits for a seat with no open task that counts as busy: the lead is told, once each time that it happens (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), '');
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-6 DISPATCH round=1\n${D} dev-a T-6 DONE\n${D} dev-a T-6 DONE\n`); // reported twice: no open task
  const go = (id: string, tell: string): void => { assert.equal(run(['dispatch', 'dev-a', id, `do ${id}`], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60', SQUAD_QUEUE_TELL: tell }).code, 0); };
  go('T-9', '30'); spawnSync('sleep', ['4']); assert.equal(said(t), '', 'not before its time'); withdraw(t, log, 'T-9');
  go('T-7', '2'); until(() => said(t) !== ''); assert.match(said(t), /^\[squad\] T-7 waits for dev-a, which has no open task but counts as busy/);
  spawnSync('sleep', ['4']); assert.equal(times(t, NO_TASK), 1, 'once');
  mkdirSync(join(t.repo, '.team/seats'), { recursive: true }); const beat = join(t.repo, '.team/seats/dev-a.heartbeat');
  writeFileSync(beat, `${Math.floor(Date.now() / 1000)}\n`); spawnSync('sleep', ['3']); rmSync(beat); spawnSync('sleep', ['5']); assert.equal(times(t, NO_TASK), 1, 'a run in between is no new time');
  writeFileSync(join(t.root, 'blocked'), ''); spawnSync('sleep', ['3']); rmSync(join(t.root, 'blocked')); // it shows a question, then a turn runs again
  until(() => times(t, NO_TASK) >= 2); assert.equal(times(t, NO_TASK), 2, 'a new time');
  openTask(t); spawnSync('sleep', ['4']); assert.equal(times(t, NO_TASK), 2, 'a seat at work on its task is left alone');
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DONE\n`); until(() => times(t, NO_TASK) >= 3); assert.equal(times(t, NO_TASK), 3, 'it reported that one, and is busy again');
  withdraw(t, log);
}));

const RUNS = '(its heavy run)', WORKS = '(it works on its open task)';
const stays = (t: Team, log: () => string, why: string, id = 'T-7'): void => {
  const line = `${id} still waits for dev-a after `;
  until(() => said(t).includes(line) || log().includes(` ${id} DISPATCH_LOST`));
  assert.match(said(t), new RegExp(`${line}\\d+ min ${why.replace(/[()]/g, '\\$&')}\\. It stays in the queue`)); assert.ok(!log().includes(` ${id} DISPATCH_LOST`), log());
};

test('a task whose seat is in a run, works or shows a question stays for as long as it takes: the lead gets a reminder with the reason (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  mkdirSync(join(t.repo, '.team/seats'), { recursive: true });
  const beat = join(t.repo, '.team/seats/dev-a.heartbeat'), said1 = (): void => rmSync(join(t.root, 'lead'), { force: true });
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '4', SQUAD_QUEUE_TELL: '1' }).code, 0);
  stays(t, log, WORKS);
  writeFileSync(beat, `${Math.floor(Date.now() / 1000)}\n`); appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DONE\n`); spawnSync('sleep', ['2']); said1(); // the run goes on after its task is reported
  stays(t, log, RUNS); assert.equal(times(t, NO_TASK), 0, 'a run is a reason');
  writeFileSync(join(t.root, 'blocked'), ''); rmSync(beat); spawnSync('sleep', ['2']); said1();
  stays(t, log, '(its state: blocked)');
  rmSync(join(t.root, 'blocked')); rmSync(join(t.root, 'working'));
  sentAfter(t, log);
}));

test('a task behind another one stays too: its reminder comes after one more whole wait, counted again when the queue moves (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'blocked'), '');
  for (const id of ['T-7', 'T-8']) assert.equal(run(['dispatch', 'dev-a', id, `do ${id}`], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '8' }).code, 0);
  stays(t, log, '(its state: blocked)'); spawnSync('sleep', ['3']); assert.doesNotMatch(said(t), /T-8/);
  withdraw(t, log); rmSync(join(t.root, 'lead')); spawnSync('sleep', ['5']); assert.equal(said(t), '', 'it has just become the first');
  stays(t, log, '(its state: blocked)', 'T-8'); withdraw(t, log, 'T-8');
}));

for (const busy of ['working', 'blocked']) test(`the first request does not move and its seat stays ${busy}: the lead is told by the next one (061)`, () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, busy), ''); const other = spawn('sleep', ['90'], { stdio: 'ignore' }); // its number is that of a waiter which is gone
  try {
    mkdirSync(join(t.repo, '.team/seats/dev-a.pending'), { recursive: true }); writeFileSync(join(t.repo, `.team/seats/dev-a.pending/01000000000000000000-${other.pid}-T-6`), '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '4', SQUAD_QUEUE_TELL: '1' }).code, 0);
    spawnSync('sleep', ['5']); assert.equal(said(t), '', 'the first one speaks first');
    stays(t, log, `(1 before it in the queue, its state: ${busy})`); rmSync(join(t.root, 'lead'));
    spawnSync('sleep', ['5']); assert.equal(said(t), '', 'two whole waits again'); stays(t, log, `(1 before it in the queue, its state: ${busy})`); withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

// absent: herdr answers, but does not list the seat (it starts again); down: herdr does not answer
for (const state of ['absent', 'down']) {
  test(`a seat that is ${state} for less than a whole wait costs no task (061)`, () => both((t, run, log) => {
    idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '10' }).code, 0);
    for (let k = 0; k < 2; k++) { // twice 7 s: each absence counts from its own start
      writeFileSync(join(t.root, state), ''); spawnSync('sleep', ['7']);
      assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/); if (k === 0) assert.equal(said(t), '', 'nothing is said about a seat that nobody sees');
      rmSync(join(t.root, state)); spawnSync('sleep', ['3']);
    }
    stays(t, log, WORKS); free(t);
    sentAfter(t, log);
  }));
  test(`a seat that stays ${state} for a whole wait: the task is reported as lost, and its request stays when the lead cannot be told (061)`, () => both((t, run, log) => {
    idleTeam(t, `    [ "$3" != lead ] || [ ! -e "$R/deaf" ] || exit 1\n${TELL_LEAD}`); writeFileSync(join(t.root, 'working'), ''); writeFileSync(join(t.root, 'deaf'), '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '4' }).code, 0);
    writeFileSync(join(t.root, state), '');
    until(() => / T-7 DISPATCH_LOST/.test(log())); assert.match(log(), / dev-a T-7 DISPATCH_LOST dev-a was gone for 0 min: not sent contract=0/);
    spawnSync('sleep', ['2']); assert.equal(readdirSync(join(t.repo, '.team/seats/dev-a.pending')).length, 1, 'the watch tells the lead');
  }));
}

test('a seat that is back before a whole wait is over, but after the last look that missed it: its task stays (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '8', SQUAD_QUEUE_POLL: '5' }).code, 0);
  const looks = join(t.root, 'looks'), more = (k: number): void => { const n = count(looks); until(() => count(looks) >= n + k || / T-7 DISPATCH_LOST/.test(log())); };
  more(1); writeFileSync(join(t.root, 'absent'), ''); more(2); rmSync(join(t.root, 'absent')); // two looks miss it: 5 s; the next one is at 10 s
  more(2); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  withdraw(t, log);
}));

test('a contract whose seat was gone for a whole wait: the lead reads the command that sends the contract again (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); rmSync(join(t.repo, '.team/reports/T-7-contract.md'));
  mkdirSync(join(t.repo, '.team/seats'), { recursive: true });
  const beat = join(t.repo, '.team/seats/tester.heartbeat'), herdr = join(t.root, 'bin/herdr'); writeFileSync(beat, `${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(run(['dispatch', 'tester', 'T-7', '--contract'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '3' }).code, 0);
  writeFileSync(join(t.root, 'new'), readFileSync(herdr, 'latin1').replaceAll('"name":"tester"', '"name":"other"'), { mode: 0o755 }); renameSync(join(t.root, 'new'), herdr); rmSync(beat);
  until(() => /T-7 was not sent/.test(said(t))); assert.match(said(t), /T-7 was not sent: tester was not there for \d+ min\. .*send it again: .*squad.* dispatch tester T-7 --contract\./);
  assert.match(log(), / tester T-7 DISPATCH_LOST tester was gone .* contract=1/);
}));

test('the seat is free for a moment and then works on the first request: the next one says nothing (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); const other = spawn('sleep', ['90'], { stdio: 'ignore' });
  try {
    mkdirSync(join(t.repo, '.team/seats/dev-a.pending'), { recursive: true }); writeFileSync(join(t.repo, `.team/seats/dev-a.pending/21000000000000000000-${other.pid}-T-6`), '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60', SQUAD_QUEUE_TELL: '6' }).code, 0);
    spawnSync('sleep', ['2']); writeFileSync(join(t.root, 'working'), ''); spawnSync('sleep', ['8']); assert.equal(said(t), '', 'the seat works');
    rmSync(join(t.root, 'working')); spawnSync('sleep', ['3']); assert.equal(said(t), '', 'free again, for a moment');
    withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

test('a free seat whose first request does not move: the next one tells the lead how to go first (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); const other = spawn('sleep', ['90'], { stdio: 'ignore' }); // its number is that of a waiter which is gone
  try {
    mkdirSync(join(t.repo, '.team/seats/dev-a.pending'), { recursive: true }); writeFileSync(join(t.repo, `.team/seats/dev-a.pending/21000000000000000000-${other.pid}-T-6`), '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '3', SQUAD_QUEUE_TELL: '6' }).code, 0);
    writeFileSync(join(t.root, 'onein3'), ''); // herdr fails now and then: that is no other state
    spawnSync('sleep', ['4']); assert.equal(said(t), '', 'the first one still has time to go');
    until(() => said(t) !== '', 20); assert.match(said(t), /T-7 waits for dev-a, which is free, but an earlier request does not move: .*squad.* queue dev-a first T-7 puts this one in front\./);
    rmSync(join(t.root, 'onein3')); rmSync(join(t.root, 'failnow'), { force: true });
    assert.equal(run(['queue', 'dev-a', 'first', 'T-7']).code, 0); sentAfter(t, log);
  } finally { other.kill('SIGKILL'); }
}));

test('a free seat whose first request does not move, and two more wait: only the next one tells the lead (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); const other = spawn('sleep', ['90'], { stdio: 'ignore' });
  try {
    mkdirSync(join(t.repo, '.team/seats/dev-a.pending'), { recursive: true }); writeFileSync(join(t.repo, `.team/seats/dev-a.pending/01000000000000000000-${other.pid}-T-6`), '');
    for (const id of ['T-7', 'T-8']) assert.equal(run(['dispatch', 'dev-a', id, `do ${id}`], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '30', SQUAD_QUEUE_TELL: '1' }).code, 0);
    until(() => said(t) !== ''); spawnSync('sleep', ['5']);
    assert.match(said(t), /^\[squad\] T-7 waits for dev-a, which is free, but an earlier request does not move: [^\n]*\n$/, 'one line');
    withdraw(t, log, 'T-8'); withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

for (const hangs of [false, true]) test(`a free seat and ${hangs ? 'a delivery that hangs' : 'two earlier requests that do not move'}: the lead is told after a whole wait, by one task at a time (061)`, () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); const other = spawn('sleep', ['90'], { stdio: 'ignore' }), seats = join(t.repo, '.team/seats');
  try {
    mkdirSync(join(seats, 'dev-a.pending'), { recursive: true });
    for (const id of hangs ? ['T-5'] : ['T-5', 'T-6']) writeFileSync(join(seats, `dev-a.pending/01000000000000000000-${other.pid}-${id}`), '');
    if (hangs) symlinkSync(String(other.pid), join(seats, 'dev-a.dispatching'));
    for (const id of ['T-7', 'T-8']) assert.equal(run(['dispatch', 'dev-a', id, `do ${id}`], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '10', SQUAD_QUEUE_TELL: '1' }).code, 0);
    spawnSync('sleep', ['5']); assert.equal(said(t), '', 'not before a whole wait');
    until(() => said(t) !== ''); assert.match(said(t), hangs ? new RegExp(`T-7 waits for dev-a, which is free, but process ${other.pid} has its delivery lock\\. If ps -p ${other.pid} shows a squad process`) : /T-7 waits for dev-a, which is free, but an earlier request does not move/);
    spawnSync('sleep', ['3']); assert.doesNotMatch(said(t), /T-8/, 'one at a time');
    until(() => /T-8 waits for dev-a, which is free/.test(said(t))); assert.match(said(t), /T-8 waits for dev-a, which is free/, 'not silent when nobody acts');
    withdraw(t, log, 'T-8'); withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

test('another dispatch holds the delivery lock and nothing waits before the task: its reminder names that process (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); const other = spawn('sleep', ['90'], { stdio: 'ignore' });
  try {
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '6', SQUAD_QUEUE_TELL: '60' }).code, 0);
    symlinkSync(String(other.pid), join(t.repo, '.team/seats/dev-a.dispatching')); rmSync(join(t.root, 'working'));
    until(() => said(t) !== ''); assert.match(said(t), new RegExp(`T-7 still waits for dev-a after \\d+ min \\(process ${other.pid} has its delivery lock`));
    withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

test('the queue fills up after a dispatch has begun and its seat is busy then: refused, and its open intent ends (061)', () => both((t, run, log) => {
  const other = spawn('sleep', ['90'], { stdio: 'ignore' }), dir = join(t.repo, '.team/seats/dev-a.pending');
  idleTeam(t, `    [ "$3:$4" != dev-a:/clear ] || { mkdir -p '${dir}'; for n in 1 2 3 4 5 6 7 8 9; do : >'${dir}'/100000000000000000$n-${other.pid}-T-10$n; : >'${dir}'/110000000000000000$n-${other.pid}-T-11$n; done; for n in 1 2; do : >'${dir}'/120000000000000000$n-${other.pid}-T-12$n; done; : >"$R/working"; }`);
  try {
    const no = run(['dispatch', 'dev-a', 'T-7', 'do T-7'], FAST); assert.equal(no.code, 1); assert.match(no.err, /20 requests wait for dev-a already/);
    const id = / dev-a T-7 DISPATCH_QUEUED sending id=(\S+) intent=dispatch/.exec(log())?.[1]; assert.ok(id, log());
    assert.ok(log().includes(` dev-a T-7 DISPATCH_FAILED id=${id} intent=ended`), log());
    rmSync(dir, { recursive: true }); rmSync(join(t.root, 'working')); writeFileSync(join(t.root, 'bin/herdr'), readFileSync(join(t.root, 'bin/herdr'), 'utf8').replace('"$3:$4" != dev-a:/clear', '1 = 1'), { mode: 0o755 });
    const again = run(['dispatch', 'dev-a', 'T-7', 'do T-7'], FAST); assert.match(log(), / dev-a T-7 DISPATCH round=/, `the task can be sent again: ${again.err}`);
  } finally { other.kill('SIGKILL'); }
}));

test('one of two stuck requests goes away: the 2 minutes start again for the task behind them (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); const other = spawn('sleep', ['90'], { stdio: 'ignore' }), dir = join(t.repo, '.team/seats/dev-a.pending'), file = (id: string): string => join(dir, `01000000000000000000-${other.pid}-${id}`);
  try {
    mkdirSync(dir, { recursive: true }); for (const id of ['T-5', 'T-6']) writeFileSync(file(id), '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60', SQUAD_QUEUE_TELL: '8' }).code, 0);
    spawnSync('sleep', ['10']); rmSync(file('T-5')); spawnSync('sleep', ['3']); assert.equal(said(t), '', 'the one ahead has just become the first');
    until(() => said(t) !== ''); assert.match(said(t), /T-7 waits for dev-a, which is free, but an earlier request does not move/);
    withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

test('a task that becomes the first one after more than a whole wait: its reminder is counted from then (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'blocked'), ''); const other = spawn('sleep', ['90'], { stdio: 'ignore' });
  try {
    const ahead = join(t.repo, `.team/seats/dev-a.pending/01000000000000000000-${other.pid}-T-6`);
    mkdirSync(join(t.repo, '.team/seats/dev-a.pending'), { recursive: true }); writeFileSync(ahead, '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '8' }).code, 0);
    spawnSync('sleep', ['10']); rmSync(ahead); spawnSync('sleep', ['4']); assert.equal(said(t), '', 'not at once');
    stays(t, log, '(its state: blocked)'); withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));


function jumpingClock(t: Team): { slept: string; env: Record<string, string> } {
  const slept = join(t.root, 'slept'); // the clock of both programs jumps by what stands in this file
  writeFileSync(join(t.root, 'bin/date'), `#!/bin/sh\n[ "$*" = +%s ] && [ -e '${slept}' ] || exec /bin/date "$@"\necho $(($(/bin/date +%s) + $(cat '${slept}')))\n`, { mode: 0o755 });
  writeFileSync(join(t.root, 'clock.mjs'), `import { readFileSync } from 'node:fs'; const now = Date.now; Date.now = () => { let d = 0; try { d = Number(readFileSync('${slept}', 'utf8')); } catch { } return now() + d * 1000; };\n`);
  return { slept, env: { NODE_OPTIONS: `--import=${join(t.root, 'clock.mjs')}` } };
}
test('the machine sleeps while the seat is not listed: the sleep does not count, and the task goes out (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), '');
  const { slept, env } = jumpingClock(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '20', ...env }).code, 0);
  writeFileSync(join(t.root, 'absent'), ''); spawnSync('sleep', ['3']);
  writeFileSync(slept, '28800\n'); spawnSync('sleep', ['4']); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  rmSync(join(t.root, 'absent')); until(() => /T-7 still waits for dev-a after 48\d min/.test(said(t))); assert.match(said(t), /after 48\d min/, 'the clock did jump');
  free(t); sentAfter(t, log);
}));

for (const stuck of [false, true]) test(`the machine sleeps while the 2 minutes run (${stuck ? 'the first request does not move' : 'a busy seat with no open task'}): they start again (061)`, () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); const { slept, env } = jumpingClock(t), other = spawn('sleep', ['90'], { stdio: 'ignore' });
  try {
    if (stuck) { mkdirSync(join(t.repo, '.team/seats/dev-a.pending'), { recursive: true }); writeFileSync(join(t.repo, `.team/seats/dev-a.pending/21000000000000000000-${other.pid}-T-6`), ''); }
    else writeFileSync(join(t.root, 'working'), '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: stuck ? '3' : '90000', SQUAD_QUEUE_TELL: '10', ...env }).code, 0);
    spawnSync('sleep', ['3']); writeFileSync(slept, '28800\n'); spawnSync('sleep', ['4']); assert.equal(said(t), '', 'not at once after the sleep');
    until(() => said(t) !== '', 30); assert.match(said(t), stuck ? /an earlier request does not move/ : /which has no open task but counts as busy/);
    withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

test('the machine sleeps while two tasks wait: the sleep is no waiting time, no reminder comes at the wake (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'blocked'), ''); const { slept, env } = jumpingClock(t);
  for (const id of ['T-7', 'T-8']) assert.equal(run(['dispatch', 'dev-a', id, `do ${id}`], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '12', ...env }).code, 0);
  spawnSync('sleep', ['2']); writeFileSync(slept, '28800\n'); spawnSync('sleep', ['4']); assert.equal(said(t), '', 'not at the wake');
  stays(t, log, '(its state: blocked)'); assert.doesNotMatch(said(t), /T-8/); withdraw(t, log, 'T-8'); withdraw(t, log);
}));

test('the waiter looks less often than each 5 minutes: such a step is no sleep, and a seat that is gone ends the wait (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); const { slept, env } = jumpingClock(t), looks = join(t.root, 'looks');
  writeFileSync(join(t.root, 'bin/sleep'), `#!/bin/sh\n[ "$1" != 400 ] || exec /bin/sleep 1\nexec /bin/sleep "$@"\n`, { mode: 0o755 });
  writeFileSync(join(t.root, 'clock.mjs'), `${readFileSync(join(t.root, 'clock.mjs'), 'utf8')}const later = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...a) => later(f, ms === 400_000 ? 1000 : ms, ...a);\n`);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_QUEUE_POLL: '400', SQUAD_DISPATCH_QUEUE_WAIT: '700', ...env }).code, 0);
  const jump = (k: number): void => { const n = count(looks); writeFileSync(slept, `${400 * k}\n`); until(() => count(looks) > n || / T-7 DISPATCH_LOST/.test(log()), 10); };
  writeFileSync(join(t.root, 'absent'), ''); for (let k = 1; k <= 12 && !/ T-7 DISPATCH_LOST/.test(log()); k++) jump(k); until(() => / T-7 DISPATCH_LOST/.test(log()), 10);
  assert.match(log(), / T-7 DISPATCH_LOST dev-a was gone/); until(() => said(t) !== ''); assert.match(said(t), /T-7 was not sent: dev-a was not there/);
}));

test('20 requests wait for one seat: one more is refused, and it moves no task; a waiter that is gone does not count (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); const other = spawn('sleep', ['90'], { stdio: 'ignore' }), dir = join(t.repo, '.team/seats/dev-a.pending');
  try {
    mkdirSync(dir, { recursive: true }); const file = (n: number, pid: number): string => join(dir, `2${String(n).padStart(19, '0')}-${pid}-T-${100 + n}`);
    for (let n = 1; n <= 19; n++) writeFileSync(file(n, other.pid!), ''); writeFileSync(file(20, 99999999), '');
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60' }).code, 0, 'the 20th'); until(() => readdirSync(dir).length === 21);
    appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-b T-8 DISPATCH round=1\n`);
    const no = run(['dispatch', 'dev-a', 'T-8', 'do T-8', '--reassign'], FAST); assert.equal(no.code, 1); assert.match(no.err, /20 requests wait for dev-a already/);
    assert.doesNotMatch(log(), / T-8 (REASSIGNED|DISPATCH_QUEUED)/); withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

for (const rank of ['0', '3']) test(`19 requests wait and three more come at the same moment, ${rank === '0' ? 'behind' : 'before'} them in the queue: one of them waits, the lead is told of each other one (061)`, () => both((t, _run, log, cmd) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); const other = spawn('sleep', ['90'], { stdio: 'ignore' }), dir = join(t.repo, '.team/seats/dev-a.pending');
  try {
    mkdirSync(dir, { recursive: true }); for (let n = 1; n <= 19; n++) writeFileSync(join(dir, `${rank}1${String(n).padStart(18, '0')}-${other.pid}-T-${100 + n}`), '');
    const ids = ['T-7', 'T-8', 'T-9'], out = join(t.root, 'out');
    spawnSync('sh', ['-c', `${ids.map((id) => `${cmd} dispatch dev-a ${id} "do ${id}" >>'${out}' 2>&1 &`).join(' ')} wait`], { cwd: t.repo, env: { ...t.env, ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60' } });
    spawnSync('sleep', ['4']); const left = ids.filter((id) => readdirSync(dir).some((f) => f.endsWith(`-${id}`))); assert.equal(left.length, 1, readdirSync(dir).join(' '));
    const told = readFileSync(out, 'latin1') + said(t);
    for (const id of ids) if (id !== left[0]) assert.ok(told.includes(`so ${id} was not queued`) || (told.includes(`${id} was not queued for dev-a`) && log().includes(` dev-a ${id} DISPATCH_LOST 20 requests wait already`)), `${told}\n${log()}`);
    withdraw(t, log, left[0]);
  } finally { other.kill('SIGKILL'); }
}));

test('the lead puts the 20th request in front while its waiter still starts: it stays (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); const other = spawn('sleep', ['90'], { stdio: 'ignore' }), dir = join(t.repo, '.team/seats/dev-a.pending');
  try {
    mkdirSync(dir, { recursive: true }); for (let n = 1; n <= 19; n++) writeFileSync(join(dir, `01${String(n).padStart(18, '0')}-${other.pid}-T-${100 + n}`), '');
    writeFileSync(join(t.root, 'bin/sleep'), '#!/bin/sh\n[ "$1" != 1 ] || exec /bin/sleep 4\nexec /bin/sleep "$@"\n', { mode: 0o755 }); // bash: time enough for the move
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60' }).code, 0); until(() => readdirSync(dir).length === 20);
    assert.equal(run(['queue', 'dev-a', 'first', 'T-7']).code, 0);
    spawnSync('sleep', ['5']); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/); assert.equal(readdirSync(dir).length, 20);
    withdraw(t, log);
  } finally { other.kill('SIGKILL'); }
}));

test('a free seat whose task is just being sent by another dispatch: it is sent after that one (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), '');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '6' }).code, 0);
  const other = spawn('sleep', ['60'], { stdio: 'ignore' });
  try { // 4294967295: the start of a process that is not known, so its number decides
    appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-7 DISPATCH_QUEUED sending id=${other.pid}-4294967295 intent=dispatch\n`); free(t);
    stays(t, log, '(its state: idle)'); assert.equal(typed(t), '');
  } finally { process.kill(other.pid!, 'SIGKILL'); }
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-7 DISPATCH_FAILED id=${other.pid}-4294967295 intent=ended\n`);
  sentAfter(t, log);
}));

for (const line of ['which has no open task', 'still waits']) test(`the lead cannot be reached: "${line}" is not kept for later, when it can be false; it goes out once, soon after it can be (061)`, () => both((t, run, log) => {
  idleTeam(t, `    [ "$3" != lead ] || [ ! -e "$R/deaf" ] || exit 1\n${TELL_LEAD}`); writeFileSync(join(t.root, 'working'), ''); writeFileSync(join(t.root, 'deaf'), '');
  if (line === 'still waits') openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: line === 'still waits' ? '15' : '60', SQUAD_QUEUE_TELL: '2' }).code, 0);
  spawnSync('sleep', [line === 'still waits' ? '18' : '6']); assert.equal(said(t), '');
  rmSync(join(t.root, 'deaf')); until(() => said(t) !== '', 6); assert.ok(said(t).includes(line), 'told while it is true');
  spawnSync('sleep', ['3']); assert.equal(said(t).split(line).length, 2, 'once');
  withdraw(t, log);
}));

test('a reminder that could not be sent names what is true when it goes out (061)', () => both((t, run, log) => {
  idleTeam(t, `    [ "$3" != lead ] || [ ! -e "$R/deaf" ] || exit 1\n${TELL_LEAD}`); writeFileSync(join(t.root, 'working'), ''); writeFileSync(join(t.root, 'deaf'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '3', SQUAD_QUEUE_TELL: '60' }).code, 0);
  spawnSync('sleep', ['5']); appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DONE\n`); spawnSync('sleep', ['2']);
  rmSync(join(t.root, 'deaf')); stays(t, log, '(its state: working)'); assert.ok(!said(t).includes(WORKS));
  withdraw(t, log);
}));

for (const garbled of [false, true]) test(`a herdr that ${garbled ? 'answers with no list' : 'fails'} now and then does not put off the line about a busy seat with no open task (061)`, () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); if (garbled) writeFileSync(join(t.root, 'garbled'), ''); writeFileSync(join(t.root, 'working'), '');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60', SQUAD_QUEUE_TELL: '12' }).code, 0);
  writeFileSync(join(t.root, 'onein3'), '');
  until(() => /T-7 waits for dev-a, which has no open task/.test(said(t)), 30); assert.ok(count(join(t.root, 'failed')) >= 2, 'herdr failed meanwhile');
  assert.match(said(t), /T-7 waits for dev-a, which has no open task but counts as busy/);
  rmSync(join(t.root, 'onein3')); rmSync(join(t.root, 'failnow'), { force: true });
  withdraw(t, log);
}));

test('the time at a usage limit does not count toward the reminder (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); mkdirSync(join(t.repo, '.team/seats'), { recursive: true });
  const limit = join(t.repo, '.team/seats/dev-a.limit'); writeFileSync(limit, `${Math.floor(Date.now() / 1000)} -\n`);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '5' }).code, 0);
  spawnSync('sleep', ['11']); assert.equal(said(t), '', 'the lead knows of the limit');
  openTask(t); writeFileSync(join(t.root, 'working'), ''); rmSync(limit);
  stays(t, log, WORKS); withdraw(t, log);
}));

test('a task that the lead withdraws just before its reminder is due: no line says that it still waits (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '7', SQUAD_QUEUE_POLL: '8' }).code, 0);
  until(() => count(join(t.root, 'looks')) >= 2); // the dispatch looks once, then its waiter
  withdraw(t, log); // seen at the waiter's second look, when its reminder is due
  spawnSync('sleep', ['1']); assert.doesNotMatch(said(t), /still waits/);
}));

test('a seat that reaches its usage limit while a task waits: the task stays and goes out after the limit (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '3', SQUAD_QUEUE_POLL: '4' }).code, 0);
  until(() => /T-7 still waits/.test(said(t))); // the poll is longer than the wait: each look is at the end of one
  const limit = join(t.repo, '.team/seats/dev-a.limit'), looks = join(t.root, 'looks');
  writeFileSync(limit, `${Math.floor(Date.now() / 1000)} -\n`); free(t);
  const n = count(looks); until(() => count(looks) >= n + 4 || / T-7 DISPATCH_LOST/.test(log()));
  assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/); assert.equal(typed(t), '');
  rmSync(limit, { force: true });
  sentAfter(t, log);
}));

test('a task whose seat is idle while background work of its open task runs stays (061)', () => both((t, run, log) => {
  idleTeam(t, `    [ "$3" != lead ] || printf '%s\\n' "$4" >>"$R/lead"`);
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DISPATCH round=1\n`);
  mkdirSync(join(t.repo, '.team/seats'), { recursive: true });
  const bg = join(t.repo, '.team/seats/dev-a.background'); writeFileSync(bg, `1 ${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '3' }).code, 0);
  const lead = (): string => (existsSync(join(t.root, 'lead')) ? readFileSync(join(t.root, 'lead'), 'latin1') : '');
  for (const end = Date.now() + 20_000; !/T-7 still waits/.test(lead()) && !/ T-7 DISPATCH_LOST/.test(log()) && Date.now() < end;) spawnSync('sleep', ['0.2']);
  assert.match(lead(), /T-7 still waits for dev-a after \d+ min \(background work of its open task\)\. It stays in the queue/);
  assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  rmSync(bg, { force: true });
  sentAfter(t, log);
}));

test('two tasks wait for one seat: the second stays while the first is sent (061)', () => both((t, run, log) => {
  idleTeam(t, ''); writeFileSync(join(t.root, 'working'), '');
  // sending the first takes 9 s and more, so the second one's 8 s end in it
  for (const id of ['T-7', 'T-8']) assert.equal(run(['dispatch', 'dev-a', id, `do ${id}`], { ...FAST, SQUAD_DISPATCH_WAIT: '9', SQUAD_DISPATCH_QUEUE_WAIT: '8' }).code, 0);
  rmSync(join(t.root, 'working'));
  until(() => / dev-a T-8 DISPATCH_(NOT_STARTED|FAILED|LOST) /.test(log()), 60);
  assert.match(typed(t), /do T-7[^]*do T-8/, log());
  const at = (re: RegExp): number => Date.parse(log().split('\n').find((l) => re.test(l))!.slice(0, 19).replace(' ', 'T'));
  assert.ok(at(/ T-7 DISPATCH_NOT_STARTED/) - at(/ T-8 DISPATCH_QUEUED/) >= 8000, log());
}));

// the stand-in shows no running turn: the delivery ends as not started, and its waiter with it; a line with id= is an attempt, not the end
function sentAfter(t: Team, log: () => string): void {
  for (const end = Date.now() + 40_000; !/ dev-a T-7 DISPATCH_(NOT_STARTED|FAILED|LOST) (?!id=)/.test(log()) && Date.now() < end;) spawnSync('sleep', ['0.2']);
  spawnSync('sleep', ['1']);
  assert.match(typed(t), /do T-7/, `the task was sent after the wait: ${log()}`);
}

test('a task whose seat waits for the lane stays, and the lead gets one reminder for each wait (061)', () => both((t, run, log) => {
  idleTeam(t, `    [ "$3" != lead ] || printf '%s\\n' "$4" >>"$R/lead"`);
  const heavy = join(t.root, 'heavy'), place = join(heavy, `queue/000000000001-${process.pid}-dev-a@repo`);
  mkdirSync(join(heavy, 'queue'), { recursive: true }); writeFileSync(place, `060 ${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_HEAVY_DIR: heavy, SQUAD_DISPATCH_QUEUE_WAIT: '8', SQUAD_QUEUE_TELL: '1' }).code, 0);
  const told = (): string[] => (existsSync(join(t.root, 'lead')) ? readFileSync(join(t.root, 'lead'), 'latin1') : '').split('\n').filter((l) => l.includes('T-7 still waits for dev-a'));
  for (const end = Date.now() + 30_000; told().length === 0 && Date.now() < end;) spawnSync('sleep', ['0.2']);
  spawnSync('sleep', ['3']); // some looks later
  const lines = told();
  assert.equal(lines.length, 1, lines.join(' | '));
  until(() => told().length >= 2); spawnSync('sleep', ['3']);
  assert.equal(told().length, 2, 'the second wait has its own reminder'); assert.match(lines[0]!, /\(it waits in the heavy queue\)\. It stays in the queue/);
  assert.doesNotMatch(log(), /T-7 DISPATCH_LOST/);
  assert.doesNotMatch(said(t), /has no open task/, 'a place in the lane is a reason');
  rmSync(place, { force: true });
  sentAfter(t, log);
}));
