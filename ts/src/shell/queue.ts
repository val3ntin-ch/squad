// A seat's queue (bash's dispatch_queue): a pending file per waiting dispatch (a candidate first, then first come,
// first served) and one delivery lock, a symlink to its owner's pid. The waiter is a detached `squad-ts _queue`
// process; it sends the task with `squad-ts dispatch` when the seat is free.
import { Effect } from 'effect';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { contractKind } from '../core/codec.ts';
import { queuedSent, accept, type Ask } from '../core/dispatch.ts';
import { openTasks, taskState } from '../core/project.ts';
import { seatState } from '../core/seat.ts';
import { allToOs, toOs } from './bytes.ts';
import { die, Die } from './die.ts';
import { agentList, isAgentList } from './herdr.ts';
import { logEvent, readLines, transact } from './ledger.ts';
import { procRuns } from './proc.ts';
import { entries, QUEUE_MAX, queueAhead, queueLockHeld, queueOlder, queuePending, seatBusy } from './busy.ts';
import { SEAT_NOW, nowS, seatMayTypeIO, seatSend, sleep, type Team } from './seat.ts';
import { sq } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const env = (k: string, d: string): string => process.env[k] || d; // bash's ${VAR:-default}: empty is unset
export const QUEUE_WAIT = (): number => Number(env('SQUAD_DISPATCH_QUEUE_WAIT', '7200'));
const TELL_AFTER = (): number => Number(env('SQUAD_QUEUE_TELL', '120'));
export const POLL = (): number => Number(env('SQUAD_QUEUE_POLL', '15'));

// request_kind: 1 for a contract request (the option after seat, task and --escalate), else 0
// every line that ends a dispatch says which one: 1 a contract, 0 the task. DISPATCH_FAILED
// and DISPATCH_NOT_STARTED: the seat was cleared, so its earlier DISPATCH ends too; DISPATCH_LOST and DISPATCH_DROPPED: a request ended before its send, and what the seat does goes on
export const contractTag = (contract: 0 | 1): string => ` contract=${contract}`;
export function requestKind(args: readonly string[]): 0 | 1 {
  let i = args.length >= 2 ? 2 : 0; // bash's shift 2 shifts nothing when there are fewer
  if (args[i] === '--escalate') i++;
  return args[i] === '--contract' ? 1 : 0;
}

export const eventsCount = (teamDir: string): number => readLines(teamDir).length;

// request_withdrawn: after that line the lead withdrew the task or moved it from the seat, or, for a contract, a dev
// reported it DONE. '' or the reason.
export function withdrawnWhy(t: Team, task: string, since: number, seat: string, contract: 0 | 1): string {
  const row = taskState(readLines(t.teamDir), t.conf, task, { seat, since, contract }).split('\n').find((l) => l.startsWith('gone '));
  return row === undefined ? '' : row.slice('gone '.length);
}

// tell_lead: squad's own message to the lead; false: not sent now. lead_line: a line not sent is kept for the watch.
export const tellLead = (t: Team, text: string): boolean => seatSend(t, 'message', t.conf.lead, text) === 0;
// lead_keep: a line for the lead that the watch sends (written whole: a hidden temp file, then a rename). mine: under this
// process's claim, because it sends the line itself; the watch gives the line of a dead claimer back (leadLinesTick).
export function leadKeep(t: Team, text: string, mine = false): string {
  const d = `${t.teamDir}/observer/.lead-lines`;
  mkdirSync(B(d), { recursive: true });
  const f = `${nowS()}-${process.pid}-${Math.floor(Math.random() * 32768)}`;
  const to = `${d}/${mine ? `.claim.${process.pid}.` : ''}${f}`;
  writeFileSync(B(`${d}/.tmp.${process.pid}.${f}`), B(`${text}\n`));
  renameSync(B(`${d}/.tmp.${process.pid}.${f}`), B(to));
  return to;
}
export function leadLine(t: Team, text: string): boolean {
  if (tellLead(t, text)) return true;
  leadKeep(t, text); // bash's lead_line calls lead_keep: a watch never claims a half-written line
  return false;
}

