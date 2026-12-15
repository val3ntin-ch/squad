// squad tokens (bash's token_stats_raw and cmd_tokens), pure: what a seat and a task cost in tokens. A task's part of a
// seat is what the seat's sessions hold between its DISPATCH and its next report; not measured is "?", never 0.
import type { Line } from './codec.ts';

// one model call: its key, its local time, input, cache read, cache write, output
export type Call = readonly [string, string, number, number, number, number];
type Five = [number, number, number, number, number];

const REPORT = /^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT)$/;

// rows: task \t seat \t calls \t input \t cache read \t cache write \t output [\t "?"]; task "*": the seat's sessions;
// seat "*": the task's total. calls: each measured seat's calls (a seat with none is not measured)
export function tokenRows(log: readonly Line[], seats: readonly string[], calls: ReadonlyMap<string, readonly Call[]>): string[] {
  const ot = new Map<string, string>(), os = new Map<string, string>();
  const win: { s: string; t: string; a: string; b: string }[] = [];
  const tord: string[] = [], parts = new Map<string, string[]>();
  const shut = (s: string, end: string): void => {
    const t = ot.get(s)!;
    win.push({ s, t, a: os.get(s)!, b: end });
    if (!parts.has(t)) { parts.set(t, []); tord.push(t); }
    if (!parts.get(t)!.includes(s)) parts.get(t)!.push(s);
    ot.delete(s);
  };
  for (const l of log) {
    if (!l.date.includes(' ')) continue;
    const s = l.seat, now = l.date;
    if (l.event === 'DISPATCH') { if (ot.has(s)) shut(s, now); ot.set(s, l.task); os.set(s, now); }
    else if (!ot.has(s)) continue;
    else if (l.task === ot.get(s) && (l.event === 'DISPATCH_FAILED' || l.event === 'DISPATCH_NOT_STARTED')) ot.delete(s); // not another task that failed in the queue
    else if (l.task === ot.get(s) && REPORT.test(l.event)) shut(s, now);
  }
  for (const s of [...ot.keys()]) shut(s, '9999'); // a task still open: until now (bash: in awk's hash order)
  const v = new Map<string, Five>();
  const add = (k: string, c: Call): void => { const x = v.get(k) ?? [0, 0, 0, 0, 0]; x[0]++; for (let j = 1; j < 5; j++) x[j]! += c[j + 1] as number; v.set(k, x); };
  for (const [s, cs] of calls) {
    for (const c of cs) {
      add(`S\0${s}`, c);
      for (let k = win.length - 1; k >= 0; k--) { const w = win[k]!; if (w.s === s && c[1] >= w.a && c[1] <= w.b) { add(`${w.t}\0${s}`, c); break; } }
    }
  }
  const row = (task: string, seat: string, x: Five | undefined, more = ''): string => `${task}\t${seat}\t${(x ?? [0, 0, 0, 0, 0]).map((n) => Math.trunc(n)).join('\t')}${more}`;
  const q = (task: string, seat: string): string => `${task}\t${seat}\t?\t?\t?\t?\t?`;
  const out: string[] = [];
  for (const s of seats) out.push(calls.has(s) ? row('*', s, v.get(`S\0${s}`)) : q('*', s));
  for (const id of tord) {
    let some = false, miss = false; const tot: Five = [0, 0, 0, 0, 0];
    for (const s of parts.get(id)!) {
      const x = v.get(`${id}\0${s}`);
      if (calls.has(s) && x && x[0] > 0) { some = true; out.push(row(id, s, x)); for (let j = 0; j < 5; j++) tot[j]! += x[j]!; }
      else { miss = true; out.push(q(id, s)); }
    }
    out.push(some ? row(id, '*', tot, miss ? '\t?' : '') : q(id, '*'));
  }
  return out;
}

const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length));
const num = (s: string, n: number): string => String(Math.trunc(Number(s) || 0)).padStart(n);

// cmd_tokens: the rows as two tables, the seats then the tasks
export function tokenTable(rows: readonly string[]): string {
  let out = "Tokens from the seats' session files (numbers only). A task's part of a seat: from its dispatch to its report.\n";
  const head = (a: string, b: string): string => `\n${pad(a, 16)} ${pad(b, 12)} ${'calls'.padStart(7)} ${'input'.padStart(12)} ${'cache-read'.padStart(12)} ${'cache-write'.padStart(12)} ${'output'.padStart(12)}\n`;
  const line = (f: string[], a: string, b: string): string => (f[2] === '?' ? `${pad(a, 16)} ${pad(b, 12)} not measured\n`
    : `${pad(a, 16)} ${pad(b, 12)} ${num(f[2]!, 7)} ${num(f[3]!, 12)} ${num(f[4]!, 12)} ${num(f[5]!, 12)} ${num(f[6]!, 12)}${f[7] === '?' ? '  + not measured' : ''}\n`);
  let h1 = false, h2 = false;
  for (const r of rows) {
    const f = r.split('\t');
    if (f[0] === '*') { if (!h1) { out += head('seat', ''); h1 = true; } out += line(f, f[1]!, 'all'); }
    else { if (!h2) { out += head('task', 'seat'); h2 = true; } out += line(f, f[0]!, f[1] === '*' ? 'all' : f[1]!); }
  }
  return out;
}
