// The watch's decisions for the owner's wait, the nightly run and the observer's passes (ticket 048d2), pure.
import type { Line } from './codec.ts';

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
export const numIn = (text: string | undefined): number => {
  const x = readWords((text ?? '').split('\n')[0]!, 2)[0]!;
  return /^[0-9]+$/.test(x) ? Number(x) : 0;
};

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
const after = (nr: number, n: string): boolean => (AWK_NUM.test(n) ? nr > Number(n) : Buffer.compare(Buffer.from(String(nr)), Buffer.from(n, 'latin1')) > 0);

// a dated DISPATCH after the line the wait began at ends the wait
export const waitDispatched = (log: readonly Line[], nr: string): boolean =>
  log.some((l) => after(l.nr, nr) && l.date.includes(' ') && l.event === 'DISPATCH');

// the reminder is due: owner_reminder_hours since the start, or since the newest reminder of this wait (a reminder of
// an earlier wait is older than this wait's start)
export function reminderDue(w: OwnerWait, reminded: number, now: number, hours: number): boolean {
  const last = /^[-+]?[0-9]+$/.test(w.last) && reminded <= Number(w.last) ? Number(w.last) : reminded;
  return now - last >= hours * 3600;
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
