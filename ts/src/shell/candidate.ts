// squad candidate CANDIDATE-<n> <task...> | CANDIDATE-<m> --from CANDIDATE-<n> --without <task> (ticket 048e), as bash's
// cmd_candidate: one commit from the base and the lead's approved task commits, built in a worktree of its own; a
// rebuild leaves out a task that failed, and that task goes back to its dev.
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, lstatSync } from 'node:fs';
import { arg } from '../core/codec.ts';
import { acceptanceRows, approvalEnded, leadVerdict, reviewerApproved, sentBackFrom, taskReturned } from '../core/guards.ts';
import { checkLines, readsExit } from '../core/heavy.ts';
import { allToOs } from './bytes.ts';
import { Die } from './die.ts';
import { readLines, transactSync } from './ledger.ts';
import { mutex } from './mutex.ts';
import type { Team } from './seat.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const readOr = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const exists = (p: string): boolean => { try { lstatSync(B(p)); return true; } catch { return false; } };
const hash = (p: string): string => { try { return createHash('sha256').update(readFileSync(B(p))).digest('hex'); } catch { return ''; } };
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// git, its error text let through as bash lets it through
const git = (args: string[], quiet = false) => {
  const r = spawnSync('git', allToOs(args), { encoding: 'latin1', maxBuffer: Infinity, stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'inherit'] });
  return { ok: r.status === 0, code: r.status ?? 1, out: (r.stdout ?? '').replace(/\n+$/, '') };
};
// the commit that a candidate's record names for a task ('' none)
const recTask = (rec: string, t: string): string => (readOr(rec) ?? '').split('\n').find((l) => l.startsWith(`task=${t}:`))?.slice(t.length + 6) ?? '';

export function candidateNext(t: Team, repo: string): string {
  const names = [...['candidates', 'receipts'].flatMap((d) => { try { return readdirSync(B(`${t.teamDir}/${d}`), { encoding: 'buffer' }).map((b) => b.toString('latin1')); } catch { return []; } }),
    ...git(['-C', repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/candidate/'], true).out.split('\n')];
  const all = names.map((n) => /^(candidate\/)?CANDIDATE-0*([0-9]+)$/.exec(n)?.[2]).filter((x): x is string => x !== undefined);
  if (all.length === 0) return '';
  let n = Math.max(0, ...all.filter((x) => x.length <= 15).map(Number)) + 1;
  while (all.includes(String(n))) n++; // a longer number does not count, but it is taken
  return String(n);
}
export const failedLogs = (t: Team, c: string): string => (readOr(`${t.teamDir}/receipts/${c}/receipt`) ?? '').split('\n')
  .filter((l) => /^failed=.* log=/.test(l)).map((l) => `${t.teamDir}/receipts/${c}/${l.replace(/^failed=.* log=/, '')}`).join(',');

// candidate_sent_back: each task is open for its dev again, once for one failed candidate; with test_once once more when that candidate passed after it, or the lead approved the same commit again (after a FAIL: once it fails again)
function sentBack(t: Team, from: string, tasks: string, why: string, say: (s: string) => void): void {
  const flog = failedLogs(t, from);
  const what = /,\//.test(flog) ? 'The logs of the steps that failed' : 'The log of the step that failed';
  const record = (readOr(`${t.teamDir}/candidates/${from}`) ?? '').split('\n'), once = record.includes('once=on');
  for (const task of tasks.split(',').filter(Boolean)) {
    let has = false, passed = false, again = false;
    const head = record.find((l) => l.startsWith(`task=${task}:`))?.slice(task.length + 6);
    for (const l of readLines(t.teamDir)) if (!l.intent && l.date.includes(' ')) {
      if (l.task === task && l.event === 'SENT_BACK' && (l.fields[l.argStart - 1] ?? '') === `from=${from}`) has = true;
      if (once && l.task === from && /^(PASS|FAIL)$/.test(l.event)) { passed = l.event === 'PASS'; if (passed || again) has = again = false; }
      if (once && l.task === task && l.seat === t.conf.lead && l.event === 'APPROVE' && arg(l, 'head') === head) { if (passed) has = false; else if (has) again = true; }
    }
    if (!has) transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat: t.conf.lead, task, event: 'SENT_BACK', detail: `from=${from}${flog ? ` log=${flog}` : ''}` }] }));
    say(flog ? `${task} is sent back to its dev: ${why}. ${what} in ${from}: ${flog.replaceAll(',/', ', /')}. Dispatch it at once: squad dispatch <dev> ${task} "<what failed, and the log>"`
      : `${task} is sent back to its dev: ${why}; no failed step is on record for ${from} (no step log). Dispatch it at once: squad dispatch <dev> ${task} "<what failed>"`);
  }
}

