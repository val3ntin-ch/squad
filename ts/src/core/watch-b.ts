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
