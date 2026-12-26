// squad dispatch <seat> <task> [--escalate] [--reassign] [text...]: the lead's one command for every hand-out. Clear the
// seat, give it the task, confirm it started (bash's cmd_dispatch, in the same order, with the same lines and messages).
import { Attempts } from '../core/attempt.ts';
import { Effect } from 'effect';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { arg, type Line } from '../core/codec.ts';
import { dispatchFree, line as dispatchLine, accept, type Ask } from '../core/dispatch.ts';
import { clearCmd, defaultTaskLine, leadVerdict, reviewFile, reviewRound, seatModelArg, seatSkill, taskGuards, usageTag, type GuardInput, type Reports } from '../core/guards.ts';
import { seatCwd } from '../core/start.ts';
import { uiSyncTick } from './watch-a.ts';
import { allToOs, toOs, envL } from './bytes.ts';
import { Die, die } from './die.ts';
import { agentList, notify } from './herdr.ts';
import { isPermit, logEvent, permitSync, readLines, transact } from './ledger.ts';
import { procId, procRuns } from './proc.ts';
import { usageClaude, usageCodex } from './usage.ts';
import { entries, queueLockHeld, queuePending, seatBusy } from './busy.ts';
import { contractTag, link, dispatchQueue, eventsCount, leadLine, refused, withdrawnWhy } from './queue.ts';
import { SEAT_NOW, seatMayTypeIO, seatNowIO, seatSend, seatSendTask, sleep, stateNow, waitForState, waitReady, waitStarted, type Team } from './seat.ts';
import { seatState } from '../core/seat.ts';
import { sq } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const say = (s: string): void => { process.stdout.write(B(`${s}\n`)); };
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const readOr = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };
const STARTED = /^(DONE|PASS|FAIL|APPROVE|CHANGES|HEAVY_START|HEAVY_END|BLOCKED|CONTRACT|DONE-FOR-SWITCH)$/;
const NOT_A_START = /^(DISPATCH_FAILED|DISPATCH_QUEUED|DISPATCH_DROPPED|DISPATCH_LOST|DISPATCH_NOT_STARTED|CONTRACT_DEFERRED)$/;

// A command that ends here with this exit code, and no message (bash's `exit`)
const exit = (code: number) => Effect.fail(new Die({ message: '', code }));

