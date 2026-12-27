// The watch's decisions for the owner's wait, the nightly run and the observer's passes (ticket 048d2), pure.
import { num, pastTime } from './seat.ts';
import { arg, type Line } from './codec.ts';
import { QueuedAt } from './watch.ts';

// bash's `read -r a b c`: words on blanks and tabs; the last keeps the rest of the line, trimmed
function readWords(line: string, n: number): string[] {
  const out: string[] = [];
  let s = line.replace(/^[ \t]+/, '');
  for (let i = 1; i < n; i++) {
    const m = /^[^ \t]*/.exec(s)![0];
    out.push(m);
    s = s.slice(m.length).replace(/^[ \t]+/, '');
  }
  out.push(s.replace(/[ \t]+$/, ''));
  return out;
}

// num_in: the number that starts the file's first line, or 0
export const numIn = (text: string | undefined): number => num(readWords((text ?? '').split('\n')[0]!, 2)[0]);

export interface OwnerWait { readonly at: string; readonly nr: string; readonly last: string; readonly what: string }

// `{ read -r at nr last && IFS= read -r what; } <owner-wait`: both lines must end with a newline
export function readOwnerWait(text: string): OwnerWait | undefined {
  const l = text.split('\n');
  if (l.length < 3) return undefined;
  const [at = '', nr = '', last = ''] = readWords(l[0]!, 3);
  return { at, nr, last, what: l[1]! };
}

// awk's `NR > n` with n from -v: a number when it looks like one, else a comparison of strings
const AWK_NUM = /^[ \t\n]*[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?[ \t\n]*$/;
const after = (nr: number, n: string): boolean => (AWK_NUM.test(n) ? nr > Number(n) : String(nr) > n); // awk's string order: latin1 code units are the bytes

// a dated DISPATCH asked for after the line the wait began at ends the wait
export function waitDispatched(log: readonly Line[], nr: string): boolean {
  const asked = new QueuedAt(), own = new Set<string>(); // squad sends a deferred contract itself: it is no answer
  let at = 0;
  return log.some((l) => {
    if (l.date.includes(' ')) at = asked.step(l); // an undated line asks for nothing (bash's ASKED_AWK)
    if (l.event === 'CONTRACT_DEFERRED') own.add(l.task);
    if (/^DISPATCH_(FAILED|LOST|DROPPED)$/.test(l.event) && asked.contract && (at < l.nr || l.raw.includes('contract=1'))) own.delete(l.task); // it was never sent: a later one is the lead's
    if (l.event !== 'DISPATCH' || (l.raw.includes('contract=1') && own.delete(l.task))) return false;
    return l.date.includes(' ') && after(at, nr);
  });
}

// the reminder is due: owner_reminder_hours since the start, or since the newest reminder of this wait (a reminder of
// an earlier wait is older than this wait's start)
export function reminderDue(w: OwnerWait, reminded: number, now: number, hours: number): boolean {
  return now - Math.max(pastTime(w.last, now), pastTime(String(reminded), now)) >= hours * 3600;
}

export interface NightlyRun { readonly id: string; readonly sha: string; readonly concl: string; readonly status: string; readonly at: string; readonly url: string; readonly ts: string }

// jq's tostring: a string as it is, any other value as its JSON
const toStr = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));
// jq's fromdateiso8601: only "YYYY-MM-DDTHH:MM:SSZ"; any other value is 0 (try ... catch 0)
function fromIso(v: unknown): number {
  const m = typeof v === 'string' ? /^([0-9]+)-([0-9]{1,2})-([0-9]{1,2})T([0-9]{1,2}):([0-9]{1,2}):([0-9]{1,2})Z$/.exec(v) : null;
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000 : 0;
}

// the newest run from `gh run list --json ...`, as cmd_nightly reads it with jq and @tsv; undefined: no run to read
export function nightlyRun(json: string): NightlyRun | undefined {
  let j: unknown;
  try { j = JSON.parse(json); } catch { return undefined; }
  if (!Array.isArray(j)) return undefined;
  const r0: unknown = j[0];
  const r = (r0 !== null && typeof r0 === 'object' ? r0 : {}) as Record<string, unknown>;
  const idv = r.databaseId;
  const id = idv === undefined || idv === null || idv === false ? '' : toStr(idv);
  if (!/^[0-9]+$/.test(id)) return undefined;
  // each value: no whitespace, "-" when empty; @tsv doubles a backslash and `read -r` keeps it
  const cell = (v: unknown): string => {
    const s = toStr(v === undefined || v === null || v === false ? '' : v).replace(/[ \t\n\v\f\r]/g, ' ');
    return s === '' ? '-' : s.replaceAll('\\', '\\\\');
  };
  return { id, sha: cell(r.headSha), concl: cell(r.conclusion), status: cell(r.status), at: cell(r.createdAt), url: cell(r.url), ts: cell(fromIso(r.createdAt)) };
}