export interface QueueAsk {
  readonly seat: string; readonly task: string; readonly args: readonly string[]; // the dispatch arguments, without --reassign
  readonly asked: string; // since of cmd_dispatch ('' when none): a withdrawal during its waits counts
  readonly reassign: boolean; readonly intent: string; readonly why: string; // SEAT_NOW: the state that holds it
}

// dispatch_queue: the request is accepted in the lock and a waiter starts; the call returns at once
export const dispatchQueue = (t: Team, repo: string, q: QueueAsk, self: readonly string[]) => Effect.gen(function* () {
  const contract = requestKind(q.args);
  mkdirSync(B(`${t.teamDir}/seats/${q.seat}.pending`), { recursive: true });
  const since = eventsCount(t.teamDir); // before the QUEUED line: a DISPATCH right after it still counts
  if (queueAhead(t, q.seat) >= QUEUE_MAX) return yield* die(`${QUEUE_MAX} requests wait for ${q.seat} already, so ${q.task} was not queued: each is a process that waits with no time limit. ${sq()} queue ${q.seat} lists them; withdraw what is not needed (${sq()} done ${t.conf.lead} <ID> WITHDRAWN).`);
  const from = q.asked !== '' ? q.asked : String(since);
  const ask: Ask = { seat: q.seat, task: q.task, since: Number(from), contract, reassign: q.reassign, intent: q.intent };
  const d = yield* transact(t.teamDir, t.conf, (log) => accept(log, t.conf, ask, { send: false, why: q.why }, procRuns));
  if (!d.ok) return yield* refused(d.why, d.runs);
  const log = `${t.teamDir}/seats/${q.seat}.queue.log`;
  let fd: number | undefined;
  try { fd = openSync(B(log), 'a'); } catch { /* no waiter */ }
  let c: ChildProcess | undefined;
  if (fd !== undefined) {
    try { c = spawn(toOs(self[0]!), [...allToOs(self.slice(1)), ...allToOs(['_queue', q.seat, q.task, from, String(since), String(contract), ...q.args])], { stdio: ['ignore', fd, fd] }); // in the caller's process group, as bash's ( ... ) & disown
      c.on('error', () => { /* c.pid is undefined: said below */ });
      c.unref();
    } catch { /* some system errors are thrown (ENOMEM), others come as an event (EAGAIN) */ }
    closeSync(fd);
  }
  if (c?.pid === undefined) { // no process could start: nothing would ever send it
    yield* logEvent(t.teamDir, t.conf, q.seat, q.task, 'DISPATCH_LOST', `its waiter did not start: not sent${contractTag(contract)}`);
    return yield* die(`${q.task} was not queued for ${q.seat}: the process that waits for the seat did not start. Send it again.`);
  }
  // the request, written now (bash's subshell writes it at once), by this call alone: the waiter finds it by its number
  try { writeRequest(t, q.seat, q.task, c.pid, from, q.args); } catch { /* the waiter finds none: it logs DISPATCH_LOST and tells the lead */ }
  const shown = log.startsWith(`${repo}/`) ? log.slice(repo.length + 1) : log;
  if (q.why === 'dialog') return `${q.seat} shows a dialog or a question: ${q.task} waits and is sent when it is answered (queued; log: ${shown}).\n`;
  if (q.why === 'limit') return `${q.seat} is at its usage limit: ${q.task} waits and is sent when the limit is over (queued; log: ${shown}).\n`;
  return `${q.seat} is busy: ${q.task} waits and is sent when ${q.seat} is free (queued; log: ${shown}).\n`;
});

// dispatch_refused: a queued delivery waits while another dispatch of its task is being sent (exit 75)
export const refused = (why: string, runs: boolean) =>
  process.env.SQUAD_DISPATCH_QUEUED === '1' && runs ? Effect.fail(new Die({ message: '', code: 75 })) : die(why);

// a waiter's request file, <rank><time in ns>-<waiter's pid>-<task>, NUL-separated: after a restart the lead is told
// (report_lost_requests). A candidate goes before task tests and contracts (ticket 047a).
function writeRequest(t: Team, seat: string, task: string, pid: number, asked: string, args: readonly string[]): string {
  const rank = task.startsWith('CANDIDATE-') ? '0' : '2';
  const ns = (BigInt(Date.now()) * 1_000_000n + process.hrtime.bigint() % 1_000_000n).toString().slice(0, 19);
  const f = `${t.teamDir}/seats/${seat}.pending/${rank}${ns}-${pid}-${task}`;
  writeFileSync(B(f), B([`squad-request ${asked}`, ...args].map((a) => `${a}\0`).join('')));
  return f;
}