export const dispatch = (t: Team, repo: string, argv: readonly string[], self: readonly string[]) => Effect.gen(function* () {
  const conf = t.conf, teamDir = t.teamDir, lead = conf.lead;
  const setting = (k: string, d: string): string => conf.settings.get(k) ?? d;
  const DISPATCH_WAIT = Number(process.env.SQUAD_DISPATCH_WAIT || 60);
  const MODEL_WAIT = Number(process.env.SQUAD_MODEL_WAIT || 2);
  const queued = process.env.SQUAD_DISPATCH_QUEUED === '1';
  const [seat = '', task = ''] = argv;
  // a queued delivery runs without --reassign: the move is logged once, when this call is accepted
  const orig = argv.filter((a) => a !== '--reassign');
  const since = process.env.SQUAD_DISPATCH_SINCE !== undefined && process.env.SQUAD_DISPATCH_SINCE !== '' ? Number(process.env.SQUAD_DISPATCH_SINCE) : eventsCount(teamDir);
  if (seat === '' || task === '') return yield* die('usage: squad dispatch <seat> <task> [--escalate] [--reassign] [text...]');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(task)) return yield* die(`task id '${task}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
  let rest = argv.slice(2), escalate = false, reassign = false;
  for (;;) { if (rest[0] === '--escalate') escalate = true; else if (rest[0] === '--reassign') reassign = true; else break; rest = rest.slice(1); }
  const me = conf.seats.find((s) => s.name === seat);
  if (me === undefined) return yield* die(`no seat named '${seat}' in this team.`);
  const { role, kind } = me;
  if (seat === lead) return yield* die('the lead does not dispatch to itself.');
  let INTENT = '';
  const free = (log: readonly Line[], from: number, contract: 0 | 1) => dispatchFree(log, conf, seat, task, from, contract, reassign, INTENT === '' ? '-' : INTENT, procRuns);
  // a first look, for the message: accept and line decide
  const first = free(readLines(teamDir), 999999999, 0);
  if (!first.ok) return yield* refused(first.why, first.runs);
  let lines = readLines(teamDir);
  // the gate holds a task's first start; a task already under way (its test, review, a fix) goes on
  // (a run counts only after a dispatch: anyone can run a test under a task's id)
  const ofTask = lines.filter((l) => !l.intent && l.task === task), handed = ofTask.findIndex((l) => l.event === 'DISPATCH');
  const started = ofTask.some((l, i) => STARTED.test(l.event) && (!l.event.startsWith('HEAVY_') || (handed >= 0 && i > handed)));
  const head = (spawnSync('git', allToOs(['-C', repo, 'rev-parse', '-q', '--verify', `refs/heads/task/${task}`]), { encoding: 'latin1' }).stdout ?? '').trim();
  const session = setting('session', basename(repo).replace(/[^A-Za-z0-9._\n-]/g, '-'));
  const guardInput = (): GuardInput => ({
    lines: readLines(teamDir), team: conf, testOnce: setting('test_once', 'off') === 'on', teamDir, planMode: setting('plan', 'optional'), ownerName: setting('owner_name', 'the owner'), taskHead: head,
    brief: isFile(`${teamDir}/tasks/${task}.md`) ? readOr(`${teamDir}/tasks/${task}.md`) ?? '' : undefined, planFile: isFile(`${teamDir}/PLAN.md`),
    approved: (plan) => {
      const p = `${teamDir}/${plan}`, seal = `${envL('HOME')}/.config/squad/approvals/${session}-${basename(plan)}.sha256`;
      if (!isFile(p) || !isFile(seal)) return false;
      return (readOr(seal) ?? '').replace(/\n+$/, '') === createHash('sha256').update(readFileSync(B(p))).digest('hex');
    },
  });
  const guard = () => { const m = taskGuards(role, 'DISPATCH', task, guardInput()); return m === '' ? Effect.void : die(m); };
  if (!started) yield* guard();
  const round = reviewRound(lines, conf, task);
  // the round limit: a later round is refused; the owner is told once per task and limit (027)
  const limit = Number(setting('round_limit', '5')), owner = setting('owner_name', 'the owner');
  const lv = leadVerdict(lines, lead, task);
  if (round > limit && lv.split(' ')[0] !== 'APPROVE') {
    if (!lines.some((l) => new RegExp(` ${task} ROUND_LIMIT .*limit=${limit}$`).test(l.raw))) {
      yield* logEvent(teamDir, conf, seat, task, 'ROUND_LIMIT', `round=${round} limit=${limit}`);
      const title = `squad: ${task} reached the round limit`;
      const r = notify(title, `Round ${round}, the limit is ${limit}. Reviews: ${reviewList(teamDir, task)} in ${teamDir}/reports. More rounds: round_limit in team.conf.`, setting('notify_os', 'on') === 'on');
      if (r !== 'shown') yield* logEvent(teamDir, conf, lead, '-', 'NOTIFY_NOT_SHOWN', `${r}: ${title}`);
    }
    return yield* die(`${task} is at round ${round}: the round limit is ${limit}. Not sent. Stop the task and bring it to ${owner} with its reviews (${teamDir}/reports/${task}-review-*.md).`);
  }
  // the contract comes first: a dev starts only on a table the tester agreed (only a task's first hand-out)
  const devs = conf.seats.filter((s) => s.role === 'dev').map((s) => s.name);
  const tester = conf.seats.find((s) => s.role === 'tester')?.name ?? '';
  let deferred = 0;
  if (role === 'dev' && tester !== '' && !isFile(`${teamDir}/reports/${task}-contract.md`)
      && !lines.some((l) => !l.intent && l.task === task && devs.includes(l.seat) && !NOT_A_START.test(l.event))) {
    // the tester busy in a run: the dev starts on the brief, the contract follows (observer S-47)
    if (process.env.SQUAD_CONTRACT_DEFERRED === '1' || seatState(agentList(teamDir), tester) === 'working') deferred = 1;
    else return yield* die(`no contract for ${task} yet: send the tester 'squad dispatch <tester> ${task} --contract' first (${teamDir}/reports/${task}-contract.md).`);
  }
  let text: string, contract: 0 | 1 = 0, rfile = '';
  const reports: Reports = {
    exists: (p) => existsSync(B(p)), isFile, testOnce: setting('test_once', 'off') === 'on',
    // every seats/*.review, also of a seat that left team.conf while it reviews (bash's glob)
    reviews: new Map(entries(`${teamDir}/seats`).filter((n) => n.endsWith('.review') && isFile(`${teamDir}/seats/${n}`))
      .map((n) => [n.slice(0, -'.review'.length), readOr(`${teamDir}/seats/${n}`) ?? ''] as const)),
  };
  if (rest[0] === '--contract') {
    if (role !== 'tester') return yield* die('--contract goes to the tester.');
    rest = rest.slice(1);
    text = `Contract for task ${task}: read ${teamDir}/tasks/${task}.md and follow 'The contract' in your role file.`;
    contract = 1;
  } else {
    const own = rest.join(' ');
    text = own !== '' ? own : defaultTaskLine(role, task, round, seat, lines, teamDir, reports);
    if (role === 'reviewer') rfile = reviewFile(teamDir, task, round, seat, reports);
    if (rest.length > 0 && role === 'reviewer') text = `${text} (Follow your role file, and write your review to ${rfile}.)`;
    const skill = /^[/$]|^[ \t\n\r\f\v]*$/.test(text) || (kind !== 'claude' && kind !== 'codex') ? '' : seatSkill(conf, role, task, lines);
    if (skill !== '') {
      const home = kind === 'claude' ? '.claude' : '.agents';
      const dirs = [`${seatCwd(me, `${repo}-team`)}/${home}`, (kind === 'claude' && envL('CLAUDE_CONFIG_DIR')) || `${envL('HOME')}/${home}`];
      if (dirs.some((d) => isFile(`${d}/skills/${skill}/SKILL.md`))) text = `${kind === 'claude' ? '/' : '$'}${skill} ${text}`;
      else process.stderr.write(B(`squad dispatch: ${seat} has no skill '${skill}' (seat_skill in team.conf): it gets the plain task line.\n`));
    }
  }
  if (deferred === 1) text = `${text} The contract is not written yet: the tester is in a run. Start on the brief; the tester's contract notes come to you as a RULE line.`;
  // a direct dispatch holds the seat's delivery lock, as a waiter does, until the seat has started: two at once for one
  // seat would both clear it and both type
  const lockd = `${teamDir}/seats/${seat}.dispatching`;
  let locked = false;
  const unlock = (): void => { if (locked) rmSync(B(lockd), { force: true }); locked = false; };
  if (!queued) { mkdirSync(B(`${teamDir}/seats`), { recursive: true }); locked = !queueLockHeld(t, seat) && link(String(process.pid), lockd); }
  const toQueue = (why: string) => {
    unlock();
    if (deferred === 1) process.env.SQUAD_CONTRACT_DEFERRED = '1'; else delete process.env.SQUAD_CONTRACT_DEFERRED;
    return dispatchQueue(t, repo, { seat, task, args: orig, asked: String(since), reassign, intent: INTENT, why }, self);
  };
  // a busy seat: the task waits for it and is sent when it is free (observer S-39); the call returns at once
  if (!queued && (!locked || stateNow(t, seat) === 'working' || seatBusy(t, repo, seat) !== '' || queuePending(t, seat))) {
    return yield* toQueue('busy');
  }
  // withdrawn during the waits of this dispatch: it ends here, and nothing is queued again
  const stopWithdrawn = () => Effect.gen(function* () {
    const why = withdrawnWhy(t, task, since, seat, contract);
    if (why === '') return;
    if (!queued) return yield* die(`not sent: ${task}, ${why} meanwhile.`);
    yield* logEvent(teamDir, conf, seat, task, 'DISPATCH_DROPPED', `${why}${contractTag(contract)}`);
    return yield* exit(0);
  });
  // SEAT_TABLE said no (SEAT_NOW): the queued text when the task waits for the seat; '' for the caller's own answer
  const held = () => Effect.gen(function* () {
    yield* stopWithdrawn();
    if (queued && ['dialog', 'limit', 'busy', 'unknown'].includes(SEAT_NOW)) return yield* exit(75);
    if (!['dialog', 'limit', 'busy'].includes(SEAT_NOW)) return '';
    return yield* toQueue(SEAT_NOW);
  });
  let onDie = false; // ON_DIE=intent_lost: a die after the intent ends it in the log
  const body = Effect.gen(function* () {
    if (!queued) { // a queued delivery has its DISPATCH_QUEUED line
      INTENT = procId(process.pid);
      const ask: Ask = { seat, task, since, contract, reassign, intent: INTENT };
      const d = yield* transact(teamDir, conf, (log) => accept(log, conf, ask, { send: true }, procRuns));
      if (!d.ok) return yield* refused(d.why, d.runs);
      onDie = true;
    }
    const clear = clearCmd(kind);
    if (clear !== '-') {
      if (seatSend(t, 'command', seat, clear) !== 0) { const q = yield* held(); if (q !== '') return q; return yield* die(`could not reach ${seat} (${SEAT_NOW}).`); }
      sleep(MODEL_WAIT);
      if (!waitForState(t, seat, DISPATCH_WAIT, ['idle', 'done'])) {
        yield* stopWithdrawn();
        // a dialog opened after the clear: the task waits for its answer, it has not failed
        if (!seatMayTypeIO(t, 'command', seat)) { const q = yield* held(); if (q !== '') return q; }
        return yield* die(`${seat} did not come back to idle after ${clear} (${SEAT_NOW}; see its pane).`);
      }
    }
    // model: a fix round from round 4 on runs one tier higher; every other task runs the seat's own model
    let model = '';
    const mark = `${teamDir}/seats/${seat}.escalated`, escalateModel = setting('escalate_model', '');
    if (kind === 'claude') {
      // the seat's own model is known only from its arguments: without one, no escalation (it could not be undone)
      if (escalate && escalateModel !== '' && seatModelArg(me.args) !== '') { model = escalateModel; mkdirSync(B(`${teamDir}/seats`), { recursive: true }); writeFileSync(B(mark), ''); }
      else if (escalate) say(`squad dispatch: no --escalate for ${seat} (no escalate_model, or no --model in its seat line).`);
      else if (existsSync(B(mark))) model = seatModelArg(me.args);
      if (model !== '') {
        if (seatSend(t, 'command', seat, `/model ${model}`) !== 0) { const q = yield* held(); if (q !== '') return q; model = ''; } // refused: its model stays, and so does the mark
        else if (!escalate) rmSync(B(mark), { force: true });
        sleep(MODEL_WAIT);
        waitForState(t, seat, DISPATCH_WAIT, ['idle', 'done']);
      }
    }
    // the seat must be at its own prompt, with no menu open (Gas Town: WaitForRuntimeReady)
    waitReady(t, seat, kind, DISPATCH_WAIT);
    if (!queued && stateNow(t, seat) === 'working') { yield* stopWithdrawn(); return yield* toQueue('busy'); }
    if (!started) yield* guard(); // again: the plan may have changed during the waits above
    let tries = Math.min(DISPATCH_WAIT, 5);
    const tag = usageTag(usageClaude(), usageCodex()); // slow: not under the lock
    // one look decides, logs and sends; a screen that is being drawn, or one failed answer of herdr, is asked again
    let rc: number, why = '', runs = false;
    for (;;) {
      rc = seatSendTask(t, seat, text, () => {
        const ask: Ask = { seat, task, since, contract, reassign, intent: INTENT };
        let d;
        // in the lock, before the DISPATCH line, as bash's dispatch_line: the seat's note goes, a reviewer's report is named
        const steps = (): void => {
          try { rmSync(B(`${teamDir}/seats/${seat}.note`), { force: true }); } catch { /* rm -f: a folder there stays, the dispatch goes on */ }
          if (role === 'reviewer') put(`${teamDir}/seats/${seat}.review`, `${task} ${rfile}`); // its verdict reads this report
        };
        try { d = permitSync(teamDir, conf, INTENT, (log) => dispatchLine(log, conf, ask, String(round), model, tag, procRuns), steps); }
        catch { why = `not sent: cannot write ${teamDir}/events.log.`; return false; }
        if (!isPermit(d)) { why = d.ok ? '' : d.why; runs = d.ok ? false : d.runs; return false; }
        onDie = false;
        return d;
      });
      if (rc === 2 || rc === 3) yield* stopWithdrawn();
      if (rc === 3) return yield* refused(why, runs);
      if (rc === 2 && (SEAT_NOW === 'starting' || SEAT_NOW === 'unknown') && tries > 0) { tries--; sleep(1); continue; }
      break;
    }
    if (rc === 2) {
      const q = yield* held(); if (q !== '') return q;
      yield* logEvent(teamDir, conf, seat, task, 'DISPATCH_FAILED', `not at its prompt (${SEAT_NOW})${contractTag(contract)}`);
      return yield* die(`${seat} is not at its prompt (a menu, a dialog or its start screen). Read its pane: squad herdr agent read ${seat} --source visible`);
    }
    if (rc !== 0) {
      yield* logEvent(teamDir, conf, seat, task, 'DISPATCH_FAILED', `could not send (${SEAT_NOW})${contractTag(contract)}`);
      return yield* die(`could not send the task to ${seat} (${SEAT_NOW}).`);
    }
    // started = the pane shows a running turn, or the task left the input line (Gas Town: submit_verify.go)
    if (!waitStarted(t, seat, text, DISPATCH_WAIT)) {
      yield* logEvent(teamDir, conf, seat, task, 'DISPATCH_NOT_STARTED', `no running turn in ${DISPATCH_WAIT}s${contractTag(contract)}`);
      return yield* die(`${seat} did not start on ${task} within ${DISPATCH_WAIT}s (${seatNowIO(t, seat)}). Read its pane: squad herdr agent read ${seat} --source visible`);
    }
    say(`${seat} started on ${task} (round ${round}${model !== '' ? `, ${model}` : ''}).`);
    try { uiSyncTick(t); } catch { /* best effort: its sidebar entry now, not at the strip's next tick */ }
    if (deferred === 1) { // the contract follows: queued for the tester, sent when its run ends
      yield* logEvent(teamDir, conf, seat, task, 'CONTRACT_DEFERRED', 'the tester was in a run');
      if (!isFile(`${teamDir}/reports/${task}-contract.md`) && !contractAsked(readLines(teamDir), lead, tester, task, since)) {
        const r = spawnSync(toOs(self[0]!), [...allToOs(self.slice(1)), ...allToOs(['dispatch', tester, task, '--contract'])], { stdio: 'ignore', env: { ...process.env, SQUAD_DISPATCH_SINCE: String(since), SQUAD_DISPATCH_QUEUED: '0', SQUAD_CONTRACT_DEFERRED: '0' } });
        if (r.status !== 0 && withdrawnWhy(t, task, since, tester, 1) === '') {
          yield* logEvent(teamDir, conf, tester, task, 'DISPATCH_LOST', 'the contract that squad sends itself was not sent contract=1'); // the next one is the lead's (waitDispatched)
          say(`squad dispatch: the contract for ${task} could not be sent to ${tester}; send it: squad dispatch ${tester} ${task} --contract`);
          leadLine(t, `[squad] the contract for ${task} was not sent to ${tester}: send it again (${sq()} dispatch ${tester} ${task} --contract).`);
        }
      }
    }
    return '';
  });
  return yield* body.pipe(Effect.ensuring(Effect.sync(unlock)), Effect.tapError((e) => (onDie && e.code === 1
    ? Effect.ignore(logEvent(teamDir, conf, seat, task, 'DISPATCH_FAILED', `id=${INTENT} intent=ended ${e.message}${contractTag(contract)}`))
    : Effect.void)));
});

