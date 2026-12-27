// squad merge CANDIDATE-<n> (bash's cmd_merge, src/candidate.sh): the tested candidate becomes the team branch,
// exactly. The same refusals, texts, lines and git moves as bash, plus the intent (ticket 048c): before the branch moves,
// MERGE_INTENT in the team lock; only that commit gives the Permit that moves the branch. CANDIDATE_MERGED ends it.
// An intent whose process died is repaired by repairMerges (the watch's tick, 048d).
import { Effect } from 'effect';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arg, type Line } from '../core/codec.ts';
import { approvalEnded, candidateCheck, intentEvent, mergedAfter, mergedElsewhere, kv, kvAll, leadVerdict, mergeArg, mergedEvents, notLogged, openMergeIntents, recordTasks, repairIntent, testerPassed, type CandidateFiles } from '../core/merge.ts';
import { taskReturned } from '../core/guards.ts';
import { allToOs, toOs } from './bytes.ts';
import { die } from './die.ts';
import { isPermit, permitSync, readLines, transactSync, type Permit } from './ledger.ts';
import { mutex } from './mutex.ts';
import { procId, procRuns } from './proc.ts';
import { leadKeep } from './queue.ts';
import type { Team } from './seat.ts';
import { sq } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const text = (p: string): string | undefined => { try { return isFile(p) ? readFileSync(B(p)).toString('latin1') : undefined; } catch { return undefined; } };
// plan_hash: the sha256 of the file; of nothing when it cannot be read (shasum prints nothing, cut gives '')
const planHash = (p: string): string => { try { return createHash('sha256').update(readFileSync(B(p))).digest('hex'); } catch { return ''; } };

export const teamBase = (t: Team): string => { const b = t.conf.settings.get('base') ?? ''; return b === '' ? 'team/integration' : b; };

// git -C <dir> ...: quiet (bash's 2>/dev/null), or with git's own messages on squad's stderr (bash's plain call)
interface Git { readonly ok: boolean; readonly out: string }
function git(dir: string, args: readonly string[], o: { quiet?: boolean; input?: string; stdout?: 'inherit' } = {}): Git {
  const r = spawnSync('git', ['-C', toOs(dir), ...allToOs(args)], {
    encoding: 'latin1', maxBuffer: Infinity, input: o.input === undefined ? undefined : B(o.input),
    stdio: [o.input === undefined ? 'ignore' : 'pipe', o.stdout ?? 'pipe', o.quiet ? 'ignore' : 'inherit'],
  });
  return { ok: r.status === 0, out: (r.stdout ?? '').replace(/\n$/, '') };
}

