// squad done <seat> <task> <status> [--task <ID>]: a seat's last step (ticket 048e), as bash's cmd_done. The rules and
// gates first, then the event, the kept notice (notice_keep) and the line to the lead, even while the lead is busy.
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { checkRan, doneGate, lastRunStopped, namedCommit } from '../core/done.ts';
import { candidateCheck, kv, onceCheck } from '../core/merge.ts';
import { candidateNext, failedLogs } from './candidate.ts';
import { sentBackFrom, taskGuards, usageTag, type GuardInput } from '../core/guards.ts';
import { allToOs, toOs } from './bytes.ts';
import { Die, die } from './die.ts';
import { readLines, transactSync } from './ledger.ts';
import { leadLine } from './queue.ts';
import { nowS, SEAT_NOW, seatSend, type Team } from './seat.ts';
import { usageClaude, usageCodex } from './usage.ts';
import { put } from './watch.ts';
import { sq } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const readOr = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };
// ls -t: a link's target time, or the link's own when its target is gone (ls lists it)
const mtime = (p: string): number => { try { return statSync(B(p)).mtimeMs; } catch { return lstatSync(B(p)).mtimeMs; } };
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const hash = (p: string): string => { try { return createHash('sha256').update(readFileSync(B(p))).digest('hex'); } catch { return ''; } };
const git = (args: string[]): string => (spawnSync('git', allToOs(args), { encoding: 'latin1', maxBuffer: Infinity }).stdout ?? '').trim();
// tail -15: the last 15 lines, a last line with no newline among them; nothing for an empty file
const tail15 = (s: string): string => { const ls = s.split('\n'); const last = ls.pop()!; return [...ls.map((l) => `${l}\n`), ...(last === '' ? [] : [last])].slice(-15).join(''); };
const DASH = Buffer.from('—', 'utf8').toString('latin1'); // the bytes bash prints
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const badTask = (x: string) => die(`task id '${x}' must be letters, digits, '.', '_' or '-' (for example T-001).`);

// the argument checks, before the team is read
export const doneArgs = (args: readonly string[]) => Effect.gen(function* () {
  if (args.length < 3) return yield* die('usage: squad done <seat> <task> <status>');
  const [, task = '', status = ''] = args;
  if (!TASK.test(task)) return yield* badTask(task);
  if (args[3] === '--task') { const c = args[4] ?? ''; if (c === '') return yield* die('--task takes a task ID.'); if (!TASK.test(c)) return yield* badTask(c); }
  if (!/^[A-Z_]{2,20}$/.test(status)) return yield* die(`status '${status}' must be one word in capitals (DONE, BLOCKED, PASS, FAIL, APPROVE, CHANGES, CONTRACT).`);
});

// notice_keep: the report is kept until the lead acts on its task (the watch's notices tick)
function noticeKeep(t: Team, seat: string, task: string, status: string, msg: string): void {
  const d = `${t.teamDir}/observer/.notices`;
  mkdirSync(B(d), { recursive: true });
  let n = 0; for (const l of readLines(t.teamDir)) if (!l.intent && l.date.includes(' ') && l.seat === seat && l.task === task && l.event === status) n = l.nr;
  put(`${d}/${task}.${seat}`, `${nowS()} ${n} ${seat} ${status} ${task}\n${msg}`);
  for (const x of ['sent', 'owner', 'unsent']) rmSync(B(`${d}/.${x}-${task}.${seat}`), { force: true });
}

const seatWhy = (): string => (SEAT_NOW === 'dialog' ? 'shows a dialog' : SEAT_NOW === 'limit' ? 'is at its usage limit' : SEAT_NOW === 'unknown' ? 'could not be reached (unknown)' : `is ${SEAT_NOW}`);

