// What `squad merge` decides (ticket 048c), as bash's cmd_merge and candidate_check decide it, and the merge intent:
// the line before the branch moves, the end of it, and what the repair of an intent whose process is gone does.
// Pure: the files' texts, their hashes and the log come in; a reason, the events or a plan go out.
import { arg, type Line } from './codec.ts';
import type { Event } from './dispatch.ts';
import { taskRows } from './done.ts';
import { acceptanceRows } from './guards.ts';
import { checkLines, readsExit } from './heavy.ts';
export { approvalEnded, leadVerdict } from './guards.ts'; // bash's one lead_verdict and approval_ended

// sed -n 's/^<k>=//p' <file>: every value of key k, one a line (cmd_merge reads base and sha so)
export const kvAll = (text: string, k: string): string => text.split('\n').filter((l, i, a) => (i < a.length - 1 || l !== '') && l.startsWith(`${k}=`)).map((l) => l.slice(k.length + 1)).join('\n');
// candidate_check's kv: the first value of key k
export const kv = (text: string, k: string): string => kvAll(text, k).split('\n')[0]!;

// The argument of squad merge: '' when it is a candidate's name, else bash's message
export function mergeArg(cand: string | undefined, base: string): string {
  if (cand === undefined || cand === '') return 'usage: squad merge CANDIDATE-<n>';
  if (/^CANDIDATE-[0-9]/.test(cand)) return '';
  return `a task reaches ${base} only in a tested candidate: squad candidate CANDIDATE-<n> ${cand} \xe2\x80\xa6, the tester's PASS, then squad merge CANDIDATE-<n>.`;
}

// The files candidate_check reads: undefined for a file that is not a regular file (or cannot be read)
export interface CandidateFiles {
  readonly record: string | undefined;
  readonly recordHash: string; // plan_hash of the record
  readonly receiptIsPlainFile: boolean; // receipts/<c> is a file, from before the receipt was a folder
  readonly receipt: string | undefined;
  readonly checks: string | undefined; // tasks/<c>.checks
  readonly checksHash: string;
  readonly brief: string | undefined; // tasks/<c>.md
  readonly briefHash: string;
}

// candidate_check: '' when its record, the runner's receipt and today's brief and check list agree, else why not
export function candidateCheck(c: string, f: CandidateFiles): string {
  if (f.record === undefined) return `${c} was not built with 'squad candidate' (no record).`;
  if (f.receiptIsPlainFile) return `the receipt of ${c} is a plain file from before squad kept the receipt in a folder: run the checks of ${c} again.`;
  if (f.receipt === undefined) return `no receipt for ${c}: the tester's 'squad heavy <tester> ${c} --batch .team/tasks/${c}.checks' writes it.`;
  if (kv(f.receipt, 'build') !== f.recordHash) return `the receipt is from another build of ${c}: run it again.`;
  if (kv(f.receipt, 'sha') !== kv(f.record, 'sha')) return `the receipt is for another commit than ${c}.`;
  if (f.checks === undefined || kv(f.record, 'checks') !== f.checksHash || kv(f.receipt, 'checks') !== kv(f.record, 'checks'))
    return `the check list of ${c} changed after it was built or run: build a new candidate with the next free number.`;
  if (f.brief === undefined || kv(f.record, 'brief') !== f.briefHash)
    return `the brief of ${c} changed after it was built: build a new candidate with the next free number.`;
  const hidden = checkLines(f.checks).find((x) => readsExit(x));
  if (hidden !== undefined) return `a check of ${c} reads the exit code of a test ($? or PIPESTATUS), so its pass proves nothing: build a new candidate with a list without that. The check: ${hidden}`;
  const want = checkLines(f.checks).length;
  const n = kv(f.receipt, 'steps');
  if ((n === '' ? '0' : n) !== String(want)) return `the receipt has ${n === '' ? '0' : n} of ${want} checks: the run did not finish.`;
  // bash's for ((k = 1; k <= n; k++)): n is a number here, it equals want
  for (let k = 1; k <= want; k++) {
    const r = kv(f.receipt, `step${k}`);
    if (r !== '0') return `check ${k} of ${c} failed (exit ${r === '' ? '?' : r}).`;
  }
  return '';
}