// the jobs of a failed run that did not pass, "<name> <url>" each, from `gh run view --json jobs`
export function failedJobs(json: string): string[] {
  let j: unknown;
  try { j = JSON.parse(json); } catch { return []; }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return [];
  const js = (j as Record<string, unknown>).jobs;
  const all = Array.isArray(js) ? js : js !== null && typeof js === 'object' ? Object.values(js) : [];
  const out: string[] = [];
  for (const x of all) {
    if (x === null) continue;
    if (typeof x !== 'object' || Array.isArray(x)) break; // jq stops at its error; what it printed stays
    const o = x as Record<string, unknown>;
    const c = o.conclusion === undefined || o.conclusion === null || o.conclusion === false ? '' : o.conclusion;
    if (c === '' || c === 'success' || c === 'skipped' || c === 'neutral') continue;
    const s = (v: unknown): string => (v === undefined ? 'null' : toStr(v));
    out.push(`${s(o.name)} ${s(o.url)}`.replace(/[ \t\n\v\f\r]+/g, ' '));
  }
  return out;
}

// the run is older than 36 hours: the schedule may not be running
export function nightlyOld(ts: string, now: number): string {
  if (!/^[0-9]+$/.test(ts) || Number(ts) <= 0 || now - Number(ts) <= 129600) return '';
  return ` (${Math.floor((now - Number(ts) + 43200) / 86400)} days old: the schedule may not be running)`;
}

// the number of failed jobs and the first 5; the run's page has the others
export function nightlyNames(jobs: readonly string[], url: string): string {
  if (jobs.length === 0) return '';
  const n = jobs.length;
  const names = `${n} failed job${n === 1 ? '' : 's'}: ${jobs.slice(0, 5).join(';').replaceAll(';', '; ')}`;
  return n <= 5 ? names : `${names}; and ${n - 5} more: ${url}`;
}

// team_has_work: a task is open (a dispatch with no merge or withdrawal after it), or a candidate run holds the lock.
// A dispatch that failed or did not start (the seat's next event) closes what that attempt opened, not another seat's.
export function teamHasWork(log: readonly Line[], lock: boolean): boolean {
  const att = new Map<string, string>();
  const run = new Map<string, boolean>();
  const open = new Map<string, number>();
  for (const l of log) {
    if (l.intent || !l.date.includes(' ')) continue; // LEDGER_AWK skips an intent line
    const { seat: S, task: K, event: E } = l;
    const a = att.get(S) ?? '';
    if (!/^(SEAT_|STALLED$|IDLE$|ILLEGAL_TRANSITION$)/.test(E)) att.set(S, ''); // a finding of the watch is not the seat's next event
    if (E === 'HEAVY_START') { run.set(S, K.startsWith('CANDIDATE-')); continue; }
    if (E === 'HEAVY_END') { run.set(S, false); continue; }
    if (K.startsWith('CANDIDATE-')) continue;
    if (E === 'DISPATCH') { open.set(K, (open.get(K) ?? 0) + 1); att.set(S, K); }
    else if ((E === 'DISPATCH_FAILED' || E === 'DISPATCH_NOT_STARTED') && a === K && open.has(K)) {
      const n = open.get(K)! - 1;
      if (n < 1) open.delete(K); else open.set(K, n);
    } else if (E === 'MERGE' || E === 'WITHDRAWN') open.delete(K);
  }
  return open.size > 0 || (lock && [...run.values()].some((x) => x));
}

// the marks that bring a pass: lines of the log with one of these events (grep -c of the raw file)
const MARK = / (MERGE|STALLED|SEAT_STALLED|SEAT_DEAD|SEAT_LOGIN|SEAT_BLOCKED|BLOCKED|RESTART|FAIL)( |$)/;
export const observeMarks = (text: string): number => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').filter((l) => MARK.test(l)).length);

// the work since a pass: dated events that are not the watch's or the observer's own lines
export const observeWork = (log: readonly Line[]): number =>
  log.filter((l) => !l.intent && l.date.includes(' ') && !/^(OBSERVE|IDLE|STALLED|ILLEGAL_TRANSITION|SEAT_[A-Z_]+)$/.test(l.event)).length;

