// squad merge CANDIDATE-<n> (bash's cmd_merge, src/candidate.sh): the tested candidate becomes the team branch,
// exactly. The same refusals, texts, lines and git moves as bash, plus the intent (ticket 048c): before the branch moves,
// MERGE_INTENT in the team lock; only that commit gives the Permit that moves the branch. CANDIDATE_MERGED ends it.
// An intent whose process died is repaired by repairMerges (the watch's tick, 048d).
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { candidateCheck, intentEvent, kv, kvAll, leadVerdict, mergeArg, mergedEvents, openMergeIntents, recordTasks, repairIntent, testerPassed, type CandidateFiles } from '../core/merge.ts';
import { allToOs, toOs } from './bytes.ts';
import { die } from './die.ts';
import { isPermit, permitSync, readLines, transactSync, type Permit } from './ledger.ts';
import { mutex } from './mutex.ts';
import { procId, procRuns } from './proc.ts';
import { leadLine } from './queue.ts';
import type { Team } from './seat.ts';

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
    encoding: 'latin1', input: o.input === undefined ? undefined : B(o.input),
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
  const held = mutex(lock);
  if (held !== '') return yield* die(held);
  try {
    return yield* promote(t, repo, c, base0);
  } finally { try { rmSync(B(lock), { force: true }); } catch { /* as bash's trap: || true */ } }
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
  const log = readLines(teamDir);
  const testers = conf.seats.filter((s) => s.role === 'tester').map((s) => s.name);
  if (!testerPassed(log, c, testers, files.recordHash)) return yield* die(`merge refused: the tester has not logged PASS for this build of ${c}.`);
  const base = kvAll(record, 'base'), sha = kvAll(record, 'sha');
  const I = `${repo}-team/integration`;
  const tasks = recordTasks(record);
  for (const line of tasks) {
    const i = line.indexOf(':');
    const task = i < 0 ? line : line.slice(0, i), h = i < 0 ? line : line.slice(i + 1);
    if (git(I, ['rev-parse', '-q', '--verify', `task/${task}`], { quiet: true }).out !== h) return yield* die(`merge refused: task/${task} changed after ${c} was built: build a new candidate.`);
    if (leadVerdict(log, conf.lead, task) !== `APPROVE ${h}`) return yield* die(`merge refused: the lead's newest verdict on ${task} does not approve the commit in ${c}.`);
    if (!git(I, ['merge-base', '--is-ancestor', h, sha]).ok) return yield* die(`merge refused: ${c} does not contain the approved commit of ${task}.`);
  }
  if (!git(I, ['merge-base', '--is-ancestor', base, sha]).ok) return yield* die(`merge refused: ${c} is not built on ${base.slice(0, 12)}.`);
  if (git(I, ['symbolic-ref', '-q', 'HEAD']).out !== `refs/heads/${teamBase0}`) return yield* die(`merge refused: the integration worktree (${I}) is not on ${teamBase0} (switch it back first).`);
  if (git(I, ['rev-parse', 'HEAD']).out !== base) return yield* die(`merge refused: ${teamBase0} moved since ${c} was built (it is not at ${base.slice(0, 12)} any more): build a new candidate.`);
  if (!git(I, ['read-tree', '-n', '-m', '-u', base, sha]).ok) return yield* die(`merge refused: the integration worktree (${I}) has changes in the way (above); nothing moved.`);
  // the intent, in the team lock: its commit is the permit to move the branch
  const id = procId(process.pid);
  const p = permitSync(teamDir, conf, id, () => ({ ok: true, events: [intentEvent(conf.lead, c, id, kv(record, 'base'), kv(record, 'sha'))] }));
  if (!isPermit(p)) return yield* die(`merge refused: cannot write ${teamDir}/events.log; nothing moved.`);
  if (!moveBranch(p, I, teamBase0, base, sha, record)) {
    endIntent(t, c, id, 'the_branch_or_a_task_branch_moved');
    return yield* die(`merge refused: ${teamBase0} or a task branch moved since ${c} was built: build a new candidate.`);
  }
  if (!git(I, ['read-tree', '-m', '-u', base, sha]).ok) { // the intent stays: the watch's repair logs the merge (051 row 1)
    return yield* die(`${teamBase0} is now ${sha.slice(0, 12)}, but the integration worktree files could not follow (above): fix that worktree by hand; nothing is logged as merged.`);
  }
  transactSync(teamDir, conf, () => ({ ok: true, events: mergedEvents(conf.lead, c, sha, tasks, id, false) }));
  return `${teamBase0} is now ${c} (${sha.slice(0, 12)}), the commit the tester passed.\n`;
});

// compare and swap, one transaction: the branch moves only if it is still at the base and every task is still at its
// approved commit. Needs the permit of the merge's intent.
function moveBranch(_p: Permit, I: string, teamBase0: string, base: string, sha: string, record: string): boolean {
  const verify = recordTasks(record).map((l) => { const i = l.indexOf(':'); return `verify refs/heads/task/${l.slice(0, i)} ${l.slice(i + 1)}\n`; }).join('');
  return git(I, ['update-ref', '--stdin'], { quiet: true, stdout: 'inherit', input: `start\n${verify}update refs/heads/${teamBase0} ${sha} ${base}\nprepare\ncommit\n` }).ok;
}

const endIntent = (t: Team, c: string, id: string, why: string): void => {
  try { transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat: t.conf.lead, task: c, event: 'MERGE_INTENT_ENDED', detail: `id=${id} why=${why}` }] })); } catch { /* the watch's repair ends it */ }
};

// The repair (the watch's tick): each merge intent with no end whose process is gone. When the team branch is at its
// candidate, the worktree's files follow and the lines it did not write are written (repaired=1); else it ends and the
// lead is told. Decided again in the lock, so two repairs (or the merge itself) never write twice.
export function repairMerges(t: Team, repo: string): number {
  const { teamDir, conf } = t;
  const I = `${repo}-team/integration`;
  const tb = teamBase(t);
  let n = 0;
  for (const i of openMergeIntents(readLines(teamDir))) {
    if (procRuns(i.id)) continue;
    const at = git(I, ['rev-parse', '-q', '--verify', `refs/heads/${tb}`], { quiet: true }).out;
    // merged: the branch is at the candidate, or moved on after it (the candidate's commit is in it)
    const contains = at !== '' && (at === i.sha || git(I, ['merge-base', '--is-ancestor', i.sha, at], { quiet: true }).ok);
    // at the candidate, the files follow now (a no-op when they did); a branch that moved on was moved by git with its files
    const followed = at !== i.sha || (git(I, ['symbolic-ref', '-q', 'HEAD'], { quiet: true }).out === `refs/heads/${tb}` && git(I, ['read-tree', '-m', '-u', i.base, i.sha], { quiet: true }).ok);
    const record = text(`${teamDir}/candidates/${i.cand}`) ?? '';
    const r = repairIntent(i, conf.lead, contains, followed, record, tb);
    let did = false;
    transactSync(teamDir, conf, (log) => {
      did = openMergeIntents(log).some((o) => o.id === i.id);
      return did ? { ok: true, events: r.events } : { ok: false, why: '', runs: false };
    });
    if (!did) continue;
    n++;
    if (r.lead !== '') leadLine(t, r.lead);
  }
  return n;
}
