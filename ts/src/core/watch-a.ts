// The watch's decisions (ticket 048d2), pure: the lost-requests check, the watchdog and the herdr view.
import { contractKind, type Line } from './codec.ts';

const dated = (l: Line): boolean => l.date.includes(' '); // awk's D ~ / /: an intent's task and event are '-'
const contractOf = (l: Line): 0 | 1 => contractKind(l, 0);

// report_lost_requests: the newest send of this seat, task and purpose is a DISPATCH that did not fail afterwards; a
// DISPATCH_QUEUED of the same purpose is a new request
export function lostDelivered(log: readonly Line[], seat: string, task: string, contract: 0 | 1): boolean {
  let ok = false, k: 0 | 1 = 0;
  for (const l of log) {
    if (!dated(l) || l.seat !== seat || l.task !== task) continue;
    if (l.event === 'DISPATCH') { k = contractOf(l); if (k === contract) ok = true; }
    else if (l.event === 'DISPATCH_QUEUED') { if (contractOf(l) === contract) ok = false; }
    else if ((l.event === 'DISPATCH_NOT_STARTED' || l.event === 'DISPATCH_FAILED') && contractKind(l, k) === contract) ok = false;
  }
  return ok;
}

// a request file of an older squad has no line of its own: the newest QUEUED line that is not after the file's time
export function queuedBefore(log: readonly Line[], seat: string, task: string, at: string): number {
  let n = 0;
  for (const l of log) if (dated(l) && l.seat === seat && l.task === task && l.event === 'DISPATCH_QUEUED' && l.date <= at) n = l.nr;
  return n;
}

export const lostText = (seat: string, task: string, contract: 0 | 1, sq = 'squad'): string =>
  `[squad] ${task} waited for ${seat} and was not sent when squad checked (its waiter stopped, for example at a herdr restart). Check the seat first; if it does not have the task, send it again: ${sq} dispatch ${seat} ${task}${contract === 1 ? ' --contract' : ''}. (Notification: first finish what you were doing.)`;

// clip with LC_ALL=en_US.UTF-8: the first n characters, a broken byte counts as one
export function clip(n: number, s: string): string {
  let i = 0;
  for (let c = 0; i < s.length && c < n; c++) {
    const b = s.charCodeAt(i);
    let len = b >= 0xc2 && b < 0xe0 ? 2 : b >= 0xe0 && b < 0xf0 ? 3 : b >= 0xf0 && b < 0xf5 ? 4 : 1;
    for (let k = 1; k < len; k++) if (i + k >= s.length || (s.charCodeAt(i + k) & 0xc0) !== 0x80) { len = 1; break; }
    i += len;
  }
  return s.slice(0, i);
}

const PHASE_EVENT = /^(DISPATCH|DONE|PASS|FAIL|APPROVE|CHANGES|BLOCKED|HEAVY_START|HEAVY_END|MERGE|CONTRACT)$/;
export interface Phase { readonly task: string; readonly phase: string; readonly when: string; readonly at: number }
// seat_phase: the seat's newest step, in plain words; a failed start ends only the attempt it belongs to
export function seatPhase(log: readonly Line[], seat: string, role: string, once: boolean): Phase | undefined {
  let t = '', e = '', d = '', w = '', at = 0;
  for (const l of log) {
    if (l.seat !== seat || l.task === '-') continue;
    const ww = l.date.includes(' ') ? l.date : '';
    if ((l.event === 'DISPATCH_FAILED' || l.event === 'DISPATCH_NOT_STARTED') && l.task === t && e === 'DISPATCH') { e = l.event; d = l.raw; w = ww; at = l.nr; continue; }
    if (PHASE_EVENT.test(l.event)) { t = l.task; e = l.event; d = l.raw; w = ww; at = l.nr; }
  }
  if (t === '') return undefined;
  const p = e === 'DISPATCH'
    ? role === 'dev' ? 'CODING' : role === 'tester' ? (d.includes('contract=1') ? 'WRITING CONTRACT' : t.startsWith('CANDIDATE-') ? 'TESTING CANDIDATE' : 'TESTING')
      : role === 'reviewer' ? 'REVIEWING' : role === 'planner' ? 'PLANNING' : 'WORKING'
    : ({ DISPATCH_FAILED: 'NOT STARTED', DISPATCH_NOT_STARTED: 'NOT STARTED', HEAVY_START: 'RUNNING CHECKS', HEAVY_END: d.includes('rc=0 ') ? 'CHECKS PASSED' : 'CHECKS FAILED',
      DONE: role !== 'dev' ? 'DONE' : once ? 'WAITS FOR REVIEW' : 'WAITS FOR TEST', PASS: 'TEST PASSED', FAIL: 'TEST FAILED', APPROVE: 'APPROVED', CHANGES: 'CHANGES ASKED', MERGE: 'MERGED',
      CONTRACT: 'CONTRACT WRITTEN', BLOCKED: 'BLOCKED' } as Record<string, string>)[e] ?? '';
  return { task: t, phase: p, when: w, at };
}

