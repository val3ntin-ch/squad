// Defects that both programs had (review of the merged state, 22 Dec 2026): bash's squad and squad-ts refuse or say the same.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
R='${t.root}'; L='${t.repo}/.team/seats/dev-a.dispatching'
if [ "$1 $2" = "agent list" ]; then
  # freeonce: idle for one look, then blocked. down: no answer. onein3: two answers, then a failure (the line to the lead takes a look of its own). lastlook: one answer, then none
  if [ -e "$R/down" ] || [ -e "$R/failnow" ] || [ -e "$R/lastdone" ]; then rm -f "$R/failnow"; echo x >>"$R/failed"; exit 1; fi
  [ ! -e "$R/lastlook" ] || : >"$R/lastdone"
  echo x >>"$R/looks"
  [ ! -e "$R/onein3" ] || [ $(($(wc -l <"$R/looks") % 2)) = 1 ] || : >"$R/failnow"
  # third: the third look fails (its first line is fail), or shows the seat at work, once
  if [ -e "$R/third" ]; then echo x >>"$R/third"; if [ "$(wc -l <"$R/third")" -ge 4 ]; then
    if grep -q fail "$R/third"; then rm -f "$R/third"; exit 1; fi; rm -f "$R/third"; echo '${agents('working')}'; exit 0; fi; fi
  # steal: from its second look on, another dispatch sends to the seat; it ends at the fifth
  if [ -e "$R/steal" ]; then echo x >>"$R/steal"; case "$(wc -l <"$R/steal")" in *2) ln -s ${process.pid} "$L" ;; *5) rm -f "$L" "$R/steal" ;; esac; fi
fi
case "$1 $2" in
  "agent list") if [ -e "$R/freeonce" ]; then mv "$R/freeonce" "$R/blocked"; echo '${agents('idle')}'; elif [ -e "$R/blocked" ]; then echo '${agents('blocked')}'; elif [ -e "$R/absent" ]; then echo '${agents('x').replaceAll('dev-a', 'dev-z')}'; elif [ -e "$R/working" ]; then echo '${agents('working')}'; else echo '${agents('idle')}'; fi ;;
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
const withdraw = (t: Team, log: () => string): void => { // its waiter ends
  appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-7 WITHDRAWN\n`);
  until(() => / T-7 DISPATCH_DROPPED/.test(log())); assert.match(log(), / T-7 DISPATCH_DROPPED/);
};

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
  const ends = [/ dev-a T-7 DISPATCH(_LOST still busy.*|) /, / tester CANDIDATE-1 DISPATCH_(FAILED|LOST|NOT_STARTED)/];
  for (const end = Date.now() + 40_000; !ends.every((e) => e.test(log())) && Date.now() < end;) spawnSync('sleep', ['0.2']);
  spawnSync('sleep', ['1']);
  assert.equal(typed(t), '', 'T-1 waits before T-7'); assert.match(log(), / dev-a T-7 DISPATCH_LOST still busy/);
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
test('a task waits for a seat with no open task that counts as busy: the lead is told once; a seat at work on its task is left alone', () => both((t, run, log) => {
  const told = (): string[] => (existsSync(join(t.root, 'lead')) ? readFileSync(join(t.root, 'lead'), 'latin1').split('\n').filter((l) => l !== '') : []);
  const wait = (id: string, till: RegExp, tell = '2'): void => {
    assert.equal(run(['dispatch', 'dev-a', id, `do ${id}`], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '6', SQUAD_QUEUE_TELL: tell }).code, 0);
    for (const end = Date.now() + 40_000; !till.test(log() + told().join('\n')) && Date.now() < end;) spawnSync('sleep', ['0.2']);
    assert.match(log() + told().join('\n'), till);
    spawnSync('sleep', ['1']);
  };
  idleTeam(t, `    [ "$3" != lead ] || printf '%s\\n' "$4" >>"$R/lead"`); writeFileSync(join(t.root, 'working'), '');
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-6 DISPATCH round=1\n${D} dev-a T-6 DONE\n${D} dev-a T-6 DONE\n`); // reported twice: no open task
  wait('T-9', / dev-a T-9 DISPATCH_LOST still busy/, '30');
  assert.deepEqual(told().filter((l) => l.includes('has no open task')), [], 'not before its time');
  wait('T-7', / dev-a T-7 DISPATCH_LOST still busy/);
  const first = told().filter((l) => l.includes('has no open task'));
  assert.equal(first.length, 1, told().join(' | ')); assert.match(first[0]!, /T-7 waits for dev-a, which has no open task but counts as busy/);
  rmSync(join(t.root, 'lead'), { force: true });
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DISPATCH round=1\n`);
  wait('T-8', /T-8 still waits for dev-a after \d+ min \(it works on its open task\)\. It stays in the queue/);
  assert.doesNotMatch(log(), / T-8 DISPATCH_LOST/);
  appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-8 WITHDRAWN\n`); // its waiter ends
  for (const end = Date.now() + 20_000; !/ T-8 DISPATCH_DROPPED/.test(log()) && Date.now() < end;) spawnSync('sleep', ['0.2']);
  assert.deepEqual(told().filter((l) => l.includes('has no open task')), []);
  assert.doesNotMatch(log(), / dev-a T-[78] DISPATCH round/);
  return first;
}));