export interface Loss { readonly minutes: string; readonly key: string }
// NOW.md's "Largest loss:" line: its minutes, and its key (the first time in it: when the loss started; else its words
// without the growing numbers)
export function largestLoss(nowMd: string): Loss {
  const line = nowMd.split('\n').find((l) => l.startsWith('Largest loss:')) ?? '';
  const minutes = /^[0-9]+/.exec(line.replace(/^Largest loss: */, ''))?.[0] ?? '';
  const key = /[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?/.exec(line)?.[0] ?? line.replace(/[0-9]/g, '').slice(0, 60);
  return { minutes, key };
}

export interface ObserveFiles { readonly last: string; readonly prevMarks: string; readonly lastWork: string }
// why a pass is due now, or '' (no pass)
export function observeDue(f: ObserveFiles, marks: number, work: number, now: number, minutes: number): string {
  if (f.last === '0') return 'first pass';
  if (String(marks) !== f.prevMarks) return 'new events';
  if (now - Number(f.last) >= minutes * 60 && String(work) !== f.lastWork) return `${minutes} min`;
  return '';
}

// ready_tick's awk: the tasks that the lead approved after the last candidate was built, when no candidate is in test: "<since> <task...>", or ''
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/; // the lead gets it as a word of a command
export function readyTasks(log: readonly Line[], lead: string, devs: readonly string[]): string {
  let cur = '', built = '', end = '', n = 0;
  const ok = new Map<string, string>(), pos = new Map<string, number>(); // the approved tasks with their time, also those of the candidate in test; their order, which an undo keeps
  let inc: string[] = []; // the tasks of the newest candidate
  const took = new Set<string>(); // by a candidate, since its approval
  const undo = new Map<string, { seat: string; back: () => void }>(); // a dispatch that did not start leaves all as before it
  const queued = new Map<string, string>(); // a dispatch to a dev that waits: the task goes back to it as soon as the seat is free
  const drop = (k: string): void => { ok.delete(k); took.delete(k); };
  for (const l of log) {
    if (l.intent || !/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/.test(l.date)) continue; // a seat can write the log, and the text after the time goes into a command
    const { seat: S, task: K, event: E, date: D } = l;
    if (!/^(DISPATCH|SEAT_|STALLED$|IDLE$|ILLEGAL_TRANSITION$)/.test(E)) undo.delete(K); // a finding of the watch about the seat is not its next event
    if (E === 'DISPATCH_QUEUED' && devs.includes(S)) { queued.set(K, S); continue; }
    if (queued.get(K) === S && /^DISPATCH(_LOST|_DROPPED|_FAILED)?$/.test(E)) queued.delete(K);
    if (undo.get(K)?.seat === S && /^DISPATCH_(FAILED|NOT_STARTED)$/.test(E)) { undo.get(K)!.back(); undo.delete(K); continue; }
    const add = (k: string): void => { if (ID.test(k) && !ok.has(k)) { ok.set(k, D); pos.set(k, ++n); } };
    if (S === lead && E === 'CANDIDATE') {
      cur = built = K; const at = l.raw.lastIndexOf(' tasks='); inc = at < 0 ? [] : l.raw.slice(at + 7).split(/[ \t]+/);
      for (const k of inc) { took.add(k); add(k); }
      if (arg(l, 'from') === '') for (const k of [...ok.keys()]) if (!took.has(k)) ok.delete(k); // left out on purpose, but not when --from fixed the list, nor a task that a candidate took before
    } else if (built !== '' && K === built && E === 'DISPATCH') { const was = cur; undo.set(K, { seat: S, back: () => { if (built === K) cur = was; } }); cur = K; }
    else if (cur !== '' && K === cur && /^(CANDIDATE_MERGED|FAIL|WITHDRAWN)$/.test(E)) {
      cur = ''; end = D;
      if (E === 'CANDIDATE_MERGED') { built = ''; for (const k of inc) ok.delete(k); }
    } else if (built !== '' && K === built && E === 'PASS') cur = K; // also after its FAIL or WITHDRAWN: it waits for its merge
    else if (S === lead && E === 'APPROVE' && ID.test(K) && arg(l, 'head') !== '') { add(K); queued.delete(K); } // with no commit it has no branch, and no candidate can take it
    else if (E === 'CANDIDATE_FAIL') { if (K === built) { const k = l.fields.slice(l.argStart - 1).find((f) => f.startsWith('task='))?.slice(5) ?? ''; if (took.has(k)) drop(k); undo.delete(k); } }
    else if (/^(MERGE|FAIL|SENT_BACK)$/.test(E) || (E === 'DISPATCH' && devs.includes(S)) || (S === lead && /^(CHANGES|WITHDRAWN)$/.test(E))) {
      if (E === 'DISPATCH') { const o = ok.get(K), t = took.has(K); undo.set(K, { seat: S, back: () => { if (o !== undefined) ok.set(K, o); if (t) took.add(K); } }); }
      drop(K); }
  }
  const free = [...ok].filter(([k]) => !queued.has(k));
  if (cur !== '' || free.length === 0) return '';
  const all = free.sort(([a], [b]) => pos.get(a)! - pos.get(b)!), since = all.map(([, v]) => v).reduce((a, b) => (b < a ? b : a));
  return `${end > since ? end : since} ${all.map(([k]) => k).join(' ')}`;
}