const FINISHED = /^(WAITS.*|DONE|TEST PASSED|TEST FAILED|APPROVED|CHANGES ASKED|CHECKS PASSED|CHECKS FAILED|CONTRACT WRITTEN)$/;
// seat_follow: a finished seat follows what happened to its task later; an active step stays
export function seatFollow(log: readonly Line[], task: string, phase: string, role: string, at: number): string {
  if (!FINISHED.test(phase)) return phase;
  let later = '';
  for (const l of log) if (l.nr > at && l.task === task && /^(MERGE|PASS|FAIL|APPROVE|CHANGES|SENT_BACK|DISPATCH)$/.test(l.event)) later = l.event;
  switch (later) {
    case 'MERGE': return 'MERGED';
    case 'SENT_BACK': return 'SENT BACK';
    case 'PASS': return role === 'tester' ? phase : 'TEST PASSED';
    case 'FAIL': return role === 'tester' ? phase : 'TEST FAILED';
    case 'APPROVE': return role === 'reviewer' ? phase : 'APPROVED';
    case 'CHANGES': return role === 'reviewer' ? phase : 'CHANGES ASKED';
    default: return phase;
  }
}

// plan_state: the newest plan and its own steps (task "-" is the plan with no task)
export function planState(log: readonly Line[]): { task: string; phase: string; when: string; goal: string } | undefined {
  let p = '', last = '', w = '', g = '';
  for (const l of log) {
    if (!l.date.includes(' ')) continue;
    if (l.event === 'PLAN_START') { p = l.task; const i = l.raw.indexOf(' PLAN_START '); g = l.raw.slice(i + 12); last = l.event; w = l.date; continue; }
    if (l.event.startsWith('PLAN_') && p !== '' && l.task === p) { last = l.event; w = l.date; }
  }
  if (p === '') return undefined;
  return { task: p === '-' ? 'PLAN' : p, phase: last === 'PLAN_APPROVED' ? 'PLAN APPROVED' : last === 'PLAN_CRITIQUE' ? 'IN CRITIQUE' : 'PLANNING', when: w, goal: g };
}