export const candidate = (t: Team, repo: string, args: readonly string[]) => Effect.gen(function* () {
  const { teamDir, conf } = t;
  let out = '';
  const say = (s: string): void => { out += `${s}\n`; };
  const die = (message: string) => Effect.fail(new Die({ message, code: 1, out }));
  const usage = 'usage: squad candidate CANDIDATE-<n> <task> [<task>...] | squad candidate CANDIDATE-<m> --from CANDIDATE-<n> --without <task>';
  const cand = args[0] ?? '';
  if (!/^CANDIDATE-[0-9]+$/.test(cand) || args.length < 2) return yield* die(usage);
  let from = '', without = '', tasks = '';
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--from') { if (!/^CANDIDATE-[0-9]+$/.test(args[i + 1] ?? '')) return yield* die(usage); from = args[++i]!; }
    else if (a === '--without') {
      const w = args[i + 1] ?? '';
      if (w === '') return yield* die(usage);
      if (!TASK.test(w)) return yield* die(`task id '${w}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
      without += `${without ? ',' : ''}${w}`; i++;
    } else if (a.startsWith('-')) return yield* die(usage);
    else tasks += ` ${a}`;
  }
  const lock = `${teamDir}/.candidate.lock`;
  const held = mutex(lock, undefined, true); // builds and promotions one at a time; before --from is read: a merge meanwhile changes the answer
  if (held !== '') return yield* die(held);
  return yield* Effect.gen(function* () {
    if (from !== '' || without !== '') { // ticket 028: the earlier candidate's tasks, minus the task that failed
      if (!(from !== '' && without !== '' && tasks === '')) return yield* die(usage);
      tasks = '';
      for (const l of readLines(teamDir)) if (!l.intent && l.date.includes(' ') && l.task === from && l.event === 'CANDIDATE' && /tasks=/.test(l.raw)) tasks = l.raw.replace(/.*tasks=/, '');
      if (tasks === '') return yield* die(`${from} was not built with 'squad candidate' (no CANDIDATE event with its tasks).`);
      if (readLines(teamDir).some((l) => !l.intent && l.date.includes(' ') && l.task === from && l.event === 'CANDIDATE_MERGED')) return yield* die(`${from} is merged: none of its tasks can be left out any more.`);
      const mergedSince = (task: string): boolean => { // merged after that candidate was built (in another one)
        let m = false;
        for (const l of readLines(teamDir)) if (!l.intent && l.date.includes(' ')) { if (l.task === from && l.event === 'CANDIDATE') m = false; if (l.task === task && l.event === 'MERGE') m = true; }
        return m;
      };
      for (const w of without.split(',')) {
        if (!` ${tasks} `.includes(` ${w} `)) return yield* die(`${w} is not a task of ${from} (its tasks: ${tasks}).`);
        if (mergedSince(w)) return yield* die(`${w} is merged since ${from} was built (in another candidate): it cannot go back to its dev. Build a plain new candidate from the other tasks: squad candidate ${cand} <task> [<task>...]`);
        tasks = tasks.split(/[ \t\n]+/).filter((h) => h !== '' && h !== w).join(' ');
      }
      tasks = tasks.split(/[ \t\n]+/).filter((x) => x !== '').filter((x) => { const m = mergedSince(x); if (m) say(`${x} is merged since ${from} was built: left out.`); return !m; }).join(' ');
      if (tasks === '') { // every task goes back: nothing is built and no number is used
        sentBack(t, from, without, `${from} has no task left, so ${cand} is not built and its number stays free`, say);
        say(`When the lead has approved the fixes, build a plain new candidate: squad candidate ${cand} <task> [<task>...]`);
        return out;
      }
    }
    const list = tasks.split(/[ \t\n]+/).filter(Boolean);
    const twice = list.find((x, i) => list.indexOf(x) !== i);
    if (twice !== undefined) return yield* die(`${twice} is named twice.`);
    // a task that was approved without a test of its own is tested here, also when the setting is off by now
    const log = readLines(teamDir);
    const once = conf.settings.get('test_once') === 'on' || list.some((task) => { const a = log.findLast((l) => !l.intent && l.date.includes(' ') && l.seat === conf.lead && l.task === task && l.event === 'APPROVE'); return a !== undefined && arg(a, 'once') === 'on'; });
    const brief = `${teamDir}/tasks/${cand}.md`, checks = `${teamDir}/tasks/${cand}.checks`;
    let copyB: string | undefined, copyC: string | undefined; // the earlier candidate's texts: written only with the new one's record
    if (exists(`${teamDir}/candidates/${cand}`) || exists(`${teamDir}/receipts/${cand}`) || git(['-C', repo, 'rev-parse', '-q', '--verify', `refs/heads/candidate/${cand}`], true).ok) {
      return yield* die(`${cand} is used already (one number is one commit): the next free number is CANDIDATE-${candidateNext(t, repo)}.`);
    }
    let rec = '';
    if (from !== '') { // a brief or a check list not written yet is the earlier candidate's (the brief with the new name)
      if (!exists(brief) && isFile(`${teamDir}/tasks/${from}.md`)) {
        const re = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        copyB = (readOr(`${teamDir}/tasks/${from}.md`) ?? '').split('\n').map((l) => l.replace(new RegExp(`${re}$`), cand).replace(new RegExp(`${re}([^0-9])`, 'g'), `${cand}$1`)).join('\n');
      }
      if (!exists(checks) && isFile(`${teamDir}/tasks/${from}.checks`)) copyC = readOr(`${teamDir}/tasks/${from}.checks`);
      rec = `${teamDir}/candidates/${from}`;
    }
    if (acceptanceRows(copyB ?? readOr(brief) ?? '').length === 0) return yield* die(`write the candidate's brief first, with its acceptance rows: ${brief}`);
    const checkList = checkLines(copyC ?? readOr(checks) ?? '');
    if (checkList.length === 0) return yield* die(`write the candidate's check list first: ${checks} (one command a line).`);
    const hidden = checkList.find((x) => readsExit(x)); // refused here, before the candidate exists: 'squad heavy --batch' runs the list only as it is now
    if (hidden !== undefined) return yield* die(`a check of ${checks} reads the exit code of a test ($? or PIPESTATUS), so it can end with another code and a failed test would count as passed. Leave that out${copyC === undefined ? '' : ` (the list comes from ${from}.checks: write a list for ${cand}: ${checks})`}. The check: ${hidden}`);
    const I = `${repo}-team/integration`, teamBase = conf.settings.get('base') || 'team/integration';
    const b = git(['-C', I, 'rev-parse', teamBase]);
    if (!b.ok) return yield* die(`no branch ${teamBase}.`);
    const base = b.out;
    const heads: [string, string][] = [];
    let norec = false;
    for (const task of list) {
      if (!TASK.test(task)) return yield* die(`task id '${task}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
      const h = git(['-C', I, 'rev-parse', '-q', '--verify', `task/${task}`]);
      if (!h.ok) return yield* die(`no branch task/${task}.`);
      const lines = readLines(teamDir);
      const v = leadVerdict(lines, conf.lead, task);
      const v0 = v.split(' ')[0]!, vh = v.includes(' ') ? v.slice(v.indexOf(' ') + 1) : v;
      if (v0 !== 'APPROVE') return yield* die(`${task} is not approved by the lead (newest verdict: ${v || 'none'}).`);
      const ended = approvalEnded(lines, conf, task);
      if (ended === 'MERGE') return yield* die(`${task} is merged already: leave it out, or approve its new commit first.`);
      if (ended !== '') return yield* die(`${task} has a ${ended} after the lead's approval: leave it out, or approve it again (squad done ${conf.lead} ${task} APPROVE).`);
      // ticket 033: the fix of a task that failed in a candidate is reviewed before the next candidate
      const r = sentBackFrom(lines, task);
      if (r !== '' && conf.seats.some((s) => s.role === 'reviewer') && !reviewerApproved(lines, conf, task, h.out, Number(r.slice(r.indexOf(' ') + 1)))) {
        return yield* die(`${task} was sent back from ${r.split(' ')[0]}, and no reviewer has approved its commit ${h.out.slice(0, 12)}: ${conf.settings.get('test_once') === 'on' ? "wait for its dev's DONE, dispatch the reviewer" : 'dispatch the tester, then the reviewer first'} (squad dispatch ${conf.seats.find((s) => s.role === 'reviewer')!.name} ${task}),${conf.settings.get('test_once') === 'on' ? ' approve it again,' : ''} then build the candidate. A reviewer seat that is down: the task waits for it. (A team with no reviewer seat: the lead's APPROVE is enough.)`);
      }
      if (from !== '') { // the same approved commits as the earlier candidate: its record names each task's commit
        const c = recTask(rec, task);
        if (c === '') norec = true;
        else if (vh !== c) return yield* die(`${task} is not the commit that ${from} carried: ${from} has ${c}, the lead's approval is now for ${vh}. ${cand} is not built. Build a plain new candidate from today's approved commits: squad candidate ${cand} <task> [<task>...]`);
      }
      if (vh !== h.out) return yield* die(`${task} changed after the lead approved it: review the new commit first.`);
      if (once && taskReturned(lines, conf.lead, task)) return yield* die(`${task} was sent back to its dev, or failed in a candidate, after the lead's approval: leave it out, or approve it again after its dev's DONE.`);
      heads.push([task, h.out]);
    }
    if (norec) say(`${from} has no record of its tasks' commits (it is from an older squad): ${cand} is built from today's approved commits.`);
    // a kept task branched from a task left out carries that task's commits: the candidate would still hold its code
    for (const w of without.split(',').filter(Boolean)) {
      let lo = recTask(rec, w);
      if (lo === '') lo = git(['-C', I, 'rev-parse', '-q', '--verify', `task/${w}`]).out;
      if (lo === '') continue;
      const excl = heads.filter(([, h]) => git(['-C', I, 'merge-base', '--is-ancestor', h, lo], true).ok).map(([, h]) => `^${h}`);
      const n = git(['-C', I, 'rev-list', '--count', lo, `^${base}`, ...excl]).out;
      for (const [task, h] of heads) {
        if (git(['-C', I, 'rev-list', '--count', lo, `^${base}`, ...excl, `^${h}`]).out !== n) {
          return yield* die(`${task} was branched from ${w} and carries its commits: ${cand} would still hold the code of ${w}. ${task} must go back too: add --without ${task}.`);
        }
      }
    }
    const tmp = `${repo}-team/.build-${cand}`;
    git(['-C', repo, 'worktree', 'remove', '--force', tmp], true); rmSync(B(tmp), { recursive: true, force: true });
    if (!git(['-C', repo, 'worktree', 'add', '-q', '--detach', tmp, base]).ok) return yield* die(`git could not prepare ${tmp}.`);
    for (const [task, h] of heads) { // the approved commits themselves: a branch that moves meanwhile changes nothing
      // without the user's rerere: it stages an old resolution, and a conflict would look like none
      const m = spawnSync('git', allToOs(['-c', 'rerere.enabled=false', '-C', tmp, 'merge', '-q', '--no-ff', h, '-m', `Merge ${task} into ${cand}`]), { encoding: 'latin1', maxBuffer: Infinity, stdio: ['ignore', 'ignore', 'pipe'] });
      if (m.status !== 0) {
        const conflict = git(['-C', tmp, 'ls-files', '-u'], true).out !== '';
        git(['-C', repo, 'worktree', 'remove', '--force', tmp], true);
        if (!conflict) return yield* die(`git could not merge ${task} into ${cand}, and there is no conflict: ${m.stderr.replace(/\n+$/, '')}`);
        return yield* die(`${task} does not merge cleanly into ${cand}: send it back to its dev to bring ${teamBase} in.`);
      }
    }
    const sha = git(['-C', tmp, 'rev-parse', 'HEAD']).out;
    git(['-C', repo, 'worktree', 'remove', '--force', tmp], true);
    const br = git(['-C', repo, 'branch', '-f', `candidate/${cand}`, sha]);
    if (!br.ok) return yield* Effect.fail(new Die({ message: '', code: br.code, out })); // bash: set -e ends it with git's message and code
    if (copyB !== undefined) writeFileSync(B(brief), B(copyB));
    if (copyC !== undefined) writeFileSync(B(checks), B(copyC));
    mkdirSync(B(`${teamDir}/candidates`), { recursive: true });
    writeFileSync(B(`${teamDir}/candidates/${cand}`), B(`base=${base}\nsha=${sha}\nbrief=${hash(brief)}\nchecks=${hash(checks)}\n${once ? 'once=on\n' : ''}${heads.map(([task, h]) => `task=${task}:${h}\n`).join('')}`));
    transactSync(teamDir, conf, () => ({ ok: true, events: [{ seat: conf.lead, task: cand, event: 'CANDIDATE', detail: `sha=${sha} base=${base}${from ? ` from=${from} without=${without}` : ''} tasks=${list.join(' ')}` }] }));
    say(`${cand} is ${sha.slice(0, 12)} (candidate/${cand})${from ? `, with ${list.join(' ')}` : ''}. The tester runs: squad heavy <tester> ${cand} --batch .team/tasks/${cand}.checks`);
    if (from !== '') sentBack(t, from, without, `it is not in ${cand}`, say); // the task left out is open for its dev again
    return out;
  }).pipe(Effect.ensuring(Effect.sync(() => { rmSync(B(lock), { force: true }); })));
});