export const merge = (t: Team, repo: string, args: readonly string[]) => Effect.gen(function* () {
  const { teamDir } = t;
  const base0 = teamBase(t);
  const cand = args[0];
  const bad = mergeArg(cand, base0);
  if (bad !== '') return yield* die(bad);
  const c = cand!;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(c)) return yield* die(`task id '${c}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
  const lock = `${teamDir}/.candidate.lock`;
  const held = mutex(lock, undefined, true);
  if (held !== '') return yield* die(held);
  // released however promote ends (a refusal is a failed effect: a plain finally in the generator would not run)
  return yield* Effect.ensuring(promote(t, repo, c, base0), Effect.sync(() => { try { rmSync(B(lock), { force: true }); } catch { /* as bash's trap: || true */ } }));
});

const promote = (t: Team, repo: string, c: string, teamBase0: string) => Effect.gen(function* () {
  const { teamDir, conf } = t;
  const rec = `${teamDir}/candidates/${c}`;
  const files: CandidateFiles = {
    record: text(rec), recordHash: planHash(rec),
    receiptIsPlainFile: isFile(`${teamDir}/receipts/${c}`), receipt: text(`${teamDir}/receipts/${c}/receipt`),
    checks: text(`${teamDir}/tasks/${c}.checks`), checksHash: planHash(`${teamDir}/tasks/${c}.checks`),
    brief: text(`${teamDir}/tasks/${c}.md`), briefHash: planHash(`${teamDir}/tasks/${c}.md`),
  };
  const why = candidateCheck(c, files);
  if (why !== '') return yield* die(`merge refused: ${why}`);
  const record = files.record!;
  // with test_once the approval comes before the test: the lead sees the rows that the tester left open only now
  if (kvAll(record, 'once') === 'on' && !['', conf.lead].includes(process.env.TEAM_ROLE ?? '')) return yield* die(`merge refused: only ${conf.lead} merges ${c}, after a look at each row that the tester left open.`);
  const log = readLines(teamDir);
  const testers = conf.seats.filter((s) => s.role === 'tester').map((s) => s.name);
  // the verdicts the merge stands on: read first for the message, and again in the lock that writes the intent
  const passed = (l: readonly Line[]): string => (testerPassed(l, c, testers, files.recordHash) ? '' : `merge refused: the tester has not logged PASS for this build of ${c}.`);
  const approved = (l: readonly Line[], task: string, h: string): string => {
    if (leadVerdict(l, conf.lead, task) !== `APPROVE ${h}`) return `merge refused: the lead's newest verdict on ${task} does not approve the commit in ${c}.`;
    const e = approvalEnded(l, conf, task);
    // its approval still names this commit, also when it was sent back later
    if (e === '' && kvAll(record, 'once') === 'on' && taskReturned(l, conf.lead, task)) return `merge refused: ${task} was sent back to its dev, or failed in a candidate, after the lead's approval. Build a candidate without it, or with its fix; when it needs no fix, its dev reports DONE again, or the tester passes its commit alone; then it is reviewed again and you approve it again.`;
    return e === '' ? '' : e === 'MERGE' ? `merge refused: ${task} is merged already. Build a candidate without it, or approve its new commit first.` : `merge refused: ${task} has a ${e} after the lead's approval. Build a candidate without it, or approve it again.`;
  };
  const noPass = passed(log);
  if (noPass !== '') return yield* die(noPass);
  const base = kvAll(record, 'base'), sha = kvAll(record, 'sha');
  const I = `${repo}-team/integration`;
  const tasks = recordTasks(record);
  const taskHead = (line: string): [string, string] => { const i = line.indexOf(':'); return i < 0 ? [line, line] : [line.slice(0, i), line.slice(i + 1)]; };
  for (const line of tasks) {
    const [task, h] = taskHead(line);
    if (git(I, ['rev-parse', '-q', '--verify', `task/${task}`], { quiet: true }).out !== h) return yield* die(`merge refused: task/${task} changed after ${c} was built: build a new candidate.`);
    const no = approved(log, task, h);
    if (no !== '') return yield* die(no);
    if (!git(I, ['merge-base', '--is-ancestor', h, sha]).ok) return yield* die(`merge refused: ${c} does not contain the approved commit of ${task}.`);
  }
  if (!git(I, ['merge-base', '--is-ancestor', base, sha]).ok) return yield* die(`merge refused: ${c} is not built on ${base.slice(0, 12)}.`);
  if (git(I, ['symbolic-ref', '-q', 'HEAD']).out !== `refs/heads/${teamBase0}`) return yield* die(`merge refused: the integration worktree (${I}) is not on ${teamBase0} (switch it back first).`);
  if (git(I, ['rev-parse', 'HEAD']).out !== base) return yield* die(`merge refused: ${teamBase0} moved since ${c} was built (it is not at ${base.slice(0, 12)} any more): build a new candidate.`);
  git(I, ['update-index', '-q', '--refresh'], { quiet: true }); // a file written again with the same content is no change
  if (!git(I, ['read-tree', '-n', '-m', '-u', base, sha]).ok) return yield* die(`merge refused: the integration worktree (${I}) has changes in the way (above); nothing moved.`);
  // the intent, in the team lock: its commit is the permit to move the branch
  const id = procId(process.pid);
  let p: Permit | undefined, changed = '';
  try {
    const q = permitSync(teamDir, conf, id, (now) => {
      const why = [passed(now), ...tasks.map((line) => approved(now, ...taskHead(line)))].find((x) => x !== '');
      return why === undefined ? { ok: true, events: [intentEvent(conf.lead, c, id, kv(record, 'base'), kv(record, 'sha'))] } : { ok: false, why, runs: false };
    });
    if (isPermit(q)) p = q; else if (!q.ok) changed = q.why;
  } catch { /* the lock or the log cannot be used */ }
  if (changed !== '') return yield* die(changed);
  if (p === undefined) return yield* die(`merge refused: cannot write ${teamDir}/events.log; nothing moved.`);
  const moved = yield* Effect.promise(() => moveBranch(p, I, teamBase0, base, sha, record));
  if (moved === undefined) return yield* die(`git got the move of ${teamBase0} to ${c} and then ended badly: the watch's repair (squad-ts _repair) reads the branch and logs the merge or ends it.`);
  if (!moved) {
    endIntent(t, c, id, 'the_branch_or_a_task_branch_moved');
    return yield* die(`merge refused: ${teamBase0} or a task branch moved since ${c} was built: build a new candidate.`);
  }
  if (!git(I, ['read-tree', '-m', '-u', base, sha]).ok) { // the intent stays: the watch's repair logs the merge (051 row 1)
    return yield* die(`${teamBase0} is now ${sha.slice(0, 12)}, but the integration worktree files could not follow (above): fix that worktree by hand; nothing is logged as merged.`);
  }
  try { transactSync(teamDir, conf, () => ({ ok: true, events: mergedEvents(conf.lead, c, sha, tasks, id, false) })); }
  catch { return yield* die(`${teamBase0} is now ${c} (${sha.slice(0, 12)}), but cannot write ${teamDir}/events.log: nothing is logged as merged yet; squad-ts _repair logs it.`); }
  return `${teamBase0} is now ${c} (${sha.slice(0, 12)}), the commit the tester passed.\n`;
});

