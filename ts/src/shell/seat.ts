// A seat as squad sees it now: herdr's state, its screen and the records its hooks keep in .team/seats (bash's
// seat_now, seat_may_type, seat_send and the waits). The rules are in core/seat.ts; this file reads and writes.
import type { Permit } from './ledger.ts';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { Line } from '../core/codec.ts';
import type { Conf } from '../core/conf.ts';
import { hasMenu, inputLine, lookReady, OWNER_WAIT_SCREEN, ownerWaitOpen, screenLook, seatMayType, seatNow, seatState, waitEnd, type LocalClock, type SeatFiles } from '../core/seat.ts';
import { agentList, herdr, paneText } from './herdr.ts';
import { readLines } from './ledger.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const readOr = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };
const rm = (p: string): void => rmSync(B(p), { force: true });
export const nowS = (): number => Math.floor(Date.now() / 1000);
export const sleep = (s: number): void => { if (s > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000); };

// the local clock of `date`, as the bash rules read it
const date = (bsd: string[], gnu: string[]): string | undefined => {
  for (const a of [bsd, gnu]) { const r = spawnSync('date', a, { encoding: 'latin1' }); if (r.status === 0) return r.stdout.trim(); }
  return undefined;
};
export const CLOCK: LocalClock = {
  day: (e) => date(['-r', String(e), '+%Y-%m-%d'], ['-d', `@${e}`, '+%Y-%m-%d']),
  epoch: (s) => { const x = date(['-j', '-f', '%Y-%m-%d %H:%M:%S', s, '+%s'], ['-d', s, '+%s']); return x === undefined ? undefined : Number(x); },
};

export interface Team { readonly teamDir: string; readonly conf: Conf }

const kindOf = (t: Team, seat: string): string | undefined => t.conf.seats.find((s) => s.name === seat)?.kind;

// seat_now: <seat> [<agents json> [<its screen text>]] -> its state, one word
export function seatNowIO(t: Team, seat: string, agents?: string, text?: string, log?: readonly Line[]): string {
  const a = agents !== undefined && agents !== '' ? agents : agentList(t.teamDir, '');
  const st = seatState(a, seat);
  if (st === undefined || st === '') return 'unknown';
  if (st === 'blocked') return 'dialog';
  const screen = text ?? paneText(t.teamDir, seat);
  const w = `${t.teamDir}/seats/${seat}.owner-wait`;
  const files: SeatFiles = {};
  for (const [k, f] of [['ownerWait', w], ['free', `${w}.free`], ['background', `${t.teamDir}/seats/${seat}.background`], ['limit', `${t.teamDir}/seats/${seat}.limit`]] as const) {
    const v = readOr(f);
    if (v !== undefined) files[k] = v;
  }
  const r = seatNow({ name: seat, kind: kindOf(t, seat), agents: a, text: screen, now: nowS(), files, log: log ?? readLines(t.teamDir), clock: CLOCK });
  if (r.step.kind === 'mark') writeFileSync(B(`${w}.free`), B(r.step.free));
  else if (r.step.kind === 'unmark') rm(`${w}.free`);
  else if (r.step.kind === 'end') {
    const first = (files.ownerWait ?? '').split('\n')[0]!;
    if (endWait(w, first)) ownerAlertEnd(t, `wait-${seat}`);
    else if (existsSync(B(w))) return 'dialog'; // a new dialog's record took its place: it counts
  }
  if (r.dropLimit) rm(`${t.teamDir}/seats/${seat}.limit`);
  return r.state;
}

// owner_wait_open <seat> <agents json>: the hook's record of a dialog holds. The screen is read only when it can refute
// the record (old enough, the seat not at work), as bash reads it.
export function ownerWaitOpenIO(t: Team, seat: string, agents: string): boolean {
  const w = `${t.teamDir}/seats/${seat}.owner-wait`;
  const ownerWait = readOr(w);
  if (ownerWait === undefined) return false;
  const files: SeatFiles = { ownerWait };
  for (const [k, f] of [['free', `${w}.free`], ['background', `${t.teamDir}/seats/${seat}.background`]] as const) { const v = readOr(f); if (v !== undefined) files[k] = v; }
  const at = /^[0-9]+$/.test(ownerWait.split('\n')[0]!.trim().split(/[ \t]+/)[0] ?? '') ? Number(ownerWait.split('\n')[0]!.trim().split(/[ \t]+/)[0]) : 0;
  const now = nowS();
  const status = seatState(agents, seat) ?? '';
  const kind = kindOf(t, seat);
  const look = now - at >= OWNER_WAIT_SCREEN && kind !== undefined && status !== 'working' ? screenLook(paneText(t.teamDir, seat)) : '';
  const r = ownerWaitOpen({ name: seat, kind, status, look, now, files, log: readLines(t.teamDir) });
  if (r.step.kind === 'mark') writeFileSync(B(`${w}.free`), B(r.step.free));
  else if (r.step.kind === 'unmark') rm(`${w}.free`);
  else if (r.step.kind === 'end') {
    if (endWait(w, ownerWait.split('\n')[0]!)) { ownerAlertEnd(t, `wait-${seat}`); return false; }
    return existsSync(B(w)); // another process ended it, or a new dialog's record took its place
  }
  return r.open;
}

// owner_alert_end: the condition is over; the claim of a caller that tells the owner now goes with its mark (alert.ts)
export const ownerAlertEnd = (t: Team, key: string): void => {
  for (const f of ['.telling', 'held']) rm(`${t.teamDir}/observer/.watchdog/${f}-${key}`);
};

