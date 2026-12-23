// The kill test of ticket 048c: `squad-ts merge` killed with -9 at each of its steps. A stand-in in front of git counts
// the merge's git calls and kills the merge at call K, for K = 1, 2, ... until a merge ends by itself. Each kill falls at
// a step: the checks, the dry run, after the intent (before the branch moves), after the branch moved (before the
// worktree's files follow), before the lines. Then the watch's repair (`squad-ts _repair`) runs once.
// Pass, for every K: no merge intent is left open, and either the team branch is at the candidate with one MERGE of
// each task and one CANDIDATE_MERGED, or it did not move, nothing is logged as merged, and a new `squad merge` works.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TS, sh, team as bashTeam, tsTeam } from './mergeteam.ts';

const team = () => tsTeam(bashTeam());

const keptLines = (t: { repo: string }) => { const d = join(t.repo, '.team/observer/.lead-lines'); return existsSync(d) ? readdirSync(d).map((f) => readFileSync(join(d, f), 'latin1')).join('') : ''; };
const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'latin1' }).stdout.trim();

test('merge: kill -9 at each step, then the repair', () => {
  const rows: string[] = [];
  let k = 1, ended = false;
  for (; k < 40; k++) {
    const t = team();
    try {
      // the stand-in: the fixture is built; from here every git call of the merge is counted
      writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh
n=$(( $(cat "${t.root}/calls" 2>/dev/null || echo 0) + 1 )); echo "$n" >"${t.root}/calls"
if [ "$n" = "${k}" ]; then echo "killed at call ${k}: git $*" >>"${t.root}/killed"; kill -9 "$PPID"; exit 1; fi
exec "${realGit}" "$@"
`);
      chmodSync(join(t.root, 'bin/git'), 0o755);
      const r = spawnSync('node', [TS, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
      const killed = existsSync(join(t.root, 'killed'));
      rmSync(join(t.root, 'bin/git'));
      const rep = spawnSync('node', [TS, '_repair'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
      assert.equal(rep.status, 0, `K=${k} repair: ${rep.stderr}`);
      const log = readFileSync(join(t.repo, '.team/events.log'), 'latin1');
      const count = (re: RegExp) => (log.match(re) ?? []).length;
      const ids = [...log.matchAll(/ MERGE_INTENT id=(\S+)/g)].map((m) => m[1]);
      const open = ids.filter((id) => !new RegExp(`(CANDIDATE_MERGED|MERGE_INTENT_ENDED) .*id=${id}( |$)`, 'm').test(log)).length;
      const sha = /^sha=(.*)$/m.exec(readFileSync(join(t.repo, '.team/candidates/CANDIDATE-1'), 'latin1'))![1];
      const at = sh(t.repo, t.env, 'git', 'rev-parse', 'team/integration');
      const merged = count(/ lead T-1 MERGE /g) === 1 && count(/ lead T-2 MERGE /g) === 1 && count(/ CANDIDATE_MERGED /g) === 1;
      const none = count(/ MERGE /g) === 0 && count(/ CANDIDATE_MERGED /g) === 0;
      const files = readdirSync(t.I).filter((f) => f.endsWith('.txt')).sort().join(',');
      let again = '';
      if (at !== sha) { // nothing moved: a new merge works
        const a = spawnSync('node', [TS, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
        again = a.status === 0 ? 'merged again' : `merge again failed: ${a.stderr}`;
      }
      const told = keptLines(t) !== '';
      const killedAt = killed ? readFileSync(join(t.root, 'killed'), 'latin1').trim() : '(not killed)';
      rows.push(`K=${k} ${killedAt} exit=${r.status} open=${open} at=${at === sha ? 'candidate' : 'base'} files=${files} ${merged ? 'merged' : none ? 'none' : 'PARTIAL'} ${again}${at !== sha && killed && ids.length > 0 && !told ? ' lead NOT told' : ''}`);
      assert.equal(open, 0, rows.at(-1));
      if (at === sha) {
        assert.ok(merged, rows.at(-1));
        assert.equal(files, 'T-1.txt,T-2.txt,a.txt', rows.at(-1));
      } else {
        assert.ok(none, rows.at(-1));
        assert.equal(again, 'merged again', rows.at(-1));
        if (killed && ids.length > 0) assert.ok(told, rows.at(-1));
      }
      if (!killed) { assert.equal(r.status, 0, `the merge with no kill: ${r.stderr}`); ended = true; break; }
    } finally { rmSync(t.root, { recursive: true, force: true }); }
  }
  console.log(rows.join('\n'));
  console.log(`kill points=${k - 1}`);
  assert.ok(ended, 'the sweep ended with a merge that was not killed');
  assert.ok(k > 5, 'the merge has more than 5 git calls');
});

test('merge: killed after the branch moved, the branch moves on before the repair: still merged', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh
case "$*" in *" read-tree -m -u "*) kill -9 "$PPID"; exit 1 ;; esac
exec "${realGit}" "$@"
`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    spawnSync('node', [TS, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
    rmSync(join(t.root, 'bin/git'));
    sh(t.I, t.env, 'git', 'read-tree', '-m', '-u', sh(t.repo, t.env, 'git', 'rev-parse', 'team/integration~0^1'), 'HEAD'); // the files follow by hand
    sh(t.I, t.env, 'git', 'commit', '-q', '--allow-empty', '-m', 'a later commit on the team branch');
    const rep = spawnSync('node', [TS, '_repair'], { cwd: t.repo, env: t.env, encoding: 'latin1' });
    assert.equal(rep.status, 0, rep.stderr);
    const log = readFileSync(join(t.repo, '.team/events.log'), 'latin1');
    assert.match(log, / lead T-1 MERGE \S+ repaired=1\n/);
    assert.match(log, / lead T-2 MERGE \S+ repaired=1\n/);
    assert.match(log, / lead CANDIDATE-1 CANDIDATE_MERGED \S+ id=\S+ repaired=1\n/);
    assert.doesNotMatch(log, /MERGE_INTENT_ENDED/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

const logOf = (t: { repo: string }) => readFileSync(join(t.repo, '.team/events.log'), 'latin1');
const shaOf = (t: { repo: string }) => /^sha=(.*)$/m.exec(readFileSync(join(t.repo, '.team/candidates/CANDIDATE-1'), 'latin1'))![1]!;
const node = (t: { repo: string; env: NodeJS.ProcessEnv }, ...a: string[]) => spawnSync('node', [TS, ...a], { cwd: t.repo, env: t.env, encoding: 'latin1' });
const kept = (t: { repo: string }) => { const d = join(t.repo, '.team/observer/.lead-lines'); return existsSync(d) ? readdirSync(d).map((f) => readFileSync(join(d, f), 'latin1')).join('') : ''; };
const until = (p: () => boolean, ms = 20_000) => { const end = Date.now() + ms; while (!p()) { if (Date.now() > end) throw new Error('timed out'); spawnSync('sleep', ['0.1']); } };

test('merge: git paused at its prepare, the merge killed, the repair runs, git goes on: the log matches the branch', () => {
  const t = team();
  try {
    // the stand-in runs the real update-ref; at its "prepare: ok" it stops git, kills the merge, and waits for "release"
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/bash
case "$*" in *"update-ref --stdin"*) ;; *) exec "${realGit}" "$@" ;; esac
trap '' PIPE
parent=$PPID; fifo="${t.root}/gitout"; mkfifo "$fifo"
"${realGit}" "$@" 0<&0 >"$fifo" & g=$!
while IFS= read -r l; do
  if [ "$l" = "prepare: ok" ]; then kill -STOP $g; kill -9 $parent; : >"${t.root}/paused"; until [ -e "${t.root}/release" ] || [ ! -d "${t.root}" ]; do sleep 0.1; done; kill -CONT $g; fi
  printf '%s\\n' "$l" 2>/dev/null
done <"$fifo"
wait $g; : >"${t.root}/gitdone"
`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    // no pipe for its output: the stopped git's stand-in still holds it, and spawnSync would wait for it
    spawnSync('node', [TS, 'merge', 'CANDIDATE-1'], { cwd: t.repo, env: t.env, stdio: 'ignore' });
    until(() => existsSync(join(t.root, 'paused')));
    rmSync(join(t.root, 'bin/git'));
    assert.equal(node(t, '_repair').status, 0);
    writeFileSync(join(t.root, 'release'), '');
    until(() => existsSync(join(t.root, 'gitdone')));
    assert.equal(node(t, '_repair').status, 0);
    const log = logOf(t);
    const at = sh(t.repo, t.env, 'git', 'rev-parse', 'team/integration');
    if (at === shaOf(t)) assert.match(log, / lead T-1 MERGE /, 'the branch moved: its merge is logged');
    else {
      assert.doesNotMatch(log, / MERGE /, 'the branch did not move: nothing is logged as merged');
      assert.match(log, / MERGE_INTENT_ENDED id=/);
    }
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: killed at the branch move, merged again by the lead, then the repair: one MERGE of each task', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"update-ref --stdin"*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    assert.equal(node(t, 'merge', 'CANDIDATE-1').status, 0);
    assert.equal(node(t, '_repair').status, 0);
    const log = logOf(t);
    assert.equal((log.match(/ lead T-1 MERGE /g) ?? []).length, 1, log);
    assert.equal((log.match(/ lead T-2 MERGE /g) ?? []).length, 1, log);
    assert.doesNotMatch(log, /ILLEGAL_TRANSITION/);
    assert.doesNotMatch(log, /repaired=1/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: git refuses the branch move: refused, the intent ends, no lock is left', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"update-ref --stdin"*) exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    const r = node(t, 'merge', 'CANDIDATE-1');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^squad: merge refused: team\/integration or a task branch moved since CANDIDATE-1 was built: build a new candidate\.\n$/);
    assert.match(logOf(t), / lead CANDIDATE-1 MERGE_INTENT_ENDED id=\S+ why=the_branch_or_a_task_branch_moved\n/);
    assert.equal(existsSync(join(t.repo, '.team/.candidate.lock')), false);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: killed after the branch moved, a file in the way of the repair: the merge is logged and the lead is told', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *" read-tree -m -u "*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    writeFileSync(join(t.I, 'T-2.txt'), 'mine\n');
    assert.equal(node(t, '_repair').status, 0);
    assert.match(logOf(t), / lead T-2 MERGE \S+ repaired=1\n/);
    assert.match(kept(t), /could not follow|cannot follow/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: killed after the branch moved, a file written again with the same content: the repair brings the files along', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *" read-tree -m -u "*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    utimesSync(join(t.I, 'a.txt'), 1, 1);
    assert.equal(node(t, '_repair').status, 0);
    assert.equal(readFileSync(join(t.I, 'a.txt'), 'latin1'), 'a2\n');
    assert.doesNotMatch(kept(t), /could not follow|cannot follow/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: an intent ended by the repair: the line for the lead is kept for the watch', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"update-ref --stdin"*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    assert.equal(node(t, '_repair').status, 0);
    assert.match(logOf(t), / MERGE_INTENT_ENDED /);
    assert.match(kept(t), /the merge of CANDIDATE-1 stopped before team\/integration moved/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: events.log cannot be written: refused before the branch moves, no lock is left', () => {
  const t = team();
  try {
    chmodSync(join(t.repo, '.team/events.log'), 0o444);
    const r = node(t, 'merge', 'CANDIDATE-1');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^squad: merge refused: cannot write \S+events\.log; nothing moved\.\n$/);
    assert.notEqual(sh(t.repo, t.env, 'git', 'rev-parse', 'team/integration'), shaOf(t));
    assert.equal(existsSync(join(t.repo, '.team/.candidate.lock')), false);
  } finally { chmodSync(join(t.repo, '.team/events.log'), 0o644); rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: events.log cannot be written after the branch moved: the message says so and the repair logs it', () => {
  const t = team();
  try {
    const log = join(t.repo, '.team/events.log');
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *" read-tree -m -u "*) chmod 444 "${log}" ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    const r = node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^squad: team\/integration is now CANDIDATE-1 \(\w{12}\), but cannot write \S+events\.log: nothing is logged as merged yet; squad-ts _repair logs it\.\n$/);
    chmodSync(log, 0o644);
    assert.equal(node(t, '_repair').status, 0);
    assert.match(logOf(t), / lead T-1 MERGE \S+ repaired=1\n/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test("merge: the repair waits while git holds the branch's lock, then repairs in the same call", () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"update-ref --stdin"*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    const lock = join(t.repo, '.git/refs/heads/team/integration.lock');
    writeFileSync(lock, '');
    const rep = spawnSync('sh', ['-c', `(sleep 1; rm -f '${lock}') & exec node '${TS}' _repair`], { cwd: t.repo, env: t.env, encoding: 'latin1' });
    assert.equal(rep.status, 0, rep.stderr);
    assert.match(logOf(t), / MERGE_INTENT_ENDED id=\S+ why=its_process_ended_before_the_branch_moved\n/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test("merge: a stale git lock on the branch: the repair tells the lead once, naming the lock file", () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"update-ref --stdin"*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    const lock = join(t.repo, '.git/refs/heads/team/integration.lock');
    writeFileSync(lock, '');
    const old = new Date(Date.now() - 3600_000); utimesSync(lock, old, old);
    const env = { ...t.env, SQUAD_GIT_LOCK_WAIT: '0' };
    for (let i = 0; i < 2; i++) assert.equal(spawnSync('node', [TS, '_repair'], { cwd: t.repo, env, encoding: 'latin1' }).status, 0);
    const lines = kept(t).split('\n').filter((l) => l.includes('integration.lock'));
    assert.equal(lines.length, 1, kept(t));
    assert.doesNotMatch(logOf(t), /MERGE_INTENT_ENDED/, 'the intent waits for the lock');
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: SQUAD_GIT_LOCK_WAIT that is no number, or empty: the repair waits the default 10 s, not for ever, not 0', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"update-ref --stdin"*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    writeFileSync(join(t.repo, '.git/refs/heads/team/integration.lock'), '');
    for (const v of ['abc', '', ' ']) {
      const t0 = Date.now();
      const r = spawnSync('node', [TS, '_repair'], { cwd: t.repo, env: { ...t.env, SQUAD_GIT_LOCK_WAIT: v }, encoding: 'latin1', timeout: 30_000 });
      const s = (Date.now() - t0) / 1000;
      assert.equal(r.status, 0, `'${v}': the repair ended within 30 s`);
      assert.ok(s >= 9.5, `'${v}': the repair waited the default 10 s for git's lock (waited ${s} s)`);
    }
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

// review of the typescript branch: the three ways the repair could write a wrong log
const killAtFiles = (t: { root: string }) => { writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *" read-tree -m -u "*) kill -9 "$PPID"; exit 1 ;; esac\nexec "${realGit}" "$@"\n`); chmodSync(join(t.root, 'bin/git'), 0o755); };

test('merge: git commits the move and then ends badly: the intent stays open and the repair logs the merge', () => {
  const t = team();
  try {
    writeFileSync(join(t.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"update-ref --stdin"*) "${realGit}" "$@"; exit 137 ;; esac\nexec "${realGit}" "$@"\n`);
    chmodSync(join(t.root, 'bin/git'), 0o755);
    const r = node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    assert.equal(r.status, 1, 'the merge cannot tell whether git moved the branch');
    assert.equal(sh(t.repo, t.env, 'git', 'rev-parse', 'team/integration'), shaOf(t), 'git did move it');
    assert.doesNotMatch(logOf(t), /MERGE_INTENT_ENDED/, 'the intent is left to the repair');
    assert.equal(node(t, '_repair').status, 0);
    assert.match(logOf(t), / lead T-1 MERGE \S+ repaired=1\n/);
    assert.match(logOf(t), / lead CANDIDATE-1 CANDIDATE_MERGED \S+ id=\S+ repaired=1\n/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: a log append stopped after the first MERGE: the repair does not write it twice', () => {
  const t = team();
  try {
    killAtFiles(t);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    writeFileSync(join(t.repo, '.team/events.log'), `${logOf(t)}2026-12-01 10:00:00 lead T-1 MERGE ${shaOf(t)}\n`);
    assert.equal(node(t, '_repair').status, 0);
    const log = logOf(t);
    assert.equal((log.match(/ lead T-1 MERGE /g) ?? []).length, 1, log);
    assert.equal((log.match(/ lead T-2 MERGE /g) ?? []).length, 1, log);
    assert.match(log, / CANDIDATE_MERGED /);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: the candidate record is gone: the repair takes the tasks from its CANDIDATE line', () => {
  const t = team();
  try {
    killAtFiles(t);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    rmSync(join(t.repo, '.team/candidates/CANDIDATE-1'));
    assert.equal(node(t, '_repair').status, 0);
    assert.match(logOf(t), / lead T-1 MERGE \S+ repaired=1\n/);
    assert.match(logOf(t), / lead T-2 MERGE \S+ repaired=1\n/);
    assert.match(logOf(t), / CANDIDATE_MERGED /);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('merge: no record and no CANDIDATE line: the intent stays open and the lead is told; the record back, it is logged', () => {
  const t = team();
  try {
    killAtFiles(t);
    node(t, 'merge', 'CANDIDATE-1');
    rmSync(join(t.root, 'bin/git'));
    const rec = join(t.repo, '.team/candidates/CANDIDATE-1'), saved = readFileSync(rec);
    rmSync(rec);
    writeFileSync(join(t.repo, '.team/events.log'), logOf(t).split('\n').filter((l) => !/ CANDIDATE sha=/.test(l)).join('\n'));
    assert.equal(node(t, '_repair').status, 0);
    assert.doesNotMatch(logOf(t), / CANDIDATE_MERGED | MERGE_INTENT_ENDED /, 'no end with no task lines');
    assert.match(kept(t), /CANDIDATE-1/, 'the lead is told');
    writeFileSync(rec, saved);
    assert.equal(node(t, '_repair').status, 0);
    assert.match(logOf(t), / lead T-1 MERGE \S+ repaired=1\n/);
    assert.match(logOf(t), / lead T-2 MERGE \S+ repaired=1\n/);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});