test('a task whose seat is in a run is not dropped at the end of its wait: the lead gets a reminder (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  mkdirSync(join(t.repo, '.team/seats'), { recursive: true });
  const beat = join(t.repo, '.team/seats/dev-a.heartbeat');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '3', SQUAD_QUEUE_TELL: '1' }).code, 0);
  writeFileSync(beat, `${Math.floor(Date.now() / 1000)}\n`); free(t); // the run goes on after its task is reported
  until(() => /T-7 still waits for dev-a after \d+ min \(its heavy run\)/.test(said(t)) || / T-7 DISPATCH_LOST/.test(log()));
  assert.match(said(t), /T-7 still waits for dev-a after \d+ min \(its heavy run\)\. It stays in the queue/);
  assert.doesNotMatch(log(), /T-7 DISPATCH_LOST/);
  assert.doesNotMatch(said(t), /has no open task/, 'a run is a reason');
  rmSync(beat, { force: true }); // the run has ended: the task goes out
  sentAfter(t, log);
}));

test('herdr does not answer when the wait of a task ends: the task waits on, and the lead is told when herdr answers again (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '12', SQUAD_QUEUE_POLL: '2' }).code, 0);
  writeFileSync(join(t.root, 'down'), '');
  spawnSync('sleep', ['16']); // past its 12 s, before the end of one more wait
  assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/); assert.doesNotMatch(said(t), /still waits/, 'nothing is said about a seat that nobody sees');
  rmSync(join(t.root, 'down'));
  until(() => /T-7 still waits/.test(said(t)) || / T-7 DISPATCH_LOST/.test(log()));
  assert.match(said(t), /T-7 still waits for dev-a after \d+ min \(it works on its open task\)\. It stays in the queue/);
  withdraw(t, log);
}));

// seconds from the DISPATCH_QUEUED to the DISPATCH_LOST of a task
const waited = (log: string, id: string): number => {
  const at = (e: string): number => Date.parse(new RegExp(`^(.{19}) dev-a ${id} ${e} `, 'm').exec(log)![1]!.replace(' ', 'T'));
  return (at('DISPATCH_LOST') - at('DISPATCH_QUEUED')) / 1000;
};

test('herdr never answers again: a task waits one more time, then it is reported as lost (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '4' }).code, 0);
  writeFileSync(join(t.root, 'down'), '');
  until(() => / T-7 DISPATCH_LOST/.test(log()));
  assert.match(log(), / T-7 DISPATCH_LOST still busy after/); assert.ok(waited(log(), 'T-7') >= 7, log()); // two waits of 4 s, in whole seconds
}));

