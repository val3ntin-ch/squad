// events.log and the team lock. The lock is a SQLite write transaction on .team/.lock.db: one holder at a time, and
// the kernel frees it when its process ends, also on kill -9 (report 048, prototype: 0 stuck in 50 rounds).
import { Effect } from 'effect';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { parseLog, type Line } from '../core/codec.ts';
import { ledgerLines, type Decision } from '../core/dispatch.ts';
import type { Team } from '../core/project.ts';
import { Die } from './die.ts';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
const LOCK_WAIT_MS = 120_000; // bash's mutex gives up after about 2 min

// log_event's date: local time, as `date '+%Y-%m-%d %H:%M:%S'`
export function stamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function readLines(teamDir: string): Line[] {
  const log = `${teamDir}/events.log`;
  return existsSync(bytes(log)) ? parseLog(readFileSync(bytes(log)).toString('latin1')) : [];
}

// in the team lock: a last line cut by an append that stopped (a full disk, a kill) gets its newline first, so a new line
// is never glued onto it (bash's >> would glue it)
const append = (teamDir: string, lines: readonly string[]): void => {
  if (lines.length === 0) return;
  const f = bytes(`${teamDir}/events.log`);
  let torn = false;
  try { const fd = openSync(f, 'r'); try { const n = fstatSync(fd).size; const b = Buffer.alloc(1); torn = n > 0 && readSync(fd, b, 0, 1, n - 1) === 1 && b[0] !== 10; } finally { closeSync(fd); } } catch { /* no log yet */ }
  appendFileSync(f, bytes(`${torn ? '\n' : ''}${lines.map((l) => `${l}\n`).join('')}`));
};

// One move of a task (bash's transact): the lock, the decision on the log as it is now, its lines. The decision reads
// no herdr and no git and does not wait. A refusal appends nothing. Throws when the lock or the log cannot be used.
// before: the decision's own file steps, in the lock and before its lines (bash's dispatch_line: the note, the .review)
// waitMs: how long to wait for the lock (the watch's looks wait less: a lock that stays ends the look, not the watch)
export function transactSync(teamDir: string, team: Team, decide: (log: readonly Line[]) => Decision, before?: () => void, waitMs = LOCK_WAIT_MS): Decision {
  const db = new DatabaseSync(bytes(`${teamDir}/.lock.db`), { timeout: waitMs }); // the path's own bytes, as every file of the team
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const log = readLines(teamDir);
      const d = decide(log);
      if (d.ok) { before?.(); append(teamDir, ledgerLines(log, team, d.events, stamp())); }
      return d;
    } finally { db.exec('COMMIT'); }
  } finally { db.close(); }
}
// A Permit: the right to make one outside move (architecture point 4). Only permitSync makes one, after the commit that
// appended the move's own intent line, so a move whose line is not in the log has no permit and cannot be made.
declare const PERMIT: unique symbol;
export interface Permit { readonly [PERMIT]: true; readonly id: string }
export function permitSync(teamDir: string, team: Team, id: string, decide: (log: readonly Line[]) => Decision, before?: () => void): Permit | Decision {
  const d = transactSync(teamDir, team, decide, before);
  return d.ok ? ({ id } as Permit) : d;
}
export const isPermit = (p: Permit | Decision): p is Permit => !('ok' in p);

export const transact = (teamDir: string, team: Team, decide: (log: readonly Line[]) => Decision) =>
  Effect.try({ try: () => transactSync(teamDir, team, decide), catch: () => new Die({ message: `not sent: cannot write ${teamDir}/events.log.`, code: 1 }) });

// log_event outside a move: one event and its warning line
export const logEvent = (teamDir: string, team: Team, seat: string, task: string, event: string, detail = '') =>
  Effect.try({
    try: () => append(teamDir, ledgerLines(readLines(teamDir), team, [{ seat, task, event, detail }], stamp())),
    catch: () => new Die({ message: `cannot write ${teamDir}/events.log.`, code: 1 }),
  });