const trim = (s: string): string => s.replace(/^ +| +$/g, '');
// task_title: the task's title in TASKS.md, without backticks and without a " [..." tail
export function taskTitle(tasks: string, id: string): string {
  for (const r of tasks.split('\n')) {
    const f = r.split('|');
    if (trim(f[1] ?? '') === id) return trim(f[2] ?? '').replace(/`/g, '').replace(/ \[.*/, '');
  }
  return '';
}

// the number of rows of TASKS.md that are merged, and of all task rows
export function tasksDone(tasks: string): { merged: number; total: number } {
  const rows = tasks.split('\n');
  return { merged: rows.filter((r) => /^\| *T-[^|]*\|[^|]*\|[^|]*\| *\**merged/.test(r)).length, total: rows.filter((r) => /^\| *T-[0-9]/.test(r)).length };
}

// the tasks a candidate tests: each task/T-... branch on its first "- Branch:" line
export function candidateTasks(brief: string): string {
  const row = brief.split('\n').find((r) => r.includes('- Branch:'));
  return row === undefined ? '' : [...row.matchAll(/task\/T-[0-9A-Za-z._-]*[0-9A-Za-z]/g)].map((m) => `${m[0].split('/')[1]} `).join('');
}

// the round of the task's newest dispatch that names one
export function roundOf(log: readonly Line[], task: string): string {
  let n = '';
  for (const l of log) if (l.date.includes(' ') && l.task === task && l.event === 'DISPATCH' && l.raw.includes('round=')) n = l.raw.slice(l.raw.lastIndexOf('round=') + 6).split(' ')[0]!;
  return n;
}

const NOT_TEAM_WORK = /^(IDLE|OBSERVE|STALLED|NOTIFY_NOT_SHOWN|NIGHTLY|ILLEGAL_TRANSITION)$/;
// watchdog_tick: the date of the team's newest own event (the observer's and squad's own notes are no work)
export function lastTeamEvent(log: readonly Line[]): string {
  let d = '';
  for (const l of log) if (!l.intent && l.date.includes(' ') && l.seat !== 'observer' && !NOT_TEAM_WORK.test(l.event) && !l.event.startsWith('SEAT_')) d = l.date;
  return d;
}

// what waits for the lead: a task whose newest event is a verdict, a DONE or a test result, with no queued dispatch after
// it, and (an approved task) no candidate run started after it; "T-1 DONE T-2 APPROVE " (bash: in awk's hash order)
export function waitingForLead(log: readonly Line[]): string {
  const open = new Map<string, number>(), e = new Map<string, string>(), at = new Map<string, number>();
  for (const l of log) {
    if (!l.date.includes(' ')) continue;
    if (l.task.startsWith('CANDIDATE-') && l.event === 'DISPATCH') open.set(l.task, l.nr);
    if (l.task.startsWith('CANDIDATE-') && (l.event === 'PASS' || l.event === 'FAIL')) open.delete(l.task);
    if (l.task.startsWith('T-') && /^(DISPATCH|DISPATCH_QUEUED|DONE|PASS|FAIL|APPROVE|CHANGES|SENT_BACK|MERGE|BLOCKED)$/.test(l.event)) { e.set(l.task, l.event); at.set(l.task, l.nr); }
  }
  const held = Math.max(0, ...open.values());
  return [...e].filter(([t, v]) => /^(DONE|PASS|FAIL|APPROVE|CHANGES|SENT_BACK)$/.test(v) && !(v === 'APPROVE' && held > at.get(t)!)).map(([t, v]) => `${t} ${v} `).join('');
}

// a screen that shows a usage limit, and its "resets ..." words (grep -oE in the C locale: one line, up to "·" or ")")
export const limitShown = (text: string): boolean => /hit your limit|hit your [\s\S]* limit|limit reached|Limit reached|reached your usage limit/.test(text);
export const resetsText = (text: string): string => /resets [^\xc2\xb7)\n]*/.exec(text)?.[0] ?? '';

// Claude's 7-day usage in whole percent, from usage_claude's JSON; a window past its reset is 0 % (nothing)
export function weekPercent(usage: string, now: number): string {
  let j: Record<string, unknown>;
  try { j = JSON.parse(usage) as Record<string, unknown>; } catch { return ''; }
  const or0 = (v: unknown): unknown => (v === null || v === undefined || v === false ? 0 : v);
  const r7 = or0(j.r7);
  if (typeof r7 === 'number' && r7 > 0 && r7 < now) return '';
  const p7 = j.p7;
  if (p7 === null || p7 === undefined || p7 === false) return '';
  return (typeof p7 === 'string' ? p7 : JSON.stringify(p7)).split('.')[0]!;
}