test('a task behind another one that waits on: one more wait, then it is reported as lost (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'blocked'), '');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60' }).code, 0);
  assert.equal(run(['dispatch', 'dev-a', 'T-8', 'do T-8'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '4' }).code, 0);
  until(() => / T-8 DISPATCH_LOST/.test(log()));
  assert.match(log(), / T-8 DISPATCH_LOST still busy after \d+ min in the queue \(blocked\)/); assert.ok(waited(log(), 'T-8') >= 7, log());
  assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  withdraw(t, log);
}));

test('a seat whose run ends and that then shows a question: the lost task names the question (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), '');
  mkdirSync(join(t.repo, '.team/seats'), { recursive: true });
  const beat = join(t.repo, '.team/seats/dev-a.heartbeat'); writeFileSync(beat, `${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '5', SQUAD_QUEUE_POLL: '7' }).code, 0);
  until(() => count(join(t.root, 'looks')) >= 2); // the dispatch itself looks once, then its waiter: the next look is 7 s later
  writeFileSync(join(t.root, 'blocked'), ''); rmSync(beat);
  until(() => / T-7 DISPATCH_LOST/.test(log()));
  assert.match(log(), / T-7 DISPATCH_LOST still busy after \d+ min in the queue \(blocked\)/);
}));

// absent: herdr answers, but does not list the seat (it starts again)
for (const [state, name] of [['blocked', 'blocked'], ['absent', 'off']] as const) {
  test(`a seat with an open task that is ${state} just when the wait of a task ends: one more wait, and the task goes out (061)`, () => both((t, run, log) => {
    idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '10' }).code, 0);
    writeFileSync(join(t.root, state), ''); // squad dispatch refuses a seat that is not there, so it goes after that
    spawnSync('sleep', ['13']); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/); // past its 10 s, before the end of one more wait
    rmSync(join(t.root, state)); free(t);
    sentAfter(t, log);
  }));
  test(`a seat with an open task that stays ${state}: one more wait, then the task is reported as lost (061)`, () => both((t, run, log) => {
    idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
    assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '4' }).code, 0);
    writeFileSync(join(t.root, state), ''); // squad dispatch refuses a seat that is not there, so it goes after that
    until(() => / T-7 DISPATCH_LOST/.test(log()));
    assert.match(log(), new RegExp(` T-7 DISPATCH_LOST still busy after \\d+ min in the queue \\(${name}\\)`)); assert.ok(waited(log(), 'T-7') >= 7, log());
  }));
}

test('a free seat whose task is just being sent by another dispatch when the wait ends: it is sent after that one (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), '');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '10' }).code, 0);
  const other = spawn('sleep', ['60'], { stdio: 'ignore' });
  try { // 4294967295: the start of a process that is not known, so its number decides
    appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-7 DISPATCH_QUEUED sending id=${other.pid}-4294967295 intent=dispatch\n`); free(t);
    spawnSync('sleep', ['15']); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  } finally { process.kill(other.pid!, 'SIGKILL'); }
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-7 DISPATCH_FAILED id=${other.pid}-4294967295 intent=ended\n`);
  sentAfter(t, log);
}));

for (const then of ['free', 'blocked']) test(`a delivery that is put off each time to a seat that is ${then}: one more wait, then the task is reported as lost (061)`, () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), '');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '8', SQUAD_QUEUE_POLL: '6', SQUAD_QUEUE_TELL: '0' }).code, 0);
  const looks = join(t.root, 'looks'), other = spawn('sleep', ['60'], { stdio: 'ignore' }); // another dispatch of the task, for the whole test
  try {
    until(() => count(looks) >= 2);
    appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-7 DISPATCH_QUEUED sending id=${other.pid}-4294967295 intent=dispatch\n`); rmSync(join(t.root, 'working'));
    const n = count(looks); until(() => count(looks) >= n + 2); spawnSync('sleep', ['2']); // its first look at the free seat, 6 s in: put off
    if (then === 'blocked') writeFileSync(join(t.root, 'blocked'), '');
    until(() => / T-7 DISPATCH_LOST/.test(log()));
    assert.match(log(), / T-7 DISPATCH_LOST still busy after/); const w = waited(log(), 'T-7');
    assert.ok(w >= 15 && w <= 32, `${w} s: two waits, not one and not for ever`); assert.equal(typed(t), '');
  } finally { process.kill(other.pid!, 'SIGKILL'); }
}));