// compare and swap, one transaction: the branch moves only if it is still at the base and every task is still at its
// approved commit. Needs the permit of the merge's intent. git gets "commit" only after its "prepare: ok", when it holds
// the branch's lock: a merge that dies before that leaves git at the end of its input, and git aborts (it never moves
// the branch after its merge is gone, unless it holds the lock, which the repair waits for). git's answers ("start: ok",
// ...) go to stdout, as in bash.
// true: moved; false: not moved; undefined: git got "commit" and ended badly, so only the branch tells
export function moveBranch(_p: Permit, I: string, teamBase0: string, base: string, sha: string, record: string): Promise<boolean | undefined> {
  const verify = recordTasks(record).map((l) => { const i = l.indexOf(':'); return `verify refs/heads/task/${l.slice(0, i)} ${l.slice(i + 1)}\n`; }).join('');
  return new Promise((done) => {
    const g = spawn('git', ['-C', toOs(I), 'update-ref', '--stdin'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '', committed = false;
    g.stdout.on('data', (d: Buffer) => {
      process.stdout.write(d);
      buf += d.toString('latin1');
      if (!committed && /(^|\n)prepare: ok\n/.test(buf)) { committed = true; g.stdin.end(B('commit\n')); }
    });
    g.on('error', () => done(false));
    g.on('close', (code) => done(code === 0 && committed ? true : committed ? undefined : false));
    g.stdin.on('error', () => { /* git ended first: its exit code tells */ });
    g.stdin.write(B(`start\n${verify}update refs/heads/${teamBase0} ${sha} ${base}\nprepare\n`));
  });
}

const endIntent = (t: Team, c: string, id: string, why: string): void => {
  try { transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat: t.conf.lead, task: c, event: 'MERGE_INTENT_ENDED', detail: `id=${id} why=${why}` }] })); } catch { /* the watch's repair ends it */ }
};

// git's lock on the branch older than 10 min is left by a git that died: the merge waits for it with no end, so the lead
// is told once for this intent (a marker beside the kept lines), with the file to delete
function staleLockNotice(t: Team, cand: string, id: string, gitLock: string, tb: string): void {
  let age = 0;
  try { age = Date.now() - statSync(B(gitLock)).mtimeMs; } catch { return; }
  if (age < 600_000) return;
  const mark = `${t.teamDir}/observer/.lead-lines/.told-git-lock-${id}`;
  if (existsSync(B(mark))) return;
  leadKeep(t, `[squad] the merge of ${cand} waits: git's lock ${gitLock} is older than 10 minutes, so ${tb} cannot move and the merge cannot be repaired. If no git runs in that repository, delete that file. (Notification: first finish what you were doing.)`);
  try { writeFileSync(B(mark), B('')); } catch { /* told again at the next tick */ }
}

// the tasks of the CANDIDATE line of this candidate and commit, as record lines ("task=<task>:"), or undefined
function candidateLine(log: readonly Line[], cand: string, sha: string): string | undefined {
  let v: string | undefined;
  for (const l of log) if (!l.intent && l.date.includes(' ') && l.task === cand && l.event === 'CANDIDATE' && arg(l, 'sha') === sha && /tasks=/.test(l.raw)) v = l.raw.replace(/.*tasks=/, '');
  const ts = (v ?? '').split(/[ \t]+/).filter((x) => x !== '');
  return ts.length === 0 ? undefined : ts.map((x) => `task=${x}:`).join('\n');
}