// once_check: a candidate built with test_once: each of its tasks has a report for its commit, and no row failed; why not, or the rows that the tester left open
export function onceCheck(c: string, record: string, teamDir: string, read: (path: string) => string | undefined, tester: string, stopped: (task: string) => boolean): { readonly why: string; readonly open: string[] } {
  const open: string[] = [], no = (why: string) => ({ why, open: [] });
  const sha = kv(record, 'sha');
  for (const rt of recordTasks(record)) {
    const task = rt.split(':')[0]!, r = `${teamDir}/reports/${task}-test.md`, b = `${teamDir}/tasks/${task}.md`, text = read(r);
    if (text === undefined) return no(`${task} is tested in ${c}, and its report is missing: write ${r}.`);
    // the newest line has to name this candidate and commit; its rows are read from the first line that does, so a partial retest hides no failed row
    const text1 = text.replace(/[*`\r]/g, '').split('\n'), at = text1.findLastIndex((l) => /Tested: *[^ ]+ *(@|at) *[0-9a-f]{7,40}([^0-9a-f]|$)/.test(l));
    const named = new RegExp(`^.*Tested: *(?:candidate/)?${c} *(?:@|at) *([0-9a-f]{7,40})(?:[^0-9a-f].*)?$`).exec(text1[at] ?? '')?.[1];
    if (named === undefined || !sha.startsWith(named)) return no(`${r} does not say that it tested this candidate: test every row on this commit and write the report new, with the line 'Tested: ${c} @ ${sha.slice(0, 12)}'.`);
    // every one of them: a PASS that is quoted, or of a retest, would hide the FAIL above it
    const said = text.replace(/[ *`\r#>_-]/g, '').toUpperCase().split('\n').filter((l) => l.startsWith('RESULT:'));
    if (said.length === 0 || said.some((l) => !/^RESULT:PASS(\(|$)/.test(l))) return no(`${r} needs 'RESULT: PASS', and no RESULT line that says something else: a candidate passes only when each of its tasks does. After a retest write the report new. A task that fails goes back: report FAIL with --task ${task}.`);
    const results = taskRows(text, text1.findIndex((l) => new RegExp(`Tested: *(candidate/)?${c} *(@|at) *${sha.slice(0, 7)}`).test(l))), rows = acceptanceRows(read(b) ?? '');
    if (rows.length === 0) return no(`the brief ${b} has no acceptance rows, so nothing says that ${task} was tested: ask the lead to add them.`);
    const left: string[] = [], isOpen = (x: string): boolean => /^(pending|unavailable|inconclusive)$/.test(x), other = results.filter(([x]) => x === 'x').map(([, r1]) => r1), numbered = results.filter(([x]) => x !== 'x');
    const refuse = (row: string, v: string) => no(`row ${row} of ${task} is ${v || 'without a result'} in ${r}: a candidate passes only when each row of its tasks has a result, once, and none failed. Write each result as the one word pass, fail, pending, unavailable or inconclusive, in the one Result column that each table below the Tested: line needs; other figures go into a list. A task whose row fails goes back: report FAIL with --task ${task}.`);
    for (const n of new Set([...rows, ...numbered.map(([x]) => x)].map(Number).sort((a, b) => a - b))) { // the rows of the report too: the contract can add one
      const all = numbered.filter(([x]) => Number(x) === n).map(([, r1]) => r1), v = all.length > 1 ? `listed ${all.length} times (${all.join(', ')})` : all[0] ?? '';
      if (isOpen(v)) left.push(`${task}:${n}(${v})`); // as in the PASS of a single task: the lead looks at a row that the tester could not prove
      else if (v !== 'pass') return refuse(String(n), v);
    }
    const bad = other.find((x) => x !== 'pass' && !isOpen(x));
    if (bad !== undefined) return refuse('with no number', bad);
    left.push(...[...new Set(other.filter(isOpen))].map((x) => `${task}:other(${x})`));
    // a command of a row that is not in the check list ran under the task's own ID, so no receipt proves it
    if (!left.some((x) => x.endsWith('(inconclusive)')) && stopped(task)) return no(`a run for ${task} was stopped before it ended, and no run of ${tester} for ${task} passed after it: run it again with 'squad heavy ${tester} ${task}', or report FAIL and name the run.`);
    open.push(...left);
  }
  return { why: '', open };
}

// The tester's newest PASS or FAIL of the candidate is a PASS of this build (awk's index($0, " build=" b) > 0)
export function testerPassed(log: readonly Line[], cand: string, testers: readonly string[], build: string): boolean {
  let p = false;
  for (const l of log) {
    if (!l.date.includes(' ') || l.task !== cand || !testers.includes(l.seat)) continue;
    if (l.event === 'PASS') p = l.raw.includes(` build=${build}`);
    else if (l.event === 'FAIL') p = false;
  }
  return p;
}

// The record's tasks: "<task>:<commit>" for each task= line
export const recordTasks = (record: string): string[] => {
  const v = kvAll(record, 'task');
  return v === '' ? [] : v.split('\n');
};

// ---- the intent ----------------------------------------------------------------------------------------------------
export const INTENT_EVENT = 'MERGE_INTENT';
export const INTENT_ENDED = 'MERGE_INTENT_ENDED';

export const intentEvent = (lead: string, cand: string, id: string, base: string, sha: string): Event =>
  ({ seat: lead, task: cand, event: INTENT_EVENT, detail: `id=${id} base=${base} sha=${sha}` });

// The lines of a merge that moved the branch: a MERGE for each task, then CANDIDATE_MERGED, which ends the intent
export const mergedEvents = (lead: string, cand: string, sha: string, tasks: readonly string[], id: string, repaired: boolean): Event[] => [
  ...tasks.map((t) => ({ seat: lead, task: t.split(':')[0]!, event: 'MERGE', detail: `${sha}${repaired ? ' repaired=1' : ''}` })),
  { seat: lead, task: cand, event: 'CANDIDATE_MERGED', detail: `${sha} id=${id}${repaired ? ' repaired=1' : ''}` },
];

export interface OpenIntent { readonly id: string; readonly cand: string; readonly base: string; readonly sha: string; readonly nr: number }

// The merge intents with no end: no CANDIDATE_MERGED and no MERGE_INTENT_ENDED with their id
export function openMergeIntents(log: readonly Line[]): OpenIntent[] {
  const open = new Map<string, OpenIntent>();
  for (const l of log) {
    const id = arg(l, 'id');
    if (id === '') continue;
    if (l.event === INTENT_EVENT) open.set(id, { id, cand: l.task, base: arg(l, 'base'), sha: arg(l, 'sha'), nr: l.nr });
    else if (l.event === 'CANDIDATE_MERGED' || l.event === INTENT_ENDED) open.delete(id);
  }
  return [...open.values()];
}

// A merge of the same candidate and commit logged after the intent (another squad merge, by squad-ts or by bash): the
// intent is ended, not repaired, so no task is logged as merged twice
export const mergedAfter = (log: readonly Line[], i: OpenIntent): boolean =>
  log.some((l) => l.nr > i.nr && l.task === i.cand && l.event === 'CANDIDATE_MERGED' && l.fields[l.argStart - 1] === i.sha);

// A task's MERGE of this commit already written after the intent (an append that stopped halfway) is not written again
export const notLogged = (log: readonly Line[], i: OpenIntent, events: readonly Event[]): Event[] =>
  events.filter((e) => e.event !== 'MERGE' || !log.some((l) => l.nr > i.nr && l.task === e.task && l.event === 'MERGE' && l.fields[l.argStart - 1] === i.sha));

export const mergedElsewhere = (lead: string, i: OpenIntent): Event =>
  ({ seat: lead, task: i.cand, event: INTENT_ENDED, detail: `id=${i.id} why=merged_by_another_merge` });

// The repair of one open intent whose process is gone, from where the team branch is now. A branch that contains the
// candidate's commit (at it, or moved on after it) is merged, whatever the worktree's files did: its lines are written (repaired=1), and the lead is told to fix the files
// when they could not follow. A branch elsewhere: nothing moved, the intent ends, the lead is told.
export interface Repair { readonly events: readonly Event[]; readonly lead: string }

export function repairIntent(i: OpenIntent, lead: string, contains: boolean, filesFollowed: boolean, record: string, teamBase: string, sq = 'squad'): Repair {
  if (contains) return {
    events: mergedEvents(lead, i.cand, i.sha, recordTasks(record), i.id, true),
    lead: filesFollowed ? '' : `[squad] ${teamBase} is now ${i.cand} (${i.sha.slice(0, 12)}): its merge stopped before the integration worktree files followed, and they still cannot follow: fix that worktree by hand. (Notification: first finish what you were doing.)`,
  };
  return { events: [{ seat: lead, task: i.cand, event: INTENT_ENDED, detail: `id=${i.id} why=its_process_ended_before_the_branch_moved` }],
    lead: `[squad] the merge of ${i.cand} stopped before ${teamBase} moved (its process is gone): nothing was merged. Merge it again: ${sq} merge ${i.cand}. (Notification: first finish what you were doing.)` };
}