test('a seat reports its task just before the wait of the next one ends, and is still in that turn: the next one goes out (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '9' }).code, 0);
  until(() => /T-7 still waits/.test(said(t))); spawnSync('sleep', ['7']); // the new wait ends in 2 s
  appendFileSync(join(t.repo, '.team/events.log'), `${D} dev-a T-5 DONE\n`);
  spawnSync('sleep', ['5']); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  rmSync(join(t.root, 'working'));
  sentAfter(t, log);
}));

for (const line of ['which has no open task', 'still waits']) test(`the lead cannot be reached: "${line}" is not kept for later, when it can be false (061)`, () => both((t, run, log) => {
  idleTeam(t, `    [ "$3" != lead ] || [ ! -e "$R/deaf" ] || exit 1\n${TELL_LEAD}`); writeFileSync(join(t.root, 'working'), ''); writeFileSync(join(t.root, 'deaf'), '');
  if (line === 'still waits') openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: line === 'still waits' ? '3' : '60', SQUAD_QUEUE_TELL: '2' }).code, 0);
  if (line !== 'still waits') assert.equal(run(['dispatch', 'dev-a', 'T-8', 'do T-8'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60', SQUAD_QUEUE_TELL: '1' }).code, 0); // behind it: only the first one tells
  spawnSync('sleep', ['7']); assert.equal(said(t), ''); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  rmSync(join(t.root, 'deaf')); until(() => said(t).includes(line)); assert.ok(said(t).includes(line), 'told while it is true');
  if (line !== 'still waits') { spawnSync('sleep', ['3']); appendFileSync(join(t.repo, '.team/events.log'), `${D} lead T-8 WITHDRAWN\n`); until(() => / T-8 DISPATCH_DROPPED/.test(log())); assert.doesNotMatch(said(t), /T-8 waits for/); }
  withdraw(t, log);
}));

test('the lead cannot be told when the wait ends: the reminder goes out soon after it can be, once, not a whole wait later (061)', () => both((t, run, log) => {
  idleTeam(t, `    [ "$3" != lead ] || [ ! -e "$R/deaf" ] || exit 1\n${TELL_LEAD}`); writeFileSync(join(t.root, 'working'), ''); writeFileSync(join(t.root, 'deaf'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '15' }).code, 0);
  spawnSync('sleep', ['18']); assert.equal(said(t), ''); // the second wait ends at 30
  rmSync(join(t.root, 'deaf')); until(() => said(t) !== '', 6); assert.match(said(t), /^\[squad\] T-7 still waits for dev-a after 0 min \(it works on its open task\)/);
  spawnSync('sleep', ['3']); assert.equal(said(t).split('still waits').length, 2, 'once');
  withdraw(t, log);
}));

test('a seat is free at the end of the wait, and another dispatch takes the last look and ends with nothing sent: the task goes out (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '12', SQUAD_QUEUE_POLL: '3' }).code, 0);
  until(() => /T-7 still waits/.test(said(t))); spawnSync('sleep', ['1']);
  const n = count(join(t.root, 'looks')); until(() => count(join(t.root, 'looks')) >= n + 3); // the next look is at the end of the new wait
  writeFileSync(join(t.root, 'steal'), ''); free(t);
  sentAfter(t, log); assert.ok(!existsSync(join(t.root, 'steal')), 'the other dispatch came and went');
}));