// the branch is at a candidate whose tasks are known neither from its record nor from the log: its task lines wait for
// it, and the lead is told once
function recordNotice(t: Team, cand: string, id: string): void {
  const mark = `${t.teamDir}/observer/.lead-lines/.told-record-${id}`;
  if (existsSync(B(mark))) return;
  leadKeep(t, `[squad] ${teamBase(t)} is at ${cand}, but its record .team/candidates/${cand} cannot be read, so its tasks are not logged as merged yet. Put the record back; the watch then logs them. (Notification: first finish what you were doing.)`);
  try { writeFileSync(B(mark), B('')); } catch { /* told again at the next tick */ }
}

// SQUAD_GIT_LOCK_WAIT: seconds the repair waits for git's lock (0 or more); empty or anything else is the default, 10
const lockWait = (): number => { const v = (process.env.SQUAD_GIT_LOCK_WAIT ?? '').trim(); const n = Number(v); return v !== '' && Number.isFinite(n) && n >= 0 ? n : 10; };

// true once git's lock file is gone, within ms
const lockGone = (p: string, ms: number): boolean => {
  const end = Date.now() + ms;
  while (existsSync(B(p))) { if (Date.now() > end) return false; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); }
  return true;
};

// The repair (the watch's tick): each merge intent with no end whose process is gone. When the team branch contains its
// candidate (at it, or moved on after it), the worktree's files follow and the lines it did not write are written
// (repaired=1), and the lead is told when the files cannot follow; a candidate merged again meanwhile ends the intent;
// else it ends and the lead is told. It holds the candidate lock (no merge or candidate build runs meanwhile), does not
// decide while git holds the branch's lock (a move of a dead merge that git still finishes), and decides again in the team
// lock. It waits up to 10 s for git's lock (SQUAD_GIT_LOCK_WAIT), then leaves the intent to the next tick; a lock older
// than 10 min is told to the lead once. The line for the lead is kept
// before the event (bash's lead_keep): told twice at worst, never not at all.
export function repairMerges(t: Team, repo: string): number {
  const { teamDir, conf } = t;
  if (openMergeIntents(readLines(teamDir)).every((i) => procRuns(i.id))) return 0;
  const lock = `${teamDir}/.candidate.lock`;
  if (mutex(lock, 25, true) !== '') return 0; // a merge or a build runs: the next tick
  try {
    const I = `${repo}-team/integration`;
    const tb = teamBase(t);
    const refLock = git(I, ['rev-parse', '--git-path', `refs/heads/${tb}.lock`], { quiet: true }).out;
    let n = 0;
    for (const i of openMergeIntents(readLines(teamDir))) {
      if (procRuns(i.id)) continue;
      const gitLock = refLock === '' ? '' : refLock.startsWith('/') ? refLock : `${I}/${refLock}`;
      if (gitLock !== '' && !lockGone(gitLock, lockWait() * 1000)) { // git still moves it: the next tick
        staleLockNotice(t, i.cand, i.id, gitLock, tb);
        continue;
      }
      const at = git(I, ['rev-parse', '-q', '--verify', `refs/heads/${tb}`], { quiet: true }).out;
      const contains = at !== '' && (at === i.sha || git(I, ['merge-base', '--is-ancestor', i.sha, at], { quiet: true }).ok);
      const again = mergedAfter(readLines(teamDir), i);
      // at the candidate, the files follow now (a no-op when they did); a branch that moved on was moved by git with its files
      git(I, ['update-index', '-q', '--refresh'], { quiet: true });
      const followed = again || at !== i.sha || (git(I, ['symbolic-ref', '-q', 'HEAD'], { quiet: true }).out === `refs/heads/${tb}` && git(I, ['read-tree', '-m', '-u', i.base, i.sha], { quiet: true }).ok);
      // its tasks: from its record when it is this build's, else from its CANDIDATE line (as candidate --from reads them)
      let record = text(`${teamDir}/candidates/${i.cand}`);
      if (record !== undefined && kv(record, 'sha') !== i.sha) record = undefined;
      record ??= candidateLine(readLines(teamDir), i.cand, i.sha);
      if (contains && !again && record === undefined) { recordNotice(t, i.cand, i.id); continue; }
      const r = repairIntent(i, conf.lead, contains, followed, record ?? '', tb, sq());
      transactSync(teamDir, conf, (log) => {
        if (!openMergeIntents(log).some((o) => o.id === i.id)) return { ok: false, why: '', runs: false };
        if (mergedAfter(log, i)) return { ok: true, events: [mergedElsewhere(conf.lead, i)] };
        n++;
        return { ok: true, events: notLogged(log, i, r.events) };
      }, () => { if (r.lead !== '' && !mergedAfter(readLines(teamDir), i)) leadKeep(t, r.lead); });
    }
    return n;
  } finally { try { rmSync(B(lock), { force: true }); } catch { /* gone */ } }
}