// wait_end: remove the hook's record, but only the one with that first line; a newer record goes back
export function endWait(w: string, first: string): boolean {
  const c = `${w}.claim.${process.pid}`;
  try { renameSync(B(w), B(c)); } catch { return false; }
  if (waitEnd(readOr(c), first)) { rm(c); rm(`${w}.free`); return true; }
  try { linkSync(B(c), B(w)); } catch { /* a newer one is there */ }
  rm(c);
  return false;
}

export let SEAT_NOW = ''; // the state that the last seatMayType found: for the caller's message

export function seatMayTypeIO(t: Team, purpose: string, seat: string, agents?: string, text?: string): boolean {
  SEAT_NOW = seatNowIO(t, seat, agents, text);
  return seatMayType(purpose, SEAT_NOW);
}

// lead_held: the watch clears the lead's conversation now: a message would be lost with it (at most 3 minutes, when that
// watch is gone). whileClearing: the watch's own line goes through.
let clearing = false;
export function whileClearing<A>(f: () => A): A { clearing = true; try { return f(); } finally { clearing = false; } }
function leadHeld(t: Team): boolean {
  if (clearing) return false;
  const [phase, , at] = (readOr(`${t.teamDir}/observer/.lead-clear`) ?? '').split(' ');
  const age = nowS() - Number(at);
  return (phase === 'going' || phase === 'line') && age >= -60 && age < 180;
}

// seat_send: the only prompt that squad types. 3: the caller's line says no; 2: SEAT_TABLE does not allow it now
// (SEAT_NOW); 1: herdr refused it. before: the caller's line in the log, after the look and before the prompt.
// a command or a message; a task goes only through seatSendTask, with its permit
export function seatSend(t: Team, purpose: 'command' | 'message', seat: string, text: string, extra: readonly string[] = []): 0 | 1 | 2 {
  if (!seatMayTypeIO(t, purpose, seat)) return 2;
  if (purpose === 'message' && seat === t.conf.lead && leadHeld(t)) { SEAT_NOW = 'being cleared'; return 2; }
  return herdr(t.teamDir, ['agent', 'prompt', seat, text, ...extra]).ok ? 0 : 1;
}
// The task prompt of a dispatch: typed only with the Permit of its DISPATCH line (architecture point 4); permit() writes
// that line in the lock and returns the permit, or false when the move is refused
export function seatSendTask(t: Team, seat: string, text: string, permit: () => Permit | false): 0 | 1 | 2 | 3 {
  if (!seatMayTypeIO(t, 'task', seat)) return 2;
  if (permit() === false) return 3;
  const r = herdr(t.teamDir, ['agent', 'prompt', seat, text]);
  return r.ok || r.late ? 0 : 1; // too late: herdr can have typed it, and waitStarted reads the pane
}
export function seatPress(t: Team, purpose: string, seat: string, key: string): 0 | 1 | 2 {
  if (!seatMayTypeIO(t, purpose, seat)) return 2;
  return herdr(t.teamDir, ['agent', 'send-keys', seat, key]).ok ? 0 : 1;
}

// seat_state of a fresh agent list; a list that cannot be read is no state
export const stateNow = (t: Team, seat: string, otherwise = '{"result":{"agents":[]}}'): string => seatState(agentList(t.teamDir, otherwise), seat) ?? 'unknown';

// wait_for_state: true once herdr shows one of the states
export function waitForState(t: Team, seat: string, secs: number, states: readonly string[]): boolean {
  const end = nowS() + secs;
  for (;;) {
    if (states.includes(stateNow(t, seat, 'unreadable'))) return true;
    if (nowS() >= end) return false;
    sleep(1);
  }
}

// wait_ready: the pane shows the agent's ready prompt and no menu
export function waitReady(t: Team, seat: string, kind: string, secs: number): boolean {
  const end = nowS() + secs;
  for (;;) {
    if (lookReady(kind, screenLook(paneText(t.teamDir, seat)))) return true;
    if (nowS() >= end) return false;
    sleep(1);
  }
}

// a narrow pane breaks a text between two words or inside one: the input line is compared without blanks, the output above it with one for each run
const oneLine = (s: string): string => s.replace(/[ \t\n\v\f\r]+/g, ' ');
const noBlanks = (s: string): string => s.replace(/[ \t\n\v\f\r]+/g, '');

// wait_started: the pane shows a running turn, or the task left the input line (Gas Town: submit_verify.go)
export function waitStarted(t: Team, seat: string, task: string, secs: number): boolean {
  const key = oneLine(task.split('\n').find((l) => /[^ \t\n\r\f\v]/.test(l)) ?? '').replace(/^ | $/g, '').slice(0, 40) || '(empty)', typed = noBlanks(key);
  const start = nowS(), end = start + secs, half = start + Math.trunc(secs / 2);
  let nudged = false;
  for (;;) {
    const all = paneText(t.teamDir, seat);
    if (hasMenu(all)) return true; // it started and now asks: never press Enter on a menu
    const text = all.split('\n').slice(-15).join('\n');
    if (/esc to interrupt/i.test(text)) return true;
    const cur = noBlanks(inputLine(all));
    if (!cur.includes(typed) && oneLine(text).includes(key)) return true; // submitted: in the transcript, not in the input line
    if (stateNow(t, seat) === 'working' && !cur.includes(typed)) return true;
    // still in the input line halfway: press Enter once, never into a dialog (seatPress asks)
    if (!nudged && nowS() >= half && cur.includes(typed) && seatPress(t, 'enter', seat, 'enter') !== 2) nudged = true;
    if (nowS() >= end) return false;
    sleep(1);
  }
}