export const done = (t: Team, repo: string, args: readonly string[]) => Effect.gen(function* () {
  const { teamDir, conf } = t, lead = conf.lead;
  const setting = (k: string, d: string): string => conf.settings.get(k) ?? d;
  const [seat = '', task = '', status = ''] = args;
  const culprit = args[3] === '--task' ? args[4] ?? '' : '';
  const me = conf.seats.find((s) => s.name === seat);
  if (me === undefined) return yield* die(`no seat named '${seat}' in this team.`);
  const role = me.role;
  const tr = process.env.TEAM_ROLE ?? '';
  if (tr !== '' && tr !== seat) return yield* die(`${tr} cannot report for ${seat}: a seat reports only as itself.`);
  const cand = task.startsWith('CANDIDATE-');
  if (cand && (status === 'PASS' || status === 'FAIL') && role !== 'tester') return yield* die(`only the tester reports a candidate's ${status}.`);
  if ((status === 'APPROVE' || status === 'CHANGES') && role !== 'lead' && role !== 'reviewer') return yield* die('only the lead or a reviewer gives a verdict.');
  let out = '';
  const say = (s: string): void => { out += `${s}\n`; };
  let hint = '';
  if (culprit !== '') { // ticket 028: the tester names the task it holds responsible for a candidate's FAIL
    if (!(cand && status === 'FAIL')) return yield* die('--task names the task that failed a candidate: squad done <tester> CANDIDATE-<n> FAIL --task <ID>.');
    const tasks = (readOr(`${teamDir}/candidates/${task}`) ?? '').split('\n').map((l) => /^task=([^:]*):/.exec(l)?.[1]).filter((x): x is string => x !== undefined);
    if (!tasks.includes(culprit)) return yield* die(`${culprit} is not a task of ${task} (its tasks: ${tasks.map((x) => `${x} `).join('')}).`);
    let h = failedLogs(t, task);
    h = /,\//.test(h) ? `; the logs of the failed steps: ${h.replaceAll(',/', ', /')}` : h !== '' ? `; the log of the failed step: ${h}` : '';
    hint = ` The tester names ${culprit}${h}. The next candidate without it: ${sq()} candidate CANDIDATE-${candidateNext(t, repo)} --from ${task} --without ${culprit}.`;
  }
  let report = '';
  if (role === 'dev') report = `${teamDir}/reports/${task}-dev.md`;
  else if (role === 'tester') report = `${teamDir}/reports/${task}-${status === 'CONTRACT' ? 'contract' : 'test'}.md`;
  else if (role === 'reviewer' || role === 'lead') {
    const dir = `${teamDir}/reports`;
    let names: string[] = []; try { names = readdirSync(B(dir), { encoding: 'buffer' }).map((b) => b.toString('latin1')); } catch { /* none */ }
    const rev = names.filter((n) => n.startsWith(`${task}-review-`) && n.endsWith('.md')).map((n) => ({ n, m: mtime(`${dir}/${n}`) }))
      .sort((a, b) => b.m - a.m || (a.n < b.n ? -1 : 1));
    report = rev.length ? `${dir}/${rev[0]!.n}` : '';
    if (role !== 'lead') { // its own report, not another reviewer's newer one
      const first = (readOr(`${teamDir}/seats/${seat}.review`) ?? '').split('\n')[0]!.trim();
      const rt = first.split(/[ \t]+/)[0] ?? '', rf = first.slice(rt.length).trim();
      if (rt === task && isFile(rf)) report = rf;
    }
  }
  // one look at the task's commit: the one the guard checks is the one a verdict records
  const taskHead = git(['-C', repo, 'rev-parse', '-q', '--verify', `refs/heads/task/${task}`]);
  const gi: GuardInput = {
    lines: readLines(teamDir), team: conf, testOnce: setting('test_once', 'off') === 'on', teamDir, planMode: setting('plan', 'optional'), ownerName: setting('owner_name', 'the owner'), taskHead,
    brief: isFile(`${teamDir}/tasks/${task}.md`) ? readOr(`${teamDir}/tasks/${task}.md`) ?? '' : undefined, planFile: isFile(`${teamDir}/PLAN.md`),
    approved: () => false, // no status of done has the plan gate (TASK_TABLE): only a dispatch asks
  };
  const g = taskGuards(role, status, task, gi);
  if (g !== '') return yield* Effect.fail(new Die({ message: g, code: 1, out }));
  // a tester's refused PASS is on record and the lead knows: nobody heard of a candidate that passed (30 Nov 2026)
  const refuse = (why: string) => Effect.gen(function* () {
    if (role === 'tester' && status === 'PASS') {
      transactSync(teamDir, conf, () => ({ ok: true, events: [{ seat, task, event: 'PASS_REFUSED', detail: why }] }));
      const told = leadLine(t, `[squad] ${seat}'s PASS of ${task} was refused: ${why} (Notification: first finish what you were doing. The task stays open for ${seat} until it reports again or you withdraw it.)`);
      process.stderr.write(B(`squad: ${why}\nsquad: ${told ? `${lead} was told.` : `${lead} could not be told now; squad watch tells it.`}\n`));
      return yield* Effect.fail(new Die({ message: '', code: 1, out }));
    }
    return yield* Effect.fail(new Die({ message: why, code: 1, out }));
  });
  let note = '', untested = '';
  if ((role === 'dev' && status === 'DONE') || (role === 'tester' && status === 'PASS')) {
    const brief = `${teamDir}/tasks/${task}.md`;
    if (cand && status === 'PASS') {
      if (!isFile(brief)) return yield* refuse(`PASS refused: ${task} has no brief (${brief}).`);
      if (!isFile(report)) return yield* refuse(`PASS refused: write ${report} first.`);
      const r = (readOr(report) ?? '').split('\n').find((l) => l.startsWith('RESULT:'));
      if ((r ?? '').replace(/ /g, '') !== 'RESULT:PASS') return yield* refuse(`PASS refused: ${report} does not say RESULT: PASS.`);
      const fileOr = (p: string): string | undefined => (isFile(p) ? readOr(p) : undefined);
      const rec = `${teamDir}/candidates/${task}`, checks = `${teamDir}/tasks/${task}.checks`;
      const why = candidateCheck(task, {
        record: readOr(rec), recordHash: hash(rec), receiptIsPlainFile: isFile(`${teamDir}/receipts/${task}`), receipt: fileOr(`${teamDir}/receipts/${task}/receipt`),
        checks: fileOr(checks), checksHash: hash(checks), brief: fileOr(brief), briefHash: hash(brief),
      });
      if (why !== '') return yield* refuse(`PASS refused: ${why}`);
      // as it was built: the setting can have changed since
      const each = kv(readOr(rec) ?? '', 'once') !== 'on' ? undefined : onceCheck(task, readOr(rec) ?? '', teamDir, fileOr, seat, (t) => lastRunStopped(readLines(teamDir), seat, t, task), isFile);
      if (each?.why) return yield* refuse(`PASS refused: ${each.why}`);
      if (each?.open.length) { note = `the tester left open: ${each.open.join(' ')}. Look at each of them yourself before the merge`; untested = each.open.map((x) => x.replace(/\([a-z]*\)/, '')).join(','); }
    }
    const gate = doneGate(task, status, role, brief, isFile(brief) ? readOr(brief) ?? '' : undefined, report, isFile(report) ? readOr(report) ?? '' : undefined, lastRunStopped(readLines(teamDir), seat, task) ? seat : '');
    if ('why' in gate) return yield* refuse(gate.why);
    if (gate.devCheck !== '' && gate.devCheck !== '-') { // the brief's Dev check, in the seat's worktree
      const log = `${teamDir}/reports/${task}-devcheck.log`;
      say(`squad done: running the dev check: ${gate.devCheck}`);
      const cwd = `${repo}-team/${seat}`;
      let ok = false;
      try {
        if (!statSync(B(cwd)).isDirectory()) throw new Error('no folder');
        const fd = openSync(B(log), 'w'); // both streams straight to the log, in the order written, of any size (bash: >"$log" 2>&1)
        try { ok = spawnSync('bash', ['-c', toOs(gate.devCheck)], { cwd: toOs(cwd), stdio: ['ignore', fd, fd] }).status === 0; } finally { closeSync(fd); }
      } catch { writeFileSync(B(log), `${process.argv[1]}: line 1: cd: ${cwd}: No such file or directory\n`); }
      if (!ok) {
        process.stdout.write(B(out)); out = '';
        process.stderr.write(B(tail15(readOr(log) ?? '')));
        return yield* refuse(`${status} refused: the dev check failed (${gate.devCheck}). Full output: ${log}`);
      }
    }
    if (gate.note) { note = gate.note; untested = gate.untested; }
  }
  if (role === 'dev' && status === 'DONE') { // ticket 030: a passed, whole 'squad heavy' run of each done_check on the task's commit
    const checks = t.conf.doneChecks;
    if (checks.length) {
      const full = git(['-C', `${repo}-team/${seat}`, 'rev-parse', 'HEAD']) || '?';
      const log = readLines(teamDir);
      const missing = checks.filter((c) => !checkRan(log, seat, task, full, c));
      if (missing.length) return yield* Effect.fail(new Die({ out, code: 1, message: `DONE refused: ${missing.length} check(s) of team.conf (done_check) have no passed run of ${seat} for ${task} on its commit ${full.slice(0, 7)}. Commit, run each one as written (the whole command, no --sample), then report DONE again:${missing.map((c) => `\n  squad heavy ${seat} ${task} -- ${c}`).join('')}` }));
    }
  }
  const build = cand && status === 'PASS' ? hash(`${teamDir}/candidates/${task}`) : ''; // a candidate's PASS covers one build (ticket 018)
  let head = (role === 'lead' || role === 'reviewer') && (status === 'APPROVE' || status === 'CHANGES') ? taskHead : '';
  if ((role === 'tester' && status === 'PASS') || (role === 'reviewer' && (status === 'APPROVE' || status === 'CHANGES'))) {
    // the commit the report says it checked (the branch may have moved meanwhile); a report that names none covers none
    const raw = namedCommit(readOr(report) ?? '', task);
    const named = raw === '' ? '' : git(['-C', repo, 'rev-parse', '-q', '--verify', `${raw}^{commit}`]);
    if (taskHead !== '' && named !== taskHead) {
      say(`squad: note ${DASH} your report (${report.slice(report.lastIndexOf('/') + 1)}) names ${named !== '' ? `commit ${named.slice(0, 7)}` : `no commit of ${task}`}, and ${taskHead.slice(0, 7)} is the newest commit of task/${task}. Write '${role === 'tester' ? 'Tested' : 'Reviewed'}: task/${task} @ <short sha>' with the commit you checked. When that is the newest one, run squad done again.`);
    }
    head = named;
  }
  if (report !== '' && !isFile(report)) say(`squad: note ${DASH} ${report} does not exist yet; write the report first.`);
  const tag = usageTag(usageClaude(), usageCodex()); // slow: not under the lock
  const detail = `${report === '' ? '' : `report=${report.slice(report.lastIndexOf('/') + 1)}`} ${tag}${untested ? ` untested_rows=${untested}` : ''}${head ? ` head=${head}` : ''}${build ? ` build=${build}` : ''}${role === 'lead' && status === 'APPROVE' && setting('test_once', 'off') === 'on' ? ` once=on seen=${gi.lines.at(-1)?.nr ?? 0}` : ''}`; // once: the candidate of this task has to test it; a FAIL below line <seen> came while this approval was made
  transactSync(teamDir, conf, () => ({ ok: true, events: [{ seat, task, event: status, detail }, ...(culprit ? [{ seat, task, event: 'CANDIDATE_FAIL', detail: `task=${culprit}` }] : [])] }));
  if (seat === lead) return out;
  if (role === 'dev' && status === 'DONE' && conf.seats.some((s) => s.role === 'reviewer')) { // ticket 033: a sent-back task's fix goes to the reviewer first
    const sb = sentBackFrom(readLines(teamDir), task, gi.testOnce);
    const tst = setting('test_once', 'off') === 'on' ? '' : conf.seats.find((s) => s.role === 'tester')?.name ?? '';
    const rev = conf.seats.find((s) => s.role === 'reviewer')!.name;
    if (sb !== '') hint += ` This task was sent back from ${sb.split(' ')[0]}: dispatch ${tst ? `${tst}, then ` : ''}${rev} on it before the next candidate.`;
  }
  const msg = `[squad] ${seat} finished ${task}: ${status}${report ? ` ${DASH} report: ${report}` : ''}${note ? ` (${note})` : ''}.${hint} (Notification: first finish what you were doing, then handle this.)`;
  noticeKeep(t, seat, task, status, msg);
  const rc = seatSend(t, 'message', lead, msg);
  if (rc !== 0) { // the watch sends the kept notice when the lead is free (the notices tick)
    writeFileSync(B(`${teamDir}/observer/.notices/.unsent-${task}.${seat}`), '');
    if (rc === 2 && (SEAT_NOW === 'dialog' || SEAT_NOW === 'limit' || SEAT_NOW === 'being cleared')) say(`held: ${lead} ${seatWhy()}. The event is logged, and squad watch sends your notice when ${lead} is free: ${msg}`);
    else say(`not sent: ${lead} could not be reached from here (herdr refused the call or did not answer; a command that runs in a sandbox cannot reach it). The event is logged, and squad watch sends your notice to ${lead}: ${msg}`);
    return out;
  }
  say(`told ${lead}: ${msg}`);
  return out;
});