// bash's put: the file by a rename, in one step; a failure is ignored, as in dispatch_line
function put(f: string, text: string): void {
  const tmp = `${f.slice(0, f.lastIndexOf('/'))}/.tmp.${process.pid}.${f.slice(f.lastIndexOf('/') + 1)}`;
  try { writeFileSync(B(tmp), B(`${text}\n`)); renameSync(B(tmp), B(f)); } catch { rmSync(B(tmp), { force: true }); }
}

// $(cd reports && echo <task>-review-*.md): the review files, or the pattern itself when there is none
function reviewList(teamDir: string, task: string): string {
  let names: string[] = [];
  try { names = spawnSync('sh', ['-c', 'cd "$1" && echo "$2"-review-*.md', 'sh', toOs(`${teamDir}/reports`), toOs(task)], { encoding: 'latin1' }).stdout.replace(/\n$/, '').split(' '); } catch { /* none */ }
  return names.join(' ');
}

// A contract request already waiting, being sent, or sent since this dispatch began: no second one
function contractAsked(lines: readonly Line[], lead: string, tester: string, task: string, since: number): boolean {
  const attempts = new Attempts(lead), asks = new Set<string>();
  let q = false;
  for (const l of lines) {
    if (l.intent && arg(l, 'contract') === '1') asks.add(arg(l, 'id'));
    if (attempts.step(l)) continue;
    if (!l.date.includes(' ') || l.task !== task) continue;
    if (l.seat === lead && l.event === 'WITHDRAWN') q = false;
    if (l.seat === tester) {
      if (l.event === 'DISPATCH_QUEUED') q = true;
      else if (l.event === 'DISPATCH') q = l.nr > since && arg(l, 'contract') === '1';
      else if (/^DISPATCH_(DROPPED|FAILED|LOST|NOT_STARTED)$/.test(l.event)) q = false;
    }
  }
  for (const [x, a] of attempts.sending()) if (asks.has(x) && a.seat === tester && a.task === task) q = true;
  return q;
}