// The waiter: squad-ts _queue <seat> <task> <asked> <since> <contract> <dispatch arguments...>
export async function queueWaiter(t: Team, repo: string, argv: readonly string[], self: readonly string[]): Promise<number> {
  const [seat = '', task = '', asked = '', sinceS = '0', con = '0', ...args] = argv;
  const since = Number(sinceS), contract: 0 | 1 = con === '1' ? 1 : 0;
  const me = String(process.pid);
  const pend = `${t.teamDir}/seats/${seat}.pending`;
  const log = (ev: string, detail: string): void => { Effect.runSync(Effect.ignore(logEvent(t.teamDir, t.conf, seat, task, ev, `${detail}${contractTag(contract)}`))); };
  // <rank><ns>-<pid>-<task>: mine by its number and task (a task's name can hold "-<number>-")
  const isMine = (n: string): boolean => { const [, pid, ...rest] = n.split('-'); return pid === me && rest.join('-') === task; };
  // the call that started this waiter writes its request file, and only it: one file a waiter (it is there in microseconds)
  let own: string | undefined;
  // the newest that is mine: an older one is of a stopped waiter whose number this one got again
  for (let k = 0; k < 50 && (own = entries(pend).filter(isMine).at(-1)) === undefined; k++) sleep(0.2);
  if (own === undefined) { // the call died or could not write it: the accepted dispatch is lost, and said so
    log('DISPATCH_LOST', 'its request file was never written: not sent');
    leadLine(t, `[squad] ${task} was queued for ${seat}, but its request file was never written, so it was not sent. When it is still needed, send it again: ${sq()} dispatch ${seat} ${task}${contract === 0 ? '' : ' --contract'}.`);
    return 1;
  }
  let mine = `${pend}/${own}`;
  const lockd = `${t.teamDir}/seats/${seat}.dispatching`;
  const linked = (): string | undefined => { try { return readlinkSync(B(lockd), { encoding: 'buffer' }).toString('latin1'); } catch { return undefined; } };
  // my file, found by my number: 'squad queue' moves it by renaming it. False: it is gone, or no longer names me
  const place = (): boolean => {
    for (let k = 1; k <= 3; k++) {
      if (existsSync(B(mine))) return true;
      const f = entries(pend).filter(isMine).at(-1);
      if (f !== undefined) { mine = `${pend}/${f}`; return true; }
      if (k < 3) sleep(0.2);
    }
    return false;
  };
  // A waiter stopped by a signal (a restart) keeps its file, so report_lost_requests can tell the lead. The handlers
  // run while the loop waits (an async timer); a signal during a delivery is handled when the delivery has ended,
  // as bash runs its trap after the foreground command.
  let keep = false;
  const end = (code: number): never => {
    if (!keep && place()) rmSync(B(mine), { force: true });
    if (linked() === me) rmSync(B(lockd), { force: true });
    process.exit(code);
  };
  for (const [sig, code] of [['SIGHUP', 129], ['SIGTERM', 143], ['SIGINT', 130]] as const) process.on(sig, () => { keep = true; end(code); });
  const wait = (secs: number): Promise<void> => new Promise((r) => setTimeout(r, secs * 1000));
  const sent = (): boolean => (contract === 1 && isFile(`${t.teamDir}/reports/${task}-contract.md`)) || queuedSent(readLines(t.teamDir), seat, task, since, contract);
  const withdrawn = (): string => withdrawnWhy(t, task, asked !== '' ? Number(asked) : since, seat, contract);
  // 061: a waiting task has no time limit: it ends when it is sent or withdrawn, or when its seat was gone for a whole QUEUE_WAIT
  // dispatches of the same moment all saw a free place: near the limit each counts again, once all have their file
  const came = own.slice(1);
  if (queueOlder(t, seat, came) >= QUEUE_MAX / 2) await wait(1);
  if (queueOlder(t, seat, came) >= QUEUE_MAX) {
    log('DISPATCH_LOST', `${QUEUE_MAX} requests wait already: not sent`);
    leadLine(t, `[squad] ${task} was not queued for ${seat}: ${QUEUE_MAX} requests wait there already. When it is still needed, send it again later: ${sq()} dispatch ${seat} ${task}${contract === 0 ? '' : ' --contract'}.`);
    end(0);
  }
  let st = '', heldBy = '', mute = false, n = 0, noted = '', sends = '', t0 = nowS(), freeAt = 0, told = false, gone = 0, nth = -1, remind = 0;
  const q0 = t0;
  // not sent at this look: the lead gets a reminder after each QUEUE_WAIT for the first task of the queue, after two for the next one, and so on: the first one can hang; one that cannot be sent is tried at the next look
  const pause = (): Promise<void> => {
    if (n !== nth) { nth = n; remind = t0 + (n + 1) * QUEUE_WAIT(); }
    // gone ends the wait; a free seat has its own line below
    if (t0 >= remind && st !== 'off' && !(n > 0 && (st === 'idle' || st === 'done'))) {
      const why = heldBy !== '' ? heldBy : sends !== '' ? sends : st === 'working' && openTasks(readLines(t.teamDir), t.conf.lead).has(seat) ? 'it works on its open task' : `its state: ${st}`;
      // tellLead, here and below: a line kept for later could be false when the lead reads it
      if (tellLead(t, `[squad] ${task} still waits for ${seat} after ${Math.trunc((t0 - q0) / 60)} min (${n > 0 ? `${n} before it in the queue, ` : ''}${why}). It stays in the queue.`)) remind = t0 + (n + 1) * QUEUE_WAIT();
    }
    return wait(POLL());
  };
  for (;;) {
    const t1 = nowS(), dt = t1 - t0;
    t0 = t1;
    // a longer step is a sleep of the machine, in which nobody could see the seat; a usage limit ends by itself, and the lead knows of it
    const asleep = dt > 300 + Math.trunc(POLL());
    if (st === 'limit' || asleep) remind += dt;
    if (asleep) freeAt = 0; else if (st === 'off') gone += dt;
    if (st !== 'off') gone = 0;
    try { statSync(B(t.teamDir)); } catch { end(0); } // the team is gone: nothing to send to
    if (!place()) { // without its place it would wait for itself, and every later waiter behind it
      log('DISPATCH_LOST', 'its place in the queue was removed or renamed: not sent');
      leadLine(t, `[squad] ${task} waits no longer for ${seat}: its file in the queue was removed or renamed, so it was not sent. When it is still needed, send it again: ${sq()} dispatch ${seat} ${task}${contract === 0 ? '' : ' --contract'}.`);
      end(0);
    }
    let why = withdrawn();
    if (why !== '') { log('DISPATCH_DROPPED', why); end(0); }
    if (sent()) { log('DISPATCH_DROPPED', 'already sent or done'); end(0); }
    const list = agentList(t.teamDir, '');
    mute = !isAgentList(list);
    const ag = mute ? 'unreadable' : list;
    st = seatState(ag, seat) ?? 'off';
    heldBy = seatBusy(t, repo, seat);
    if (heldBy !== '') st = 'working'; // its own heavy run, the heavy queue, or background work (ticket 024)
    if (st === 'off' && gone >= QUEUE_WAIT()) break; // after this look: the seat can be back since the last one
    if ((st === 'idle' || st === 'done') && !seatMayTypeIO(t, 'command', seat, ag)) st = SEAT_NOW; // a question, its limit
    n = queueAhead(t, seat, mine);
    const quiet = heldBy === '' || heldBy.startsWith('background');
    const p = (st === 'idle' || st === 'done') && queueLockHeld(t, seat) ? linked() : undefined;
    sends = p === undefined ? '' : `process ${p} has its delivery lock. If ps -p ${p} shows a squad process that hangs, end what it started: pgrep -P ${p}`;
    let note = '', after = TELL_AFTER(); // 061: squad cannot tell what is wrong, so the lead looks
    if (n === 0 && st === 'working' && quiet && !openTasks(readLines(t.teamDir), t.conf.lead).has(seat)) { // a shell it left, or what herdr shows
      note = 'which has no open task but counts as busy. Read its pane: a background command that it left can hold it (ask it to stop that command), or it works on a task that it reported BLOCKED.';
    } else if (n > 0 && (st === 'idle' || st === 'done')) { // an earlier waiter hangs, or another process got its number: the next one says so, and after each whole wait the one behind it; while a delivery runs only so
      if (sends !== '') after = n * QUEUE_WAIT(); else if (n > 1) after = (n - 1) * QUEUE_WAIT();
      note = sends !== '' ? `which is free, but ${sends}.` : `which is free, but an earlier request does not move: ${sq()} queue ${seat} first ${task} puts this one in front.`;
    }
    if (note !== '') {
      if (`${after} ${note}` !== noted) { noted = `${after} ${note}`; freeAt = 0; told = false; }
      freeAt ||= t0;
      if (!told && t0 - freeAt >= after) told = tellLead(t, `[squad] ${task} waits for ${seat}, ${note}`);
    } else if (!mute || heldBy !== '') { // no answer of herdr is no other state
      freeAt = 0;
      if (quiet) told = false; // its run, or its place in the lane: the lead knows the rest already
    }
    if ((st === 'idle' || st === 'done') && !queuePending(t, seat, mine) && !queueLockHeld(t, seat) && link(me, lockd)) {
      if (!place() || queuePending(t, seat, mine)) { rmSync(B(lockd), { force: true }); continue; } // moved before the lock was mine
      st = seatState(agentList(t.teamDir), seat) ?? 'off';
      heldBy = seatBusy(t, repo, seat); if (heldBy !== '') st = 'working';
      why = withdrawn();
      if (why !== '') { log('DISPATCH_DROPPED', why); end(0); }
      if (sent()) { log('DISPATCH_DROPPED', 'already sent or done'); end(0); }
      if (st !== 'idle' && st !== 'done') { rmSync(B(lockd), { force: true }); await pause(); continue; }
      const r = spawnSync(toOs(self[0]!), [...allToOs(self.slice(1)), ...allToOs(['dispatch', ...args])], { stdio: 'inherit', env: { ...process.env, SQUAD_DISPATCH_QUEUED: '1', SQUAD_DISPATCH_SINCE: asked !== '' ? asked : String(since) } });
      await new Promise((r) => setImmediate(r)); // a signal that came during the delivery is handled now
      const rc = r.status ?? 1;
      if (rc === 0) end(0);
      if (rc === 75) { rmSync(B(lockd), { force: true }); await pause(); continue; } // the seat cannot take it now: the task waits on
      // refused before it was sent (a gate, the round limit): the queued copy ends here, so it holds the task no longer (ticket 033)
      if (!readLines(t.teamDir).some((l) => l.nr > since && !l.intent && l.date.includes(' ') && l.seat === seat && l.task === task && /^DISPATCH(_FAILED|_NOT_STARTED|_DROPPED|_LOST)?$/.test(l.event) && contractKind(l, l.event === 'DISPATCH' ? 0 : contract) === contract)) {
        log('DISPATCH_LOST', `queued dispatch refused (exit ${rc})`);
      }
      if (!tellLead(t, `[squad] the queued dispatch of ${task} to ${seat} failed: ${t.teamDir}/seats/${seat}.queue.log`)) keep = true; // the watch tells the lead
      end(1);
    }
    await pause(); // working, a dialog, a usage limit, off: wait
  }
  const mins = Math.trunc(gone / 60);
  log('DISPATCH_LOST', `${seat} was gone for ${mins} min: not sent`);
  if (!tellLead(t, `[squad] ${task} was not sent: ${seat} was not there for ${mins} min. When it is still needed and ${seat} runs again, send it again: ${sq()} dispatch ${seat} ${task}${contract === 0 ? '' : ' --contract'}.`)) keep = true;
  return end(0);
}

const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };

// ln -s <me> <lock>: made in one step, or a failure
export function link(me: string, lockd: string): boolean {
  try { symlinkSync(me, B(lockd)); return true; } catch { return false; }
}