test('a seat is free for one look at the end of the wait, then shows a dialog for one more wait: the task still gets its last look (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '9', SQUAD_QUEUE_POLL: '5' }).code, 0);
  until(() => /T-7 still waits/.test(said(t))); spawnSync('sleep', ['1']);
  const looks = join(t.root, 'looks'), n = count(looks); until(() => count(looks) >= n + 1); // the next look is at the end of the new wait
  writeFileSync(join(t.root, 'freeonce'), ''); rmSync(join(t.root, 'working')); // its open task stays open
  until(() => count(looks) >= n + 5 || / T-7 DISPATCH_LOST/.test(log())); // two polls of two looks each: the next poll is past the one more wait
  assert.ok(existsSync(join(t.root, 'blocked'))); rmSync(join(t.root, 'blocked'));
  sentAfter(t, log);
}));

for (const third of ['fail', 'working']) test(`a seat is free at the end of the wait, and the look just before the delivery ${third === 'fail' ? 'fails' : 'shows it at work'} once: the task goes out at the next look (061)`, () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '12', SQUAD_QUEUE_POLL: '3' }).code, 0);
  until(() => /T-7 still waits/.test(said(t))); spawnSync('sleep', ['1']);
  const n = count(join(t.root, 'looks')); until(() => count(join(t.root, 'looks')) >= n + 3); // the next look is at the end of the new wait
  writeFileSync(join(t.root, 'third'), `${third}\n`); free(t);
  sentAfter(t, log); assert.ok(!existsSync(join(t.root, 'third')), 'the third look came'); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
}));

test('herdr stops answering just when a seat is free at the end of the wait: the task goes out when it answers again (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '12', SQUAD_QUEUE_POLL: '3' }).code, 0);
  until(() => /T-7 still waits/.test(said(t))); spawnSync('sleep', ['1']);
  const n = count(join(t.root, 'looks')); until(() => count(join(t.root, 'looks')) >= n + 3); // the next look is at the end of the new wait
  writeFileSync(join(t.root, 'lastlook'), ''); free(t);
  until(() => count(join(t.root, 'failed')) >= 1 || / T-7 DISPATCH_LOST/.test(log()));
  until(() => count(join(t.root, 'failed')) >= 2 || / T-7 DISPATCH_LOST/.test(log()));
  spawnSync('sleep', ['1']); assert.doesNotMatch(log(), / T-7 DISPATCH_LOST/);
  rmSync(join(t.root, 'lastlook'), { force: true }); rmSync(join(t.root, 'lastdone'), { force: true });
  sentAfter(t, log);
}));

test('a herdr that fails now and then does not put off the line about a busy seat with no open task (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), '');
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '60', SQUAD_QUEUE_TELL: '4' }).code, 0);
  writeFileSync(join(t.root, 'onein3'), '');
  until(() => /T-7 waits for dev-a, which has no open task/.test(said(t)), 20);
  assert.ok(count(join(t.root, 'failed')) >= 2); assert.match(said(t), /T-7 waits for dev-a, which has no open task but counts as busy/);
  rmSync(join(t.root, 'onein3')); rmSync(join(t.root, 'failnow'), { force: true });
  withdraw(t, log);
}));

test('a task that the lead withdraws just before its wait ends: no line says that it still waits (061)', () => both((t, run, log) => {
  idleTeam(t, TELL_LEAD); writeFileSync(join(t.root, 'working'), ''); openTask(t);
  assert.equal(run(['dispatch', 'dev-a', 'T-7', 'do T-7'], { ...FAST, SQUAD_DISPATCH_QUEUE_WAIT: '7', SQUAD_QUEUE_POLL: '8' }).code, 0);
  withdraw(t, log); // seen at the second look, which is past the end of the wait
  spawnSync('sleep', ['1']); assert.doesNotMatch(said(t), /still waits/);
}));

test('a seat that reaches its usage limit when the wait of a task ends: the task stays and goes out after the limit (061)', () => both((t, run, log) => {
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

test('two tasks wait for one seat: the wait of the second ends while the first is sent, and it is not dropped (061)', () => both((t, run, log) => {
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
